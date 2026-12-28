"""AI 입구의 규칙: 토큰, 허용 폴더, 요청 제한, 중복 방지, 기록, 취소.

원칙 — 입구는 따로, 저장은 한곳으로. 여기서는 "누가, 어디에, 얼마나" 만 판단하고, 실제
저장은 앱과 같은 함수(services/note_ops.py, note_names.py, sync.py)를 부른다. AI 가 할 수
있는 일은 찾기·만들기·끝에 이어 쓰기 셋뿐이다 (수정·삭제·이동은 함수 자체가 없다).
"""
from __future__ import annotations

import hashlib
import json
import secrets
import threading
import time
import uuid
from collections import deque
from datetime import datetime, timezone
from typing import Optional

from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.config import settings
from app.models import AgentLog, AgentToken, AgentWrite, Folder, Note, OAuthToken, Tag, User
from app.services.note_names import UNTITLED, free_title, lock_note_names
from app.services.note_ops import append_text, create_note_record, move_to_trash
from app.services.sync import touch_meta, touch_note
from app.services.versions import maybe_snapshot_before_update

TOKEN_PREFIX = "cma_"
OAUTH_ACCESS_PREFIX = "cmo_"
OAUTH_REFRESH_PREFIX = "cmr_"
TAIL_CHARS = 500
MAX_KEY_CHARS = 200
MAX_TITLE_CHARS = 300
MAX_TAGS = 20


def hash_secret(value: str) -> str:
    """토큰은 길고 무작위라 솔트 없는 SHA-256 으로 충분하다 (원문은 어디에도 저장하지 않는다)."""
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


def new_token() -> str:
    return TOKEN_PREFIX + secrets.token_urlsafe(32)


# ---------- 인증 ----------


def authenticate(db: Session, bearer: str) -> Optional[AgentToken]:
    """Bearer 값으로 AI 연결을 찾는다. 끊긴 연결·만료된 OAuth 토큰이면 None."""
    now = datetime.now(timezone.utc)
    token: Optional[AgentToken] = None
    if bearer.startswith(TOKEN_PREFIX):
        token = db.execute(select(AgentToken).where(AgentToken.token_hash == hash_secret(bearer))).scalar_one_or_none()
    elif bearer.startswith(OAUTH_ACCESS_PREFIX):
        grant = db.execute(
            select(OAuthToken).where(OAuthToken.access_hash == hash_secret(bearer))
        ).scalar_one_or_none()
        if grant is not None and grant.access_expires_at > now:
            token = db.get(AgentToken, grant.token_id)
    if token is None or token.revoked_at is not None:
        return None
    return token


# ---------- 요청 수 제한 (프로세스 메모리, 연결별 1분 창) ----------

_rate_lock = threading.Lock()
_recent: dict[uuid.UUID, deque[float]] = {}


def check_rate(token_id: uuid.UUID) -> None:
    limit = settings.agent_rate_per_minute
    now = time.monotonic()
    with _rate_lock:
        window = _recent.setdefault(token_id, deque())
        while window and now - window[0] >= 60:
            window.popleft()
        if len(window) >= limit:
            retry = max(1, int(60 - (now - window[0]) + 0.999))
            raise HTTPException(
                status_code=429,
                detail=f"요청이 너무 많습니다. {retry}초 뒤에 다시 시도하세요.",
                headers={"Retry-After": str(retry)},
            )
        window.append(now)


# ---------- 기록 ----------


def record(
    db: Session,
    token_id: Optional[uuid.UUID],
    action: str,
    status: int,
    *,
    note_id: Optional[uuid.UUID] = None,
    size: int = 0,
    detail: str = "",
) -> None:
    """요청 하나를 기록하고 커밋한다 (거절된 요청도 남긴다). 토큰 값·본문은 넣지 않는다."""
    db.rollback()
    db.add(AgentLog(token_id=token_id, action=action, status=status, note_id=note_id, size=size, detail=detail[:500]))
    if token_id is not None and status < 400:
        token = db.get(AgentToken, token_id)
        if token is not None:
            token.last_used_at = datetime.now(timezone.utc)
    db.commit()


_auth_failures: deque[float] = deque()


