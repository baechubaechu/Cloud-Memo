import uuid
from typing import Annotated, Optional

from fastapi import Depends, Header, HTTPException, status
from fastapi.security import OAuth2PasswordBearer
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.database import get_db
from app.models import User
from app.security import decode_token_claims, token_version_of, unlock_token_valid
from app.services import daily_auto, locks, push, vault
from app.services.scope import limit_to_user

oauth2_scheme = OAuth2PasswordBearer(tokenUrl="/api/auth/token")


def get_current_user(
    token: Annotated[str, Depends(oauth2_scheme)],
    db: Annotated[Session, Depends(get_db)],
    x_folder_unlock: Annotated[Optional[str], Header()] = None,
) -> User:
    claims = decode_token_claims(token)
    if not claims:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid token")
    sub, token_version, wrapped_key = claims

    try:
        uid = uuid.UUID(sub)
    except ValueError as exc:
        raise HTTPException(status_code=401, detail="Invalid subject") from exc

    row = db.execute(select(User).where(User.id == uid)).scalar_one_or_none()
    if row is None:
        raise HTTPException(status_code=401, detail="User not found")
    # 비밀번호를 바꾼 뒤에는 그 전에 발급한 토큰을 받지 않는다.
    if token_version != token_version_of(row.meta):
        raise HTTPException(status_code=401, detail="Token no longer valid")
    limit_to_user(db, row.id)
    key = vault.from_token(wrapped_key, sub) if row.encrypted else None
    if row.encrypted and key is None:
        # 암호화를 켜기 전에 로그인한 기기. 비밀번호를 다시 받아야 노트를 열 수 있다.
        raise HTTPException(status_code=401, detail="Token no longer valid")
    vault.use(key)
    daily_auto.move_if_needed(db, row)
    if key is not None:
        daily_auto.make_if_due(db, row)
    # 잠금을 풀지 않은 요청에는 이 세션의 어떤 조회에도 잠긴 폴더의 내용이 나오지 않는다.
    stored = (row.meta or {}).get(locks.PASSWORD_KEY) or {}
    unlocked = bool(x_folder_unlock and stored) and unlock_token_valid(x_folder_unlock, sub, stored.get("version"))
    db.info["unlock_token_valid"] = unlocked
    locks.apply_scope(db, row, unlocked=unlocked)
    push.plan_if_stale(db, row)
    return row


CurrentUser = Annotated[User, Depends(get_current_user)]
