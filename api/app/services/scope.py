"""한 사람의 요청이 다른 사람의 것에 닿지 못하게 하는 두 번째 벽 (docs/ACCOUNTS.md).

API 는 저마다 `user_id == me.id` 를 확인한다. 하나라도 빠뜨리면 다른 사람의 노트가 보이므로, 누구의
요청인지 정해지는 순간(app/deps.py, routers/agent.py) 세션에 적어 두고, 그 세션의 모든 ORM 조회·수정·삭제에
조건을 덧붙인다. 새로 만든 API 에서 확인을 잊어도 다른 사람의 것은 "없는 것" 이 된다.

id 가 이미 쓰이고 있는지처럼 전체를 봐야 하는 조회만 `.execution_options(any_user=True)` 를 붙인다. 행 전체를
읽지 않고 세거나 id 만 본다. 다른 사람의 글은 열쇠가 달라 읽는 순간 오류가 난다.
"""
from __future__ import annotations

import uuid

from typing import Optional

from sqlalchemy import event, select
from sqlalchemy.orm import Session, with_loader_criteria

from app.models import AgentToken, AgentWrite, Attachment, Folder, Note, NoteTombstone, NoteVersion, PushDevice, Tag

USER_INFO = "scope_user_id"
OWNED = (Note, Folder, Tag, Attachment, AgentToken, AgentWrite, NoteTombstone, PushDevice)


def limit_to_user(db: Session, user_id: uuid.UUID) -> None:
    db.info[USER_INFO] = user_id


@event.listens_for(Session, "do_orm_execute")
def _only_own(state) -> None:
    user_id = state.session.info.get(USER_INFO)
    if (
        user_id is None
        or not (state.is_select or state.is_update or state.is_delete)
        or state.is_column_load
        or state.is_relationship_load
        or state.execution_options.get("any_user")
    ):
        return
    notes = Note.__table__
    own_notes = select(notes.c.id).where(notes.c.user_id == user_id)
    state.statement = state.statement.options(
        *(with_loader_criteria(model, model.user_id == user_id) for model in OWNED),
        with_loader_criteria(NoteVersion, NoteVersion.note_id.in_(own_notes)),
    )


def user_of(db: Session, model, row_id: uuid.UUID) -> Optional[uuid.UUID]:
    """기기가 정해 보낸 id 가 이미 쓰이고 있으면 그 행의 주인. 잠긴 폴더에 있어도 본다."""
    return db.scalar(select(model.user_id).where(model.id == row_id).execution_options(any_user=True, include_locked=True))
