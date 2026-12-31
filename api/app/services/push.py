"""앱을 닫아 둔 아이폰 같은 기기에 할 일 알림을 보낸다 (docs/TODOS.md).

웹 화면은 닫혀 있는 동안 스스로 알릴 수 없어 서버가 제시각에 보내야 한다. 하지만 서버가 그 시각에 노트를 읽을 수 있다고
기대하지 않는다 (노트를 암호화한 계정은 본인이 접속한 동안에만 읽을 수 있다). 그래서 본인의 요청을 처리하는 동안
앞으로 AHEAD 안에 울릴 것을 정하고, 받을 기기만 풀 수 있게 잠가서 시각과 함께 둔다. 제시각에는 잠긴 채로 보내기만 한다.

다시 정하는 때: 할 일이 바뀐 것을 저장한 직후(아래 이벤트), 그리고 접속했을 때 그 사이 무언가 바뀌었거나 오래됐으면.
"""
from __future__ import annotations

import asyncio
import logging
import uuid
from datetime import datetime, timedelta, timezone

from fastapi.concurrency import run_in_threadpool
from sqlalchemy import delete, event, func, inspect, select
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from app.config import settings
from app.database import SessionLocal
from app.models import Folder, Note, PushDevice, PushMessage, SyncCounter, User
from app.security import token_version_of
from app.services import locks, web_push
from app.services.daily_auto import local_now
from app.services.todo_schedule import reminders

log = logging.getLogger(__name__)

AHEAD = timedelta(days=30)
MAX_MESSAGES = 200
MAX_DEVICES = 20
# 접속할 때 다시 정하는 간격: 무언가 바뀌었을 때, 바뀐 것이 없을 때.
AFTER_CHANGE = timedelta(seconds=20)
WITHOUT_CHANGE = timedelta(hours=6)
# 이보다 늦었으면 울리지 않는다.
TOO_LATE = timedelta(hours=12)
MAX_ATTEMPTS = 6

CHANGED = "push_changed_users"


# ---------- 기기 ----------

def register(db: Session, user: User, endpoint: str, p256dh: str, auth: str) -> PushDevice:
    """켜거나, 열려 있는 화면이 다시 알린다. 한 기기를 다른 계정이 쓰면 그 계정으로 옮긴다. 커밋한다."""
    device = db.scalar(select(PushDevice).where(PushDevice.endpoint == endpoint).execution_options(any_user=True))
    if device is not None and (device.user_id != user.id or device.p256dh != p256dh or device.auth != auth):
        db.delete(device)
        db.flush()
        device = None
    if device is None:
        old = db.scalars(
            select(PushDevice).where(PushDevice.user_id == user.id).order_by(PushDevice.created_at.desc()).offset(MAX_DEVICES - 1)
        ).all()
        for extra in old:
            db.delete(extra)
        device = PushDevice(user_id=user.id, endpoint=endpoint, p256dh=p256dh, auth=auth)
        db.add(device)
    device.token_version = token_version_of(user.meta)
    db.commit()
    return device


# ---------- 보낼 것 정하기 ----------

def plan(user_id: uuid.UUID) -> None:
    """앞으로 보낼 것을 다시 정한다. 노트를 읽을 수 있는 때(본인의 요청을 처리하는 스레드)에 부른다."""
    with SessionLocal() as db:
        if db.scalar(select(PushDevice.id).where(PushDevice.user_id == user_id).limit(1)) is None:
            return
        # 노트보다 먼저 읽는다. 그 사이 바뀐 것은 다음 접속 때 다시 본다.
        devices = db.scalars(select(PushDevice).where(PushDevice.user_id == user_id).order_by(PushDevice.id).with_for_update()).all()
        user = db.get(User, user_id)
        seq = db.scalar(select(SyncCounter.seq).where(SyncCounter.id == 1)) or 0
        # 잠금을 푼 화면에서 불렸더라도 잠긴 폴더의 할 일은 잠금 화면에 띄우지 않는다.
        locks.apply_scope(db, user, unlocked=False)
        now = local_now()
        now_ms = now.timestamp() * 1000
        rows = [row for row in reminders(db, user, now, now + AHEAD) if row["at"] > now_ms][:MAX_MESSAGES]
        for device in devices:
            if device.token_version != token_version_of(user.meta):
                db.delete(device)
                continue
            # 이미 시각이 된 것과 다시 보내 보는 것은 보내는 쪽에 맡긴다.
            db.execute(delete(PushMessage).where(
                PushMessage.device_id == device.id, PushMessage.attempts == 0, PushMessage.send_at > now))
            db.add_all(PushMessage(
                device_id=device.id, send_at=datetime.fromtimestamp(row["at"] / 1000, timezone.utc),
                body=web_push.seal(web_push.message(
                    row["label"], _clock(row["time"]), tag=f"{row['at']}:{row['note_id']}:{row['line_index']}", note_id=row["note_id"],
                ), device.p256dh, device.auth),
            ) for row in rows)
            device.planned_at, device.planned_seq = now, seq
        db.commit()


