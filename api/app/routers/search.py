"""Top-level search router.

ILIKE-based across:
- note title
- note body
- tag names
- attachment file names

Results: the /notes list shape plus the body lines that matched (SearchHit). Trash and archive
are excluded by default — pass `trash=true` or `archived=true` to include.
"""
from __future__ import annotations

from typing import Annotated, Optional

from fastapi import APIRouter, Depends, Query
from sqlalchemy import or_, select
from sqlalchemy.orm import Session, defer, selectinload

from app.database import get_db
from app.deps import CurrentUser
from app.models import Attachment, Note, Tag
from app.routers.notes import list_item
from app.schemas import SearchHit, SearchMatch
from app.services.search_query import find_matches, like_pattern, split_query

router = APIRouter(tags=["search"])

Db = Annotated[Session, Depends(get_db)]


@router.get("/search", response_model=list[SearchHit])
def search(
    db: Db,
    me: CurrentUser,
    q: str = Query(min_length=1, max_length=200),
    trash: bool = False,
    archived: Optional[bool] = False,
    limit: int = Query(default=100, ge=1, le=500),
):
    tag_tokens, text_q = split_query(q.strip())
    stmt = (
        select(Note)
        .options(selectinload(Note.tags), defer(Note.overlay_strokes), *([] if text_q else [defer(Note.content)]))
        .where(Note.user_id == me.id)
    )
    stmt = stmt.where(Note.deleted_at.isnot(None) if trash else Note.deleted_at.is_(None))
    if not trash:
        if archived is True:
            stmt = stmt.where(Note.is_archived.is_(True))
        elif archived is False:
            stmt = stmt.where(Note.is_archived.is_(False))

    if text_q:
        like = like_pattern(text_q)
        attachment_match = (
            select(Attachment.note_id)
            .where(Attachment.deleted_at.is_(None))
            .where(Attachment.original_filename.ilike(like, escape="\\"))
        )
        text_tag_match = (
            select(Note.id).join(Note.tags).where(Tag.deleted_at.is_(None)).where(Tag.name.ilike(like, escape="\\"))
        )
        stmt = stmt.where(
            or_(
                Note.title.ilike(like, escape="\\"),
                Note.content.ilike(like, escape="\\"),
                Note.id.in_(attachment_match),
                Note.id.in_(text_tag_match),
            )
        )

    for tok in tag_tokens:
        tag_like = like_pattern(tok)
        one_tag_match = (
            select(Note.id)
            .join(Note.tags)
            .where(Tag.deleted_at.is_(None))
            .where(Tag.name.ilike(tag_like, escape="\\"))
        )
        stmt = stmt.where(Note.id.in_(one_tag_match))

    stmt = stmt.order_by(Note.updated_at.desc()).limit(limit)

    rows = list(db.execute(stmt).unique().scalars().all())
    hits = []
    for note in rows:
        found, count = find_matches(note.content, text_q) if text_q else ([], 0)
        matches = [SearchMatch(line_index=index, text=text) for index, text in found]
        hits.append(SearchHit(**list_item(note).model_dump(), matches=matches, match_count=count))
    return hits
