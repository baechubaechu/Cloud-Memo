"""옵시디언 볼트 가져오기 — 서버 쪽.

볼트를 읽고 바꾸는 일은 PC 에서 도는 `scripts/import_obsidian.py` 가 하고, 여기서는 결과를
받아 저장한다. 어떤 노트가 어느 원본 파일에서 왔는지는 `Note.meta["obsidian"]` 과
`Attachment.meta["obsidian"]` 에 적어 두고, 다시 실행하면 그 기록으로 같은 노트를 찾는다.

    POST /import/obsidian/plan               -- 읽기만: 각 원본 파일이 앱에서 어떤 상태인지, 링크 경로는 무엇인지
    POST /import/obsidian/notes              -- 노트 묶음 저장 (한 요청 = 한 트랜잭션)
    PUT  /import/obsidian/attachments/{id}   -- 첨부 하나 저장 (본문은 파일 그대로)
    GET  /import/obsidian/status             -- 지금 앱에 들어 있는 원본 경로 목록 (개수 비교용)
"""
from __future__ import annotations

import hashlib
import mimetypes
import re
import uuid
from collections import defaultdict
from datetime import datetime, timezone
from typing import Annotated, Literal, Optional

from fastapi import APIRouter, Body, Depends, HTTPException, Query
from pydantic import AwareDatetime, BaseModel, Field
from sqlalchemy import select, update
from sqlalchemy.orm import Session, selectinload

from app.config import settings
from app.database import get_db
from app.deps import CurrentUser
from app.models import Attachment, Folder, Note, Tag
from app.services import locks
from app.services.accounts import check_upload_room
from app.services.note_names import UNTITLED, lock_note_names, name_key
from app.services.scope import user_of
from app.services.storage import (
    build_attachment_path,
    build_thumbnail_path,
    resolve_storage_path,
    stored_size,
    write_stored,
    write_thumbnail_jpeg,
)
from app.services.sync import next_seq, remove_tombstone, touch_meta
from app.services.vault import blind, current_key
from app.services.versions import maybe_snapshot_before_update
from app.services.wikilinks import FolderRef, encode_part, folder_path


def _require_unlocked(db: Annotated[Session, Depends(get_db)], _: CurrentUser) -> None:
    """이미 가져온 노트가 잠긴 폴더에 있으면 못 알아보고 한 벌 더 만들게 되므로, 잠금을 푼 요청만 받는다."""
    if locks.hidden(db) is not None:
        raise locks.locked_error()


router = APIRouter(prefix="/import/obsidian", tags=["import"], dependencies=[Depends(_require_unlocked)])

Db = Annotated[Session, Depends(get_db)]

META_KEY = "obsidian"
_ATTACHMENT_ID = re.compile(r"\(attachment://([0-9a-fA-F-]{36})\)")

# OS 등록 정보(윈도 레지스트리 등)에 따라 달라지지 않게 표준 표만 쓰고, 빠진 것을 더한다.
_MIME = mimetypes.MimeTypes()
for _type, _ext in (
    ("image/webp", ".webp"),
    ("image/avif", ".avif"),
    ("image/heic", ".heic"),
    ("audio/mp4", ".m4a"),
    ("audio/ogg", ".ogg"),
    ("audio/flac", ".flac"),
    ("audio/webm", ".weba"),
    ("audio/wav", ".wav"),
):
    _MIME.add_type(_type, _ext)


class PlanNote(BaseModel):
    path: str
    folder: list[str]
    title: str
    text_sha: str


class PlanBody(BaseModel):
    vault: str = Field(min_length=1, max_length=255)
    notes: list[PlanNote]


class PlanNoteOut(BaseModel):
    path: str
    status: Literal["new", "live", "trashed"]
    # 이 노트를 가리키는 `[[...]]` 안에 쓸 경로.
    link_path: str
    title: str
    note_id: Optional[uuid.UUID] = None
    source_sha: Optional[str] = None
    # 가져온 뒤 앱에서 본문을 고쳤는지.
    edited: bool = False
    # 원본 파일의 위치·이름이 바뀐 노트의 예전 경로.
    previous_path: Optional[str] = None
    missing_attachments: list[uuid.UUID] = []


class PlanOut(BaseModel):
    max_upload_bytes: int
    notes: list[PlanNoteOut]
    # 예전에 가져왔는데 지금 볼트에는 없는 원본 경로 (앱의 노트는 그대로 둔다).
    gone: list[str]


class ImportNote(BaseModel):
    id: uuid.UUID
    path: str
    previous_path: Optional[str] = None
    folder: list[str]
    title: str
    content: str
    tags: list[str] = []
    created_at: AwareDatetime
    updated_at: AwareDatetime
    text_sha: str
    source_sha: str


