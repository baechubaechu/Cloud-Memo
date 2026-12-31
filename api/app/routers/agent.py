"""AI 입구 (HTTPS API) 와, 사용자가 AI 연결을 관리하는 화면용 API.

AI 쪽 — `Authorization: Bearer <AI 토큰>`:
    GET    /api/agent/v1/folders               쓸 수 있는 폴더
    POST   /api/agent/v1/folders               하위 폴더 만들기
    PATCH  /api/agent/v1/folders/{id}          폴더 이름 변경·옮기기
    DELETE /api/agent/v1/folders/{id}          빈 폴더 지우기
    GET    /api/agent/v1/notes                 허용 폴더 안에서 제목·본문으로 찾기 (끝부분만 돌려준다)
    POST   /api/agent/v1/notes                 새 노트
    GET    /api/agent/v1/notes/{id}            노트 전체 읽기
    PATCH  /api/agent/v1/notes/{id}            고치기·이름 변경·옮기기 (expected_revision 필수)
    DELETE /api/agent/v1/notes/{id}            휴지통으로
    POST   /api/agent/v1/notes/{id}/append     끝에 이어 쓰기
  바꾸는 요청은 모두 Idempotency-Key 가 필수다. 허용 폴더 밖과 완전 삭제는 주소 자체가 없다.

사용자 쪽 — 앱 로그인 토큰:
    GET/POST /api/agent-tokens, PATCH/DELETE /api/agent-tokens/{id}
    GET /api/agent-writes, POST /api/agent-writes/{id}/undo
    GET /api/agent-log
"""
from __future__ import annotations

import uuid
from datetime import datetime, timezone
from typing import Annotated, Callable, Optional, TypeVar

from fastapi import APIRouter, Depends, Header, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from app.database import get_db
from app.deps import CurrentUser
from app.models import AgentLog, AgentToken, AgentWrite, Folder, OAuthToken
from app.services import agent as agent_service, vault

router = APIRouter(tags=["agent"])

Db = Annotated[Session, Depends(get_db)]
T = TypeVar("T")


def _uid(raw: str) -> uuid.UUID:
    try:
        return uuid.UUID(raw)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail="Invalid UUID") from exc


# ---------------- AI 쪽 ----------------


def bearer_value(authorization: Optional[str]) -> str:
    if not authorization or not authorization.lower().startswith("bearer "):
        return ""
    return authorization[7:].strip()


def current_agent(db: Db, authorization: Annotated[Optional[str], Header()] = None) -> AgentToken:
    token = agent_service.authenticate(db, bearer_value(authorization))
    if token is None:
        agent_service.record_auth_failure(db)
        raise HTTPException(status_code=401, detail="Invalid or revoked token", headers={"WWW-Authenticate": "Bearer"})
    return token


Agent = Annotated[AgentToken, Depends(current_agent)]


def run_logged(
    db: Session,
    token: AgentToken,
    action: str,
    fn: Callable[[], T],
    *,
    size: int = 0,
    note_id: Optional[uuid.UUID] = None,
) -> T:
    """요청 수 제한을 확인하고, 결과(성공·거절)를 기록한다. REST 와 MCP 가 같이 쓴다."""
    token_id = token.id
    try:
        agent_service.check_rate(token_id)
        result = fn()
    except HTTPException as exc:
        agent_service.record(db, token_id, action, exc.status_code, note_id=note_id, size=size, detail=str(exc.detail))
        raise
    written = note_id
    if isinstance(result, dict) and result.get("id"):
        written = uuid.UUID(result["id"])
    detail = "replayed" if isinstance(result, dict) and result.get("replayed") else ""
    agent_service.record(db, token_id, action, 200, note_id=written, size=size, detail=detail)
    return result


class AgentNoteCreate(BaseModel):
    title: str = Field(default="", max_length=agent_service.MAX_TITLE_CHARS)
    content: str = ""
    folder_id: Optional[uuid.UUID] = None
    tags: list[str] = Field(default_factory=list)


class AgentAppend(BaseModel):
    content: str


