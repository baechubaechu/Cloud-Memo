"""캘린더 — 날짜별 데일리 노트·할 일과 구글 캘린더 일정. 캘린더 화면과 바탕화면 위젯이 같이 쓴다.

    GET    /calendar/days?start&end          데일리 노트가 있는 날과 그 노트의 할 일
    GET    /calendar/counts?note_id          그 데일리 노트의 주와 달에 할 일마다 끝낸 횟수 ("주 1/3회")
    GET    /calendar/todos                   날짜나 반복을 정한 할 일 (할 일 화면)
    POST/PATCH /calendar/todos               정하기·고치기 (지우기는 POST /todos/remove, 미루기는 POST /todos/postpone)
    GET    /calendar/reminders?back&ahead    시각을 적은 안 끝낸 할 일 (Windows 앱과 안드로이드 앱이 알린다)
    POST   /calendar/today                   오늘 노트에 할 일이나 글 한 줄 (폰 위젯의 한 줄 적기)
    GET    /calendar/events?start&end&tz     연결한 구글 캘린더의 일정 (반복 일정은 펼쳐서)
    GET    /calendar/sources                 연결한 구글 캘린더 (주소는 돌려주지 않는다)
    POST   /calendar/sources                 비공개 iCal 주소로 연결
    PATCH  /calendar/sources/{id}            이름·색
    DELETE /calendar/sources/{id}            연결 끊기

    GET    /calendar/google                  구글 계정 연결 상태와 캘린더 목록
    POST   /calendar/google/connect          구글 로그인 주소 받기 (클라이언트 ID·비밀번호 저장)
    GET    /calendar/google/callback         구글이 로그인 뒤 돌려보내는 곳
    DELETE /calendar/google                  구글 계정 연결 끊기
    POST/PATCH/DELETE /calendar/google/events   일정 만들기·고치기·지우기

start, end 는 YYYY-MM-DD 이고 둘 다 포함한다.
"""
from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timedelta
from typing import Annotated, List, Literal, Optional, Union
from uuid import UUID
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.responses import RedirectResponse
from pydantic import BaseModel, Field, model_validator
from sqlalchemy.orm import Session

from app.config import settings
from app.database import get_db
from app.deps import CurrentUser
from app.models import Note, User
from app.routers.oauth import public_base_url
from app.services import google_account, todo_plan
from app.services import google_calendar as google
from app.services.daily_auto import NeedsApp, local_now, open_today
from app.services.daily_notes import add_todo, checklist, daily_notes, title_date
from app.services.note_names import lock_note_names
from app.services.note_ops import append_text
from app.services.sync import touch_note
from app.services.templates import load_settings
from app.services.todo_dates import has_plan
from app.services.todo_schedule import LOOK_BACK, describe, due_items, plan_rows, planned_note, planned_todos, reminders
from app.services.versions import maybe_snapshot_before_update

router = APIRouter(prefix="/calendar", tags=["calendar"])
Db = Annotated[Session, Depends(get_db)]

MAX_DAYS = 370
COLORS = ["#2563eb", "#7c3aed", "#db2777", "#ea580c", "#0891b2", "#4d7c0f"]
Color = Annotated[str, Field(pattern=r"^#[0-9a-fA-F]{6}$")]


class DayNote(BaseModel):
    id: str
    title: str


class TodoDates(BaseModel):
    """on: start 그날, until: end 까지, from: start 부터, range: start~end."""
    kind: Literal["on", "until", "from", "range"]
    start: Optional[date] = None
    end: Optional[date] = None


class TodoBadge(BaseModel):
    """안 끝낸 할 일 옆에 작게 보일 글 (남은 날, 며칠째, 반복, 시각)."""
    text: str
    tone: Literal["late", "soon", "plain"]