def record_auth_failure(db: Session, action: str = "auth") -> None:
    """인증 실패를 기록한다. 누구나 보낼 수 있는 요청이라, 기록이 넘치지 않게 1분에 30건까지만 남긴다."""
    now = time.monotonic()
    with _rate_lock:
        while _auth_failures and now - _auth_failures[0] >= 60:
            _auth_failures.popleft()
        if len(_auth_failures) >= 30:
            return
        _auth_failures.append(now)
    record(db, None, action, 401, detail="invalid or revoked token")


# ---------- 허용 폴더 ----------


def allowed_folders(db: Session, token: AgentToken) -> dict[uuid.UUID, Folder]:
    """이 연결이 쓸 수 있는 폴더 — 지정한 폴더와 그 하위 폴더 전부."""
    folders = list(db.scalars(select(Folder).where(Folder.user_id == token.user_id, Folder.deleted_at.is_(None))))
    children: dict[Optional[uuid.UUID], list[Folder]] = {}
    for folder in folders:
        children.setdefault(folder.parent_id, []).append(folder)
    by_id = {folder.id: folder for folder in folders}
    out: dict[uuid.UUID, Folder] = {}
    stack: list[uuid.UUID] = []
    for raw in token.allowed_folder_ids or []:
        try:
            stack.append(uuid.UUID(str(raw)))
        except ValueError:
            continue
    while stack:
        folder_id = stack.pop()
        if folder_id in out or folder_id not in by_id:
            continue
        out[folder_id] = by_id[folder_id]
        stack.extend(child.id for child in children.get(folder_id, []))
    return out


def folder_path(folder: Folder, by_id: dict[uuid.UUID, Folder], all_folders: dict[uuid.UUID, Folder]) -> str:
    parts: list[str] = []
    seen: set[uuid.UUID] = set()
    current: Optional[Folder] = folder
    while current is not None and current.id not in seen:
        seen.add(current.id)
        parts.insert(0, current.name)
        current = all_folders.get(current.parent_id) if current.parent_id else None
    return "/" + "/".join(parts)


def _all_folders(db: Session, user_id: uuid.UUID) -> dict[uuid.UUID, Folder]:
    return {
        f.id: f for f in db.scalars(select(Folder).where(Folder.user_id == user_id, Folder.deleted_at.is_(None)))
    }


# ---------- 읽기 ----------


def find_notes(
    db: Session, token: AgentToken, *, query: str = "", folder_id: Optional[uuid.UUID] = None, limit: int = 20
) -> list[dict]:
    """허용된 폴더 안에서 제목으로 찾는다. 이어 쓸 노트를 고르는 데 필요한 것만 돌려준다."""
    scope = allowed_folders(db, token)
    if folder_id is not None:
        if folder_id not in scope:
            raise HTTPException(status_code=403, detail="이 연결에 허용되지 않은 폴더입니다.")
        scope_ids = [folder_id]
    else:
        scope_ids = list(scope)
    if not scope_ids:
        return []
    stmt = select(Note).where(
        Note.user_id == token.user_id,
        Note.deleted_at.is_(None),
        Note.folder_id.in_(scope_ids),
    )
    text = query.strip()
    if text:
        stmt = stmt.where(Note.title.ilike(f"%{text}%"))
    stmt = stmt.order_by(Note.updated_at.desc()).limit(max(1, min(limit, 50)))
    everything = _all_folders(db, token.user_id)
    out = []
    for note in db.scalars(stmt):
        folder = everything.get(note.folder_id) if note.folder_id else None
        out.append(
            {
                "id": str(note.id),
                "title": note.title,
                "folder_id": str(note.folder_id) if note.folder_id else None,
                "folder": folder_path(folder, scope, everything) if folder else "/",
                "revision": note.revision,
                "updated_at": note.updated_at.isoformat() if note.updated_at else None,
                "tail": (note.content or "")[-TAIL_CHARS:],
            }
        )
    return out


def list_allowed_folders(db: Session, token: AgentToken) -> list[dict]:
    scope = allowed_folders(db, token)
    everything = _all_folders(db, token.user_id)
    rows = [{"id": str(f.id), "path": folder_path(f, scope, everything)} for f in scope.values()]
    return sorted(rows, key=lambda row: row["path"])


