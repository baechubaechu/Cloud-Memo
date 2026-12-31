"""OAuth 2.1 인가 서버 (작게) — 토큰을 직접 붙여 넣을 수 없는 AI 앱(ChatGPT 등)이 MCP 에 붙을 때 쓴다.

흐름
    1. AI 앱이 /mcp 에서 401 을 받고 메타데이터(/.well-known/…)를 읽는다.
    2. 스스로 클라이언트로 등록한다 (POST /oauth/register, 동적 등록).
    3. 사용자를 /oauth/authorize 로 보낸다. 사용자는 이름과 메모 비밀번호를 넣고, 어느 "AI 연결"의 권한을
       줄지 고른다. 권한(허용 폴더)은 그 연결의 것을 그대로 따른다 — 여기서 새 권한을 만들지 않는다.
    4. AI 앱이 받은 코드를 /oauth/token 에서 접근 토큰으로 바꾼다 (PKCE S256 필수).

앱에서 그 AI 연결을 끊으면 이 흐름으로 발급된 토큰도 그 즉시 모두 거절된다.
코드·토큰은 해시로만 저장하고 기록에 남기지 않는다.
"""
from __future__ import annotations

import base64
import hashlib
import html
import secrets
import uuid
from datetime import datetime, timedelta, timezone
from typing import Annotated, Optional
from urllib.parse import urlencode, urlparse

from fastapi import APIRouter, Depends, Form, HTTPException, Request
from fastapi.responses import HTMLResponse, JSONResponse
from pydantic import BaseModel, Field
from sqlalchemy import delete, func, select
from sqlalchemy.orm import Session

from app.config import settings
from app.database import get_db
from app.models import AgentToken, OAuthClient, OAuthCode, OAuthToken, User
from app.security import create_consent_ticket, read_consent_ticket, token_version_of
from app.services import encryption, vault
from app.services.agent import OAUTH_ACCESS_PREFIX, OAUTH_REFRESH_PREFIX, hash_secret
from app.services.throttle import check_login

router = APIRouter(tags=["oauth"])

Db = Annotated[Session, Depends(get_db)]

CODE_TTL = timedelta(minutes=5)
ACCESS_TTL = timedelta(hours=1)
MAX_CLIENTS = 200
SCOPES = ["notes", "offline_access"]


def public_base_url(request: Request) -> str:
    """밖에서 보이는 주소. 프록시(Caddy) 뒤에서는 전달된 Host·프로토콜을 쓴다."""
    if settings.public_base_url:
        return settings.public_base_url.rstrip("/")
    proto = request.headers.get("x-forwarded-proto", request.url.scheme).split(",")[0].strip()
    host = request.headers.get("x-forwarded-host", request.headers.get("host", request.url.netloc)).split(",")[0].strip()
    return f"{proto}://{host}"


# ---------------- 메타데이터 ----------------


@router.get("/.well-known/oauth-protected-resource")
@router.get("/.well-known/oauth-protected-resource/mcp")
def protected_resource(request: Request):
    base = public_base_url(request)
    return {
        "resource": f"{base}/mcp",
        "authorization_servers": [base],
        "bearer_methods_supported": ["header"],
        "scopes_supported": SCOPES,
        "resource_name": "Cloud Memo",
    }


@router.get("/.well-known/oauth-authorization-server")
@router.get("/.well-known/oauth-authorization-server/mcp")
def authorization_server(request: Request):
    base = public_base_url(request)
    return {
        "issuer": base,
        "authorization_endpoint": f"{base}/oauth/authorize",
        "token_endpoint": f"{base}/oauth/token",
        "registration_endpoint": f"{base}/oauth/register",
        "response_types_supported": ["code"],
        "grant_types_supported": ["authorization_code", "refresh_token"],
        "code_challenge_methods_supported": ["S256"],
        "token_endpoint_auth_methods_supported": ["none"],
        "scopes_supported": SCOPES,
    }


# ---------------- 클라이언트 등록 ----------------


class ClientRegistration(BaseModel):
    redirect_uris: list[str] = Field(min_length=1, max_length=10)
    client_name: str = Field(default="", max_length=200)


