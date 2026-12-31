from datetime import datetime, timedelta, timezone
from typing import Optional

import bcrypt
import jwt
from pydantic import BaseModel

from app.config import settings

# bcrypt 는 비밀번호의 앞 72바이트만 쓴다. 더 긴 입력은 라이브러리가 거절하므로 직접 자른다
# (이전에 쓰던 passlib 과 같은 동작 — 기존 해시가 그대로 검증된다).
_BCRYPT_MAX_BYTES = 72


def _password_bytes(plain: str) -> bytes:
    return plain.encode("utf-8")[:_BCRYPT_MAX_BYTES]


def verify_password(plain: str, hashed: str) -> bool:
    try:
        return bcrypt.checkpw(_password_bytes(plain), hashed.encode("utf-8"))
    except ValueError:
        # 저장된 값이 bcrypt 해시가 아님.
        return False


def hash_password(plain: str) -> str:
    return bcrypt.hashpw(_password_bytes(plain), bcrypt.gensalt()).decode("utf-8")


MIN_PASSWORD = 8

# 사용자 metadata 안의 토큰 세대. 비밀번호를 바꾸면 올려서, 그 전에 발급한 토큰을 모두 무효로 만든다.
TOKEN_VERSION_KEY = "token_version"


def token_version_of(meta: Optional[dict]) -> int:
    try:
        return int((meta or {}).get(TOKEN_VERSION_KEY, 0))
    except (TypeError, ValueError):
        return 0


def bump_token_version(meta: Optional[dict]) -> dict:
    return {**(meta or {}), TOKEN_VERSION_KEY: token_version_of(meta) + 1}


def create_access_token(
    subject: str, expires_delta: Optional[timedelta] = None, *, token_version: int = 0, vault_key: Optional[str] = None
) -> str:
    """vault_key: 서버 비밀값으로 감싼 노트 열쇠 (services/vault.py 의 for_token). 암호화한 계정에만 있다."""
    exp_time = datetime.now(timezone.utc) + (
        expires_delta or timedelta(minutes=settings.access_token_expire_minutes)
    )
    payload = {"sub": subject, "exp": exp_time, "tv": token_version}
    if vault_key:
        payload["vk"] = vault_key
    return jwt.encode(payload, settings.jwt_secret, algorithm=settings.jwt_algorithm)


def decode_token_claims(token: str) -> Optional[tuple[str, int, Optional[str]]]:
    """(사용자 id, 토큰 세대, 감싼 노트 열쇠). 서명·만료가 맞지 않으면 None. 세대가 없는 예전 토큰은 0 으로 본다."""
    try:
        data = jwt.decode(token, settings.jwt_secret, algorithms=[settings.jwt_algorithm])
    except jwt.PyJWTError:
        return None
    sub = data.get("sub")
    if not sub:
        return None
    try:
        version = int(data.get("tv", 0))
    except (TypeError, ValueError):
        return None
    return str(sub), version, data.get("vk")


# 잠금 폴더를 푼 표시. aud 가 달라서 로그인 토큰으로는 쓸 수 없고, 로그인 토큰도 이 자리에 쓸 수 없다.
UNLOCK_AUDIENCE = "folder-unlock"
UNLOCK_LIFETIME = timedelta(hours=12)


def create_unlock_token(subject: str, version: int) -> str:
    payload = {"sub": subject, "aud": UNLOCK_AUDIENCE, "ver": version, "exp": datetime.now(timezone.utc) + UNLOCK_LIFETIME}
    return jwt.encode(payload, settings.jwt_secret, algorithm=settings.jwt_algorithm)


def unlock_token_valid(token: str, subject: str, version: int) -> bool:
    try:
        data = jwt.decode(token, settings.jwt_secret, algorithms=[settings.jwt_algorithm], audience=UNLOCK_AUDIENCE)
    except jwt.PyJWTError:
        return False
    return data.get("sub") == subject and data.get("ver") == version


# AI 연결 승인 화면에서 비밀번호를 확인한 표시 (routers/oauth.py). 그 승인 요청 하나에만 쓴다.
CONSENT_AUDIENCE = "oauth-consent"
CONSENT_LIFETIME = timedelta(minutes=10)


def create_consent_ticket(subject: str, request: str, *, token_version: int, vault_key: Optional[str] = None) -> str:
    payload = {
        "sub": subject, "aud": CONSENT_AUDIENCE, "req": request, "tv": token_version, "vk": vault_key,
        "exp": datetime.now(timezone.utc) + CONSENT_LIFETIME,
    }
    return jwt.encode(payload, settings.jwt_secret, algorithm=settings.jwt_algorithm)


def read_consent_ticket(ticket: str, request: str) -> Optional[tuple[str, int, Optional[str]]]:
    """(사용자 id, 토큰 세대, 감싼 노트 열쇠). 다른 승인 요청의 것이면 None."""
    try:
        data = jwt.decode(ticket, settings.jwt_secret, algorithms=[settings.jwt_algorithm], audience=CONSENT_AUDIENCE)
    except jwt.PyJWTError:
        return None
    return (str(data["sub"]), int(data["tv"]), data.get("vk")) if data.get("req") == request else None


def decode_token(token: str) -> Optional[str]:
    claims = decode_token_claims(token)
    return claims[0] if claims else None


class TokenOut(BaseModel):
    access_token: str
    token_type: str = "bearer"
