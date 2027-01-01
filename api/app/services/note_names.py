"""Folder-scoped note names, serialized across concurrent requests for one user."""
from __future__ import annotations

import uuid

from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import Folder, Note, User
from app.services.locks import require_open

UNTITLED = "무제 노트"


def name_key(title: str) -> str:
    return title.strip().lower()


def lock_note_names(db: Session, user_id: uuid.UUID) -> None:
    # A user row exists even when the target folder has no notes yet.
    db.execute(select(User.id).where(User.id == user_id).with_for_update()).scalar_one()


def require_folder(db: Session, user_id: uuid.UUID, folder_id: uuid.UUID | None) -> None:
    """노트를 둘 수 있는 폴더인지 (None 은 루트)."""
    require_open(db, folder_id)
    if folder_id is not None:
        folder = db.get(Folder, folder_id)
        if not folder or folder.user_id != user_id or folder.deleted_at is not None:
            raise HTTPException(status_code=404, detail="대상 폴더를 찾을 수 없습니다.")


def names_in_folder(
    db: Session, user_id: uuid.UUID, folder_id: uuid.UUID | None, *, exclude_id: uuid.UUID | None = None
) -> list[str]:
    query = select(Note.title).where(Note.user_id == user_id, Note.folder_id == folder_id, Note.deleted_at.is_(None))
    if exclude_id is not None:
        query = query.where(Note.id != exclude_id)
    return list(db.scalars(query))


def free_name(wanted: str, occupied: set[str]) -> str:
    """occupied(name_key 들)에 없는 이름. 이미 있으면 `이름 2`, `이름 3` …"""
    candidate = wanted
    number = 2
    while name_key(candidate) in occupied:
        candidate = f"{wanted} {number}"
        number += 1
    return candidate


def free_title(db: Session, user_id: uuid.UUID, folder_id: uuid.UUID | None, wanted: str) -> str:
    """그 폴더에서 비어 있는 이름. 이미 있으면 `이름 2`, `이름 3` … (lock_note_names 아래에서 부른다)."""
    return free_name(wanted, {name_key(t) for t in names_in_folder(db, user_id, folder_id)})


def choose_note_title(
    db: Session,
    user_id: uuid.UUID,
    folder_id: uuid.UUID | None,
    title: str,
    *,
    exclude_id: uuid.UUID | None = None,
    fallback_on_conflict: bool = False,
) -> str:
    """Call under lock_note_names, before mutating a note's title or folder."""
    require_folder(db, user_id, folder_id)
    occupied = {name_key(value) for value in names_in_folder(db, user_id, folder_id, exclude_id=exclude_id)}
    requested = title.strip()
    if requested:
        if name_key(requested) not in occupied:
            return requested
        if not fallback_on_conflict:
            raise HTTPException(
                status_code=409,
                detail=f"같은 폴더에 '{requested}' 이름의 노트가 이미 있습니다. 다른 이름을 입력해 주세요.",
            )
    return free_name(UNTITLED, occupied)
