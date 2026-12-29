"""비밀번호로 여는 잠금 폴더 (docs/LOCKED_FOLDERS.md).

폴더의 meta["locked"] 가 표시다. AI 입구(services/agent.py)도 같은 표시를 보고, 앱에서 잠금을 풀었는지와
상관없이 항상 숨긴다.

앱 요청은 CurrentUser(app/deps.py)가 세션에 범위를 적어 두고, 잠금을 풀지 않은 세션의 모든 ORM 조회에서
잠긴 노트와 하위 폴더를 빼낸다. 조회마다 조건을 쓰지 않아도 되므로 새로 만든 API 에서도 새지 않는다.
이름이 겹치는지, 다른 노트의 링크를 고칠지처럼 전체를 봐야 하는 서버 내부 조회만
`.execution_options(include_locked=True)` 를 붙인다. 그 결과를 응답에 실으면 안 된다.
"""
from __future__ import annotations

import uuid
from dataclasses import dataclass

from fastapi import HTTPException
from sqlalchemy import event, or_, select, update
from sqlalchemy.orm import Session, with_loader_criteria

from app.models import LOCKED_FOLDERS_INFO, AgentWrite, Attachment, Folder, Note, User
from app.services.sync import next_seq

FOLDER_LOCK_KEY = "locked"
# 사용자 metadata: {"hash": 잠금 비밀번호 해시, "version": 바꿀 때마다 +1 (그 전에 푼 잠금을 무효로)}
PASSWORD_KEY = "folder_lock"
HIDDEN_INFO = "hidden_folders"
LOCKED_STATUS = 423


@dataclass(frozen=True)
class Hidden:
    # 잠근 폴더와 그 하위 폴더 전부: 이 안의 노트를 숨긴다.
    folders: frozenset[uuid.UUID]
    # 폴더 자체도 숨기는 것. 가장 바깥의 잠근 폴더는 이름이 보여야 열 수 있다.
    inner: frozenset[uuid.UUID]


def _locked_tree(db: Session, user_id: uuid.UUID) -> Hidden:
    rows = db.execute(
        select(Folder.id, Folder.parent_id, Folder.meta)
        .where(Folder.user_id == user_id)
        .execution_options(include_locked=True)
    ).all()
    children: dict[uuid.UUID | None, list[uuid.UUID]] = {}
    for folder_id, parent_id, _ in rows:
        children.setdefault(parent_id, []).append(folder_id)
    marked = [folder_id for folder_id, _, meta in rows if (meta or {}).get(FOLDER_LOCK_KEY)]
    inner: set[uuid.UUID] = set()
    stack = [child for folder_id in marked for child in children.get(folder_id, [])]
    while stack:
        folder_id = stack.pop()
        if folder_id not in inner:
            inner.add(folder_id)
            stack.extend(children.get(folder_id, []))
    return Hidden(folders=frozenset(inner.union(marked)), inner=frozenset(inner))


def locked_folder_ids(db: Session, user_id: uuid.UUID) -> frozenset[uuid.UUID]:
    """잠근 폴더와 그 하위 폴더 전부."""
    return _locked_tree(db, user_id).folders


def apply_scope(db: Session, user: User, *, unlocked: bool) -> None:
    """이 세션에서 잠긴 것을 숨길지 정한다. 폴더의 잠금이나 위치를 바꾼 뒤에도 다시 부른다."""
    tree = _locked_tree(db, user.id)
    db.info[LOCKED_FOLDERS_INFO] = tree.folders
    db.info[HIDDEN_INFO] = tree if tree.folders and not unlocked else None


def hidden(db: Session) -> Hidden | None:
    return db.info.get(HIDDEN_INFO)


def locked_error() -> HTTPException:
    return HTTPException(status_code=LOCKED_STATUS, detail="잠긴 폴더입니다. 비밀번호로 먼저 열어 주세요.")


def require_open(db: Session, folder_id: uuid.UUID | None) -> None:
    """잠금을 풀지 않은 세션이 잠긴 폴더를 건드리려 하면 423."""
    scope = hidden(db)
    if scope is not None and folder_id in scope.folders:
        raise locked_error()


def require_note_open(db: Session, note_id: uuid.UUID, user_id: uuid.UUID) -> None:
    """찾지 못한 노트가 사실은 잠겨 있는 것이면 404 대신 423 — 화면이 지워진 노트로 착각하지 않게."""
    if hidden(db) is None:
        return
    folder_id = db.scalar(
        select(Note.folder_id).where(Note.id == note_id, Note.user_id == user_id).execution_options(include_locked=True)
    )
    require_open(db, folder_id)


def touch_notes_in(db: Session, folder_ids: set[uuid.UUID]) -> None:
    """잠금 상태가 바뀐 노트를 다른 기기에 알린다 (routers/sync.py). 수정 날짜는 그대로 둔다."""
    if folder_ids:
        db.execute(
            update(Note)
            .where(Note.folder_id.in_(folder_ids))
            .values(change_seq=next_seq(db), updated_at=Note.updated_at)
            .execution_options(synchronize_session=False)
        )


@event.listens_for(Session, "do_orm_execute")
def _hide_locked(state) -> None:
    scope = state.session.info.get(HIDDEN_INFO)
    if (
        scope is None
        or not state.is_select
        or state.is_column_load
        or state.is_relationship_load
        or state.execution_options.get("include_locked")
    ):
        return
    # 테이블로 직접 읽는다. Note 로 쓰면 이 안에도 위 조건이 붙어 아무것도 찾지 못한다.
    notes = Note.__table__
    locked_notes = select(notes.c.id).where(notes.c.folder_id.in_(scope.folders))
    state.statement = state.statement.options(
        with_loader_criteria(Note, or_(Note.folder_id.is_(None), Note.folder_id.not_in(scope.folders))),
        with_loader_criteria(Attachment, Attachment.note_id.not_in(locked_notes)),
        with_loader_criteria(Folder, Folder.id.not_in(scope.inner)),
        # AI 가 쓴 기록에는 노트 제목과 글이 들어 있다. 폴더 작업의 기록은 note_id 가 폴더 id 다.
        with_loader_criteria(
            AgentWrite, AgentWrite.note_id.not_in(locked_notes) & AgentWrite.note_id.not_in(scope.inner)
        ),
    )
