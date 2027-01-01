"""앱이 꺼져 있어도 서버가 정한 시각에 그날의 노트를 만든다.

템플릿의 자바스크립트는 브라우저의 분리된 워커에서만 실행한다. 그래서 서버는 코드가 없는 템플릿만
맡는다: `{{date:형식}}` 같은 자리표시자, 노트를 본문으로 쓰는 설정, 본문 전체가 노트 하나를 불러오는
`<% tp.file.include("경로") %>` 인 것. 나머지는 None 을 돌려주고 앱이나 위젯(web dailyAuto.ts)에 맡긴다.
모두 lock_note_names 아래에서 확인하고 만들므로 겹쳐도 하루에 하나다.
"""
from __future__ import annotations

import asyncio
import logging
import re
import uuid
from datetime import date, datetime, time, timedelta
from time import monotonic
from typing import Optional
from zoneinfo import ZoneInfo

from fastapi import HTTPException
from fastapi.concurrency import run_in_threadpool
from sqlalchemy import select
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from app.config import settings as app_settings
from app.database import SessionLocal
from app.models import Folder, Note, User
from app.schemas import CarriedTodos, DailyCarry, DailyNoteResult, TemplateOut, TemplateSettings
from app.services import vault
from app.services.daily_notes import add_carried, daily_notes, checklist, existing_daily_note
from app.services.locks import locked_folder_ids
from app.services.note_names import choose_note_title, lock_note_names
from app.services.note_ops import create_note_record
from app.services.templates import load_settings, raw_settings, save_settings
from app.services.todo_dates import read_today, todo_key
from app.services.todo_plan import drop_over, move_once, needs_move, note_made
from app.services.todo_schedule import decided_by_plan, planned_todos
from app.services.wikilinks import FolderRef, LinkIndex, NoteRef

log = logging.getLogger(__name__)

# 이보다 오래된 노트의 할 일은 이어 가져오지 않는다.
LOOK_BACK = timedelta(days=31)


def local_now() -> datetime:
    """사용자의 시간대(DAILY_TIMEZONE)로 지금."""
    return datetime.now(ZoneInfo(app_settings.daily_timezone))


class NeedsApp(Exception):
    """서버가 채울 수 없는 템플릿."""


# ---------- 자리표시자 (web templateRuntime.js 의 variables 와 같은 규칙) ----------

_VARIABLE = re.compile(
    r"\{\{\s*(title|(?:date|time|yesterday|tomorrow)(?:\s*([+-]\s*\d+)\s*([dwMyhm]?))?(?:\s*:([^{}]+))?)\s*\}\}"
)
_TOKEN = re.compile(r"\[[^\[\]]*\]|(?:([A-Za-z])\1*)|[^A-Za-z]")
_WEEKDAYS = "월화수목금토일"
_UNITS = {"d": "days", "w": "weeks", "h": "hours", "m": "minutes"}


def format_moment(moment: datetime, pattern: str) -> str:
    """moment.js 형식 중 자주 쓰는 것 (한국어). 모르는 글자가 있으면 NeedsApp."""
    hour12 = moment.hour % 12 or 12
    values = {
        "YYYY": f"{moment.year:04d}", "YY": f"{moment.year % 100:02d}",
        "MMMM": f"{moment.month}월", "MMM": f"{moment.month}월", "MM": f"{moment.month:02d}", "M": str(moment.month),
        "DD": f"{moment.day:02d}", "D": str(moment.day),
        "dddd": f"{_WEEKDAYS[moment.weekday()]}요일", "ddd": _WEEKDAYS[moment.weekday()],
        "HH": f"{moment.hour:02d}", "H": str(moment.hour), "hh": f"{hour12:02d}", "h": str(hour12),
        "mm": f"{moment.minute:02d}", "m": str(moment.minute), "ss": f"{moment.second:02d}", "s": str(moment.second),
        "A": "오전" if moment.hour < 12 else "오후", "a": "오전" if moment.hour < 12 else "오후",
    }
    out = []
    for token in (match[0] for match in _TOKEN.finditer(pattern)):
        if token.startswith("[") and token.endswith("]") and len(token) > 1:
            out.append(token[1:-1])
        elif token in values:
            out.append(values[token])
        elif re.match(r"[A-Za-z]", token):
            raise NeedsApp(token)
        else:
            out.append(token)
    return "".join(out)