def _redirect_allowed(uri: str) -> bool:
    parsed = urlparse(uri)
    if parsed.fragment or not parsed.netloc:
        return False
    if parsed.scheme == "https":
        return True
    return parsed.scheme == "http" and parsed.hostname in {"localhost", "127.0.0.1"}


@router.post("/oauth/register", status_code=201)
def register_client(body: ClientRegistration, db: Db):
    """AI 앱이 스스로 등록한다. 등록만으로는 아무 권한도 없다 — 사용자의 승인이 있어야 토큰이 나온다."""
    for uri in body.redirect_uris:
        if not _redirect_allowed(uri):
            raise HTTPException(status_code=400, detail={"error": "invalid_redirect_uri"})
    # 누구나 부를 수 있는 주소라 개수를 묶어 둔다. 넘치면 토큰이 없는(쓰이지 않는) 오래된 것부터 지운다.
    count = db.scalar(select(func.count()).select_from(OAuthClient)) or 0
    if count >= MAX_CLIENTS:
        used = select(OAuthToken.client_id)
        stale = db.scalars(
            select(OAuthClient.client_id)
            .where(OAuthClient.client_id.not_in(used))
            .order_by(OAuthClient.created_at)
            .limit(count - MAX_CLIENTS + 1)
        ).all()
        if not stale:
            raise HTTPException(status_code=429, detail={"error": "too_many_clients"})
        db.execute(delete(OAuthClient).where(OAuthClient.client_id.in_(stale)))
    client = OAuthClient(
        client_id=secrets.token_urlsafe(24),
        client_name=body.client_name.strip()[:200],
        redirect_uris=list(dict.fromkeys(body.redirect_uris)),
    )
    db.add(client)
    db.commit()
    return {
        "client_id": client.client_id,
        "client_name": client.client_name,
        "redirect_uris": client.redirect_uris,
        "token_endpoint_auth_method": "none",
        "grant_types": ["authorization_code", "refresh_token"],
        "response_types": ["code"],
    }


# ---------------- 사용자 승인 화면 ----------------

_PAGE = """<!doctype html>
<html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Cloud Memo — AI 연결 승인</title>{refresh}
<style>
body{{margin:0;min-height:100vh;display:grid;place-items:center;background:#fbfaf8;color:#101727;
font-family:"Pretendard Variable",Pretendard,-apple-system,"Segoe UI",sans-serif}}
main{{width:min(92vw,420px);background:#fff;border:1px solid rgba(16,23,39,.12);border-radius:16px;padding:28px}}
h1{{font-size:20px;margin:0 0 6px}} p{{font-size:14px;line-height:1.6;color:rgba(16,23,39,.7);margin:6px 0}}
label{{display:block;font-size:13px;font-weight:600;margin:16px 0 6px}}
input,select{{width:100%;box-sizing:border-box;border:1px solid rgba(16,23,39,.2);border-radius:10px;padding:9px 10px;font-size:15px}}
button{{margin-top:20px;width:100%;height:44px;border:0;border-radius:10px;background:#101727;color:#fff;font-size:14px;font-weight:600}}
.err{{color:#b91c1c}} code{{font-size:12px;word-break:break-all}} a{{color:#0369a1}}
</style></head><body><main>{body}</main></body></html>"""


def _page(body: str, *, status: int = 200, refresh_to: Optional[str] = None) -> HTMLResponse:
    refresh = f'<meta http-equiv="refresh" content="0;url={html.escape(refresh_to, quote=True)}">' if refresh_to else ""
    return HTMLResponse(_PAGE.format(body=body, refresh=refresh), status_code=status, headers={"Cache-Control": "no-store"})


def _check_authorize_request(
    db: Session, client_id: str, redirect_uri: str, response_type: str, code_challenge: str, code_challenge_method: str
) -> OAuthClient:
    client = db.get(OAuthClient, client_id) if client_id else None
    # 등록되지 않은 앱이나 주소로는 절대 돌려보내지 않는다 (코드가 엉뚱한 곳으로 가지 않게).
    if client is None or redirect_uri not in (client.redirect_uris or []):
        raise HTTPException(status_code=400, detail="등록되지 않은 앱이거나 돌아갈 주소가 등록된 것과 다릅니다.")
    if response_type != "code" or not code_challenge or code_challenge_method != "S256":
        raise HTTPException(status_code=400, detail="지원하지 않는 요청입니다 (code + PKCE S256 만 받습니다).")
    return client