@router.get("/agent/v1/folders")
def agent_folders(db: Db, agent: Agent):
    return run_logged(db, agent, "folders", lambda: agent_service.list_allowed_folders(db, agent))


@router.get("/agent/v1/notes")
def agent_find_notes(
    db: Db,
    agent: Agent,
    q: str = Query(default="", max_length=200),
    any_of: Annotated[Optional[list[str]], Query()] = None,
    folder_id: Optional[uuid.UUID] = None,
    limit: int = Query(default=20, ge=1, le=50),
):
    return run_logged(
        db,
        agent,
        "find",
        lambda: agent_service.find_notes(db, agent, query=q, any_of=any_of, folder_id=folder_id, limit=limit),
    )


@router.post("/agent/v1/notes")
def agent_create_note(
    body: AgentNoteCreate,
    db: Db,
    agent: Agent,
    idempotency_key: Annotated[Optional[str], Header()] = None,
):
    return run_logged(
        db,
        agent,
        "create",
        lambda: agent_service.create_note(
            db,
            agent,
            key=idempotency_key or "",
            title=body.title,
            content=body.content,
            folder_id=body.folder_id,
            tags=body.tags,
        ),
        size=len(body.content),
    )


@router.post("/agent/v1/notes/{note_id}/append")
def agent_append(
    note_id: str,
    body: AgentAppend,
    db: Db,
    agent: Agent,
    idempotency_key: Annotated[Optional[str], Header()] = None,
):
    nid = _uid(note_id)
    return run_logged(
        db,
        agent,
        "append",
        lambda: agent_service.append_to_note(db, agent, key=idempotency_key or "", note_id=nid, content=body.content),
        size=len(body.content),
        note_id=nid,
    )


class AgentNoteUpdate(BaseModel):
    expected_revision: Optional[int] = None
    title: Optional[str] = Field(default=None, max_length=agent_service.MAX_TITLE_CHARS)
    content: Optional[str] = None
    folder_id: Optional[uuid.UUID] = None
    # 없으면 그대로, 빈 목록이면 모두 떼기.
    tags: Optional[list[str]] = None


class AgentFolderCreate(BaseModel):
    name: str
    parent_id: Optional[uuid.UUID] = None


class AgentFolderUpdate(BaseModel):
    name: Optional[str] = None
    parent_id: Optional[uuid.UUID] = None


IdempotencyKey = Annotated[Optional[str], Header()]


@router.get("/agent/v1/notes/{note_id}")
def agent_read_note(note_id: str, db: Db, agent: Agent):
    nid = _uid(note_id)
    return run_logged(db, agent, "read", lambda: agent_service.read_note(db, agent, nid), note_id=nid)


@router.patch("/agent/v1/notes/{note_id}")
def agent_update_note(note_id: str, body: AgentNoteUpdate, db: Db, agent: Agent, idempotency_key: IdempotencyKey = None):
    nid = _uid(note_id)
    return run_logged(
        db,
        agent,
        "update",
        lambda: agent_service.update_note(
            db,
            agent,
            key=idempotency_key or "",
            note_id=nid,
            expected_revision=body.expected_revision,
            title=body.title,
            content=body.content,
            folder_id=body.folder_id,
            tags=body.tags,
        ),
        size=len(body.content or ""),
        note_id=nid,
    )


@router.delete("/agent/v1/notes/{note_id}")
def agent_trash_note(note_id: str, db: Db, agent: Agent, idempotency_key: IdempotencyKey = None):
    nid = _uid(note_id)
    return run_logged(
        db, agent, "trash", lambda: agent_service.trash_note(db, agent, key=idempotency_key or "", note_id=nid), note_id=nid
    )


@router.post("/agent/v1/folders")
def agent_create_folder(body: AgentFolderCreate, db: Db, agent: Agent, idempotency_key: IdempotencyKey = None):
    return run_logged(
        db,
        agent,
        "folder_create",
        lambda: agent_service.create_folder(db, agent, key=idempotency_key or "", name=body.name, parent_id=body.parent_id),
    )