def fill_variables(text: str, title: str, now: datetime) -> str:
    if "<%" in text:
        raise NeedsApp("code")

    def value(match: re.Match) -> str:
        body, amount, unit, pattern = match.groups()
        if body == "title":
            return title
        name = re.match(r"[a-z]+", body)[0]
        moment = now + timedelta(days={"yesterday": -1, "tomorrow": 1}.get(name, 0))
        if amount:
            unit = unit or ("h" if name == "time" else "d")
            if unit not in _UNITS:
                raise NeedsApp(unit)
            moment += timedelta(**{_UNITS[unit]: int(re.sub(r"\s", "", amount))})
        return format_moment(moment, pattern.strip() if pattern else "HH:mm" if name == "time" else "YYYY-MM-DD")

    return _VARIABLE.sub(value, text)


# ---------- 본문 ----------

_INCLUDE_ONLY = re.compile(r"""\s*<%[-_]?\s*(?:await\s+)?tp\.file\.include\(\s*(["'])([^"'\\]+)\1\s*\)\s*;?\s*[-_]?%>\s*""")


def _live_note(db: Session, user: User, note_id: uuid.UUID) -> Note | None:
    note = db.get(Note, note_id)
    return note if note is not None and note.user_id == user.id and note.deleted_at is None else None


def _included_note(db: Session, user: User, templates: TemplateSettings, template: TemplateOut, link: str) -> Note:
    link = re.sub(r"\.md$", "", re.sub(r"\]\]$", "", re.sub(r"^!?\[\[", "", link.strip())).split("|")[0], flags=re.I).strip()
    if any(t.name.strip().lower() == link.lower() for t in templates.templates):
        raise NeedsApp("template include")
    folders = [FolderRef(f.id, f.name, f.parent_id) for f in db.scalars(
        select(Folder).where(Folder.user_id == user.id, Folder.deleted_at.is_(None)))]
    notes = [NoteRef(*row) for row in db.execute(
        select(Note.id, Note.title, Note.folder_id).where(Note.user_id == user.id, Note.deleted_at.is_(None)))]
    found = LinkIndex(notes, folders).resolve(link.split("#")[0], template.target_folder_id)
    note = _live_note(db, user, found[0].id) if found else None
    if note is None:
        raise NeedsApp("missing note")
    return note


def render_daily(db: Session, user: User, templates: TemplateSettings, template: TemplateOut, now: datetime) -> tuple[str, str]:
    """그날 노트의 제목과 본문. 서버가 못 채우는 템플릿이면 NeedsApp."""
    title = " ".join(fill_variables(template.title, "무제 노트", now).split()) or now.strftime("%Y-%m-%d")
    if template.content_note_id is not None:
        note = _live_note(db, user, template.content_note_id)
        if note is None:
            raise NeedsApp("missing note")
        return title, fill_variables(note.content or "", title, now)
    include = _INCLUDE_ONLY.fullmatch(template.content)
    if include:
        # 불러온 노트는 글로만 넣는다 (앱과 같다).
        return title, _included_note(db, user, templates, template, include[2]).content or ""
    return title, fill_variables(template.content, title, now)


def fill_todos(db: Session, user: User, day: date, content: str, *, carry: bool, today: date) -> tuple[str, Optional[CarriedTodos]]:
    """day 의 노트 본문에, 예정된 할 일 가운데 그날 것과, carry 면 가장 가까운 지난 데일리 노트의 못 끝낸 할 일을 더한다."""
    note, texts = None, []
    planned = planned_todos(db, user, day - timedelta(days=1))
    earlier = daily_notes(db, user, day - LOOK_BACK, day - timedelta(days=1))
    if earlier:
        written, note = earlier[-1]
        if carry:
            # 정해 둔 것은 아래에서 따로 넣는다. 시각은 그날 것이라 떼고 옮긴다.
            texts = [read_today(item["text"])[0] or item["text"] for item in checklist(note.content or "")
                     if not item["checked"] and not decided_by_plan(planned, item["text"], written)]
    texts += [todo.text for todo in planned.values() if (todo.starts_on(day) if day > today else todo.belongs_in(day))]
    content, added = add_carried(content, texts)
    if note is None:
        return content, None
    # 지난 노트에서 마저 끝내면 오늘 노트에서도 체크할 것 (finish_carried). 오늘 다시 해야 하는 반복은 뺀다.
    in_note = {todo_key(item["text"]) for item in checklist(note.content or "") if not item["checked"]}
    again = {key for key, todo in planned.items() if todo.comes_on(day)}
    linked = [text for text in added if todo_key(text) in in_note - again]
    return content, CarriedTodos(note_id=note.id, texts=linked) if linked else None