class DayTodo(BaseModel):
    line_index: int
    text: str
    checked: bool
    # false 면 "Todos" 제목 아래의 일반 글머리표.
    checkbox: bool
    # 날짜와 반복 표시를 뺀 글. 화면에는 이것을 보이고, 줄을 고칠 때 견주는 것은 text.
    label: str
    # label 에서 [[링크]] 를 이름만 남긴 것. 링크를 열 수 없는 폰 위젯이 쓴다.
    plain: str
    when: Optional[TodoDates] = None
    # "14:00"
    time: Optional[str] = None
    # "매주 월"
    repeat: Optional[str] = None
    badge: Optional[TodoBadge] = None


class DueTodo(DayTodo):
    """그날 노트에는 없지만 그날의 할 일이나, 그날 돌아올 반복."""
    date: date
    # 할 일이 적힌 노트.
    note_id: str
    # 아직 노트에 넣지 않은 반복. 체크할 수 없다.
    upcoming: bool


class CalendarDay(BaseModel):
    date: date
    note: DayNote
    todos: List[DayTodo]


class CalendarDays(BaseModel):
    # false 면 아직 "오늘 노트" 템플릿을 정하지 않아 데일리 노트를 알 수 없다.
    configured: bool
    days: List[CalendarDay]
    due: List[DueTodo]


class DoneCount(BaseModel):
    # 날짜와 반복 표시를 뺀 글 (todo_key).
    key: str
    period: Literal["주", "월"]
    times: int
    done: int


class TodoCounts(BaseModel):
    # daily: 데일리 노트, planned: "예정된 할 일" 노트, other: 날짜와 횟수에 뜻이 없는 노트.
    kind: Literal["daily", "planned", "other"]
    counts: List[DoneCount]


class PlannedTodo(DayTodo):
    # 다음에 할 날. 이미 오늘 할 일이면 오늘, 마감은 마감 날.
    next: date


class PlannedTodos(BaseModel):
    # false 면 아직 "오늘 노트" 템플릿을 정하지 않아 정할 수 없다.
    configured: bool
    # 정한 것이 적힌 노트. 아직 하나도 없으면 null.
    note_id: Optional[str] = None
    todos: List[PlannedTodo]


class PlanText(BaseModel):
    text: str = Field(min_length=1, max_length=2000)


class PlanCreate(PlanText):
    # 데일리 노트에 적은 줄을 옮길 때. "@내일" 을 그 노트의 날로 풀고, 그 노트에서는 날짜 표시를 뗀다.
    note_id: Optional[UUID] = None


class PlanEdit(PlanText):
    new_text: str = Field(min_length=1, max_length=2000)


class PlanPostpone(PlanText):
    to: date


class Reminder(BaseModel):
    # 1970년부터의 밀리초.
    at: int
    # "14:00"
    time: str
    label: str
    note_id: str
    line_index: int
    # 줄을 체크할 때 견줄 글.
    text: str
    can_check: bool


class Reminders(BaseModel):
    reminders: List[Reminder]


class TodayLine(BaseModel):
    text: str = Field(min_length=1, max_length=2000)
    # todo: 할 일로, line: 노트 끝에 글 한 줄로.
    kind: Literal["todo", "line"] = "todo"


class TodayLineOut(BaseModel):
    note_id: str


class CalendarEvent(BaseModel):
    id: str
    source_id: str
    title: str
    # 종일 일정은 날짜(end 포함), 나머지는 요청한 시간대의 시각.
    start: str
    end: str
    # 달력에서 차지하는 첫날과 마지막 날 (둘 다 포함).
    first_day: date
    last_day: date
    all_day: bool
    location: str
    color: str
    # 아래는 구글 계정으로 연결한 캘린더의 일정에만 있다.
    description: str = ""
    calendar_id: Optional[str] = None
    etag: str = ""
    editable: bool = False
    recurring: bool = False
    link: str = ""


class SourceError(BaseModel):
    source_id: str
    name: str
    message: str


class CalendarEvents(BaseModel):
    events: List[CalendarEvent]
    errors: List[SourceError]


class SourceOut(BaseModel):
    id: str
    name: str
    color: str


