from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, status
from fastapi.security import OAuth2PasswordRequestForm
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.database import get_db
from app.deps import CurrentUser
from app.models import User
from app.schemas import UserOut
from app.security import create_access_token, token_version_of
from app.services import accounts
from app.services.throttle import check_login

router = APIRouter(prefix="/auth", tags=["auth"])

Db = Annotated[Session, Depends(get_db)]


def _issue_token(user: User):
    token = create_access_token(str(user.id), token_version=token_version_of(user.meta))
    return {"access_token": token, "token_type": "bearer"}


@router.post("/login")
def login_form(db: Db, form: OAuth2PasswordRequestForm = Depends()):
    """이름과 비밀번호로 로그인한다. 이름을 비우면(또는 옛 화면이 보내던 "local") 주인으로 본다."""
    user = check_login(db, form.username, form.password)
    if user is None:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid credentials")
    return _issue_token(user)


@router.post("/token")
def token_alias(db: Db, form: OAuth2PasswordRequestForm = Depends()):
    return login_form(db, form)


@router.post("/renew")
def renew(me: CurrentUser):
    """아직 유효한 토큰을 새 토큰으로 바꿔 준다 (만료가 다시 시작된다).

    비밀번호를 바꾼 뒤의 옛 토큰은 여기까지 오지 못한다 — 인증에서 이미 걸러진다.
    """
    return _issue_token(me)


class InviteBody(BaseModel):
    invite: str = Field(min_length=20, max_length=200)


class AcceptBody(InviteBody):
    password: str = Field(max_length=1000)


@router.post("/invite")
def read_invite(body: InviteBody, db: Db):
    """링크가 아직 쓸 수 있는지와 누구의 것인지."""
    return {"name": accounts.invited(db, body.invite).name}


@router.post("/invite/accept")
def accept_invite(body: AcceptBody, db: Db):
    """비밀번호를 정하고 바로 로그인한다. 링크는 여기서 끝난다."""
    user = accounts.invited(db, body.invite)
    accounts.set_password(user, body.password)
    db.commit()
    return _issue_token(user)


class PasswordBody(BaseModel):
    current: str = Field(max_length=1000)
    password: str = Field(max_length=1000)


@router.post("/password")
def change_password(body: PasswordBody, db: Db, me: CurrentUser):
    """내 비밀번호를 바꾼다. 다른 기기는 모두 다시 로그인해야 하고, 이 기기는 새 토큰을 받는다."""
    if check_login(db, None, body.current, user=me) is None:
        # 401 이면 화면이 로그인이 풀린 것으로 보고 나가 버린다.
        raise HTTPException(status_code=400, detail="지금 비밀번호가 맞지 않습니다.")
    accounts.set_password(me, body.password)
    db.commit()
    return _issue_token(me)


@router.post("/logout")
def logout(_: CurrentUser):
    """JWT is stateless — client just drops the token. Endpoint exists for completeness/future revocation."""
    return {"ok": True}


@router.get("/me", response_model=UserOut)
def me(me: CurrentUser):
    return me
