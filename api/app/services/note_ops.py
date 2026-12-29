"""노트를 만들고 고치는 공통 저장 과정.

앱(routers/notes.py)과 AI 입구(services/agent.py)가 같은 함수를 거친다 — 저장 로직은 한 벌이다.
호출하는 쪽이 이름 잠금(lock_note_names)과 커밋을 맡는다.
"""
from __future__ import annotations

import uuid
from datetime import datetime, timezone

from sqlalchemy.orm import Session

from app.models import Note
from app.services.sync import add_tombstone, touch_note
from app.services.versions import maybe_snapshot_before_update


def create_note_record(
    db: Session, user_id: uuid.UUID, *, title: str, content: str, folder_id: uuid.UUID | None,
    note_id: uuid.UUID | None = None,
) -> Note:
    """노트 행을 만들고 동기화 카운터를 올린다. 제목은 이미 정해진 것(중복 검사 끝난 것)을 받는다."""
    note = Note(id=note_id or uuid.uuid4(), user_id=user_id, title=title, content=content, folder_id=folder_id)
    db.add(note)
    db.flush()
    touch_note(db, note)
    return note


def append_text(db: Session, note: Note, text: str) -> str:
    """본문 끝에 글을 덧붙인다. 실제로 들어간 문자열(앞뒤 줄바꿈 포함)을 돌려준다.

    기존 본문은 건드리지 않는다. 버전 번호를 올리므로, 그 사이 이 노트를 고치던 앱은 다음
    저장 때 서버 병합을 거친다 (입력 중이던 내용은 남는다).
    """
    current = note.content or ""
    inserted = text if text.endswith("\n") else text + "\n"
    if current and not current.endswith("\n"):
        inserted = "\n" + inserted
    maybe_snapshot_before_update(db, note, reason="periodic_autosave")
    note.content = current + inserted
    touch_note(db, note, text_changed=True)
    return inserted


def move_to_trash(db: Session, note: Note) -> None:
    note.deleted_at = datetime.now(timezone.utc)
    add_tombstone(db, note)