@router.patch("/agent/v1/folders/{folder_id}")
def agent_update_folder(
    folder_id: str, body: AgentFolderUpdate, db: Db, agent: Agent, idempotency_key: IdempotencyKey = None
):
    fid = _uid(folder_id)
    return run_logged(
        db,
        agent,
        "folder_update",
        lambda: agent_service.update_folder(
            db, agent, key=idempotency_key or "", folder_id=fid, name=body.name, parent_id=body.parent_id
        ),
    )


@router.delete("/agent/v1/folders/{folder_id}")
def agent_delete_folder(folder_id: str, db: Db, agent: Agent, idempotency_key: IdempotencyKey = None):
    fid = _uid(folder_id)
    return run_logged(
        db, agent, "folder_delete", lambda: agent_service.delete_folder(db, agent, key=idempotency_key or "", folder_id=fid)
    )


# ---------------- 사용자 쪽: AI 연결 관리 ----------------


class AgentTokenCreate(BaseModel):
    name: str = Field(min_length=1, max_length=128)
    folder_ids: list[uuid.UUID] = Field(min_length=1, max_length=50)
    # 켜면 잠긴 폴더를 뺀 모든 노트를 읽을 수 있다 (쓰기는 folder_ids 안에서만).
    read_all: bool = False


def _token_out(token: AgentToken) -> dict:
    return {
        "id": str(token.id),
        "name": token.name,
        "folder_ids": [str(f) for f in (token.allowed_folder_ids or [])],
        "read_all": bool(token.read_all),
        "created_at": token.created_at.isoformat() if token.created_at else None,
        "last_used_at": token.last_used_at.isoformat() if token.last_used_at else None,
        "revoked_at": token.revoked_at.isoformat() if token.revoked_at else None,
    }


@router.get("/agent-tokens")
def list_tokens(db: Db, me: CurrentUser):
    rows = db.scalars(select(AgentToken).where(AgentToken.user_id == me.id).order_by(AgentToken.created_at.desc()))
    return [_token_out(t) for t in rows]


@router.post("/agent-tokens")
def create_token(body: AgentTokenCreate, db: Db, me: CurrentUser):
    """AI 연결을 만든다. 토큰 원문은 이 응답에서 한 번만 보여 준다 (서버에는 해시만 남는다)."""
    name = body.name.strip()
    if not name:
        raise HTTPException(status_code=400, detail="연결 이름을 입력해 주세요.")
    for folder_id in body.folder_ids:
        folder = db.get(Folder, folder_id)
        if folder is None or folder.user_id != me.id or folder.deleted_at is not None:
            raise HTTPException(status_code=404, detail="허용할 폴더를 찾을 수 없습니다.")
    secret = agent_service.new_token()
    token = AgentToken(
        user_id=me.id,
        name=name,
        token_hash=agent_service.hash_secret(secret),
        allowed_folder_ids=[str(f) for f in dict.fromkeys(body.folder_ids)],
        read_all=body.read_all,
        vault=vault.lockbox(secret, vault.current_key()),
    )
    db.add(token)
    db.commit()
    db.refresh(token)
    return {**_token_out(token), "token": secret}


class AgentTokenUpdate(BaseModel):
    name: Optional[str] = Field(default=None, min_length=1, max_length=128)
    folder_ids: Optional[list[uuid.UUID]] = Field(default=None, min_length=1, max_length=50)
    read_all: Optional[bool] = None