def _intro(client: OAuthClient, fields: dict[str, str], error: str) -> str:
    name = html.escape(client.client_name or "이름 없는 앱")
    host = html.escape(urlparse(fields["redirect_uri"]).netloc)
    message = f'<p class="err">{html.escape(error)}</p>' if error else ""
    return f"<h1>AI 연결 승인</h1><p><b>{name}</b> ({host}) 이(가) 내 메모에 연결하려고 합니다.</p>{message}"


def _form(fields: dict[str, str], body: str, button: str) -> str:
    hidden = "".join(
        f'<input type="hidden" name="{html.escape(k)}" value="{html.escape(v, quote=True)}">' for k, v in fields.items()
    )
    return (
        f'<form method="post" action="/oauth/authorize">{hidden}{body}<button type="submit">{button}</button></form>'
        "<p>승인하지 않으려면 이 창을 닫으세요. 나중에 메모 앱의 「AI 연결」에서 언제든 끊을 수 있습니다.</p>"
    )


def _login_page(client: OAuthClient, fields: dict[str, str], error: str = "", status: int = 200, name: str = "") -> HTMLResponse:
    """1단계: 누구인지 확인한다. 그 전에는 어떤 연결이 있는지 보여 주지 않는다."""
    return _page(
        _intro(client, fields, error)
        + _form(
            fields,
            '<label for="username">이름</label>'
            f'<input id="username" name="username" autocomplete="username" value="{html.escape(name, quote=True)}">'
            "<p>이 서버의 주인은 비워 두어도 됩니다.</p>"
            '<label for="password">메모 비밀번호</label>'
            '<input id="password" name="password" type="password" autocomplete="current-password" required>',
            "계속",
        ),
        status=status,
    )


def _connection_page(db: Session, client: OAuthClient, fields: dict[str, str], user: User, key: Optional[bytes], error: str = "", status: int = 200) -> HTMLResponse:
    """2단계: 그 사람의 연결 가운데 하나를 고른다."""
    connections = db.scalars(
        select(AgentToken)
        .where(AgentToken.user_id == user.id, AgentToken.revoked_at.is_(None))
        .order_by(AgentToken.created_at.desc())
    ).all()
    if not connections:
        return _page(
            _intro(client, fields, "먼저 메모 앱의 「AI 연결」에서 연결을 하나 만들고 쓸 수 있는 폴더를 정해 주세요. 그다음 AI 앱에서 다시 연결하세요."),
            status=status,
        )
    options = "".join(
        f'<option value="{t.id}">{html.escape(t.name)} — 폴더 {len(t.allowed_folder_ids or [])}곳</option>' for t in connections
    )
    ticket = create_consent_ticket(str(user.id), _request_key(fields), token_version=token_version_of(user.meta), vault_key=vault.for_token(key, str(user.id)))
    return _page(
        _intro(client, fields, error)
        + "<p>고른 연결에 정해 둔 폴더 안에서 노트를 읽고, 쓰고, 고칠 수 있게 됩니다.</p>"
        + _form(
            {**fields, "ticket": ticket},
            f'<label for="connection">어느 AI 연결의 권한을 줄까요</label><select id="connection" name="connection">{options}</select>',
            "승인",
        ),
        status=status,
    )


def _request_key(fields: dict[str, str]) -> str:
    return hash_secret("\n".join((fields["client_id"], fields["redirect_uri"], fields["code_challenge"])))


@router.get("/oauth/authorize")
def authorize_page(
    db: Db,
    client_id: str = "",
    redirect_uri: str = "",
    response_type: str = "",
    code_challenge: str = "",
    code_challenge_method: str = "",
    state: str = "",
    scope: str = "",
):
    client = _check_authorize_request(db, client_id, redirect_uri, response_type, code_challenge, code_challenge_method)
    fields = {
        "client_id": client_id,
        "redirect_uri": redirect_uri,
        "response_type": response_type,
        "code_challenge": code_challenge,
        "code_challenge_method": code_challenge_method,
        "state": state,
        "scope": scope,
    }
    return _login_page(client, fields)