# ---------- 쓰기 (중복 방지 포함) ----------


def _payload_hash(payload: dict) -> str:
    return hash_secret(json.dumps(payload, ensure_ascii=False, sort_keys=True))


def _check_key(key: str) -> str:
    key = (key or "").strip()
    if not key:
        raise HTTPException(status_code=422, detail="요청마다 고유 키가 필요합니다 (Idempotency-Key 또는 request_id).")
    if len(key) > MAX_KEY_CHARS:
        raise HTTPException(status_code=422, detail="고유 키가 너무 깁니다.")
    return key


def _check_content(content: str) -> None:
    if len(content) > settings.agent_max_content_chars:
        raise HTTPException(
            status_code=413, detail=f"본문이 너무 깁니다 (최대 {settings.agent_max_content_chars}자)."
        )


def _replay(db: Session, token: AgentToken, key: str, payload_hash: str) -> Optional[dict]:
    """같은 키로 이미 처리한 요청이면 그때의 결과를 돌려준다 (다시 쓰지 않는다)."""
    previous = db.execute(
        select(AgentWrite).where(AgentWrite.token_id == token.id, AgentWrite.idempotency_key == key)
    ).scalar_one_or_none()
    if previous is None:
        return None
    if previous.payload_hash != payload_hash:
        raise HTTPException(status_code=409, detail="같은 고유 키가 다른 내용의 요청에 이미 쓰였습니다.")
    return {**previous.response, "replayed": True}


def _tags_by_name(db: Session, user_id: uuid.UUID, names: list[str]) -> list[Tag]:
    wanted: list[str] = []
    for raw in names:
        name = str(raw).strip().lstrip("#").strip()
        if name and name.lower() not in {w.lower() for w in wanted}:
            wanted.append(name[:128])
    if len(wanted) > MAX_TAGS:
        raise HTTPException(status_code=422, detail=f"태그는 최대 {MAX_TAGS}개까지 붙일 수 있습니다.")
    existing = {
        t.name.lower(): t for t in db.scalars(select(Tag).where(Tag.user_id == user_id, Tag.deleted_at.is_(None)))
    }
    out: list[Tag] = []
    created = False
    for name in wanted:
        tag = existing.get(name.lower())
        if tag is None:
            tag = Tag(user_id=user_id, name=name, meta={})
            db.add(tag)
            created = True
        out.append(tag)
    if created:
        db.flush()
        touch_meta(db)
    return out


def create_note(
    db: Session,
    token: AgentToken,
    *,
    key: str,
    title: str,
    content: str,
    folder_id: Optional[uuid.UUID],
    tags: list[str],
) -> dict:
    key = _check_key(key)
    _check_content(content)
    title = (title or "").strip()[:MAX_TITLE_CHARS]
    payload_hash = _payload_hash(
        {"op": "create", "title": title, "content": content, "folder": str(folder_id) if folder_id else None, "tags": tags}
    )
    # 사용자 행 잠금 — 같은 키의 요청이 동시에 와도 하나씩 처리된다 (앱의 저장과도 같은 잠금).
    lock_note_names(db, token.user_id)
    replay = _replay(db, token, key, payload_hash)
    if replay is not None:
        return replay
    scope = allowed_folders(db, token)
    if folder_id is None:
        roots = [uuid.UUID(str(raw)) for raw in (token.allowed_folder_ids or []) if _is_uuid(raw)]
        roots = [fid for fid in roots if fid in scope]
        if len(roots) != 1:
            raise HTTPException(status_code=422, detail="어느 폴더에 만들지 folder_id 로 지정해야 합니다.")
        folder_id = roots[0]
    if folder_id not in scope:
        raise HTTPException(status_code=403, detail="이 연결에 허용되지 않은 폴더입니다.")

    final_title = free_title(db, token.user_id, folder_id, title or UNTITLED)
    note = create_note_record(db, token.user_id, title=final_title, content=content, folder_id=folder_id)
    if tags:
        note.tags = _tags_by_name(db, token.user_id, tags)
    write = AgentWrite(
        user_id=token.user_id,
        token_id=token.id,
        kind="create",
        note_id=note.id,
        note_title=final_title,
        text=content,
        idempotency_key=key,
        payload_hash=payload_hash,
        response={},
    )
    db.add(write)
    db.flush()
    write.response = {
        "id": str(note.id),
        "title": final_title,
        "folder_id": str(folder_id),
        "revision": note.revision,
        "write_id": str(write.id),
    }
    db.commit()
    return {**write.response, "replayed": False}