class ImportBody(BaseModel):
    vault: str = Field(min_length=1, max_length=255)
    folders: list[list[str]] = []
    notes: list[ImportNote] = []
    restore_trashed: bool = False


class ImportNoteOut(BaseModel):
    path: str
    action: Literal["created", "updated", "unchanged", "kept_edited", "trashed"]
    note_id: uuid.UUID
    title: str
    missing_attachments: list[uuid.UUID] = []


class StatusAttachment(BaseModel):
    path: str
    ok: bool


class StatusOut(BaseModel):
    notes: list[str]
    trashed: list[str]
    attachments: list[StatusAttachment]


def _sha(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def _imported_notes(db: Session, user_id: uuid.UUID, vault: str) -> dict[str, Note]:
    rows = db.scalars(
        select(Note)
        .options(selectinload(Note.tags), selectinload(Note.attachments))
        .where(Note.user_id == user_id, Note.meta.has_key(META_KEY))
        .order_by(Note.deleted_at.isnot(None).desc())
    ).all()
    # 같은 경로가 휴지통과 목록에 다 있으면 목록에 있는 쪽이 이긴다 (정렬상 나중).
    return {n.meta[META_KEY]["path"]: n for n in rows if n.meta[META_KEY].get("vault") == vault}


def _is_edited(n: Note) -> bool:
    return _sha(n.content) != n.meta[META_KEY].get("content_sha")


def _missing_attachments(n: Note) -> list[uuid.UUID]:
    """본문이 가리키는데 아직 올라오지 않은 첨부 (가져오다 끊긴 경우)."""
    have = {a.id for a in n.attachments if a.deleted_at is None and resolve_storage_path(a.storage_path).is_file()}
    wanted = dict.fromkeys(uuid.UUID(m) for m in _ATTACHMENT_ID.findall(n.content))
    return [i for i in wanted if i not in have]


def _free_name(wanted: str, occupied: set[str]) -> str:
    wanted = wanted.strip() or UNTITLED
    candidate = wanted
    number = 2
    while name_key(candidate) in occupied:
        candidate = f"{wanted} {number}"
        number += 1
    return candidate


@router.post("/plan", response_model=PlanOut)
def plan(body: PlanBody, db: Db, me: CurrentUser):
    folders = [
        FolderRef(*row)
        for row in db.execute(
            select(Folder.id, Folder.name, Folder.parent_id).where(
                Folder.user_id == me.id, Folder.deleted_at.is_(None)
            )
        )
    ]
    imported = _imported_notes(db, me.id, body.vault)
    in_vault = {n.path for n in body.notes}
    gone = {path: n for path, n in imported.items() if path not in in_vault}

    # 옮기거나 이름을 바꾼 원본: 사라진 노트와 새 파일의 내용이 서로 하나씩만 같을 때.
    fresh_by_sha = defaultdict(list)
    for item in body.notes:
        if item.path not in imported:
            fresh_by_sha[item.text_sha].append(item.path)
    gone_by_sha = defaultdict(list)
    for path, n in gone.items():
        gone_by_sha[n.meta[META_KEY].get("text_sha")].append(path)
    moved = {
        fresh_by_sha[sha][0]: paths[0]
        for sha, paths in gone_by_sha.items()
        if len(paths) == 1 and len(fresh_by_sha.get(sha, [])) == 1
    }

    occupied: dict[str, set[str]] = defaultdict(set)
    for title, folder_id in db.execute(
        select(Note.title, Note.folder_id).where(Note.user_id == me.id, Note.deleted_at.is_(None))
    ):
        occupied[(folder_path(folder_id, folders) or "").lower()].add(name_key(title))

    out = []
    for item in body.notes:
        previous = moved.get(item.path)
        n = imported.get(previous or item.path)
        if n is not None and n.deleted_at is None:
            parent = folder_path(n.folder_id, folders) or ""
            title = n.title
        else:
            parent = "".join(f"/{encode_part(p)}" for p in item.folder)
            title = _free_name(item.title, occupied[parent.lower()])
            occupied[parent.lower()].add(name_key(title))
        row = PlanNoteOut(path=item.path, status="new", title=title, link_path=f"{parent}/{encode_part(title)}")
        if n is not None:
            row.status = "live" if n.deleted_at is None else "trashed"
            row.note_id = n.id
            row.source_sha = n.meta[META_KEY].get("source_sha")
            row.edited = _is_edited(n)
            row.previous_path = previous
            row.missing_attachments = _missing_attachments(n)
        out.append(row)
    return PlanOut(
        max_upload_bytes=settings.max_upload_mb * 1024 * 1024,
        notes=out,
        gone=sorted(set(gone) - set(moved.values())),
    )


class _Folders:
    """경로로 폴더를 찾고, 없으면 만든다 (이름은 대소문자 무시)."""

    def __init__(self, db: Session, user_id: uuid.UUID):
        self.db = db
        self.user_id = user_id
        self.created = 0
        self.by_key: dict[tuple[Optional[uuid.UUID], str], uuid.UUID] = {}
        for f in db.scalars(
            select(Folder)
            .where(Folder.user_id == user_id, Folder.deleted_at.is_(None))
            .order_by(Folder.sort_order, Folder.created_at)
        ):
            self.by_key.setdefault((f.parent_id, name_key(f.name)), f.id)

    def get(self, parts: list[str]) -> Optional[uuid.UUID]:
        parent = None
        for part in parts:
            key = (parent, name_key(part))
            if key not in self.by_key:
                folder = Folder(user_id=self.user_id, name=part.strip(), parent_id=parent)
                self.db.add(folder)
                self.db.flush()
                self.by_key[key] = folder.id
                self.created += 1
            parent = self.by_key[key]
        return parent


@router.post("/notes", response_model=list[ImportNoteOut])
def import_notes(body: ImportBody, db: Db, me: CurrentUser):
    lock_note_names(db, me.id)
    folders = _Folders(db, me.id)
    for parts in body.folders:
        folders.get(parts)
    tags = {
        name_key(t.name): t
        for t in db.scalars(select(Tag).where(Tag.user_id == me.id, Tag.deleted_at.is_(None)))
    }
    tags_created = 0
    imported = _imported_notes(db, me.id, body.vault)
    occupied: dict[Optional[uuid.UUID], set[str]] = defaultdict(set)
    for title, folder_id in db.execute(
        select(Note.title, Note.folder_id).where(Note.user_id == me.id, Note.deleted_at.is_(None))
    ):
        occupied[folder_id].add(name_key(title))

    out = []
    for item in body.notes:
        n = imported.get(item.path)
        if n is None and item.previous_path:
            n = imported.pop(item.previous_path, None)
        if n is not None and n.deleted_at is not None and not body.restore_trashed:
            out.append(ImportNoteOut(path=item.path, action="trashed", note_id=n.id, title=n.title))
            continue

        record = {
            "vault": body.vault,
            "path": item.path,
            "text_sha": item.text_sha,
            "source_sha": item.source_sha,
            "content_sha": _sha(item.content),
            "tags": item.tags,
        }
        wanted_tags = []
        for name in item.tags:
            if name_key(name) not in tags:
                tag = Tag(user_id=me.id, name=name, meta={})
                db.add(tag)
                tags[name_key(name)] = tag
                tags_created += 1
            wanted_tags.append(tags[name_key(name)])

        if n is None:
            folder_id = folders.get(item.folder)
            title = _free_name(item.title, occupied[folder_id])
            occupied[folder_id].add(name_key(title))
            n = Note(
                id=item.id,
                user_id=me.id,
                title=title,
                content=item.content,
                folder_id=folder_id,
                created_at=item.created_at,
                updated_at=item.updated_at,
                change_seq=next_seq(db),
                meta={META_KEY: record},
                tags=wanted_tags,
            )
            db.add(n)
            action = "created"
        else:
            old = n.meta[META_KEY]
            restored = n.deleted_at is not None
            keep_updated_at = n.updated_at
            if restored:
                n.title = _free_name(n.title, occupied[n.folder_id])
                occupied[n.folder_id].add(name_key(n.title))
                n.deleted_at = None
                remove_tombstone(db, n)
            if old.get("source_sha") == item.source_sha:
                # 내용은 같고 원본 경로만 바뀌었거나, 휴지통에서 되살렸다.
                n.meta = {**n.meta, META_KEY: {**old, "path": item.path}}
                action = "updated" if restored else "unchanged"
            elif _is_edited(n):
                # 앱에서도 고쳤다. 덮어쓰지 않는다. source_sha 를 그대로 둬서 다음에도 다시 알린다.
                n.meta = {**n.meta, META_KEY: {**old, "path": item.path}}
                action = "kept_edited"
            else:
                maybe_snapshot_before_update(db, n, force=True, reason="before_import")
                old_names = {name_key(t) for t in old.get("tags", [])}
                added_in_app = [t for t in n.tags if name_key(t.name) not in old_names and t not in wanted_tags]
                n.content = item.content
                n.tags = wanted_tags + added_in_app
                n.meta = {**n.meta, META_KEY: record}
                n.revision = (n.revision or 1) + 1
                keep_updated_at = item.updated_at
                action = "updated"
            if action != "unchanged" or restored:
                n.change_seq = next_seq(db)
            # onupdate 가 지금 시각을 찍지 않게 한 UPDATE 안에서 값을 직접 넣는다.
            db.flush()
            db.execute(update(Note).where(Note.id == n.id).values(updated_at=keep_updated_at))
        imported[item.path] = n
        db.flush()
        out.append(
            ImportNoteOut(
                path=item.path, action=action, note_id=n.id, title=n.title,
                missing_attachments=_missing_attachments(n),
            )
        )
    if folders.created or tags_created:
        touch_meta(db)
    db.commit()
    return out


@router.put("/attachments/{attachment_id}", response_model=dict)
def import_attachment(
    attachment_id: uuid.UUID,
    db: Db,
    me: CurrentUser,
    note_id: Annotated[uuid.UUID, Query()],
    vault: Annotated[str, Query(min_length=1)],
    path: Annotated[str, Query(min_length=1)],
    name: Annotated[str, Query(min_length=1, max_length=512)],
    sha256: Annotated[str, Query()],
    data: Annotated[bytes, Body(media_type="application/octet-stream")] = b"",
):
    n = db.get(Note, note_id)
    if not n or n.user_id != me.id or n.deleted_at is not None:
        raise HTTPException(status_code=404, detail="Not found")
    if len(data) > settings.max_upload_mb * 1024 * 1024:
        raise HTTPException(status_code=413, detail="File too large")
    if hashlib.sha256(data).hexdigest() != sha256:
        raise HTTPException(status_code=422, detail="checksum mismatch")
    key = current_key()
    used_by = user_of(db, Attachment, attachment_id)
    if used_by is not None:
        existing = db.get(Attachment, attachment_id) if used_by == me.id else None
        if existing is None or existing.note_id != n.id:
            raise HTTPException(status_code=409, detail="attachment id in use")
        target = resolve_storage_path(existing.storage_path)
        if not target.is_file():
            write_stored(target, data, key)
        return {"id": str(existing.id), "created": False}

    check_upload_room(db, me, len(data))
    mime = _MIME.guess_type(name)[0] or "application/octet-stream"
    kind = "image" if mime.startswith("image/") else "audio" if mime.startswith("audio/") else "attachment"
    storage_key, abs_path, _ = build_attachment_path(n.id, None if key else name, kind)
    write_stored(abs_path, data, key)
    thumbnail_key = None
    if kind == "image":
        thumbnail_key, thumb_abs = build_thumbnail_path(n.id, attachment_id)
        if not write_thumbnail_jpeg(data, thumb_abs, key):
            thumbnail_key = None
    db.add(
        Attachment(
            id=attachment_id,
            user_id=me.id,
            note_id=n.id,
            original_filename=name,
            storage_path=storage_key,
            thumbnail_path=thumbnail_key,
            kind=kind,
            mime_type=mime,
            size_bytes=len(data),
            checksum_sha256=blind(key, sha256),
            created_at=datetime.now(timezone.utc),
            meta={META_KEY: {"vault": vault, "path": path}},
        )
    )
    # 첨부가 붙었다고 노트의 수정 날짜가 오늘로 바뀌면 안 된다.
    db.execute(
        update(Note).where(Note.id == n.id).values(change_seq=next_seq(db), updated_at=Note.updated_at)
    )
    db.commit()
    return {"id": str(attachment_id), "created": True}


@router.get("/status", response_model=StatusOut)
def status(db: Db, me: CurrentUser, vault: Annotated[str, Query(min_length=1)]):
    imported = _imported_notes(db, me.id, vault)
    files: dict[str, bool] = {}
    for n in imported.values():
        if n.deleted_at is not None:
            continue
        linked = {uuid.UUID(m) for m in _ATTACHMENT_ID.findall(n.content)}
        for a in n.attachments:
            source = (a.meta or {}).get(META_KEY)
            if not source or a.deleted_at is not None or a.id not in linked:
                continue
            stored = resolve_storage_path(a.storage_path)
            ok = stored.is_file() and stored_size(stored, current_key()) == a.size_bytes
            # 여러 노트가 같은 파일을 쓰면 노트마다 사본이 있다. 하나라도 빠지면 실패로 본다.
            files[source["path"]] = files.get(source["path"], True) and ok
    return StatusOut(
        notes=sorted(p for p, n in imported.items() if n.deleted_at is None),
        trashed=sorted(p for p, n in imported.items() if n.deleted_at is not None),
        attachments=[StatusAttachment(path=p, ok=ok) for p, ok in sorted(files.items())],
    )
