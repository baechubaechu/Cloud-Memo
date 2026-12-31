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
    "Cloud Memo: the user's personal notes. Inside the folders this connection was given (and their "
    "subfolders) you can find and read notes, create notes, append to them, edit them, rename them, move them "
    "between those folders, send them to the trash, and create, rename, move and delete folders. Some "
    "connections may also read notes outside those folders: find_notes and read_note mark each note and folder "
    "with writable true or false, and a note with writable false can be read but not changed. Anything not "
    "listed is not visible. Every change needs a request_id that is unique per intended change; "
    "if you retry the same change, reuse the same request_id so it is not applied twice. To add to an existing "
    "note, call find_notes first and prefer append_to_note; do not create a second note with the same title. "
    "To edit, call read_note and pass its revision as expected_revision; if the note changed in between you "
    "are told to read it again. The user can restore a trashed note for 30 days and can go back to the text "
    "before your edit from the note's version history. "
    "Notes are connected by [[links]], and those connections are the user's memory: read_note returns the notes it "
    "links to (links_to) and the notes that link to it (linked_from), so follow the relevant ones when you need "
    "context. When you write a note meant to be kept (a summary, a reflection, a record), first call find_notes with "
    "any_of set to its main names and concepts, read the promising results, and link the ones that are really "
    "related with a few words on why; a handful at most, none if nothing fits. Write links by copying the `link` "
    "value exactly, never from memory. Do not add links to notes the user wrote, or to lists and state notes with a "
    "fixed format, unless asked."
)

TOOLS: list[dict[str, Any]] = [
    {
        "name": "find_notes",
        "title": "Find notes",
        "description": (
            "List notes in the folders this connection may use, newest first, optionally filtered by text in "
            "the title or body. Returns id, title, folder path, tags, revision and the last 500 characters of each "
            "note (use read_note for the whole text), and `link`, the exact text that links to that note. Also "
            "returns the folders you may use. To find notes related to a subject, pass several words in any_of."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "query": {"type": "string", "description": "Text the title or body must contain. Empty lists recent notes."},
                "any_of": {
                    "type": "array",
                    "items": {"type": "string"},
                    "maxItems": agent_service.MAX_TERMS,
                    "description": (
                        "Names, concepts and synonyms, in each language the notes may use. Returns notes with at least "
                        "one of them, most related first, with the matching lines instead of the last characters."
                    ),
                },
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
            "Content is Markdown. Link to another note with the `link` value from find_notes or read_note. If the "
            "answer has unresolved_links, those links do not lead to one note you can see: fix them."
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
    {
        "name": "read_note",
        "title": "Read note",
        "description": (
            "Return the whole Markdown text of one note, with its title, folder, tags and revision. Also returns the "
            "notes it links to (links_to) and the notes that link to it (linked_from, newest first, with the line "
            "holding the link). Long lists are cut; the _total fields give the full counts."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {"note_id": {"type": "string"}},
            "required": ["note_id"],
            "additionalProperties": False,
        },
        "annotations": {"readOnlyHint": True, "openWorldHint": False},
    },
    {
        "name": "update_note",
        "title": "Edit, tag, rename or move note",
        "description": (
            "Change a note: replace its whole Markdown body (content), rename it (title), move it to another "
            "allowed folder (folder_id), and/or set its tags (tags). Pass the revision you last read as expected_revision; if the note changed "
            "since, nothing is changed and you must read it again. Links in other notes follow a rename or move. "
            "To only add text at the end, use append_to_note instead."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "note_id": {"type": "string"},
                "expected_revision": {"type": "integer", "description": "revision from read_note or find_notes."},
                "title": {"type": "string", "description": "New title. Omit to keep."},
                "content": {"type": "string", "description": "New full Markdown body. Omit to keep."},
                "folder_id": {"type": "string", "description": "Allowed folder to move the note to. Omit to keep."},
                "tags": {
                    "type": "array",
                    "items": {"type": "string"},
                    "description": (
                        "The note's full tag list after the change: include the current tags you want to keep. "
                        "New names are created. An empty list removes all tags. Omit to keep the tags as they are."
                    ),
                },
                "request_id": {"type": "string", "description": "Unique id for this change. Reuse it when retrying."},
            },
            "required": ["note_id", "expected_revision", "request_id"],
            "additionalProperties": False,
        },
        "annotations": {"readOnlyHint": False, "destructiveHint": True, "idempotentHint": True, "openWorldHint": False},
    },
    {
        "name": "delete_note",
        "title": "Move note to trash",
        "description": "Send a note to the trash. The user can restore it for 30 days. You cannot delete permanently.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "note_id": {"type": "string"},
                "request_id": {"type": "string", "description": "Unique id for this change. Reuse it when retrying."},
            },
            "required": ["note_id", "request_id"],
            "additionalProperties": False,
        },
        "annotations": {"readOnlyHint": False, "destructiveHint": True, "idempotentHint": True, "openWorldHint": False},
    },
    {
        "name": "create_folder",
        "title": "Create folder",
        "description": (
            "Create a subfolder under an allowed folder. If a folder with that name already exists there, it is "
            "returned instead."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "name": {"type": "string"},
                "parent_id": {
                    "type": "string",
                    "description": "Allowed folder to create under. May be omitted when the connection has exactly one folder.",
                },
                "request_id": {"type": "string", "description": "Unique id for this change. Reuse it when retrying."},
            },
            "required": ["name", "request_id"],
            "additionalProperties": False,
        },
        "annotations": {"readOnlyHint": False, "destructiveHint": False, "idempotentHint": True, "openWorldHint": False},
    },
    {
        "name": "update_folder",
        "title": "Rename or move folder",
        "description": (
            "Rename a folder (name) and/or move it under another allowed folder (parent_id). The folders this "
            "connection was given can be renamed but not moved. Links in notes follow the change."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "folder_id": {"type": "string"},
                "name": {"type": "string", "description": "New name. Omit to keep."},
                "parent_id": {"type": "string", "description": "Allowed folder to move it under. Omit to keep."},
                "request_id": {"type": "string", "description": "Unique id for this change. Reuse it when retrying."},
            },
            "required": ["folder_id", "request_id"],
            "additionalProperties": False,
        },
        "annotations": {"readOnlyHint": False, "destructiveHint": True, "idempotentHint": True, "openWorldHint": False},
    },
    {
        "name": "delete_folder",
        "title": "Delete empty folder",
        "description": (
            "Delete a folder that has no notes and no subfolders. Move or trash its contents first. The folders "
            "this connection was given cannot be deleted."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "folder_id": {"type": "string"},
                "request_id": {"type": "string", "description": "Unique id for this change. Reuse it when retrying."},
            },
            "required": ["folder_id", "request_id"],
            "additionalProperties": False,
        },
        "annotations": {"readOnlyHint": False, "destructiveHint": True, "idempotentHint": True, "openWorldHint": False},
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


