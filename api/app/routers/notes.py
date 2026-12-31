"""Notes router.

Path scheme:
    GET    /notes                                -- list (filters: folder_id, tag_id, favorite, archived, trash)
    POST   /notes                                -- create
    POST   /notes/daily                          -- create the note of a day, at most one per day
    GET    /notes/{id}                           -- detail
    PATCH  /notes/{id}                           -- update (autosave + favorite + archive)
    DELETE /notes/{id}                           -- move to trash (?permanent=true: delete for good)
    POST   /notes/{id}/restore                   -- bring back from trash
    DELETE /notes/trash                          -- empty the trash
    GET    /notes/{id}/versions                  -- list snapshots
    POST   /notes/{id}/restore-version/{vid}     -- replace body with version (creates `restore` snapshot first)
    POST   /notes/{id}/tags                      -- bulk-set tag list
"""
from __future__ import annotations

import re
import uuid as uuid_pkg
from datetime import datetime, timedelta, timezone
from typing import Annotated, Optional

from fastapi import APIRouter, Depends, HTTPException, Path, Query
from sqlalchemy import delete, or_, select
from sqlalchemy.orm import Session, defer, selectinload

from app.database import get_db
from app.deps import CurrentUser
from app.models import ARCHIVED_AT_KEY, Attachment, Folder, Note, NoteVersion, Tag
from app.schemas import (
    AttachmentOut,
    BacklinkOut,
    DailyCarryRequest,
    DailyCarryResult,
    DailyNoteCreate,
    DailyNoteResult,
    NoteCreate,
    NoteDetail,
    NoteListItem,
    NoteTagsBody,
    NoteUpdate,
    NoteVersionOut,
    TagOut,
)
from app.services.locks import require_note_open
from app.services.search_query import split_query as _split_query
from app.services.storage import resolve_storage_path
from app.services.note_ops import create_note_record
from app.services.note_names import UNTITLED, choose_note_title, free_title, lock_note_names, name_key
from app.services.sync import add_tombstone, merge_text_checked, remove_tombstone, touch_note
from app.services.versions import maybe_snapshot_before_update
from app.services.daily_notes import finish_carried
from app.services.daily_auto import fill_todos, local_now, make_daily_note
from app.services.templates import load_settings
from app.services.template_variables import render_template
from app.services.wikilinks import WIKILINK_RE, FolderRef, LinkIndex, NoteRef, encode_part, folder_path, rewrite_links

router = APIRouter(prefix="/notes", tags=["notes"])

# Note.meta 안에 "아직 링크에 반영하지 않은 이름 변경" 의 원래 이름·위치를 둔다.
PENDING_LINK_KEY = "pending_link_rename"

# 휴지통에 둔 노트는 이 기간이 지나면 완전히 지운다 (휴지통을 열거나 무언가를 지울 때 정리).
TRASH_RETENTION = timedelta(days=30)

Db = Annotated[Session, Depends(get_db)]


def _uid(raw: str) -> uuid_pkg.UUID:
    try:
        return uuid_pkg.UUID(raw)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail="Invalid UUID") from exc


def _attachment_out(a: Attachment) -> AttachmentOut:
    return AttachmentOut(
        id=a.id,
        original_filename=a.original_filename,
        mime_type=a.mime_type,
        size_bytes=a.size_bytes,
        kind=a.kind,
        has_thumbnail=bool(a.thumbnail_path),
        created_at=a.created_at,
        deleted_at=a.deleted_at,
    )


def note_detail(n: Note) -> NoteDetail:
    live_attachments = sorted(
        [a for a in n.attachments if a.deleted_at is None],
        key=lambda a: a.created_at,
        reverse=True,
    )
    return NoteDetail(
        id=n.id,
        title=n.title,
        content=n.content,
        folder_id=n.folder_id,
        note_type=n.note_type,
        is_favorite=n.is_favorite,
        is_archived=n.is_archived,
        archived_at=n.archived_at,
        created_at=n.created_at,
        updated_at=n.updated_at,
        deleted_at=n.deleted_at,
        tags=[TagOut.model_validate(t) for t in n.tags if t.deleted_at is None],
        attachments=[_attachment_out(a) for a in live_attachments],
        overlay_strokes=list(n.overlay_strokes or []),
        revision=n.revision,
        change_seq=n.change_seq,
        in_locked=n.in_locked,
    )