@router.post("/oauth/authorize")
def authorize_submit(
    db: Db,
    client_id: Annotated[str, Form()],
    redirect_uri: Annotated[str, Form()],
    response_type: Annotated[str, Form()],
    code_challenge: Annotated[str, Form()],
    code_challenge_method: Annotated[str, Form()],
    username: Annotated[str, Form()] = "",
    password: Annotated[str, Form()] = "",
    ticket: Annotated[str, Form()] = "",
    connection: Annotated[str, Form()] = "",
    state: Annotated[str, Form()] = "",
    scope: Annotated[str, Form()] = "",
):
    client = _check_authorize_request(db, client_id, redirect_uri, response_type, code_challenge, code_challenge_method)
    fields = {
        "client_id": client_id,
        "redirect_uri": redirect_uri,
        "response_type": response_type,
        "code_challenge": code_challenge,
        "code_challenge_method": code_challenge_method,
        "state": state,
        "scope": scope,
    }
    if not ticket:
        # 로그인과 같은 잠금을 쓴다 — 이 화면이 비밀번호 대입의 우회로가 되지 않게.
        try:
            user = check_login(db, username, password)
            key = encryption.key_from_password(user, password) if user else None
        except HTTPException as locked:
            return _login_page(client, fields, str(locked.detail), locked.status_code, username)
        if user is None:
            return _login_page(client, fields, "이름이나 비밀번호가 맞지 않습니다.", 401, username)
        return _connection_page(db, client, fields, user, key)

    claims = read_consent_ticket(ticket, _request_key(fields))
    user = db.get(User, uuid.UUID(claims[0])) if claims else None
    key = vault.from_token(claims[2], claims[0]) if claims else None
    if user is None or token_version_of(user.meta) != claims[1] or (user.encrypted and key is None):
        return _login_page(client, fields, "시간이 지났습니다. 다시 확인해 주세요.", 401)
    try:
        token = db.get(AgentToken, uuid.UUID(connection))
    except ValueError:
        token = None
    if token is None or token.user_id != user.id or token.revoked_at is not None:
        return _connection_page(db, client, fields, user, key, "고른 AI 연결을 찾을 수 없습니다.", 400)

    code = secrets.token_urlsafe(32)
    now = datetime.now(timezone.utc)
    db.execute(delete(OAuthCode).where(OAuthCode.expires_at < now))
    db.add(
        OAuthCode(
            code_hash=hash_secret(code),
            client_id=client.client_id,
            token_id=token.id,
            redirect_uri=redirect_uri,
            code_challenge=code_challenge,
            expires_at=now + CODE_TTL,
            vault=vault.lockbox(code, key),
        )
    )
    db.commit()
    query = {"code": code}
    if state:
        query["state"] = state
    target = redirect_uri + ("&" if urlparse(redirect_uri).query else "?") + urlencode(query)
    # 303 대신 화면에서 넘긴다: 사이트의 form-action 정책이 다른 주소로의 폼 리다이렉트를 막기 때문.
    return _page(
        "<h1>승인했습니다</h1><p>AI 앱으로 돌아가는 중입니다.</p>"
        f'<p><a href="{html.escape(target, quote=True)}">자동으로 넘어가지 않으면 여기를 누르세요.</a></p>',
        refresh_to=target,
    )


# ---------------- 토큰 ----------------


def _oauth_error(error: str, description: str = "", status: int = 400) -> JSONResponse:
    content = {"error": error}
    if description:
        content["error_description"] = description
    return JSONResponse(content, status_code=status, headers={"Cache-Control": "no-store"})