class SourceCreate(BaseModel):
    url: str = Field(min_length=1, max_length=2000)
    name: str = Field(default="", max_length=128)


class SourceUpdate(BaseModel):
    name: Optional[str] = Field(default=None, min_length=1, max_length=128)
    color: Optional[Color] = None


def _check_range(start: date, end: date) -> None:
    if end < start or (end - start).days > MAX_DAYS:
        raise HTTPException(status_code=400, detail="날짜 범위가 올바르지 않습니다.")


def _zone(name: str) -> ZoneInfo:
    try:
        return ZoneInfo(name)
    except (KeyError, ValueError, OSError):
        raise HTTPException(status_code=400, detail="알 수 없는 시간대입니다.") from None


@router.get("/days", response_model=CalendarDays)
def days(db: Db, me: CurrentUser, start: date, end: date):
    _check_range(start, end)
    found = daily_notes(db, me, start, end)
    if found is None:
        return {"configured": False, "days": [], "due": []}
    today = local_now().date()
    last = max(end, today)
    notes = daily_notes(db, me, min(start, today) - LOOK_BACK, last) or []
    planned = planned_todos(db, me, last, notes)
    rows = [
        {"date": day, "note": {"id": str(note.id), "title": note.title},
         "todos": [describe(item, day, today, planned) for item in checklist(note.content or "")]}
        for day, note in found
    ]
    return {"configured": True, "days": rows, "due": due_items(planned, {day for day, _ in notes}, start, end, today)}


def _daily_day(db: Session, me: User, note_id: UUID) -> Optional[date]:
    """데일리 노트면 그날."""
    note = db.get(Note, note_id)
    found = title_date(note.title) if note is not None and note.user_id == me.id and note.deleted_at is None else None
    daily = found and any(row.id == note_id for _, row in daily_notes(db, me, found[0], found[0]) or [])
    return found[0] if daily else None


@router.get("/counts", response_model=TodoCounts)
def counts(db: Db, me: CurrentUser, note_id: UUID):
    """그 데일리 노트의 날 앞까지, 같은 주나 달에 끝낸 횟수. 노트 화면이 "주 1/3회" 를 보이는 데 쓴다."""
    day = _daily_day(db, me, note_id)
    if day is None:
        return {"kind": "planned" if load_settings(db, me).planned_note_id == note_id else "other", "counts": []}
    before = day - timedelta(days=1)
    return {"kind": "daily", "counts": [
        {"key": todo.key, "period": todo.repeat.period, "times": todo.repeat.times,
         "done": todo.repeat.done_by({done for done in todo.done if done <= before}, day)}
        for todo in planned_todos(db, me, day).values() if todo.repeat and todo.repeat.times and todo.when.shows_on(day)
    ]}


# ---------------- 날짜나 반복을 정한 할 일 ----------------


def _plans(db: Session, me: User) -> dict:
    settings = load_settings(db, me)
    note = planned_note(db, me, settings)
    today = local_now().date()
    return {
        "configured": any(t.daily for t in settings.templates),
        "note_id": str(note.id) if note else None,
        "todos": plan_rows(planned_todos(db, me, today + LOOK_BACK), today),
    }


@router.get("/todos", response_model=PlannedTodos)
def list_plans(db: Db, me: CurrentUser):
    return _plans(db, me)


@router.post("/todos", response_model=PlannedTodos)
def add_plan(body: PlanCreate, db: Db, me: CurrentUser):
    lock_note_names(db, me.id)
    today = local_now().date()
    day = _daily_day(db, me, body.note_id) if body.note_id else None
    todo_plan.add(db, me, body.text, today, day)
    if day is not None and day < today:
        todo_plan.strip_dates(db, db.get(Note, body.note_id), day, body.text)
    db.commit()
    return _plans(db, me)


@router.patch("/todos", response_model=PlannedTodos)
def edit_plan(body: PlanEdit, db: Db, me: CurrentUser):
    lock_note_names(db, me.id)
    todo_plan.edit(db, me, body.text, body.new_text, local_now().date())
    db.commit()
    return _plans(db, me)


