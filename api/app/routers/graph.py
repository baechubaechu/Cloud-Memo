"""그래프 보기: 모든 노트 사이의 `[[링크]]` 를 한 번에 준다.

노트의 제목과 폴더는 화면이 이미 가진 목록을 쓰므로 여기서는 id 쌍만 준다. 잠긴 폴더의 노트는
services/locks.py 가 조회에서 빼므로, 그 노트가 낀 링크도 나오지 않는다.
"""
from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.database import get_db
from app.deps import CurrentUser
from app.models import Folder, Note
from app.schemas import GraphOut
from app.services.wikilinks import WIKILINK_RE, FolderRef, LinkIndex, NoteRef

router = APIRouter(tags=["graph"])

Db = Annotated[Session, Depends(get_db)]


@router.get("/graph", response_model=GraphOut)
def note_graph(db: Db, me: CurrentUser):
    """어느 노트인지 하나로 정해지는 링크만. 자기 자신으로 가는 링크와 겹치는 링크는 뺀다."""
    live = (Note.user_id == me.id, Note.deleted_at.is_(None))
    notes = db.execute(select(Note.id, Note.title, Note.folder_id).where(*live)).all()
    folders = db.execute(
        select(Folder.id, Folder.name, Folder.parent_id).where(Folder.user_id == me.id, Folder.deleted_at.is_(None))
    ).all()
    index = LinkIndex([NoteRef(*row) for row in notes], [FolderRef(*row) for row in folders])
    sources = db.execute(
        select(Note.id, Note.folder_id, Note.content).where(*live, Note.content.contains("[[", autoescape=True))
    ).all()
    links = {
        (source_id, found[0].id)
        for source_id, folder_id, content in sources
        for target in set(WIKILINK_RE.findall(content or ""))
        if len(found := index.resolve(target, folder_id)) == 1 and found[0].id != source_id
    }
    return GraphOut(links=sorted(links))