def _issue(db: Session, client_id: str, token_id, key: Optional[bytes], replace: Optional[OAuthToken] = None) -> JSONResponse:
    access = OAUTH_ACCESS_PREFIX + secrets.token_urlsafe(32)
    refresh = OAUTH_REFRESH_PREFIX + secrets.token_urlsafe(32)
    now = datetime.now(timezone.utc)
    if replace is not None:
        db.delete(replace)
        db.flush()
    db.add(
        OAuthToken(
            client_id=client_id,
            token_id=token_id,
            access_hash=hash_secret(access),
            refresh_hash=hash_secret(refresh),
            access_expires_at=now + ACCESS_TTL,
            vault={"access": vault.lockbox(access, key), "refresh": vault.lockbox(refresh, key)},
        )
    )
    db.commit()
    return JSONResponse(
        {
            "access_token": access,
            "token_type": "Bearer",
            "expires_in": int(ACCESS_TTL.total_seconds()),
            "refresh_token": refresh,
            "scope": " ".join(SCOPES),
        },
        headers={"Cache-Control": "no-store"},
    )


def _key_for(db: Session, connection: AgentToken, box: Optional[dict], secret: str) -> tuple[bool, Optional[bytes]]:
    """(계속해도 되는지, 노트 열쇠). 암호화한 계정인데 이 비밀값에 열쇠가 없으면 사용자가 다시 승인해야 한다.

    사용자 행을 잠가, 그 사이 암호화를 켜면서 새 토큰만 열쇠를 못 받는 일이 없게 한다.
    """
    user = db.execute(select(User).where(User.id == connection.user_id).with_for_update().execution_options(populate_existing=True)).scalar_one()
    if not user.encrypted:
        return True, None
    try:
        key = vault.open_lockbox(box, secret)
    except vault.VaultError:
        key = None
    return key is not None, key


@router.post("/oauth/token")
def token_endpoint(
    db: Db,
    grant_type: Annotated[str, Form()],
    client_id: Annotated[str, Form()] = "",
    code: Annotated[str, Form()] = "",
    redirect_uri: Annotated[str, Form()] = "",
    code_verifier: Annotated[str, Form()] = "",
    refresh_token: Annotated[str, Form()] = "",
):
    now = datetime.now(timezone.utc)
    if grant_type == "authorization_code":
        row = db.get(OAuthCode, hash_secret(code)) if code else None
        if row is None:
            return _oauth_error("invalid_grant", "unknown or used code")
        # 코드는 한 번만 쓸 수 있다 — 검사 결과와 상관없이 먼저 지운다.
        stored = (row.client_id, row.token_id, row.redirect_uri, row.code_challenge, row.expires_at)
        box = row.vault
        db.delete(row)
        db.commit()
        stored_client, token_id, stored_redirect, challenge, expires_at = stored
        if expires_at < now or stored_client != client_id or stored_redirect != redirect_uri:
            return _oauth_error("invalid_grant", "code expired or does not match this client")
        digest = base64.urlsafe_b64encode(hashlib.sha256(code_verifier.encode("ascii", "ignore")).digest())
        if not code_verifier or digest.rstrip(b"=").decode() != challenge.rstrip("="):
            return _oauth_error("invalid_grant", "PKCE verification failed")
        connection = db.get(AgentToken, token_id)
        if connection is None or connection.revoked_at is not None:
            return _oauth_error("invalid_grant", "connection was revoked")
        allowed, key = _key_for(db, connection, box, code)
        if not allowed:
            return _oauth_error("invalid_grant", "approve the connection again")
        return _issue(db, client_id, token_id, key)
    if grant_type == "refresh_token":
        row = (
            db.execute(select(OAuthToken).where(OAuthToken.refresh_hash == hash_secret(refresh_token))).scalar_one_or_none()
            if refresh_token
            else None
        )
        if row is None or (client_id and row.client_id != client_id):
            return _oauth_error("invalid_grant", "unknown refresh token")
        connection = db.get(AgentToken, row.token_id)
        if connection is None or connection.revoked_at is not None:
            db.delete(row)
            db.commit()
            return _oauth_error("invalid_grant", "connection was revoked")
        db.execute(select(User.id).where(User.id == connection.user_id).with_for_update())
        db.refresh(row)
        allowed, key = _key_for(db, connection, (row.vault or {}).get("refresh"), refresh_token)
        if not allowed:
            return _oauth_error("invalid_grant", "approve the connection again")
        return _issue(db, row.client_id, row.token_id, key, replace=row)
    return _oauth_error("unsupported_grant_type")