def list_item(n: Note) -> NoteListItem:
    return NoteListItem(
        id=n.id,
        title=n.title,
        folder_id=n.folder_id,
        is_favorite=n.is_favorite,
        is_archived=n.is_archived,
        created_at=n.created_at,
        updated_at=n.updated_at,
        deleted_at=n.deleted_at,
        tags=[TagOut.model_validate(t) for t in n.tags if t.deleted_at is None],
        revision=n.revision,
        change_seq=n.change_seq,
        in_locked=n.in_locked,
    )


def _load_with_relations(
    db: Session, note_id: uuid_pkg.UUID, user_id: uuid_pkg.UUID, *, include_trashed: bool = False
) -> Optional[Note]:
    """휴지통에 있는 노트는 없는 것으로 본다 (되살리기·완전 삭제만 include_trashed 로 읽는다)."""
    stmt = (
        select(Note)
        .options(selectinload(Note.tags), selectinload(Note.attachments))
        .where(Note.id == note_id, Note.user_id == user_id)
    )
    if not include_trashed:
        stmt = stmt.where(Note.deleted_at.is_(None))
    found = db.execute(stmt).unique().scalar_one_or_none()
    if found is None:
        require_note_open(db, note_id, user_id)
    return found


def _hard_delete(db: Session, n: Note) -> None:
    """노트를 첨부 파일·버전과 함께 완전히 지운다. n.tags / n.attachments 가 로드돼 있어야 한다."""
    for a in n.attachments:
        for key in (a.storage_path, a.thumbnail_path):
            if not key:
                continue
            try:
                resolve_storage_path(key).unlink(missing_ok=True)
            except (OSError, ValueError):
                pass
    # SQLAlchemy가 FK를 NULL로 만들려고 하며 제약조건을 깨뜨리지 않도록
    # 하위 레코드(버전/첨부)를 먼저 명시적으로 지운다. 태그 연결(note_tags)은
    # db.delete(n) 이 로드된 n.tags 를 보고 직접 지운다 — 여기서 먼저 지우면
    # "1행 삭제 예상, 0행" StaleDataError 로 태그 달린 노트 삭제가 500 이 된다.
    db.execute(delete(NoteVersion).where(NoteVersion.note_id == n.id))
    db.execute(delete(Attachment).where(Attachment.note_id == n.id))
    add_tombstone(db, n)
    db.delete(n)


def _purge_expired_trash(db: Session, user_id: uuid_pkg.UUID) -> None:
    cutoff = datetime.now(timezone.utc) - TRASH_RETENTION
    expired = (
        db.execute(
            select(Note)
            .options(selectinload(Note.tags), selectinload(Note.attachments))
            .where(Note.user_id == user_id, Note.deleted_at.isnot(None), Note.deleted_at < cutoff)
            .execution_options(include_locked=True)
        )
        .unique()
        .scalars()
        .all()
    )
    for n in expired:
        _hard_delete(db, n)
    if expired:
        db.commit()


def _sync_tags(note: Note, tag_ids: list[uuid_pkg.UUID], db: Session):
    resolved: list[Tag] = []
    for tid in tag_ids:
        t = db.get(Tag, tid)
        if t and t.user_id == note.user_id and t.deleted_at is None:
            resolved.append(t)
    note.tags = resolved


# ---------------- listing ----------------


def _base_list_stmt(user_id: uuid_pkg.UUID, *, trash: bool, archived: Optional[bool]):
    # 목록 응답은 제목·메타·태그만 쓴다. 본문과 그림 stroke 는 읽지 않는다.
    stmt = (
        select(Note)
        .options(selectinload(Note.tags), defer(Note.content), defer(Note.overlay_strokes))
        .where(Note.user_id == user_id)
    )
    stmt = stmt.where(Note.deleted_at.isnot(None) if trash else Note.deleted_at.is_(None))
    if not trash:
        if archived is True:
            stmt = stmt.where(Note.is_archived.is_(True))
        elif archived is False:
            stmt = stmt.where(Note.is_archived.is_(False))
    return stmt