@router.post("/todos/remove", response_model=PlannedTodos)
def remove_plan(body: PlanText, db: Db, me: CurrentUser):
    lock_note_names(db, me.id)
    todo_plan.remove(db, me, body.text, local_now().date())
    db.commit()
    return _plans(db, me)


@router.post("/todos/postpone", response_model=PlannedTodos)
def postpone_todo(body: PlanPostpone, db: Db, me: CurrentUser):
    lock_note_names(db, me.id)
    todo_plan.postpone(db, me, body.text, body.to, local_now().date())
    db.commit()
    return _plans(db, me)


MAX_REMINDERS = 200


@router.get("/reminders", response_model=Reminders)
def list_reminders(db: Db, me: CurrentUser, back: Annotated[int, Query(ge=0, le=48)] = 12, ahead: Annotated[int, Query(ge=1, le=336)] = 48):
    """지난 back 시간부터 앞으로 ahead 시간까지. 지난 것은 기기가 꺼져 있어 알리지 못한 것을 알리는 데 쓴다."""
    now = local_now()
    return {"reminders": reminders(db, me, now - timedelta(hours=back), now + timedelta(hours=ahead))[:MAX_REMINDERS]}


@router.post("/today", response_model=TodayLineOut)
def add_to_today(body: TodayLine, db: Db, me: CurrentUser):
    text = " ".join(body.text.split())
    if not text:
        raise HTTPException(status_code=400, detail="적을 글이 없습니다.")
    lock_note_names(db, me.id)
    if body.kind == "todo" and has_plan(text):
        today = local_now().date()
        key = todo_plan.add(db, me, text, today)
        note_id = planned_todos(db, me, today)[key].note.id
        db.commit()
        return {"note_id": str(note_id)}
    try:
        note = open_today(db, me, local_now())
    except NeedsApp:
        raise HTTPException(status_code=409, detail="오늘 노트가 아직 없습니다. 앱을 한 번 열어 주세요.") from None
    if note is None:
        raise HTTPException(status_code=409, detail="앱에서 오늘 노트를 먼저 정해 주세요.")
    db.refresh(note, with_for_update=True)
    content = note.content or ""
    # 답을 못 받아 다시 보낸 것이면 두 번 적지 않는다.
    if body.kind == "todo":
        if not any(item["text"] == text and not item["checked"] for item in checklist(content)):
            maybe_snapshot_before_update(db, note, reason="periodic_autosave")
            note.content = add_todo(content, text)
            touch_note(db, note, text_changed=True)
    elif content.rstrip().rsplit("\n", 1)[-1] != text:
        append_text(db, note, text)
    db.commit()
    return {"note_id": str(note.id)}


@router.get("/events", response_model=CalendarEvents)
def events(
    db: Db,
    me: CurrentUser,
    start: date,
    end: date,
    tz: Annotated[str, Query(max_length=64)] = "Asia/Seoul",
    refresh: bool = False,
):
    _check_range(start, end)
    zone = _zone(tz)
    sources = google.load_sources(db, me)
    account = google_account.load(db, me)
    user_id = me.id
    # 구글을 기다리는 동안 DB 연결을 붙들고 있지 않는다.
    db.close()
    rows, errors, calendars = [], [], []
    if google_account.is_connected(account):
        client = google_account.client_for(user_id, account)
        try:
            calendars = client.calendars(force=refresh)
        except google.CalendarError as exc:
            errors.append({"source_id": "google", "name": "구글 계정", "message": str(exc)})
    # 계정으로 보이는 캘린더를 비공개 주소로도 연결했으면 한 번만 보인다.
    known = {c["id"] for c in calendars}
    sources = [s for s in sources if google.calendar_id(s["url"]) not in known]

    def read_calendar(calendar: dict):
        try:
            return client.events(calendar, start, end, zone, force=refresh), None
        except google.CalendarError as exc:
            return [], str(exc)

    with ThreadPoolExecutor(max_workers=4) as pool:
        account_results = pool.map(read_calendar, calendars)
        results = list(pool.map(lambda s: google.read_events(s["url"], start, end, zone, force=refresh), sources))
    for calendar, (found, error) in zip(calendars, account_results):
        source_id = f"google:{calendar['id']}"
        rows += [{**event, "source_id": source_id, "color": calendar["color"]} for event in found]
        if error:
            errors.append({"source_id": source_id, "name": calendar["name"], "message": error})
    for source, (found, error) in zip(sources, results):
        rows += [{**event, "source_id": source["id"], "color": source["color"]} for event in found]
        if error:
            errors.append({"source_id": source["id"], "name": source["name"], "message": error})
    rows.sort(key=lambda e: (e["first_day"], not e["all_day"], e["start"], e["title"]))
    return {"events": rows, "errors": errors}


