"""MCP 입구 — AI 앱(Claude, ChatGPT)이 붙는 주소. `/api/agent/v1` 을 감싼 얇은 층이다.

도구는 셋(찾기·만들기·이어 쓰기)이고, 각 도구는 HTTPS API 와 같은 함수(services/agent.py)를
같은 기록·제한(run_logged)을 거쳐 부른다. 저장 로직은 여기에 없다.

전송은 Streamable HTTP 의 가장 단순한 형태다: 클라이언트가 JSON-RPC 요청을 POST 하면 JSON 한
덩어리로 답한다. 서버가 먼저 보낼 것이 없으므로 GET(SSE 스트림)은 405 로 거절하고, 세션도
두지 않는다 (요청마다 토큰으로 판단한다).

인증: `Authorization: Bearer` 에 AI 토큰(cma_…) 또는 OAuth 접근 토큰(cmo_…). 없거나 틀리면 401 과
함께 OAuth 메타데이터 위치를 알려 준다 (routers/oauth.py).
"""
from __future__ import annotations

import json
import uuid
from typing import Annotated, Any, Optional

from fastapi import APIRouter, Depends, Header, HTTPException, Request
from fastapi.responses import JSONResponse, Response
from sqlalchemy.orm import Session

from app.database import get_db
from app.models import AgentToken
from app.routers.agent import bearer_value, run_logged
from app.routers.oauth import public_base_url
from app.services import agent as agent_service

router = APIRouter(tags=["mcp"])

Db = Annotated[Session, Depends(get_db)]

SUPPORTED_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"]

INSTRUCTIONS = (
    "Cloud Memo: the user's personal notes. You can only find notes, create a new note, and append to the "
    "end of an existing note, and only inside the folders this connection was given. You cannot edit, delete "
    "or move existing text. Every write needs a request_id that is unique per intended write; if you retry "
    "the same write, reuse the same request_id so it is not written twice. To continue an existing note, call "
    "find_notes first and append to the note it returns; do not create a second note with the same title."
)

TOOLS: list[dict[str, Any]] = [
    {
        "name": "find_notes",
        "title": "Find notes",
        "description": (
            "List notes in the folders this connection may use, newest first, optionally filtered by title. "
            "Returns id, title, folder path, revision and the last 500 characters of each note. Also returns the "
            "folders you may write to."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "query": {"type": "string", "description": "Text the title must contain. Empty lists recent notes."},
                "folder_id": {"type": "string", "description": "Limit to one allowed folder (id from `folders`)."},
                "limit": {"type": "integer", "minimum": 1, "maximum": 50, "default": 20},
            },
            "additionalProperties": False,
        },
        "annotations": {"readOnlyHint": True, "openWorldHint": False},
    },
    {
        "name": "create_note",
        "title": "Create note",
        "description": (
            "Create a new note. If the title already exists in that folder a number is added to the title. "
            "Content is Markdown."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "title": {"type": "string"},
                "content": {"type": "string", "description": "Markdown body."},
                "folder_id": {
                    "type": "string",
                    "description": "Folder to create in. May be omitted when the connection has exactly one folder.",
                },
                "tags": {"type": "array", "items": {"type": "string"}, "description": "Tag names."},
                "request_id": {
                    "type": "string",
                    "description": "Unique id for this write. Reuse it when retrying the same write.",
                },
            },
            "required": ["title", "content", "request_id"],
            "additionalProperties": False,
        },
        "annotations": {"readOnlyHint": False, "destructiveHint": False, "idempotentHint": True, "openWorldHint": False},
    },
    {
        "name": "append_to_note",
        "title": "Append to note",
        "description": (
            "Add Markdown text to the end of an existing note. Existing text is never changed, and what the "
            "user is typing in that note at the same time is kept."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "note_id": {"type": "string", "description": "Note id from find_notes or create_note."},
                "content": {"type": "string", "description": "Markdown text to add at the end."},
                "request_id": {
                    "type": "string",
                    "description": "Unique id for this write. Reuse it when retrying the same write.",
                },
            },
            "required": ["note_id", "content", "request_id"],
            "additionalProperties": False,
        },
        "annotations": {"readOnlyHint": False, "destructiveHint": False, "idempotentHint": True, "openWorldHint": False},
    },
]


def _error(request_id: Any, code: int, message: str) -> dict:
    return {"jsonrpc": "2.0", "id": request_id, "error": {"code": code, "message": message}}


def _result(request_id: Any, result: dict) -> dict:
    return {"jsonrpc": "2.0", "id": request_id, "result": result}


def _optional_uuid(value: Any, field: str) -> Optional[uuid.UUID]:
    if value is None or value == "":
        return None
    try:
        return uuid.UUID(str(value))
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=f"{field} 가 올바른 id 가 아닙니다.") from exc