@router.get("", response_model=list[NoteListItem])
def list_notes(
    db: Db,
    me: CurrentUser,
    folder_id: Optional[str] = None,
    tag_id: Optional[str] = None,
    favorite: bool = False,
    archived: Optional[bool] = Query(default=False),
    trash: bool = False,
    q: Optional[str] = None,
):
    if trash:
        _purge_expired_trash(db, me.id)
    stmt = _base_list_stmt(me.id, trash=trash, archived=archived)
    if folder_id:
        stmt = stmt.where(Note.folder_id == _uid(folder_id))
    if tag_id:
        stmt = stmt.join(Note.tags).where(Tag.id == _uid(tag_id))
    if favorite:
        stmt = stmt.where(Note.is_favorite.is_(True))
    if q and len(q.strip()) >= 1:
        tag_tokens, text_q = _split_query(q.strip())
        if text_q:
            like = f"%{text_q}%"
            attachment_match = (
                select(Attachment.note_id)
                .where(Attachment.deleted_at.is_(None))
                .where(Attachment.original_filename.ilike(like))
            )
            text_tag_match = (
                select(Note.id).join(Note.tags).where(Tag.deleted_at.is_(None)).where(Tag.name.ilike(like))
            )
            stmt = stmt.where(
                or_(
                    Note.title.ilike(like),
                    Note.content.ilike(like),
                    Note.id.in_(attachment_match),
                    Note.id.in_(text_tag_match),
                )
            )
        for tok in tag_tokens:
            tag_like = f"%{tok}%"
            one_tag_match = (
                select(Note.id)
                .join(Note.tags)
                .where(Tag.deleted_at.is_(None))
                .where(Tag.name.ilike(tag_like))
            )
            stmt = stmt.where(Note.id.in_(one_tag_match))

    if trash:
        stmt = stmt.order_by(Note.deleted_at.desc())
    else:
        stmt = stmt.order_by(Note.is_favorite.desc(), Note.updated_at.desc())
    rows = list(db.execute(stmt).unique().scalars().all())
    return [list_item(n) for n in rows]


@router.post("", response_model=NoteDetail)
def create_note(body: NoteCreate, db: Db, me: CurrentUser):
    lock_note_names(db, me.id)
    if body.id is not None and db.get(Note, body.id, execution_options={"include_locked": True, "any_user": True}) is not None:
        require_note_open(db, body.id, me.id)
        # 같은 요청이 다시 왔다 (첫 응답을 기기가 받지 못함). 그 사이 고쳤거나 지웠어도 그대로 둔다.
        sent_before = _load_with_relations(db, body.id, me.id, include_trashed=True)
        if sent_before is None:
            raise HTTPException(status_code=409, detail="이미 쓰고 있는 id 입니다.")
        return note_detail(sent_before)
    template = None
    if body.template_id:
        settings = load_settings(db, me)
        template = next((t for t in settings.templates if t.id == body.template_id), None)
        if template is None:
            raise HTTPException(status_code=404, detail="템플릿을 찾을 수 없습니다.")
    now = datetime.now(timezone(timedelta(minutes=-body.template_timezone_offset)))
    requested_title = body.title
    if template and not requested_title.strip() and template.title:
        existing = {t.strip().lower() for t in db.scalars(select(Note.title).where(
            Note.user_id == me.id, Note.folder_id == body.folder_id, Note.deleted_at.is_(None)
        ))}
        template_title = render_template(template.title, "무제 노트", now).strip()
        requested_title = template_title
        number = 2
        while requested_title.lower() in existing:
            requested_title = f"{template_title} {number}"
            number += 1
    title = choose_note_title(db, me.id, body.folder_id, requested_title)
    content = render_template(template.content, title, now) if template and "content" not in body.model_fields_set else body.content
    n = create_note_record(db, me.id, title=title, content=content, folder_id=body.folder_id, note_id=body.id)
    _sync_tags(n, body.tag_ids, db)
    db.commit()
    n = _load_with_relations(db, n.id, me.id)
    assert n is not None
    return note_detail(n)