@router.get("/sources", response_model=List[SourceOut])
def list_sources(db: Db, me: CurrentUser):
    return google.load_sources(db, me)


@router.post("/sources", response_model=List[SourceOut])
def add_source(body: SourceCreate, db: Db, me: CurrentUser):
    try:
        url = google.check_address(body.url)
        name = google.verify(url)
    except google.CalendarError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from None
    lock_note_names(db, me.id)
    sources = google.load_sources(db, me)
    if any(s["url"] == url for s in sources):
        raise HTTPException(status_code=409, detail="이미 연결한 캘린더입니다.")
    if len(sources) >= google.MAX_SOURCES:
        raise HTTPException(status_code=400, detail=f"캘린더는 최대 {google.MAX_SOURCES}개까지 연결할 수 있습니다.")
    used = {s["color"] for s in sources}
    color = next((c for c in COLORS if c not in used), COLORS[len(sources) % len(COLORS)])
    sources.append(google.new_source(body.name.strip() or name[:128], url, color))
    google.save_sources(me, sources)
    db.commit()
    return sources


@router.patch("/sources/{source_id}", response_model=List[SourceOut])
def update_source(source_id: str, body: SourceUpdate, db: Db, me: CurrentUser):
    lock_note_names(db, me.id)
    sources = google.load_sources(db, me)
    if not any(s["id"] == source_id for s in sources):
        raise HTTPException(status_code=404, detail="연결한 캘린더를 찾을 수 없습니다.")
    changes = body.model_dump(exclude_none=True)
    sources = [{**s, **changes} if s["id"] == source_id else s for s in sources]
    google.save_sources(me, sources)
    db.commit()
    return sources


@router.delete("/sources/{source_id}", response_model=List[SourceOut])
def remove_source(source_id: str, db: Db, me: CurrentUser):
    lock_note_names(db, me.id)
    sources = google.load_sources(db, me)
    gone = next((s for s in sources if s["id"] == source_id), None)
    if gone is None:
        raise HTTPException(status_code=404, detail="연결한 캘린더를 찾을 수 없습니다.")
    sources = [s for s in sources if s["id"] != source_id]
    google.save_sources(me, sources)
    db.commit()
    google.forget(gone["url"])
    return sources


# ---------------- 구글 계정 ----------------


class GoogleCalendarOut(BaseModel):
    id: str
    name: str
    color: str
    writable: bool
    primary: bool


class GoogleStatus(BaseModel):
    connected: bool
    client_id: str
    has_secret: bool
    # 구글에 앱을 등록할 때 "승인된 리디렉션 URI" 에 넣는 주소.
    redirect_uri: str
    calendars: List[GoogleCalendarOut]
    error: Optional[str] = None


class GoogleConnect(BaseModel):
    client_id: str = Field(min_length=1, max_length=300)
    # 비우면 저장해 둔 비밀번호를 쓴다 (같은 클라이언트 ID 일 때만).
    client_secret: str = Field(default="", max_length=300)
    # 로그인이 끝나고 돌아올 화면의 주소 (개발 때는 API 와 다르다).
    return_to: str = Field(default="", max_length=300)