def _required_uuid(value: Any, field: str) -> uuid.UUID:
    parsed = _optional_uuid(value, field)
    if parsed is None:
        raise HTTPException(status_code=422, detail=f"{field} 가 필요합니다.")
    return parsed


def _word_list(value: Any) -> Any:
    """도구 목록을 예전에 받아 둔 AI 앱은 새 인자의 형식을 몰라 목록을 글자로 보낸다 ('["니체", "도겐"]'). 그것도 받는다."""
    if not isinstance(value, str):
        return value
    try:
        parsed = json.loads(value)
    except ValueError:
        parsed = None
    return parsed if isinstance(parsed, list) else value.split(",")


def _call_tool(db: Session, token: AgentToken, name: str, args: dict) -> dict:
    """도구 하나를 실행한다. 거절은 예외가 아니라 isError 결과로 돌려준다 (모델이 읽고 고칠 수 있게)."""
    try:
        if name == "find_notes":
            folder_id = _optional_uuid(args.get("folder_id"), "folder_id")
            limit = int(args.get("limit") or 20)
            any_of = _word_list(args.get("any_of"))
            if any_of is not None and not (isinstance(any_of, list) and all(isinstance(t, str) for t in any_of)):
                raise HTTPException(status_code=422, detail="any_of 는 문자열 목록이어야 합니다.")
            payload: Any = run_logged(
                db,
                token,
                "find",
                lambda: {
                    "notes": agent_service.find_notes(
                        db, token, query=str(args.get("query") or ""), any_of=any_of, folder_id=folder_id, limit=limit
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
        elif name == "read_note":
            note_id = _required_uuid(args.get("note_id"), "note_id")
            payload = run_logged(db, token, "read", lambda: agent_service.read_note(db, token, note_id), note_id=note_id)
        elif name == "update_note":
            note_id = _required_uuid(args.get("note_id"), "note_id")
            folder_id = _optional_uuid(args.get("folder_id"), "folder_id")
            revision = args.get("expected_revision")
            if revision is not None and (isinstance(revision, bool) or not isinstance(revision, int)):
                raise HTTPException(status_code=422, detail="expected_revision 은 정수여야 합니다.")
            new_tags = args.get("tags")
            if new_tags is not None and not (isinstance(new_tags, list) and all(isinstance(t, str) for t in new_tags)):
                raise HTTPException(status_code=422, detail="tags 는 문자열 목록이어야 합니다.")
            new_title = None if args.get("title") is None else str(args["title"])
            new_content = None if args.get("content") is None else str(args["content"])
            payload = run_logged(
                db,
                token,
                "update",
                lambda: agent_service.update_note(
                    db,
                    token,
                    key=str(args.get("request_id") or ""),
                    note_id=note_id,
                    expected_revision=revision,
                    title=new_title,
                    content=new_content,
                    folder_id=folder_id,
                    tags=new_tags,
                ),
                size=len(new_content or ""),
                note_id=note_id,
            )
        elif name == "delete_note":
            note_id = _required_uuid(args.get("note_id"), "note_id")
            payload = run_logged(
                db,
                token,
                "trash",
                lambda: agent_service.trash_note(db, token, key=str(args.get("request_id") or ""), note_id=note_id),
                note_id=note_id,
            )
        elif name == "create_folder":
            parent_id = _optional_uuid(args.get("parent_id"), "parent_id")
            payload = run_logged(
                db,
                token,
                "folder_create",
                lambda: agent_service.create_folder(
                    db, token, key=str(args.get("request_id") or ""), name=str(args.get("name") or ""), parent_id=parent_id
                ),
            )
        elif name == "update_folder":
            folder_id = _required_uuid(args.get("folder_id"), "folder_id")
            parent_id = _optional_uuid(args.get("parent_id"), "parent_id")
            new_name = None if args.get("name") is None else str(args["name"])
            payload = run_logged(
                db,
                token,
                "folder_update",
                lambda: agent_service.update_folder(
                    db, token, key=str(args.get("request_id") or ""), folder_id=folder_id, name=new_name, parent_id=parent_id
                ),
            )
        elif name == "delete_folder":
            folder_id = _required_uuid(args.get("folder_id"), "folder_id")
            payload = run_logged(
                db,
                token,
                "folder_delete",
                lambda: agent_service.delete_folder(db, token, key=str(args.get("request_id") or ""), folder_id=folder_id),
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