# ---------- 만들기 ----------

def make_daily_note(
    db: Session, user: User, settings: TemplateSettings, template: TemplateOut, *, day: date, title: str, content: str,
    folder_id: uuid.UUID | None, carried: CarriedTodos | None, auto: bool, is_today: bool,
) -> DailyNoteResult:
    """그날의 노트를 하나만 만든다. lock_note_names 아래에서, 그 뒤에 읽은 settings 로 부른다. 커밋한다."""
    last = settings.daily_created_on
    found = existing_daily_note(db, user, day, title, folder_id)
    if found:
        return DailyNoteResult(created=False, note_id=found.id)
    if auto and (not template.daily_auto or (last is not None and last >= day)):
        return DailyNoteResult(created=False)
    title = choose_note_title(db, user.id, folder_id, title)
    note = create_note_record(db, user.id, title=title, content=content, folder_id=folder_id)
    planned = planned_todos(db, user, day - timedelta(days=1))
    update = note_made(settings, planned, content, day)
    if is_today and (last is None or last <= day):
        carry = DailyCarry(**carried.model_dump(), to_note_id=note.id) if carried else None
        update |= {"daily_created_on": day, "daily_carried": carry}
    save_settings(user, settings.model_copy(update=update))
    if is_today:
        drop_over(db, user, planned, day)
    db.commit()
    return DailyNoteResult(created=True, note_id=note.id)


def _due(settings: TemplateSettings, now: datetime) -> TemplateOut | None:
    template = next((t for t in settings.templates if t.daily and t.daily_auto), None)
    if template is None or now.time() < time.fromisoformat(template.daily_time):
        return None
    last = settings.daily_created_on
    return None if last is not None and last >= now.date() else template


def _make_due_note(db: Session, user: User, now: datetime) -> uuid.UUID | None:
    """만들 시각이 지났는데 아직 없으면 오늘 노트를 만든다. 커밋하거나 되돌리므로 다른 바꿀 것이 없는 세션에서 부른다."""
    lock_note_names(db, user.id)
    settings = load_settings(db, user)
    template = _due(settings, now)
    try:
        if template is None:
            return None
        title, content = render_daily(db, user, settings, template, now)
        # 이미 있는 노트는 표시해 두고 오늘은 다시 보지 않는다. 지우더라도 저절로 다시 생기지 않는다.
        if existing_daily_note(db, user, now.date(), title, template.target_folder_id):
            save_settings(user, settings.model_copy(update={"daily_created_on": now.date()}))
            db.commit()
            return None
        content, carried = fill_todos(db, user, now.date(), content, carry=template.daily_carry, today=now.date())
        result = make_daily_note(
            db, user, settings, template, day=now.date(), title=title, content=content,
            folder_id=template.target_folder_id, carried=carried, auto=True, is_today=True,
        )
        return result.note_id if result.created else None
    except (NeedsApp, HTTPException):
        # 코드가 든 템플릿이거나 폴더가 지워졌다. 앱이 만들거나 알린다.
        return None
    finally:
        db.rollback()


def move_if_needed(db: Session, user: User, today: Optional[date] = None) -> None:
    """예전에 데일리 노트에 적은 날짜와 반복을 옮긴다. 잠긴 폴더를 가리기 전에 부른다. 실패해도 그 요청은 막지 않는다."""
    if not needs_move(user) or monotonic() < _move_resting.get(user.id, 0):
        return
    try:
        move_once(db, user, today or local_now().date())
    except Exception:
        db.rollback()
        _move_resting[user.id] = monotonic() + _RETRY_SECONDS
        log.exception("moving the planned todos failed")


