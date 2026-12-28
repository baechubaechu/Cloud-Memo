"""캘린더 — 날짜별 데일리 노트·할 일과 구글 캘린더 일정. 캘린더 화면과 바탕화면 위젯이 같이 쓴다.

    GET    /calendar/days?start&end          데일리 노트가 있는 날과 그 노트의 할 일
    GET    /calendar/events?start&end&tz     연결한 구글 캘린더의 일정 (반복 일정은 펼쳐서)
    GET    /calendar/sources                 연결한 구글 캘린더 (주소는 돌려주지 않는다)
    POST   /calendar/sources                 비공개 iCal 주소로 연결
    PATCH  /calendar/sources/{id}            이름·색
    DELETE /calendar/sources/{id}            연결 끊기

start, end 는 YYYY-MM-DD 이고 둘 다 포함한다.
"""
from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from datetime import date
from typing import Annotated, List, Optional
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.database import get_db
from app.deps import CurrentUser
from app.services import google_calendar as google
from app.services.daily_notes import checklist, daily_notes
from app.services.note_names import lock_note_names

router = APIRouter(prefix="/calendar", tags=["calendar"])
Db = Annotated[Session, Depends(get_db)]

MAX_DAYS = 370
COLORS = ["#2563eb", "#7c3aed", "#db2777", "#ea580c", "#0891b2", "#4d7c0f"]
Color = Annotated[str, Field(pattern=r"^#[0-9a-fA-F]{6}$")]


class DayNote(BaseModel):
    id: str
    title: str


class DayTodo(BaseModel):
    line_index: int
    text: str
    checked: bool
    # false 면 "Todos" 제목 아래의 일반 글머리표.
    checkbox: bool


class CalendarDay(BaseModel):
    date: date
    note: DayNote
    todos: List[DayTodo]


class CalendarDays(BaseModel):
    # false 면 아직 "오늘 노트" 템플릿을 정하지 않아 데일리 노트를 알 수 없다.
    configured: bool
    days: List[CalendarDay]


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


@router.get("/days", response_model=CalendarDays)
def days(db: Db, me: CurrentUser, start: date, end: date):
    _check_range(start, end)
    found = daily_notes(db, me, start, end)
    return {
        "configured": found is not None,
        "days": [
            {"date": day, "note": {"id": str(note.id), "title": note.title}, "todos": checklist(note.content or "")}
            for day, note in found or []
        ]
    }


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
    try:
        zone = ZoneInfo(tz)
    except (KeyError, ValueError, OSError):
        raise HTTPException(status_code=400, detail="알 수 없는 시간대입니다.") from None
    sources = google.load_sources(db, me)
    # 구글을 기다리는 동안 DB 연결을 붙들고 있지 않는다.
    db.close()
    if not sources:
        return {"events": [], "errors": []}
    with ThreadPoolExecutor(max_workers=min(4, len(sources))) as pool:
        results = list(pool.map(lambda s: google.read_events(s["url"], start, end, zone, force=refresh), sources))
    rows, errors = [], []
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