@router.post("/daily", response_model=DailyNoteResult)
def create_daily_note(body: DailyNoteCreate, db: Db, me: CurrentUser):
    """그날의 노트를 하나만 만든다. 여러 기기가 동시에 불러도 잠금 아래에서 확인하므로 두 개가 되지 않는다."""
    lock_note_names(db, me.id)
    settings = load_settings(db, me)
    template = next((t for t in settings.templates if t.id == body.template_id and t.daily), None)
    if template is None:
        raise HTTPException(status_code=409, detail="오늘 노트 템플릿이 그 사이 바뀌었습니다. 다시 시도해 주세요.")
    # 기기 시간대에 따라 서버의 날짜와 하루까지 다를 수 있다.
    is_today = abs((body.date - datetime.now(timezone.utc).date()).days) <= 1
    if body.auto and not is_today:
        raise HTTPException(status_code=400, detail="자동으로는 오늘 노트만 만들 수 있습니다.")
    return make_daily_note(
        db, me, settings, template, day=body.date, title=body.title, content=body.content, folder_id=body.folder_id,
        carried=body.carried, auto=body.auto, is_today=is_today,
    )


@router.post("/daily/carry", response_model=DailyCarryResult)
def carry_daily_todos(body: DailyCarryRequest, db: Db, me: CurrentUser):
    """지난 데일리 노트의 못 끝낸 할 일과 그날 돌아온 반복을 더한 본문. 아무것도 저장하지 않는다."""
    content, carried = fill_todos(db, me, body.date, body.content, carry=body.carry, today=local_now().date())
    return DailyCarryResult(content=content, carried=carried)


@router.get("/{note_id}", response_model=NoteDetail)
def get_note(note_id: Annotated[str, Path()], db: Db, me: CurrentUser):
    n = _load_with_relations(db, _uid(note_id), me.id)
    if not n:
        raise HTTPException(status_code=404, detail="Not found")
    return note_detail(n)