def _clock(time: str) -> str:
    hour, minute = map(int, time.split(":")[:2])
    return f"{'오전' if hour < 12 else '오후'} {hour % 12 or 12}:{minute:02d}"


def _plan_quietly(user_id: uuid.UUID) -> None:
    """알림 때문에 노트 저장이나 화면이 실패하지 않게 한다. 다음 접속 때 다시 정한다."""
    try:
        plan(user_id)
    except Exception:
        log.exception("planning reminders failed")


def plan_if_stale(db: Session, user: User) -> None:
    """요청마다 부른다. 알림을 켠 기기가 없으면 한 번 찾아보고 끝난다."""
    devices, planned_at, planned_seq = db.execute(
        select(func.count(), func.min(PushDevice.planned_at), func.min(PushDevice.planned_seq)).where(PushDevice.user_id == user.id)
    ).one()
    if not devices:
        return
    age = local_now() - planned_at if planned_at else WITHOUT_CHANGE
    if age < AFTER_CHANGE:
        return
    if age >= WITHOUT_CHANGE or planned_seq != db.scalar(select(SyncCounter.seq).where(SyncCounter.id == 1)):
        _plan_quietly(user.id)


def _dated_lines(content: str | None) -> list[str]:
    return [line for line in (content or "").split("\n") if "@" in line]


def _matters(row: object) -> bool:
    """이 변경으로 알림이 달라질 수 있는지. 글을 쓰는 동안 저장할 때마다 다시 정하지 않게 거른다."""
    state = inspect(row)
    if isinstance(row, Folder):  # 잠그거나 옮기거나 지웠다
        return not state.pending and any(state.attrs[name].history.has_changes() for name in ("meta", "parent_id", "deleted_at"))
    if not isinstance(row, Note):
        return False
    note = row
    if state.pending:
        return bool(_dated_lines(note.content))
    if any(state.attrs[name].history.has_changes() for name in ("title", "folder_id", "deleted_at")):
        return "content" not in state.dict or bool(_dated_lines(note.content))
    content = state.attrs.content.history
    return content.has_changes() and (not content.deleted or _dated_lines(content.deleted[0]) != _dated_lines(note.content))


@event.listens_for(Session, "before_flush")
def _see_changes(session: Session, _context, _instances) -> None:
    for row in (*session.new, *session.dirty):
        if _matters(row):
            session.info.setdefault(CHANGED, set()).add(row.user_id)


@event.listens_for(Session, "after_commit")
def _plan_changes(session: Session) -> None:
    for user_id in session.info.pop(CHANGED, ()):
        _plan_quietly(user_id)


@event.listens_for(Session, "after_rollback")
def _forget_changes(session: Session) -> None:
    session.info.pop(CHANGED, None)


# ---------- 보내기 ----------

def send_due(now: datetime | None = None) -> int:
    """시각이 된 것을 보낸다. 보낸 개수를 돌려준다."""
    now = now or datetime.now(timezone.utc)
    with SessionLocal() as db:
        db.execute(delete(PushMessage).where(PushMessage.send_at < now - TOO_LATE))
        due = db.execute(
            select(PushMessage.id, PushMessage.body, PushMessage.attempts, PushDevice.id, PushDevice.endpoint, PushDevice.token_version, User.meta)
            .join(PushDevice, PushDevice.id == PushMessage.device_id).join(User, User.id == PushDevice.user_id)
            .where(PushMessage.send_at <= now).order_by(PushMessage.send_at).limit(100)
        ).all()
        db.commit()
    sent = 0
    for message_id, body, attempts, device_id, endpoint, version, meta in due:
        # 비밀번호를 바꿔 로그아웃된 기기에는 보내지 않는다.
        status = 410 if version != token_version_of(meta) else web_push.send(endpoint, body)
        with SessionLocal() as db:
            if status in (404, 410):
                db.execute(delete(PushDevice).where(PushDevice.id == device_id))
            elif 200 <= status < 300 or 400 <= status < 429 or attempts + 1 >= MAX_ATTEMPTS:
                db.execute(delete(PushMessage).where(PushMessage.id == message_id))
            else:
                row = db.get(PushMessage, message_id)
                if row is not None:
                    row.attempts, row.send_at = attempts + 1, now + timedelta(seconds=30 * 2 ** attempts)
            db.commit()
        if 200 <= status < 300:
            sent += 1
        elif status not in (404, 410):
            log.warning("a reminder was not accepted by the push server (%s)", status)
    return sent


async def watch() -> None:
    """서버가 떠 있는 동안 정해진 간격으로 보낸다."""
    while True:
        try:
            await run_in_threadpool(send_due)
        except SQLAlchemyError as error:
            log.warning("reminders: database unavailable (%s)", type(error).__name__)
        except Exception:
            log.exception("sending reminders failed")
        await asyncio.sleep(settings.push_check_seconds)