def _call_tool(db: Session, token: AgentToken, name: str, args: dict) -> dict:
    """도구 하나를 실행한다. 거절은 예외가 아니라 isError 결과로 돌려준다 (모델이 읽고 고칠 수 있게)."""
    try:
        if name == "find_notes":
            folder_id = _optional_uuid(args.get("folder_id"), "folder_id")
            limit = int(args.get("limit") or 20)
            payload: Any = run_logged(
                db,
                token,
                "find",
                lambda: {
                    "notes": agent_service.find_notes(
                        db, token, query=str(args.get("query") or ""), folder_id=folder_id, limit=limit
                    ),
                    "folders": agent_service.list_allowed_folders(db, token),
                },
            )
        elif name == "create_note":
            content = str(args.get("content") or "")
            folder_id = _optional_uuid(args.get("folder_id"), "folder_id")
            tags = args.get("tags") or []
            if not isinstance(tags, list):
                raise HTTPException(status_code=422, detail="tags 는 문자열 목록이어야 합니다.")
            payload = run_logged(
                db,
                token,
                "create",
                lambda: agent_service.create_note(
                    db,
                    token,
                    key=str(args.get("request_id") or ""),
                    title=str(args.get("title") or ""),
                    content=content,
                    folder_id=folder_id,
                    tags=[str(t) for t in tags],
                ),
                size=len(content),
            )
        elif name == "append_to_note":
            content = str(args.get("content") or "")
            note_id = _optional_uuid(args.get("note_id"), "note_id")
            if note_id is None:
                raise HTTPException(status_code=422, detail="note_id 가 필요합니다.")
            payload = run_logged(
                db,
                token,
                "append",
                lambda: agent_service.append_to_note(
                    db, token, key=str(args.get("request_id") or ""), note_id=note_id, content=content
                ),
                size=len(content),
                note_id=note_id,
            )
        else:
            return {"content": [{"type": "text", "text": f"Unknown tool: {name}"}], "isError": True}
    except HTTPException as exc:
        return {"content": [{"type": "text", "text": f"Refused ({exc.status_code}): {exc.detail}"}], "isError": True}
    return {
        "content": [{"type": "text", "text": json.dumps(payload, ensure_ascii=False)}],
        "structuredContent": payload,
        "isError": False,
    }


def _handle(db: Session, token: AgentToken, message: Any) -> Optional[dict]:
    if not isinstance(message, dict) or message.get("jsonrpc") != "2.0":
        return _error(None, -32600, "Invalid Request")
    method = message.get("method")
    request_id = message.get("id")
    # id 가 없으면 알림이다 — 답하지 않는다.
    if "id" not in message:
        return None
    if not isinstance(method, str):
        return _error(request_id, -32600, "Invalid Request")
    params = message.get("params") or {}
    if method == "initialize":
        wanted = params.get("protocolVersion") if isinstance(params, dict) else None
        version = wanted if wanted in SUPPORTED_VERSIONS else SUPPORTED_VERSIONS[0]
        return _result(
            request_id,
            {
                "protocolVersion": version,
                "capabilities": {"tools": {"listChanged": False}},
                "serverInfo": {"name": "cloud-memo", "title": "Cloud Memo", "version": "1.0.0"},
                "instructions": INSTRUCTIONS,
            },
        )
    if method == "ping":
        return _result(request_id, {})
    if method == "tools/list":
        return _result(request_id, {"tools": TOOLS})
    if method == "tools/call":
        if not isinstance(params, dict) or not isinstance(params.get("name"), str):
            return _error(request_id, -32602, "Invalid params")
        args = params.get("arguments") or {}
        if not isinstance(args, dict):
            return _error(request_id, -32602, "Invalid params")
        return _result(request_id, _call_tool(db, token, params["name"], args))
    return _error(request_id, -32601, f"Method not found: {method}")


def _unauthorized(request: Request) -> Response:
    base = public_base_url(request)
    return JSONResponse(
        status_code=401,
        content={"error": "invalid_token"},
        headers={"WWW-Authenticate": f'Bearer resource_metadata="{base}/.well-known/oauth-protected-resource"'},
    )


@router.post("/mcp")
async def mcp_post(request: Request, db: Db, authorization: Annotated[Optional[str], Header()] = None):
    token = agent_service.authenticate(db, bearer_value(authorization))
    if token is None:
        agent_service.record_auth_failure(db, "mcp-auth")
        return _unauthorized(request)
    try:
        message = json.loads(await request.body())
    except (ValueError, UnicodeDecodeError):
        return JSONResponse(status_code=400, content=_error(None, -32700, "Parse error"))
    if isinstance(message, list):
        replies = [reply for reply in (_handle(db, token, item) for item in message) if reply is not None]
        return JSONResponse(replies) if replies else Response(status_code=202)
    reply = _handle(db, token, message)
    return JSONResponse(reply) if reply is not None else Response(status_code=202)


@router.get("/mcp")
def mcp_get():
    """서버가 먼저 보낼 메시지가 없으므로 SSE 스트림은 열지 않는다."""
    return Response(status_code=405, headers={"Allow": "POST"})


@router.delete("/mcp")
def mcp_delete():
    return Response(status_code=405, headers={"Allow": "POST"})
