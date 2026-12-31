"""계정 (docs/ACCOUNTS.md): 이름, 초대 링크, 비밀번호.

한 서버에 주인 한 명과 주인이 초대한 사람들이 있다. 가입 화면은 없다. 주인이 이름을 정해 계정을 만들면
한 번 쓰는 링크가 나오고, 받은 사람이 그 링크에서 비밀번호를 정한다. 비밀번호를 잊었을 때도 같은 링크를 다시 만든다.
"""
from __future__ import annotations

import hashlib
import secrets
import unicodedata
import uuid
from datetime import datetime, timedelta, timezone

from fastapi import HTTPException
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.config import settings
from app.models import Attachment, User
from app.security import MIN_PASSWORD, bump_token_version, hash_password
from app.services import vault

INVITE_LIFETIME = timedelta(days=7)
# bcrypt 해시가 아니므로 어떤 비밀번호로도 열리지 않는다.
NO_PASSWORD = "!"
# 옛 화면이 이름 자리에 보내던 값. 이름을 비운 것과 같이 주인으로 본다.
OWNER_ALIASES = {"", "local"}


def clean_name(raw: str) -> str:
    return " ".join(unicodedata.normalize("NFC", raw).split())


def valid_name(db: Session, raw: str, *, but: uuid.UUID | None = None) -> str:
    name = clean_name(raw)
    if name.lower() in OWNER_ALIASES or len(name) > 30:
        raise HTTPException(status_code=422, detail="이름은 1~30자로 적어 주세요. 'local'은 쓸 수 없습니다.")
    taken = db.scalar(select(User.id).where(func.lower(User.name) == func.lower(name)))
    if taken is not None and taken != but:
        raise HTTPException(status_code=409, detail="이미 있는 이름입니다.")
    return name


def owner(db: Session) -> User | None:
    return db.scalars(select(User).where(User.is_owner).order_by(User.created_at, User.id).limit(1)).first()


def find_login(db: Session, raw_name: str) -> User | None:
    name = clean_name(raw_name)
    if name.lower() in OWNER_ALIASES:
        return owner(db)
    return db.scalars(select(User).where(func.lower(User.name) == func.lower(name))).first()


def set_password(user: User, password: str, key: bytes | None = None) -> None:
    """비밀번호를 바꾸고, 그 전에 로그인한 기기를 모두 내보낸다. 남아 있던 초대 링크도 못 쓰게 한다.

    암호화한 계정이면 노트 열쇠(key)를 새 비밀번호로 다시 감싼다. 노트 자체는 그대로다.
    """
    if len(password) < MIN_PASSWORD:
        raise HTTPException(status_code=422, detail=f"비밀번호는 {MIN_PASSWORD}자 이상으로 정해 주세요.")
    if user.vault is not None:
        if key is None:
            raise vault.VaultError("the key is needed to change the password")
        user.vault = vault.wrap_with_password(user.vault, key, password)
    user.hashed_password = hash_password(password)
    user.meta = bump_token_version(user.meta)
    user.invite_hash = None
    user.invite_expires_at = None


def _hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def new_invite(user: User) -> str:
    """새 링크의 비밀값. 앞서 만든 링크는 못 쓰게 된다."""
    token = secrets.token_urlsafe(32)
    user.invite_hash = _hash(token)
    user.invite_expires_at = datetime.now(timezone.utc) + INVITE_LIFETIME
    return token


def invited(db: Session, token: str) -> User:
    user = db.scalars(select(User).where(User.invite_hash == _hash(token)).with_for_update()).first()
    if user is None or user.invite_expires_at is None or user.invite_expires_at < datetime.now(timezone.utc):
        raise HTTPException(status_code=404, detail="이미 썼거나 기한이 지난 링크입니다. 보내 준 사람에게 새 링크를 부탁해 주세요.")
    return user


def upload_bytes(db: Session, user_id: uuid.UUID) -> int:
    return int(db.scalar(
        select(func.coalesce(func.sum(Attachment.size_bytes), 0)).where(Attachment.user_id == user_id)
        .execution_options(include_locked=True)
    ))


def check_upload_room(db: Session, user: User, size: int) -> None:
    """초대받은 사람의 첨부가 서버 디스크를 채우지 않게 한다. 주인은 한도가 없다."""
    limit = settings.member_upload_mb * 1024 * 1024
    if not user.is_owner and upload_bytes(db, user.id) + size > limit:
        raise HTTPException(status_code=413, detail=f"첨부는 모두 합쳐 {settings.member_upload_mb}MB까지 올릴 수 있습니다.")
