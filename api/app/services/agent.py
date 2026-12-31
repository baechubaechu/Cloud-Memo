"""AI 입구의 규칙: 토큰, 허용 폴더, 요청 제한, 중복 방지, 기록, 취소.

원칙 — 입구는 따로, 저장은 한곳으로. 여기서는 "누가, 어디에, 얼마나" 만 판단하고, 실제
저장은 앱과 같은 함수를 부른다 (services/note_ops.py, 그리고 고치기·옮기기·지우기는 앱의
routers/notes.py · routers/folders.py 함수 그대로 — 링크 갱신과 이름 중복 처리가 같아야 한다).

AI 는 허용된 폴더(와 그 하위 폴더) 안에서는 앱 사용자와 같은 일을 할 수 있다: 읽기, 만들기,
이어 쓰기, 고치기, 태그 바꾸기, 이름 변경, 옮기기, 휴지통으로 보내기, 폴더 만들기·이름 변경·옮기기·지우기.
허용 폴더 밖은 있는지조차 알려 주지 않는다. 밖으로 꺼내거나 밖에서 들여오는 이동도 안 된다.
되돌릴 수 없는 일(완전 삭제, 휴지통 비우기)은 함수가 없다.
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
from sqlalchemy import or_, select, update
from sqlalchemy.orm import Session, defer, selectinload

from app.config import settings
from app.models import AgentLog, AgentToken, AgentWrite, Folder, Note, OAuthToken, Tag, User
from app.services import vault
from app.services.locks import FOLDER_LOCK_KEY
from app.services.note_links import MAX_LINKED, LinkNote, VisibleLinks, link_text, matching_lines, rank_by_terms
from app.services.note_names import UNTITLED, free_title, lock_note_names
from app.services.note_ops import append_text, create_note_record, move_to_trash
from app.services.scope import limit_to_user
from app.services.search_query import contains
from app.services.sync import touch_meta, touch_note
from app.services.versions import maybe_snapshot_before_update
from app.services.wikilinks import WIKILINK_RE, FolderRef

TOKEN_PREFIX = "cma_"
OAUTH_ACCESS_PREFIX = "cmo_"
OAUTH_REFRESH_PREFIX = "cmr_"
TAIL_CHARS = 500
MAX_KEY_CHARS = 200
MAX_TITLE_CHARS = 300
MAX_TAGS = 20
MAX_TERMS = 12
MAX_TERM_CHARS = 100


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
    box: Optional[dict] = None
    if bearer.startswith(TOKEN_PREFIX):
        token = db.execute(select(AgentToken).where(AgentToken.token_hash == hash_secret(bearer))).scalar_one_or_none()
        box = token.vault if token else None
    elif bearer.startswith(OAUTH_ACCESS_PREFIX):
        grant = db.execute(
            select(OAuthToken).where(OAuthToken.access_hash == hash_secret(bearer))
        ).scalar_one_or_none()
        if grant is not None and grant.access_expires_at > now:
            token = db.get(AgentToken, grant.token_id)
            box = (grant.vault or {}).get("access")
    if token is None or token.revoked_at is not None:
        return None
    user = db.get(User, token.user_id)
    try:
        key = vault.open_lockbox(box, bearer) if user.encrypted else None
    except vault.VaultError:
        key = None
    if user.encrypted and key is None:
        return None  # 암호화하기 전에 만들어 열쇠를 받지 못한 연결. AI 앱에서 다시 연결해야 한다.
    limit_to_user(db, token.user_id)
    vault.use(key)
    if box is None and bearer.startswith(TOKEN_PREFIX):
        # 이 기능이 생기기 전에 만든 연결. 나중에 암호화를 켤 때 열쇠를 넣어 줄 자리를 만들어 둔다.
        db.execute(update(AgentToken).where(AgentToken.id == token.id, AgentToken.vault.is_(None)).values(vault=vault.lockbox(bearer, None)))
        db.commit()
    if key is not None:
        from app.services import daily_auto

        daily_auto.make_if_due(db, user)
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
    detail = detail[:500]
    if token_id is not None:
        detail = vault.seal_text(vault.current_key(), detail)
    db.add(AgentLog(token_id=token_id, action=action, status=status, note_id=note_id, size=size, detail=detail))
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


def _locked_folder_ids(folders: list[Folder]) -> set[uuid.UUID]:
    """앱에서 비밀번호로 여는 폴더(services/locks.py)와 그 하위 폴더. 어떤 AI 연결에도 보이지 않는다 —
    허용 폴더로 지정돼 있어도, "모든 노트 읽기" 가 켜져 있어도, 앱에서 잠금을 풀어 둔 동안에도."""
    children: dict[Optional[uuid.UUID], list[Folder]] = {}
    for folder in folders:
        children.setdefault(folder.parent_id, []).append(folder)
    locked: set[uuid.UUID] = set()
    stack = [folder.id for folder in folders if (folder.meta or {}).get(FOLDER_LOCK_KEY)]
    while stack:
        folder_id = stack.pop()
        if folder_id in locked:
            continue
        locked.add(folder_id)
        stack.extend(child.id for child in children.get(folder_id, []))
    return locked


def readable_folders(db: Session, token: AgentToken) -> dict[uuid.UUID, Folder]:
    """이 연결이 읽을 수 있는 폴더. "모든 노트 읽기" 가 켜져 있으면 잠기지 않은 폴더 전부, 아니면 쓸 수 있는 폴더와 같다."""
    if not token.read_all:
        return allowed_folders(db, token)
    folders = list(db.scalars(select(Folder).where(Folder.user_id == token.user_id, Folder.deleted_at.is_(None))))
    locked = _locked_folder_ids(folders)
    return {folder.id: folder for folder in folders if folder.id not in locked}


def allowed_folders(db: Session, token: AgentToken) -> dict[uuid.UUID, Folder]:
    """이 연결이 쓸 수 있는 폴더 — 지정한 폴더와 그 하위 폴더 전부 (잠긴 폴더는 뺀다)."""
    folders = list(db.scalars(select(Folder).where(Folder.user_id == token.user_id, Folder.deleted_at.is_(None))))
    children: dict[Optional[uuid.UUID], list[Folder]] = {}
    for folder in folders:
        children.setdefault(folder.parent_id, []).append(folder)
    locked = _locked_folder_ids(folders)
    by_id = {folder.id: folder for folder in folders if folder.id not in locked}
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


def _folder_refs(everything: dict[uuid.UUID, Folder]) -> list[FolderRef]:
    return [FolderRef(f.id, f.name, f.parent_id) for f in everything.values()]


def _visible_links(db: Session, token: AgentToken) -> VisibleLinks:
    """이 연결이 읽을 수 있는 노트 사이의 링크. 볼 수 없는 노트는 넣지 않으므로 제목도 드러나지 않는다."""
    readable = readable_folders(db, token)
    rows = db.execute(
        select(Note.id, Note.title, Note.folder_id, Note.content, Note.updated_at).where(
            Note.user_id == token.user_id, Note.deleted_at.is_(None)
        )
    ).all()
    notes = [
        LinkNote(row.id, row.title or "", row.folder_id, row.content or "", row.updated_at)
        for row in rows
        if (token.read_all if row.folder_id is None else row.folder_id in readable)
    ]
    return VisibleLinks(notes, _folder_refs(_all_folders(db, token.user_id)))


def _unresolved(db: Session, token: AgentToken, text: str, folder_id: Optional[uuid.UUID], before: str = "") -> dict:
    """AI 가 방금 쓴 글에서 노트 하나로 이어지지 않는 링크. 전부터 있던 링크는 AI 가 쓴 것이 아니므로 뺀다."""
    if "[[" not in text:
        return {}
    old = set(WIKILINK_RE.findall(before))
    broken = [t for t in _visible_links(db, token).unresolved(text, folder_id) if t not in old]
    return {"unresolved_links": broken} if broken else {}


def _search_terms(any_of: Optional[list[str]]) -> list[str]:
    """빈 것과 대소문자만 다른 것을 뺀 낱말."""
    terms: dict[str, str] = {}
    for raw in any_of or []:
        term = raw.strip()
        if len(term) > MAX_TERM_CHARS:
            raise HTTPException(status_code=422, detail=f"any_of 의 낱말은 {MAX_TERM_CHARS}자까지입니다.")
        if term:
            terms.setdefault(term.lower(), term)
    if len(terms) > MAX_TERMS:
        raise HTTPException(status_code=422, detail=f"any_of 는 최대 {MAX_TERMS}개입니다.")
    return list(terms.values())


def find_notes(
    db: Session,
    token: AgentToken,
    *,
    query: str = "",
    any_of: Optional[list[str]] = None,
    folder_id: Optional[uuid.UUID] = None,
    limit: int = 20,
) -> list[dict]:
    """읽을 수 있는 폴더 안에서 제목이나 본문으로 찾는다. 목록에는 끝부분만 싣는다 (전체는 read_note).

    any_of 를 주면 그 낱말이 하나라도 든 노트를 관련 있어 보이는 순서로, 끝부분 대신 낱말이 나온 줄과 함께 준다.
    """
    terms = _search_terms(any_of)
    scope = allowed_folders(db, token)
    readable = readable_folders(db, token)
    if folder_id is not None:
        if folder_id not in readable:
            raise HTTPException(status_code=403, detail="이 연결에 허용되지 않은 폴더입니다.")
        where_folder = Note.folder_id == folder_id
    elif token.read_all:
        # 폴더에 들지 않은(최상위) 노트도 읽는다.
        where_folder = or_(Note.folder_id.is_(None), Note.folder_id.in_(list(readable)))
    elif readable:
        where_folder = Note.folder_id.in_(list(readable))
    else:
        return []
    stmt = (
        select(Note)
        .options(selectinload(Note.tags))
        .where(
            Note.user_id == token.user_id,
            Note.deleted_at.is_(None),
            where_folder,
        )
    )
    text = query.strip()
    limit = max(1, min(limit, 50))
    stmt = stmt.options(defer(Note.overlay_strokes)).order_by(Note.updated_at.desc())
    if text:
        notes = [note for note in db.scalars(stmt) if contains(note.title, text) or contains(note.content, text)]
    else:
        notes = list(db.scalars(stmt if terms else stmt.limit(limit)))
    found = rank_by_terms(notes, terms)[:limit] if terms else [(note, []) for note in notes[:limit]]
    everything = _all_folders(db, token.user_id)
    folder_refs = _folder_refs(everything)
    out = []
    for note, matched in found:
        folder = everything.get(note.folder_id) if note.folder_id else None
        out.append(
            {
                "id": str(note.id),
                "title": note.title,
                "folder_id": str(note.folder_id) if note.folder_id else None,
                "folder": folder_path(folder, scope, everything) if folder else "/",
                "writable": note.folder_id in scope,
                "revision": note.revision,
                "updated_at": note.updated_at.isoformat() if note.updated_at else None,
                "tags": _tag_names(note),
                "link": link_text(note.title, note.folder_id, folder_refs),
                **(
                    {"matched": matched, "lines": matching_lines(note.content, matched)}
                    if terms
                    else {"tail": (note.content or "")[-TAIL_CHARS:]}
                ),
            }
        )
    return out


def list_allowed_folders(db: Session, token: AgentToken) -> list[dict]:
    """읽을 수 있는 폴더 목록. writable 이 거짓인 폴더는 읽기만 된다."""
    scope = allowed_folders(db, token)
    everything = _all_folders(db, token.user_id)
    rows = [
        {"id": str(f.id), "path": folder_path(f, scope, everything), "writable": f.id in scope}
        for f in readable_folders(db, token).values()
    ]
    return sorted(rows, key=lambda row: row["path"])


# ---------- 쓰기 (중복 방지 포함) ----------


def _payload_hash(payload: dict) -> str:
    return vault.blind(vault.current_key(), hash_secret(json.dumps(payload, ensure_ascii=False, sort_keys=True)))


def _check_key(key: str) -> str:
    key = (key or "").strip()
    if not key:
        raise HTTPException(status_code=422, detail="요청마다 고유 키가 필요합니다 (Idempotency-Key 또는 request_id).")
    if len(key) > MAX_KEY_CHARS:
        raise HTTPException(status_code=422, detail="고유 키가 너무 깁니다.")
    return vault.blind(vault.current_key(), key)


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


def _tag_names(note: Note) -> list[str]:
    return sorted(t.name for t in note.tags if t.deleted_at is None)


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
        **_unresolved(db, token, content, folder_id),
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
    note = _note_in_scope(db, token, note_id, allowed_folders(db, token))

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
    write.response = {
        "id": str(note.id),
        "title": note.title,
        "revision": note.revision,
        "write_id": str(write.id),
        **_unresolved(db, token, inserted, note.folder_id),
    }
    db.commit()
    return {**write.response, "replayed": False}


# ---------- 허용 폴더 안의 나머지 일: 읽기, 고치기, 이름 변경, 옮기기, 지우기, 폴더 ----------


def _owner(db: Session, token: AgentToken) -> User:
    user = db.get(User, token.user_id)
    if user is None:  # pragma: no cover - 연결은 사용자와 함께 지워진다
        raise HTTPException(status_code=401, detail="Invalid or revoked token")
    return user


def _root_ids(token: AgentToken) -> set[uuid.UUID]:
    return {uuid.UUID(str(raw)) for raw in (token.allowed_folder_ids or []) if _is_uuid(raw)}


NOT_FOUND = "노트를 찾을 수 없거나 이 연결에 허용되지 않은 폴더에 있습니다."


def _note_readable(db: Session, token: AgentToken, note_id: uuid.UUID) -> Note:
    """읽을 수 있는 노트. 볼 수 없는 노트는 있는지 없는지도 알려 주지 않는다."""
    note = db.execute(
        select(Note).where(Note.id == note_id, Note.user_id == token.user_id, Note.deleted_at.is_(None))
    ).scalar_one_or_none()
    if note is None:
        raise HTTPException(status_code=404, detail=NOT_FOUND)
    if note.folder_id is None:
        visible = bool(token.read_all)
    else:
        visible = note.folder_id in readable_folders(db, token)
    if not visible:
        raise HTTPException(status_code=404, detail=NOT_FOUND)
    return note


def _note_in_scope(db: Session, token: AgentToken, note_id: uuid.UUID, scope: dict[uuid.UUID, Folder]) -> Note:
    """바꿀 수 있는 노트. 읽기만 되는 노트면 그렇다고 알려 준다 (이미 읽을 수 있으니 숨길 것이 없다)."""
    note = _note_readable(db, token, note_id)
    if note.folder_id is None or note.folder_id not in scope:
        raise HTTPException(
            status_code=403, detail="이 노트는 읽기만 할 수 있습니다. 이 연결이 쓸 수 있는 폴더 밖에 있습니다."
        )
    return note


def _folder_in_scope(folder_id: uuid.UUID, scope: dict[uuid.UUID, Folder]) -> Folder:
    folder = scope.get(folder_id)
    if folder is None:
        raise HTTPException(status_code=404, detail="폴더를 찾을 수 없거나 이 연결에 허용되지 않은 폴더입니다.")
    return folder


def read_note(db: Session, token: AgentToken, note_id: uuid.UUID) -> dict:
    scope = allowed_folders(db, token)
    note = _note_readable(db, token, note_id)
    everything = _all_folders(db, token.user_id)
    links = _visible_links(db, token)

    def linked(other_id: uuid.UUID) -> dict:
        other = links.notes[other_id]
        return {
            "id": str(other.id),
            "title": other.title,
            "folder": folder_path(everything[other.folder_id], scope, everything) if other.folder_id else "/",
        }

    links_to, linked_from = links.links_from(note.id), links.links_to(note.id)
    return {
        "id": str(note.id),
        "title": note.title,
        "content": note.content or "",
        "folder_id": str(note.folder_id) if note.folder_id else None,
        "folder": folder_path(everything[note.folder_id], scope, everything) if note.folder_id else "/",
        "writable": note.folder_id in scope,
        "revision": note.revision,
        "tags": _tag_names(note),
        "created_at": note.created_at.isoformat() if note.created_at else None,
        "updated_at": note.updated_at.isoformat() if note.updated_at else None,
        "link": link_text(note.title, note.folder_id, links.folders),
        # 링크가 아주 많은 노트(목록 노트, 매일 노트가 가리키는 노트)도 있어 일부만 싣고 전체 개수를 준다.
        "links_to": [linked(other) for other in links_to[:MAX_LINKED]],
        "links_to_total": len(links_to),
        "linked_from": [{**linked(other), "line": line} for other, line in linked_from[:MAX_LINKED]],
        "linked_from_total": len(linked_from),
    }


def _begin(db: Session, token: AgentToken, key: str, payload: dict) -> tuple[str, str, Optional[dict]]:
    """고유 키를 확인하고 사용자 행을 잠근 뒤, 이미 처리한 요청이면 그 결과를 돌려준다."""
    key = _check_key(key)
    payload_hash = _payload_hash(payload)
    lock_note_names(db, token.user_id)
    return key, payload_hash, _replay(db, token, key, payload_hash)


def _stage(db: Session, token: AgentToken, kind: str, target_id: uuid.UUID, title: str, key: str, payload_hash: str) -> AgentWrite:
    """기록을 먼저 세션에 넣는다 — 실제 변경과 같은 트랜잭션으로 커밋되어, 같은 키가 두 번 실행되지 않는다."""
    write = AgentWrite(
        user_id=token.user_id,
        token_id=token.id,
        kind=kind,
        note_id=target_id,
        note_title=title,
        text="",
        idempotency_key=key,
        payload_hash=payload_hash,
        response={},
    )
    db.add(write)
    db.flush()
    return write


def _finish(db: Session, write: AgentWrite, response: dict) -> dict:
    write = db.merge(write)
    write.response = {**response, "write_id": str(write.id)}
    db.commit()
    return {**write.response, "replayed": False}


def update_note(
    db: Session,
    token: AgentToken,
    *,
    key: str,
    note_id: uuid.UUID,
    expected_revision: Optional[int],
    title: Optional[str] = None,
    content: Optional[str] = None,
    folder_id: Optional[uuid.UUID] = None,
    tags: Optional[list[str]] = None,
) -> dict:
    """본문 고치기, 이름 변경, 다른 허용 폴더로 옮기기, 태그 바꾸기. 읽은 버전(expected_revision)과 다르면 거절한다.

    tags 는 노트의 태그 전체를 이 목록으로 바꾼다. None 이면 그대로 두고, 빈 목록이면 모두 뗀다.
    """
    from app.routers import notes as notes_api
    from app.schemas import NoteUpdate

    if title is None and content is None and folder_id is None and tags is None:
        raise HTTPException(status_code=422, detail="바꿀 것이 없습니다 (title, content, folder_id, tags 중 하나 이상).")
    if tags and not any(t.strip().lstrip("#").strip() for t in tags):
        # 빈 이름만 온 것을 "모두 떼기" 로 받아들이지 않는다.
        raise HTTPException(status_code=422, detail="태그 이름이 비어 있습니다. 태그를 모두 떼려면 빈 목록을 보내세요.")
    if content is not None:
        _check_content(content)
    if title is not None:
        title = title.strip()[:MAX_TITLE_CHARS]
        if not title:
            raise HTTPException(status_code=422, detail="제목이 비어 있습니다.")
    key, payload_hash, replay = _begin(
        db,
        token,
        key,
        {
            "op": "update",
            "note": str(note_id),
            "rev": expected_revision,
            "title": title,
            "content": content,
            "folder": str(folder_id) if folder_id else None,
            # 태그가 없는 요청의 해시는 예전과 같게 둔다 (배포 전에 처리한 요청의 재시도도 알아보게).
            **({"tags": tags} if tags is not None else {}),
        },
    )
    if replay is not None:
        return replay
    scope = allowed_folders(db, token)
    note = _note_in_scope(db, token, note_id, scope)
    if folder_id is not None:
        _folder_in_scope(folder_id, scope)
    if expected_revision is None:
        raise HTTPException(status_code=422, detail="expected_revision 이 필요합니다 (read_note 나 find_notes 가 준 revision).")
    if expected_revision != note.revision:
        raise HTTPException(
            status_code=409,
            detail=f"노트가 그 사이 바뀌었습니다 (지금 revision {note.revision}). 다시 읽고 그 내용을 기준으로 고치세요.",
        )
    fields: dict = {}
    if title is not None and title != note.title:
        fields["title"] = title
    if content is not None and content != (note.content or ""):
        fields["content"] = content
    if folder_id is not None and folder_id != note.folder_id:
        fields["folder_id"] = folder_id
    before_tags, before_content = _tag_names(note), note.content or ""
    if tags is not None:
        wanted = _tags_by_name(db, token.user_id, tags)
        if {t.id for t in wanted} != {t.id for t in note.tags if t.deleted_at is None}:
            fields["tag_ids"] = [t.id for t in wanted]
    kind = (
        "edit" if "content" in fields
        else "move" if "folder_id" in fields
        else "tags" if "tag_ids" in fields and "title" not in fields
        else "rename"
    )
    write = _stage(db, token, kind, note.id, note.title, key, payload_hash)
    if "tag_ids" in fields:
        # 버전 기록에는 태그가 없으므로, 무엇이 바뀌었는지 사용자가 기록에서 볼 수 있게 남긴다.
        def shown(names: list[str]) -> str:
            return " ".join(f"#{n}" for n in names) or "없음"

        write.text = f"태그: {shown(before_tags)} → {shown(sorted(t.name for t in wanted))}"
    if fields:
        if "content" in fields or "title" in fields:
            # 사용자가 버전 기록에서 AI 가 고치기 전으로 되돌릴 수 있게 반드시 남긴다.
            maybe_snapshot_before_update(db, note, force=True, reason="before_ai_edit", source_ref=write.id)
        result = notes_api.update_note(NoteUpdate(**fields), str(note.id), db, _owner(db, token))
        response = {
            "id": str(result.id),
            "title": result.title,
            "folder_id": str(result.folder_id),
            "revision": result.revision,
            "tags": sorted(t.name for t in result.tags),
            "updated_link_note_count": result.updated_link_note_count,
            **(_unresolved(db, token, content, result.folder_id, before_content) if "content" in fields else {}),
        }
    else:
        response = {
            "id": str(note.id),
            "title": note.title,
            "folder_id": str(note.folder_id),
            "revision": note.revision,
            "tags": before_tags,
        }
    return _finish(db, write, response)


def trash_note(db: Session, token: AgentToken, *, key: str, note_id: uuid.UUID) -> dict:
    """노트를 휴지통으로 보낸다 (30일 동안 사용자가 되살릴 수 있다). 완전 삭제는 할 수 없다."""
    from app.routers import notes as notes_api

    key, payload_hash, replay = _begin(db, token, key, {"op": "trash", "note": str(note_id)})
    if replay is not None:
        return replay
    note = _note_in_scope(db, token, note_id, allowed_folders(db, token))
    title = note.title
    write = _stage(db, token, "trash", note.id, title, key, payload_hash)
    notes_api.delete_note(str(note.id), db, _owner(db, token), permanent=False)
    return _finish(db, write, {"id": str(note_id), "title": title, "trashed": True})


def _folder_name(raw: str) -> str:
    name = (raw or "").strip()
    if not name:
        raise HTTPException(status_code=422, detail="폴더 이름이 비어 있습니다.")
    if len(name) > 200:
        raise HTTPException(status_code=422, detail="폴더 이름이 너무 깁니다.")
    return name


def _folder_out(db: Session, token: AgentToken, folder_id: uuid.UUID) -> dict:
    scope = allowed_folders(db, token)
    everything = _all_folders(db, token.user_id)
    folder = everything[folder_id]
    return {
        "id": str(folder.id),
        "name": folder.name,
        "parent_id": str(folder.parent_id) if folder.parent_id else None,
        "path": folder_path(folder, scope, everything),
    }


def create_folder(db: Session, token: AgentToken, *, key: str, name: str, parent_id: Optional[uuid.UUID]) -> dict:
    """허용 폴더 아래에 하위 폴더를 만든다. 같은 이름이 이미 있으면 그 폴더를 돌려준다."""
    from app.routers import folders as folders_api
    from app.schemas import FolderCreate

    name = _folder_name(name)
    key, payload_hash, replay = _begin(
        db, token, key, {"op": "folder_create", "name": name, "parent": str(parent_id) if parent_id else None}
    )
    if replay is not None:
        return replay
    scope = allowed_folders(db, token)
    if parent_id is None:
        roots = [fid for fid in _root_ids(token) if fid in scope]
        if len(roots) != 1:
            raise HTTPException(status_code=422, detail="어느 폴더 아래에 만들지 parent_id 로 지정해야 합니다.")
        parent_id = roots[0]
    _folder_in_scope(parent_id, scope)
    existing = next(
        (f for f in scope.values() if f.parent_id == parent_id and f.name.strip().lower() == name.lower()), None
    )
    if existing is not None:
        write = _stage(db, token, "folder_create", existing.id, existing.name, key, payload_hash)
        return _finish(db, write, {**_folder_out(db, token, existing.id), "created": False})
    write = _stage(db, token, "folder_create", uuid.uuid4(), name, key, payload_hash)
    created = folders_api.create_folder(FolderCreate(name=name, parent_id=parent_id), db, _owner(db, token))
    write = db.merge(write)
    write.note_id = created.id
    return _finish(db, write, {**_folder_out(db, token, created.id), "created": True})


def update_folder(
    db: Session,
    token: AgentToken,
    *,
    key: str,
    folder_id: uuid.UUID,
    name: Optional[str] = None,
    parent_id: Optional[uuid.UUID] = None,
) -> dict:
    """폴더 이름 변경, 다른 허용 폴더 아래로 옮기기. 연결에 지정된 폴더 자체는 옮길 수 없다 (이름은 바꿀 수 있다)."""
    from app.routers import folders as folders_api
    from app.schemas import FolderUpdate

    if name is None and parent_id is None:
        raise HTTPException(status_code=422, detail="바꿀 것이 없습니다 (name, parent_id 중 하나 이상).")
    if name is not None:
        name = _folder_name(name)
    key, payload_hash, replay = _begin(
        db,
        token,
        key,
        {"op": "folder_update", "folder": str(folder_id), "name": name, "parent": str(parent_id) if parent_id else None},
    )
    if replay is not None:
        return replay
    scope = allowed_folders(db, token)
    folder = _folder_in_scope(folder_id, scope)
    fields: dict = {}
    if name is not None and name != folder.name:
        fields["name"] = name
    if parent_id is not None and parent_id != folder.parent_id:
        if folder.id in _root_ids(token):
            raise HTTPException(status_code=403, detail="이 연결에 지정된 폴더 자체는 옮길 수 없습니다.")
        _folder_in_scope(parent_id, scope)
        fields["parent_id"] = parent_id
    kind = "folder_move" if "parent_id" in fields else "folder_rename"
    write = _stage(db, token, kind, folder.id, folder.name, key, payload_hash)
    updated_links = None
    if fields:
        result = folders_api.update_folder(FolderUpdate(**fields), str(folder.id), db, _owner(db, token))
        updated_links = result.updated_link_note_count
    return _finish(db, write, {**_folder_out(db, token, folder_id), "updated_link_note_count": updated_links})


def delete_folder(db: Session, token: AgentToken, *, key: str, folder_id: uuid.UUID) -> dict:
    """빈 폴더를 지운다. 노트나 하위 폴더가 남아 있으면 거절한다 (앱에서 폴더를 지우면 안의 것이
    최상위로 나오는데, 그러면 허용 폴더 밖으로 나가게 된다). 연결에 지정된 폴더 자체는 지울 수 없다."""
    from app.routers import folders as folders_api

    key, payload_hash, replay = _begin(db, token, key, {"op": "folder_delete", "folder": str(folder_id)})
    if replay is not None:
        return replay
    scope = allowed_folders(db, token)
    folder = _folder_in_scope(folder_id, scope)
    if folder.id in _root_ids(token):
        raise HTTPException(status_code=403, detail="이 연결에 지정된 폴더 자체는 지울 수 없습니다.")
    has_children = any(f.parent_id == folder.id for f in scope.values())
    has_notes = db.execute(
        select(Note.id).where(Note.user_id == token.user_id, Note.folder_id == folder.id, Note.deleted_at.is_(None)).limit(1)
    ).first()
    if has_children or has_notes:
        raise HTTPException(
            status_code=409, detail="폴더가 비어 있지 않습니다. 안의 노트와 하위 폴더를 먼저 옮기거나 지우세요."
        )
    name = folder.name
    write = _stage(db, token, "folder_delete", folder.id, name, key, payload_hash)
    folders_api.delete_folder(str(folder.id), db, _owner(db, token))
    return _finish(db, write, {"id": str(folder_id), "name": name, "deleted": True})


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
    else:
        raise HTTPException(
            status_code=400,
            detail="이 기록은 여기서 취소할 수 없습니다. 고친 글은 그 노트의 버전 기록에서, 지운 노트는 휴지통에서 되돌릴 수 있습니다.",
        )
    write.undone_at = datetime.now(timezone.utc)
    db.commit()
    db.refresh(write)
    return write