@router.patch("/{note_id}", response_model=NoteDetail)
def update_note(body: NoteUpdate, note_id: Annotated[str, Path()], db: Db, me: CurrentUser):
    lock_note_names(db, me.id)
    n = _load_with_relations(db, _uid(note_id), me.id)
    if not n:
        raise HTTPException(status_code=404, detail="Not found")
    # exclude_unset=True 로 "필드 미지정"과 "명시적 null" 을 구분한다.
    # 예) {"folder_id": null} 은 루트로 이동하라는 뜻이지 무시 대상이 아님.
    data = body.model_dump(exclude_unset=True)

    # 다른 기기가 그 사이 저장했으면(클라이언트가 본 revision 이 낡음) 덮어쓰지 않고
    # 병합한다. 본문은 3-way 병합, 제목은 이 클라이언트가 실제로 바꿨을 때만 반영.
    stale = body.base_revision is not None and body.base_revision != n.revision
    merged = False
    # 병합에 들어가지 못한 내 변경이 있으면 내 본문 전체를 이 제목의 노트로 따로 남긴다.
    conflict_copy: Optional[Note] = None
    if stale:
        if data.get("content") is not None and body.base_content is not None:
            mine = data["content"]
            new_content, all_applied = merge_text_checked(body.base_content, n.content, mine)
            merged = new_content != mine
            data["content"] = new_content
            if not all_applied:
                conflict_copy = Note(
                    user_id=me.id,
                    folder_id=n.folder_id,
                    title=free_title(db, me.id, n.folder_id, f"{n.title.strip() or UNTITLED} (충돌 사본)"),
                    content=mine,
                )
                db.add(conflict_copy)
                db.flush()
                touch_note(db, conflict_copy)
        if data.get("title") is not None and body.base_title is not None and data["title"] == body.base_title:
            data["title"] = n.title

    next_folder = data.get("folder_id", n.folder_id)
    next_title = data.get("title") if data.get("title") is not None else n.title
    if next_title != n.title or next_folder != n.folder_id:
        data["title"] = choose_note_title(
            db, me.id, next_folder, next_title, exclude_id=n.id,
            fallback_on_conflict=body.resolve_title_conflict and next_folder == n.folder_id,
        )

    title_changed = "title" in data and data["title"] is not None and data["title"] != n.title
    path_changed = title_changed or next_folder != n.folder_id

    # 다른 노트의 링크는 "확정된" 이름 변경에만 고친다. 제목을 타이핑하는 동안의 자동
    # 저장(update_links=false)은 이름만 바꾸고 바뀌기 전 이름·위치를 기억해 둔다. 다음
    # 확정 요청(update_links=true, 기본값)이 오면 그 이름에서 최종 이름으로 한 번만 고친다.
    pending = (n.meta or {}).get(PENDING_LINK_KEY)
    if path_changed and not body.update_links and pending is None:
        pending = {"title": n.title, "folder_id": str(n.folder_id) if n.folder_id else None}
        n.meta = {**(n.meta or {}), PENDING_LINK_KEY: pending}
    if pending is not None:
        link_from_title = pending["title"]
        link_from_folder = uuid_pkg.UUID(pending["folder_id"]) if pending.get("folder_id") else None
    else:
        link_from_title = n.title
        link_from_folder = n.folder_id

    link_sources = []
    link_folders = []
    old_link_index = None
    if body.update_links and (path_changed or pending is not None):
        if pending is not None:
            n.meta = {k: v for k, v in (n.meta or {}).items() if k != PENDING_LINK_KEY}
        link_folders = [FolderRef(f.id, f.name, f.parent_id) for f in db.scalars(
            select(Folder).where(Folder.user_id == me.id, Folder.deleted_at.is_(None))
            .execution_options(include_locked=True)
        )]
        # 잠긴 폴더의 노트에 있는 링크도 함께 고쳐야 나중에 열었을 때 끊어져 있지 않다.
        # 링크 해석에는 모든 노트의 제목·위치가 필요하지만(같은 제목이 여럿이면 고치지
        # 않는다), 본문은 링크가 있는 노트만 읽는다.
        refs = db.execute(
            select(Note.id, Note.title, Note.folder_id).where(Note.user_id == me.id, Note.deleted_at.is_(None))
            .execution_options(include_locked=True)
        ).all()
        old_link_index = LinkIndex(
            [
                NoteRef(note_id, link_from_title, link_from_folder) if note_id == n.id
                else NoteRef(note_id, note_title, note_folder)
                for note_id, note_title, note_folder in refs
            ],
            link_folders,
        )
        link_sources = list(db.scalars(
            select(Note).where(
                Note.user_id == me.id,
                Note.deleted_at.is_(None),
                Note.content.contains("[[", autoescape=True),
            )
            .execution_options(include_locked=True)
        ))
    content_changed = "content" in data and data["content"] is not None and data["content"] != n.content
    if merged and content_changed:
        # 병합 결과가 이상할 때 되돌릴 수 있게 병합 직전 상태를 반드시 남긴다.
        maybe_snapshot_before_update(db, n, force=True, reason="before_merge")
    elif title_changed or content_changed:
        # 한 시간에 한 번만 실제로 남는다 (services/versions.py).
        maybe_snapshot_before_update(db, n, reason="periodic_autosave")

    if "title" in data and data["title"] is not None:
        n.title = data["title"]
    if "content" in data and data["content"] is not None:
        n.content = data["content"]
    if "folder_id" in data:
        n.folder_id = data["folder_id"]
    if "is_favorite" in data and data["is_favorite"] is not None:
        n.is_favorite = bool(data["is_favorite"])
    if "is_archived" in data and data["is_archived"] is not None:
        if data["is_archived"] and not n.is_archived:
            n.meta = {**(n.meta or {}), ARCHIVED_AT_KEY: datetime.now(timezone.utc).isoformat()}
        n.is_archived = bool(data["is_archived"])
    if "tag_ids" in data and data["tag_ids"] is not None:
        _sync_tags(n, data["tag_ids"], db)
    if "overlay_strokes" in data and data["overlay_strokes"] is not None:
        # 그림 레이어는 본문과 별개의 흐름이라 스냅샷을 만들지 않는다. 너무 큰
        # payload 가 들어오는 사고를 막기 위해 매우 큰 배열은 거절한다(상한
        # 50_000 stroke). 일반 사용 케이스(노트당 보통 수백~수천 stroke)는
        # 한참 여유 있는 값.
        new_strokes = data["overlay_strokes"]
        if not isinstance(new_strokes, list):
            raise HTTPException(status_code=400, detail="overlay_strokes must be a list")
        if len(new_strokes) > 50_000:
            raise HTTPException(status_code=413, detail="too many strokes")
        n.overlay_strokes = new_strokes

    updated_link_note_count = None
    # 확정 전에 원래 이름·위치로 되돌아왔으면 고칠 것이 없다 (링크 형식도 그대로 둔다).
    if old_link_index is not None and (n.title, n.folder_id) != (link_from_title, link_from_folder):
        parent = folder_path(n.folder_id, link_folders)
        if parent is not None:
            updated_link_note_count = 0
            new_path = f"{parent}/{encode_part(n.title)}"
            for source in link_sources:
                rewritten = rewrite_links(source.content, link_from_folder if source.id == n.id else source.folder_id,
                                          old_link_index, n.id, new_path)
                if rewritten == source.content:
                    continue
                if source.id != n.id:
                    maybe_snapshot_before_update(db, source, force=True, reason="before_link_update")
                source.content = rewritten
                updated_link_note_count += 1
                if source.id == n.id:
                    content_changed = True
                else:
                    touch_note(db, source, text_changed=True)

    touch_note(db, n, text_changed=title_changed or content_changed)
    if content_changed:
        finish_carried(db, me, n)
    db.commit()
    n2 = _load_with_relations(db, n.id, me.id)
    assert n2 is not None
    result = note_detail(n2)
    result.updated_link_note_count = updated_link_note_count
    result.conflict_copy_title = conflict_copy.title if conflict_copy is not None else None
    return result