def create_due_notes(db: Session, now: datetime) -> list[uuid.UUID]:
    """암호화하지 않은 계정의 오늘 노트. 암호화한 계정은 서버 혼자 열 수 없어 make_if_due 가 맡는다. now 는 DAILY_TIMEZONE 의 시각."""
    made = []
    with vault.using(None):
        for user_id in db.scalars(select(User.id).where(User.vault.is_(None))).all():
            user = db.get(User, user_id)
            move_if_needed(db, user, now.date())
            if _due(load_settings(db, user), now) is None:
                continue
            lock_note_names(db, user_id)
            db.refresh(user)
            if user.encrypted:  # 그 사이 켰다
                db.rollback()
                continue
            note_id = _make_due_note(db, user, now)
            if note_id is not None:
                made.append(note_id)
        db.rollback()
    return made


# 앱만 채울 수 있는 템플릿이면 요청마다 다시 해 보지 않고 이만큼 쉰다.
_RETRY_SECONDS = 30
_resting: dict[uuid.UUID, float] = {}
_move_resting: dict[uuid.UUID, float] = {}


def make_if_due(db: Session, user: User) -> None:
    """암호화한 계정의 오늘 노트: 만들 시각이 지난 뒤 앱, 위젯, AI 가운데 하나가 처음 접속할 때 만든다.

    그 요청을 처리하기 전에 만들므로 접속한 쪽에는 처음부터 있던 것으로 보인다. 열쇠가 정해진 뒤, 잠긴 폴더를
    가리기 전에 부른다. 실패해도 그 요청은 막지 않는다. 만들지 못한 까닭이 사라지면 다음 접속 때 만들어진다.
    """
    if app_settings.daily_check_seconds <= 0:
        return
    try:
        now = local_now()
        # 요청마다 부르므로, 확인만 할 때는 설정을 모두 해석하지 않는다.
        raw = raw_settings(user)
        template = next((t for t in raw.get("templates", []) if t.get("daily") and t.get("daily_auto")), None)
        if template is None or (raw.get("daily_created_on") or "") >= now.date().isoformat():
            return
        if monotonic() < _resting.get(user.id, 0):
            return
        if _due(TemplateSettings.model_validate(raw), now) is None:
            return
        _resting[user.id] = monotonic() + _RETRY_SECONDS
        note_id = _make_due_note(db, user, now)
        if note_id is not None:
            log.info("created the daily note %s", note_id)
    except Exception:
        db.rollback()
        log.exception("daily note on first access failed")


def open_today(db: Session, user: User, now: datetime) -> Note | None:
    """오늘 노트. 없으면 만든다 (커밋한다). 오늘 노트 템플릿이 없으면 None, 앱만 채울 수 있는 템플릿이면 NeedsApp.

    lock_note_names 아래에서 부른다. 돌려줄 때도 잠겨 있다.
    """
    today = now.date()
    found = daily_notes(db, user, today, today)
    if found is None:
        return None
    if not found:
        settings = load_settings(db, user)
        template = next(t for t in settings.templates if t.daily)
        if template.target_folder_id in locked_folder_ids(db, user.id):
            raise NeedsApp("locked folder")  # 이미 있어도 보이지 않는다
        title, content = render_daily(db, user, settings, template, now)
        content, carried = fill_todos(db, user, today, content, carry=template.daily_carry, today=today)
        result = make_daily_note(
            db, user, settings, template, day=today, title=title, content=content,
            folder_id=template.target_folder_id, carried=carried, auto=False, is_today=True,
        )
        lock_note_names(db, user.id)
        return db.get(Note, result.note_id)
    return found[0][1]


def _check_now() -> None:
    with SessionLocal() as db:
        for note_id in create_due_notes(db, local_now()):
            log.info("created the daily note %s", note_id)


async def watch() -> None:
    """서버가 떠 있는 동안 정해진 간격으로 확인한다."""
    while True:
        try:
            await run_in_threadpool(_check_now)
        except SQLAlchemyError as error:
            log.warning("daily note check: database unavailable (%s)", type(error).__name__)
        except Exception:
            log.exception("daily note check failed")
        await asyncio.sleep(app_settings.daily_check_seconds)
