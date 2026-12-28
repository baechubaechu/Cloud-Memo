import threading
import time

from fastapi import APIRouter, Depends, HTTPException, status
from fastapi.security import OAuth2PasswordRequestForm
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.database import get_db
from app.deps import CurrentUser
from app.models import User
from app.schemas import UserOut
from app.security import create_access_token, token_version_of, verify_password

router = APIRouter(prefix="/auth", tags=["auth"])


# 비밀번호 대입 방어. 비밀번호가 하나뿐이라 계정별이 아니라 인스턴스 전체로 센다.
# 연속으로 FREE_ATTEMPTS 번 틀리면 그 뒤로는 틀릴 때마다 잠금이 두 배로 길어진다 (최대 MAX_LOCK_SECONDS).
# 잠긴 동안에는 맞는 비밀번호도 받지 않는다 — 그래서 최대 잠금은 주인이 기다릴 만한 길이로 둔다.
# 프로세스 메모리에만 두므로 API 를 다시 시작하면 풀린다.
FREE_ATTEMPTS = 5
MAX_LOCK_SECONDS = 60
_throttle_lock = threading.Lock()
_failed_attempts = 0
_locked_until = 0.0


def seconds_locked() -> int:
    with _throttle_lock:
        return max(0, int(_locked_until - time.monotonic() + 0.999))


def record_login(success: bool) -> None:
    global _failed_attempts, _locked_until
    with _throttle_lock:
        if success:
            _failed_attempts = 0
            _locked_until = 0.0
            return
        _failed_attempts += 1
        over = _failed_attempts - FREE_ATTEMPTS
        if over >= 0:
            _locked_until = time.monotonic() + min(2**over, MAX_LOCK_SECONDS)


def _issue_token(user: User):
    token = create_access_token(str(user.id), token_version=token_version_of(user.meta))
    return {"access_token": token, "token_type": "bearer"}


def _single_user(db: Session) -> User:
    """단일 사용자 모드: DB의 첫 사용자만 인증 대상으로 사용한다."""
    user = db.execute(select(User).order_by(User.created_at.asc(), User.id.asc())).scalar_one_or_none()
    if user is None:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="No user found. Run bootstrap first.",
        )
    return user


@router.post("/login")
def login_form(form: OAuth2PasswordRequestForm = Depends(), db: Session = Depends(get_db)):
    """단일 비밀번호 잠금 해제 엔드포인트.

    `username`은 호환성을 위해 받지만 사용하지 않는다.
    """
    wait = seconds_locked()
    if wait > 0:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail=f"비밀번호를 여러 번 틀렸습니다. {wait}초 뒤에 다시 시도해 주세요.",
            headers={"Retry-After": str(wait)},
        )
    user = _single_user(db)
    ok = verify_password(form.password, user.hashed_password)
    record_login(ok)
    if not ok:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid credentials")
    return _issue_token(user)


@router.post("/token")
def token_alias(form: OAuth2PasswordRequestForm = Depends(), db: Session = Depends(get_db)):
    return login_form(form, db)


@router.post("/renew")
def renew(me: CurrentUser):
    """아직 유효한 토큰을 새 토큰으로 바꿔 준다 (만료가 다시 시작된다).

    비밀번호를 바꾼 뒤의 옛 토큰은 여기까지 오지 못한다 — 인증에서 이미 걸러진다.
    """
    return _issue_token(me)


@router.post("/logout")
def logout(_: CurrentUser):
    """JWT is stateless — client just drops the token. Endpoint exists for completeness/future revocation."""
    return {"ok": True}


@router.get("/me", response_model=UserOut)
def me(me: CurrentUser):
    return me