@router.delete("/trash", response_model=dict)
def empty_trash(db: Db, me: CurrentUser):
    """휴지통을 비운다 — 안에 있던 노트를 첨부·버전과 함께 완전히 지운다."""
    rows = (
        db.execute(
            select(Note)
            .options(selectinload(Note.tags), selectinload(Note.attachments))
            .where(Note.user_id == me.id, Note.deleted_at.isnot(None))
        )
        .unique()
        .scalars()
        .all()
    )
    for n in rows:
        _hard_delete(db, n)
    db.commit()
    return {"deleted": len(rows)}


@router.delete("/{note_id}", response_model=NoteDetail)
def delete_note(note_id: Annotated[str, Path()], db: Db, me: CurrentUser, permanent: bool = False):
    """노트를 휴지통으로 옮긴다 (30일 뒤 자동으로 완전히 지워진다).

    `permanent=true` 면 바로 완전히 지운다. 휴지통에 있는 노트는 permanent 로만 지울 수 있다.
    """
    _purge_expired_trash(db, me.id)
    n = _load_with_relations(db, _uid(note_id), me.id, include_trashed=True)
    if not n or (n.deleted_at is not None and not permanent):
        raise HTTPException(status_code=404, detail="Not found")
    # 응답 스냅샷은 먼저 만든다.
    out = note_detail(n)
    if permanent:
        _hard_delete(db, n)
    else:
        n.deleted_at = datetime.now(timezone.utc)
        # 미뤄 둔 링크 갱신은 버린다 — 휴지통에 있는 동안 다른 노트의 링크는 고치지 않는다.
        n.meta = {k: v for k, v in (n.meta or {}).items() if k != PENDING_LINK_KEY}
        add_tombstone(db, n)
        out.deleted_at = n.deleted_at
    db.commit()
    return out


@router.post("/{note_id}/restore", response_model=NoteDetail)
def restore_note(note_id: Annotated[str, Path()], db: Db, me: CurrentUser):
    """휴지통의 노트를 원래 폴더로 되살린다. 그 사이 같은 이름이 생겼으면 `(복원)` 을 붙인다."""
    lock_note_names(db, me.id)
    n = _load_with_relations(db, _uid(note_id), me.id, include_trashed=True)
    if not n or n.deleted_at is None:
        raise HTTPException(status_code=404, detail="Not found")
    wanted = n.title.strip() or UNTITLED
    occupied = {
        name_key(t)
        for t in db.scalars(
            select(Note.title).where(Note.user_id == me.id, Note.folder_id == n.folder_id, Note.deleted_at.is_(None))
        )
    }
    title = wanted if name_key(wanted) not in occupied else free_title(db, me.id, n.folder_id, f"{wanted} (복원)")
    title_changed = title != n.title
    n.title = title
    n.deleted_at = None
    remove_tombstone(db, n)
    touch_note(db, n, text_changed=title_changed)
    db.commit()
    n2 = _load_with_relations(db, n.id, me.id)
    assert n2 is not None
    return note_detail(n2)