class GoogleLogin(BaseModel):
    url: str


class EventTime(BaseModel):
    """종일이면 날짜만, 아니면 tz 의 시각. end 의 날짜는 포함한다."""

    all_day: bool
    start: Union[datetime, date]
    end: Union[datetime, date]
    tz: str = Field(default="Asia/Seoul", max_length=64)

    @model_validator(mode="before")
    @classmethod
    def _parse(cls, data):
        # 날짜와 시각은 서로 바꿔 읽힐 수 있어 all_day 를 보고 직접 읽는다.
        try:
            kind = date if data["all_day"] else datetime
            start, end = kind.fromisoformat(data["start"]), kind.fromisoformat(data["end"])
        except (KeyError, TypeError):
            raise ValueError("all_day, start and end are required") from None
        if getattr(start, "tzinfo", None) or getattr(end, "tzinfo", None) or end < start:
            raise ValueError("start and end must be in order and have no offset")
        return {**data, "start": start, "end": end}

    def to_google(self) -> dict:
        # 종일↔시각을 바꿀 때 남아 있던 쪽을 비워야 구글이 받아 준다.
        if self.all_day:
            blank = {"dateTime": None, "timeZone": None}
            return {
                "start": {"date": self.start.isoformat(), **blank},
                "end": {"date": (self.end + timedelta(days=1)).isoformat(), **blank},
            }
        zone = _zone(self.tz).key
        return {
            "start": {"dateTime": self.start.isoformat(timespec="seconds"), "timeZone": zone, "date": None},
            "end": {"dateTime": self.end.isoformat(timespec="seconds"), "timeZone": zone, "date": None},
        }


class EventCreate(BaseModel):
    calendar_id: str = Field(min_length=1, max_length=1024)
    # 화면이 정해서 보낸다. 응답을 못 받아 다시 보내도 일정이 두 개 생기지 않는다.
    event_id: str = Field(pattern=r"^[a-v0-9]{16,64}$")
    title: str = Field(min_length=1, max_length=1024)
    when: EventTime
    location: str = Field(default="", max_length=1024)
    description: str = Field(default="", max_length=8192)


class EventUpdate(BaseModel):
    """보낸 것만 바꾼다."""

    calendar_id: str = Field(min_length=1, max_length=1024)
    event_id: str = Field(min_length=1, max_length=1024)
    etag: str = Field(min_length=1, max_length=256)
    title: Optional[str] = Field(default=None, min_length=1, max_length=1024)
    when: Optional[EventTime] = None
    location: Optional[str] = Field(default=None, max_length=1024)
    description: Optional[str] = Field(default=None, max_length=8192)


def _event_fields(body: EventCreate | EventUpdate) -> dict:
    fields = {"summary": body.title, "location": body.location, "description": body.description}
    fields = {name: value for name, value in fields.items() if value is not None}
    return {**fields, **(body.when.to_google() if body.when else {})}


def _redirect_uri(request: Request) -> str:
    return f"{public_base_url(request)}/api/calendar/google/callback"


@router.get("/google", response_model=GoogleStatus)
def google_status(db: Db, me: CurrentUser, request: Request):
    account = google_account.load(db, me)
    connected = google_account.is_connected(account)
    user_id = me.id
    db.close()
    calendars, error = [], None
    if connected:
        try:
            calendars = google_account.client_for(user_id, account).calendars()
        except google_account.NeedsReconnect as exc:
            connected, error = False, str(exc)
        except google.CalendarError as exc:
            error = str(exc)
    return {
        "connected": connected,
        "client_id": account.get("client_id", ""),
        "has_secret": google_account.has_client(account),
        "redirect_uri": _redirect_uri(request),
        "calendars": calendars,
        "error": error,
    }