def append_to_note(db: Session, token: AgentToken, *, key: str, note_id: uuid.UUID, content: str) -> dict:
    key = _check_key(key)
    _check_content(content)
    if not content.strip():
        raise HTTPException(status_code=422, detail="이어 쓸 내용이 비어 있습니다.")
    payload_hash = _payload_hash({"op": "append", "note": str(note_id), "content": content})
    lock_note_names(db, token.user_id)
    replay = _replay(db, token, key, payload_hash)
    if replay is not None:
        return replay
    note = db.execute(
        select(Note).where(Note.id == note_id, Note.user_id == token.user_id, Note.deleted_at.is_(None))
    ).scalar_one_or_none()
    # 허용되지 않은 폴더의 노트는 있는지 없는지도 알려 주지 않는다.
    if note is None or note.folder_id is None or note.folder_id not in allowed_folders(db, token):
        raise HTTPException(status_code=404, detail="노트를 찾을 수 없거나 이 연결에 허용되지 않은 폴더에 있습니다.")

    inserted = append_text(db, note, content)
    write = AgentWrite(
        user_id=token.user_id,
        token_id=token.id,
        kind="append",
        note_id=note.id,
        note_title=note.title,
        text=inserted,
        idempotency_key=key,
        payload_hash=payload_hash,
        response={},
    )
    db.add(write)
    db.flush()
    write.response = {"id": str(note.id), "title": note.title, "revision": note.revision, "write_id": str(write.id)}
    db.commit()
    return {**write.response, "replayed": False}


def _is_uuid(raw: object) -> bool:
    try:
        uuid.UUID(str(raw))
        return True
    except ValueError:
        return False


# ---------- 취소 (사용자가 앱에서 누른다) ----------


def undo_write(db: Session, user: User, write_id: uuid.UUID) -> AgentWrite:
    """AI 가 한 번에 쓴 묶음을 취소한다. 사용자가 그 부분을 고쳤으면 건드리지 않고 거절한다."""
    lock_note_names(db, user.id)
    write = db.get(AgentWrite, write_id)
    if write is None or write.user_id != user.id:
        raise HTTPException(status_code=404, detail="기록을 찾을 수 없습니다.")
    if write.undone_at is not None:
        raise HTTPException(status_code=409, detail="이미 취소한 기록입니다.")
    note = db.execute(
        select(Note).where(Note.id == write.note_id, Note.user_id == user.id, Note.deleted_at.is_(None))
    ).scalar_one_or_none()
    if note is None:
        raise HTTPException(status_code=409, detail="노트가 휴지통에 있거나 이미 지워져 취소할 것이 없습니다.")

    if write.kind == "append":
        current = note.content or ""
        at = current.rfind(write.text)
        if not write.text or at < 0:
            raise HTTPException(
                status_code=409,
                detail="AI 가 쓴 부분이 그 뒤에 고쳐져서 자동으로 지우지 않았습니다. 노트에서 직접 정리해 주세요.",
            )
        maybe_snapshot_before_update(db, note, force=True, reason="ai_undo", source_ref=write.id)
        note.content = current[:at] + current[at + len(write.text):]
        touch_note(db, note, text_changed=True)
    elif write.kind == "create":
        if (note.content or "") != write.text:
            raise HTTPException(
                status_code=409,
                detail="AI 가 만든 뒤에 내용이 더해지거나 고쳐진 노트라 자동으로 지우지 않았습니다. 필요하면 직접 휴지통으로 옮겨 주세요.",
            )
        move_to_trash(db, note)
    else:  # pragma: no cover - 종류는 위 둘뿐이다
        raise HTTPException(status_code=400, detail="취소할 수 없는 기록입니다.")
    write.undone_at = datetime.now(timezone.utc)
    db.commit()
    db.refresh(write)
    return write