# ---------------- backlinks ----------------

@router.get("/{note_id}/backlinks", response_model=list[BacklinkOut])
def list_backlinks(note_id: Annotated[str, Path()], db: Db, me: CurrentUser):
    """이 노트를 `[[제목]]` 으로 참조하는 다른 노트의 줄들 (제목은 대소문자 무시).

    기기에 사본을 두지 않는 클라이언트용. 사본이 있는 클라이언트는 직접 계산한다.
    """
    n = _load_with_relations(db, _uid(note_id), me.id)
    if not n:
        raise HTTPException(status_code=404, detail="Not found")
    note_rows = db.execute(
        select(Note.id, Note.title, Note.folder_id).where(Note.user_id == me.id, Note.deleted_at.is_(None))
    ).all()
    folder_rows = db.execute(
        select(Folder.id, Folder.name, Folder.parent_id).where(Folder.user_id == me.id, Folder.deleted_at.is_(None))
    ).all()
    link_index = LinkIndex([NoteRef(*row) for row in note_rows], [FolderRef(*row) for row in folder_rows])
    rows = db.execute(
        select(Note.id, Note.title, Note.content, Note.folder_id)
        .where(
            Note.user_id == me.id,
            Note.deleted_at.is_(None),
            Note.id != n.id,
            Note.content.contains("[[", autoescape=True),
        )
        .order_by(Note.title)
    ).all()
    out: list[BacklinkOut] = []
    for other_id, other_title, content, source_folder in rows:
        for index, line in enumerate((content or "").split("\n")):
            if any(
                len(matches := link_index.resolve(target, source_folder)) == 1 and matches[0].id == n.id
                for target in WIKILINK_RE.findall(line)
            ):
                out.append(
                    BacklinkOut(
                        note_id=other_id,
                        note_title=other_title or "무제 노트",
                        line_index=index,
                        text=line.strip(),
                    )
                )
    return out


# ---------------- versions ----------------


@router.get("/{note_id}/versions", response_model=list[NoteVersionOut])
def list_versions(note_id: Annotated[str, Path()], db: Db, me: CurrentUser):
    n = _load_with_relations(db, _uid(note_id), me.id)
    if not n:
        raise HTTPException(status_code=404, detail="Not found")
    rows = (
        db.execute(
            select(NoteVersion).where(NoteVersion.note_id == n.id).order_by(NoteVersion.version_index.desc())
        )
        .scalars()
        .all()
    )
    return [NoteVersionOut.model_validate(r) for r in rows]


@router.post("/{note_id}/restore-version/{version_id}", response_model=NoteDetail)
def restore_version(
    note_id: Annotated[str, Path()],
    version_id: Annotated[str, Path()],
    db: Db,
    me: CurrentUser,
):
    lock_note_names(db, me.id)
    n = _load_with_relations(db, _uid(note_id), me.id)
    if not n:
        raise HTTPException(status_code=404, detail="Not found")
    v = db.get(NoteVersion, _uid(version_id))
    if not v or v.note_id != n.id:
        raise HTTPException(status_code=404, detail="Version not found")

    title = n.title
    if v.title != n.title:
        title = choose_note_title(db, me.id, n.folder_id, v.title, exclude_id=n.id)
    restored_content = v.content
    maybe_snapshot_before_update(db, n, force=True, reason="restore")
    return update_note(NoteUpdate(title=title, content=restored_content), note_id, db, me)


# ---------------- bulk tag assign ----------------


@router.post("/{note_id}/tags", response_model=NoteDetail)
def set_tags(body: NoteTagsBody, note_id: Annotated[str, Path()], db: Db, me: CurrentUser):
    n = _load_with_relations(db, _uid(note_id), me.id)
    if not n:
        raise HTTPException(status_code=404, detail="Not found")
    _sync_tags(n, body.tag_ids, db)
    touch_note(db, n)
    db.commit()
    n2 = _load_with_relations(db, n.id, me.id)
    assert n2 is not None
    return note_detail(n2)
