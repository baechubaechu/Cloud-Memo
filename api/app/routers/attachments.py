import hashlib
import mimetypes
import re
import uuid as uuid_pkg
from pathlib import Path as FilePath
from typing import Annotated, Optional
from urllib.parse import quote

from fastapi import APIRouter, Depends, File, Form, HTTPException, Path, Request, Response, UploadFile
from fastapi.responses import FileResponse
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.config import settings
from app.database import get_db
from app.deps import CurrentUser
from app.models import Attachment, Note
from app.services import vault
from app.services.accounts import check_upload_room
from app.services.note_names import lock_note_names
from app.services.scope import user_of
from app.services.storage import (
    AttachmentKind,
    build_attachment_path,
    build_thumbnail_path,
    read_stored,
    resolve_storage_path,
    write_stored,
    write_thumbnail_jpeg,
)
from app.services.sync import touch_note

router = APIRouter(tags=["attachments"])

Db = Annotated[Session, Depends(get_db)]


def _nid(raw: str) -> uuid_pkg.UUID:
    try:
        return uuid_pkg.UUID(raw)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail="Invalid UUID") from exc


def _kind_from_mime(content_type: str) -> AttachmentKind:
    if content_type.startswith("image/"):
        return "image"
    if content_type.startswith("audio/"):
        return "audio"
    return "attachment"


def _uploaded(att: Attachment) -> dict:
    return {
        "id": str(att.id),
        "original_filename": att.original_filename,
        "kind": att.kind,
        "has_thumbnail": bool(att.thumbnail_path),
    }


@router.post("/notes/{note_id}/attachments", response_model=dict)
def upload_attachment(
    note_id: Annotated[str, Path()],
    db: Db,
    me: CurrentUser,
    file: UploadFile = File(...),
    # 오프라인에서 먼저 붙인 기기가 정한 id. 응답을 못 받아 다시 보내도 하나만 생긴다.
    id: Annotated[Optional[uuid_pkg.UUID], Form()] = None,
):
    n = db.get(Note, _nid(note_id))
    if not n or n.user_id != me.id:
        raise HTTPException(status_code=404, detail="Not found")
    if n.deleted_at is not None:
        raise HTTPException(status_code=404, detail="Not found")

    if id is not None and (used_by := user_of(db, Attachment, id)) is not None:
        if used_by != me.id:
            raise HTTPException(status_code=409, detail="이미 쓰고 있는 id 입니다.")
        return _uploaded(db.get(Attachment, id))

    content_type = file.content_type or mimetypes.guess_type(file.filename or "")[0] or "application/octet-stream"
    kind = _kind_from_mime(content_type)

    # 동기 핸들러(스레드풀)에서 돌려 썸네일 생성 중에도 다른 요청이 막히지 않게 한다.
    body = file.file.read()
    max_b = settings.max_upload_mb * 1024 * 1024
    if len(body) > max_b:
        raise HTTPException(status_code=413, detail="File too large")
    check_upload_room(db, me, len(body))

    key = vault.current_key()
    storage_key, abs_path, att_id = build_attachment_path(n.id, None if key else file.filename or "attachment", kind, id)
    write_stored(abs_path, body, key)
    checksum = vault.blind(key, hashlib.sha256(body).hexdigest())

    thumbnail_key = None
    if kind == "image":
        thumbnail_key, thumb_abs = build_thumbnail_path(n.id, att_id)
        if not write_thumbnail_jpeg(body, thumb_abs, key):
            thumbnail_key = None  # Pillow not available — skip silently

    # 같은 노트의 본문 저장과 겹치면 서로 상대가 잡은 행을 기다리다 한쪽이 실패한다. 노트 저장과 같은 잠금으로 줄을 세운다.
    lock_note_names(db, me.id)
    att = Attachment(
        id=att_id,
        user_id=me.id,
        note_id=n.id,
        original_filename=file.filename or "attachment",
        storage_path=storage_key,
        thumbnail_path=thumbnail_key,
        kind=kind,
        mime_type=content_type,
        size_bytes=len(body),
        checksum_sha256=checksum,
        meta={},
    )
    db.add(att)
    touch_note(db, n)
    db.commit()
    db.refresh(att)
    return _uploaded(att)


