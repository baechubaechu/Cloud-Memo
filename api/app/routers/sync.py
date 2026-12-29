"""동기화 폴링.

클라이언트는 몇 초마다 `GET /sync/changes?since=<seq>` 를 부른다. 바뀐 게 없으면
카운터 한 행만 읽고 끝난다.
"""
from __future__ import annotations

from typing import Annotated, List, Optional

from fastapi import APIRouter, Depends, Query
from sqlalchemy import select
from sqlalchemy.orm import Session, defer, selectinload

from app.database import get_db
from app.deps import CurrentUser
from app.models import Note, NoteTombstone, SyncCounter
from app.routers.notes import list_item, note_detail
from app.schemas import NoteDetail, SyncChanges, SyncNotesRequest
from app.services import locks

router = APIRouter(prefix="/sync", tags=["sync"])

Db = Annotated[Session, Depends(get_db)]


@router.get("/changes", response_model=SyncChanges)
def changes(db: Db, me: CurrentUser, since: Optional[int] = Query(default=None, ge=0)):
    counter = db.get(SyncCounter, 1)
    seq = int(counter.seq) if counter else 0
    # since 없음 = 첫 호출. 현재 위치만 알려준다 (목록은 클라이언트가 이미 읽었다).
    if since is None or since == seq:
        return SyncChanges(seq=seq)
    # 서버 카운터가 클라이언트보다 작다 = DB 가 교체됨. 전부 다시 읽게 한다.
    if since > seq:
        return SyncChanges(seq=seq, meta_changed=True)

    notes = (
        db.execute(
            select(Note)
            .options(selectinload(Note.tags), defer(Note.content), defer(Note.overlay_strokes))
            .where(Note.user_id == me.id, Note.change_seq > since, Note.deleted_at.is_(None))
            .order_by(Note.change_seq)
        )
        .unique()
        .scalars()
        .all()
    )
    deleted = (
        db.execute(
            select(NoteTombstone.note_id).where(NoteTombstone.user_id == me.id, NoteTombstone.seq > since)
        )
        .scalars()
        .all()
    )
    # 잠금을 풀지 않은 화면에는 잠긴 노트를 지워진 것으로 알린다. 그래서 다른 기기에서 폴더를 잠그면
    # 이 기기의 목록과 오프라인 사본에서도 빠진다.
    scope = locks.hidden(db)
    if scope is not None:
        deleted = [*deleted, *db.scalars(
            select(Note.id)
            .where(Note.user_id == me.id, Note.change_seq > since, Note.folder_id.in_(scope.folders))
            .execution_options(include_locked=True)
        )]
    return SyncChanges(
        seq=seq,
        meta_changed=bool(counter and counter.meta_seq > since),
        notes=[list_item(n) for n in notes],
        deleted=list(deleted),
    )


@router.post("/notes", response_model=List[NoteDetail])
def notes_by_id(body: SyncNotesRequest, db: Db, me: CurrentUser):
    """기기 사본용으로 여러 노트를 한 번에 준다. 그 사이 지웠거나 잠긴 노트는 빠진다."""
    rows = db.scalars(
        select(Note)
        .options(selectinload(Note.tags), selectinload(Note.attachments))
        .where(Note.user_id == me.id, Note.id.in_(body.ids), Note.deleted_at.is_(None))
    ).unique()
    return [note_detail(n) for n in rows]
