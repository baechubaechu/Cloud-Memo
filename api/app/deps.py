import uuid
from typing import Annotated

from fastapi import Depends, HTTPException, status
from fastapi.security import OAuth2PasswordBearer
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.database import get_db
from app.models import User
from app.security import decode_token_claims, token_version_of

oauth2_scheme = OAuth2PasswordBearer(tokenUrl="/api/auth/token")


def get_current_user(
    token: Annotated[str, Depends(oauth2_scheme)],
    db: Annotated[Session, Depends(get_db)],
) -> User:
    claims = decode_token_claims(token)
    if not claims:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid token")
    sub, token_version = claims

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
    return row


CurrentUser = Annotated[User, Depends(get_current_user)]