@router.delete("/attachments/{attachment_id}", response_model=dict)
def delete_attachment(attachment_id: Annotated[str, Path()], db: Db, me: CurrentUser):
    """첨부를 영구 삭제한다 (휴지통 없음). DB 행을 먼저 지우고 파일을 정리한다."""
    aid = _nid(attachment_id)
    a = db.get(Attachment, aid)
    if not a or a.user_id != me.id:
        raise HTTPException(status_code=404, detail="Not found")
    keys = [k for k in (a.storage_path, a.thumbnail_path) if k]
    lock_note_names(db, me.id)
    note = db.get(Note, a.note_id)
    db.delete(a)
    if note is not None:
        touch_note(db, note)
    db.commit()
    for key in keys:
        try:
            resolve_storage_path(key).unlink(missing_ok=True)
        except (OSError, ValueError):
            pass
    return {"ok": True}


_RANGE = re.compile(r"bytes=(\d*)-(\d*)")


def _send_file(request: Request, path: FilePath, filename: str, media_type: str) -> Response:
    """암호화한 파일은 통째로 풀어서 보낸다 (한 파일은 MAX_UPLOAD_MB 까지다). 녹음을 중간부터 들을 수 있게 Range 도 받는다."""
    key = vault.current_key()
    if key is None:
        return FileResponse(path, filename=filename, media_type=media_type)
    data = read_stored(path, key)
    headers = {"Accept-Ranges": "bytes", "Content-Disposition": f"attachment; filename*=utf-8''{quote(filename)}"}
    asked = _RANGE.fullmatch(request.headers.get("range", "").strip())
    if asked is None or not any(asked.groups()):
        return Response(data, media_type=media_type, headers=headers)
    first, last = asked.groups()
    size = len(data)
    start = int(first) if first else max(0, size - int(last))
    end = min(int(last), size - 1) if first and last else size - 1
    if start > end:
        return Response(status_code=416, headers={"Content-Range": f"bytes */{size}"})
    return Response(data[start:end + 1], status_code=206, media_type=media_type, headers={**headers, "Content-Range": f"bytes {start}-{end}/{size}"})


@router.get("/attachments/{attachment_id}/download")
def download_attachment(attachment_id: Annotated[str, Path()], request: Request, db: Db, me: CurrentUser):
    aid = _nid(attachment_id)
    row = db.execute(select(Attachment).where(Attachment.id == aid)).scalar_one_or_none()
    if not row or row.user_id != me.id:
        raise HTTPException(status_code=404, detail="Not found")
    if row.deleted_at is not None:
        raise HTTPException(status_code=410, detail="Attachment removed")
    # 휴지통에 있는 노트의 첨부는 되살리기 전까지 내주지 않는다.
    note = db.get(Note, row.note_id)
    if note is None or note.deleted_at is not None:
        raise HTTPException(status_code=404, detail="Not found")
    path = resolve_storage_path(row.storage_path)
    if not path.is_file():
        raise HTTPException(status_code=404, detail="Missing file")
    return _send_file(request, path, row.original_filename, row.mime_type or "application/octet-stream")


@router.get("/attachments/{attachment_id}/thumbnail")
def download_thumbnail(attachment_id: Annotated[str, Path()], request: Request, db: Db, me: CurrentUser):
    aid = _nid(attachment_id)
    row = db.execute(select(Attachment).where(Attachment.id == aid)).scalar_one_or_none()
    if not row or row.user_id != me.id:
        raise HTTPException(status_code=404, detail="Not found")
    if not row.thumbnail_path:
        # Fallback to original (browser can scale on its own).
        return download_attachment(attachment_id, request, db, me)
    path = resolve_storage_path(row.thumbnail_path)
    if not path.is_file():
        return download_attachment(attachment_id, request, db, me)
    return _send_file(request, path, f"thumb-{row.original_filename}.jpg", "image/jpeg")