@router.post("/google/connect", response_model=GoogleLogin)
def google_connect(body: GoogleConnect, db: Db, me: CurrentUser, request: Request):
    lock_note_names(db, me.id)
    account = google_account.load(db, me)
    client_id, client_secret = body.client_id.strip(), body.client_secret.strip()
    if not client_id.endswith(".apps.googleusercontent.com"):
        raise HTTPException(status_code=400, detail="클라이언트 ID 는 .apps.googleusercontent.com 으로 끝나야 합니다.")
    if client_secret:
        account = google_account.set_client(client_id, client_secret)
    elif client_id != account.get("client_id") or not google_account.has_client(account):
        raise HTTPException(status_code=400, detail="클라이언트 비밀번호를 넣어 주세요.")
    home = body.return_to.rstrip("/")
    if home not in {origin.rstrip("/") for origin in settings.cors_origin_list}:
        home = public_base_url(request)
    account, nonce, base = google_account.start(account, _redirect_uri(request), home)
    google_account.save(me, account)
    db.commit()
    return {"url": google_account.authorize_url(base, account, f"{me.id}.{nonce}")}


@router.get("/google/callback", include_in_schema=False)
def google_callback(db: Db, request: Request, state: str = "", code: str = "", error: str = ""):
    """브라우저가 구글에서 곧바로 오는 곳이라 로그인 토큰이 없다. 한 번만 쓰는 state 로 확인한다."""

    def back(home: str, result: str) -> RedirectResponse:
        return RedirectResponse(f"{home}/memo?calendar={result}", status_code=303)

    raw_id, _, nonce = state.partition(".")
    try:
        user = db.get(User, UUID(raw_id))
    except ValueError:
        user = None
    if user is None:
        return back(public_base_url(request), "expired")
    lock_note_names(db, user.id)
    account = google_account.load(db, user)
    if not google_account.pending_matches(account, nonce):
        return back(public_base_url(request), "expired")
    home = account["pending"]["return_to"]
    # state 는 성공하든 실패하든 여기서 끝난다.
    google_account.save(user, {k: v for k, v in account.items() if k != "pending"})
    db.commit()
    if error or not code:
        return back(home, "denied" if error == "access_denied" else "failed")
    try:
        connected = google_account.finish(account, code)
    except google.CalendarError as exc:
        return back(home, str(exc))
    lock_note_names(db, user.id)
    google_account.load(db, user)
    google_account.save(user, connected)
    db.commit()
    return back(home, "connected")


@router.delete("/google", status_code=204)
def google_disconnect(db: Db, me: CurrentUser):
    lock_note_names(db, me.id)
    account = google_account.load(db, me)
    google_account.save(me, {})
    user_id = me.id
    db.commit()
    google_account.forget(user_id)
    google_account.revoke(account)


def _client(db: Session, me: User) -> google_account.Google:
    account = google_account.load(db, me)
    if not google_account.is_connected(account):
        raise HTTPException(status_code=409, detail="먼저 구글 계정을 연결해 주세요.")
    client = google_account.client_for(me.id, account)
    db.close()
    return client


def _write(work) -> dict:
    try:
        work()
    except google.CalendarError as exc:
        status = getattr(exc, "status", 0)
        raise HTTPException(status_code=status if status in (404, 412) else 400, detail=str(exc)) from None
    return {"ok": True}


@router.post("/google/events")
def create_event(body: EventCreate, db: Db, me: CurrentUser):
    client = _client(db, me)
    return _write(lambda: client.create(body.calendar_id, body.event_id, _event_fields(body)))


@router.patch("/google/events")
def update_event(body: EventUpdate, db: Db, me: CurrentUser):
    client = _client(db, me)
    return _write(lambda: client.update(body.calendar_id, body.event_id, body.etag, _event_fields(body)))


@router.delete("/google/events")
def delete_event(db: Db, me: CurrentUser, calendar_id: str, event_id: str, etag: str):
    client = _client(db, me)
    return _write(lambda: client.delete(calendar_id, event_id, etag))