@router.patch("/agent-tokens/{token_id}")
def update_token(token_id: str, body: AgentTokenUpdate, db: Db, me: CurrentUser):
    """연결의 이름이나 허용 폴더를 바꾼다. 토큰과 OAuth 연결은 그대로라 AI 앱에서 다시 연결할 필요가 없고,
    다음 요청부터 새 폴더 범위가 적용된다."""
    token = db.get(AgentToken, _uid(token_id))
    if token is None or token.user_id != me.id:
        raise HTTPException(status_code=404, detail="Not found")
    if token.revoked_at is not None:
        raise HTTPException(status_code=409, detail="끊은 연결은 바꿀 수 없습니다. 새 연결을 만들어 주세요.")
    if body.name is not None:
        name = body.name.strip()
        if not name:
            raise HTTPException(status_code=400, detail="연결 이름을 입력해 주세요.")
        token.name = name
    if body.folder_ids is not None:
        for folder_id in body.folder_ids:
            folder = db.get(Folder, folder_id)
            if folder is None or folder.user_id != me.id or folder.deleted_at is not None:
                raise HTTPException(status_code=404, detail="허용할 폴더를 찾을 수 없습니다.")
        token.allowed_folder_ids = [str(f) for f in dict.fromkeys(body.folder_ids)]
    if body.read_all is not None:
        token.read_all = body.read_all
    db.commit()
    db.refresh(token)
    return _token_out(token)


@router.delete("/agent-tokens/{token_id}")
def revoke_token(token_id: str, db: Db, me: CurrentUser):
    """연결을 끊는다 — 그 즉시 이 토큰과, 이 연결로 발급된 OAuth 토큰이 모두 거절된다."""
    token = db.get(AgentToken, _uid(token_id))
    if token is None or token.user_id != me.id:
        raise HTTPException(status_code=404, detail="Not found")
    if token.revoked_at is None:
        token.revoked_at = datetime.now(timezone.utc)
    token.vault = None
    db.execute(delete(OAuthToken).where(OAuthToken.token_id == token.id))
    db.commit()
    db.refresh(token)
    return _token_out(token)


def _write_out(write: AgentWrite, names: dict[uuid.UUID, str]) -> dict:
    return {
        "id": str(write.id),
        "token_id": str(write.token_id),
        "token_name": names.get(write.token_id, ""),
        "kind": write.kind,
        "note_id": str(write.note_id),
        "note_title": write.note_title,
        "excerpt": write.text.strip()[:300],
        "chars": len(write.text),
        "created_at": write.created_at.isoformat() if write.created_at else None,
        "undone_at": write.undone_at.isoformat() if write.undone_at else None,
    }


def _token_names(db: Session, user_id: uuid.UUID) -> dict[uuid.UUID, str]:
    return {t.id: t.name for t in db.scalars(select(AgentToken).where(AgentToken.user_id == user_id))}


@router.get("/agent-writes")
def list_writes(
    db: Db,
    me: CurrentUser,
    note_id: Optional[uuid.UUID] = None,
    limit: int = Query(default=100, ge=1, le=500),
):
    stmt = select(AgentWrite).where(AgentWrite.user_id == me.id)
    if note_id is not None:
        stmt = stmt.where(AgentWrite.note_id == note_id)
    rows = db.scalars(stmt.order_by(AgentWrite.created_at.desc()).limit(limit))
    names = _token_names(db, me.id)
    return [_write_out(w, names) for w in rows]


@router.post("/agent-writes/{write_id}/undo")
def undo_write(write_id: str, db: Db, me: CurrentUser):
    write = agent_service.undo_write(db, me, _uid(write_id))
    return _write_out(write, _token_names(db, me.id))


@router.get("/agent-log")
def list_log(db: Db, me: CurrentUser, limit: int = Query(default=100, ge=1, le=500)):
    names = _token_names(db, me.id)
    # 인증에 실패한 요청은 어느 연결인지 알 수 없어 token_id 가 비어 있다 — 그것도 함께 보여 준다.
    rows = db.scalars(
        select(AgentLog)
        .where(AgentLog.token_id.is_(None) | AgentLog.token_id.in_(list(names) or [uuid.uuid4()]))
        .order_by(AgentLog.id.desc())
        .limit(limit)
    )
    return [
        {
            "at": row.at.isoformat() if row.at else None,
            "token_name": names.get(row.token_id, "") if row.token_id else "",
            "action": row.action,
            "status": row.status,
            "note_id": str(row.note_id) if row.note_id else None,
            "size": row.size,
            "detail": vault.open_text(vault.current_key(), row.detail),
        }
        for row in rows
    ]
