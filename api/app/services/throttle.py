"""비밀번호 대입 방어.

연속으로 FREE_ATTEMPTS 번 틀리면 그 뒤로는 틀릴 때마다 기다리는 시간이 두 배로 길어진다 (최대 MAX_LOCK_SECONDS).
기다리는 동안에는 맞는 비밀번호도 받지 않는다 — 그래서 최대 시간은 주인이 기다릴 만한 길이로 둔다.
프로세스 메모리에만 두므로 API 를 다시 시작하면 풀린다.

계정마다 따로 센다. 한 사람이 틀려도 다른 사람은 기다리지 않는다.
"""
import threading
import time
import zlib

from fastapi import HTTPException, status
from sqlalchemy.orm import Session

from app.models import User
from app.security import hash_password, verify_password
from app.services.accounts import clean_name, find_login

FREE_ATTEMPTS = 5
MAX_LOCK_SECONDS = 60


class PasswordThrottle:
    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._failed = 0
        self._locked_until = 0.0

    def seconds_locked(self) -> int:
        with self._lock:
            return max(0, int(self._locked_until - time.monotonic() + 0.999))

    def record(self, success: bool) -> None:
        with self._lock:
            if success:
                self._failed = 0
                self._locked_until = 0.0
                return
            self._failed += 1
            over = self._failed - FREE_ATTEMPTS
            if over >= 0:
                self._locked_until = time.monotonic() + min(2**over, MAX_LOCK_SECONDS)

    def check(self) -> None:
        wait = self.seconds_locked()
        if wait > 0:
            raise HTTPException(
                status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                detail=f"비밀번호를 여러 번 틀렸습니다. {wait}초 뒤에 다시 시도해 주세요.",
                headers={"Retry-After": str(wait)},
            )


_throttles: dict[str, PasswordThrottle] = {}
_throttles_lock = threading.Lock()
# 없는 이름도 있는 이름과 같은 시간을 들여 확인하고 똑같이 잠근다. 이름이 있는지 알려 주지 않기 위해서다.
_nobody = hash_password("nobody")


def throttle_for(key: str) -> PasswordThrottle:
    with _throttles_lock:
        return _throttles.setdefault(key, PasswordThrottle())


def _login_key(name: str | None, user: User | None) -> str:
    # 없는 이름은 얼마든지 지어낼 수 있으므로 정해진 수의 칸에 나눠 담는다.
    return str(user.id) if user else f"?{zlib.crc32(clean_name(name or '').lower().encode()) % 1024}"


def check_login(db: Session, name: str | None, password: str, *, user: User | None = None) -> User | None:
    """비밀번호가 맞으면 그 사용자, 아니면 None. 여러 번 틀려 잠겨 있으면 429.

    비밀번호를 받는 모든 곳(로그인, AI 연결 승인, 비밀번호 바꾸기)이 이것을 쓴다. 하나라도 따로 세면 우회로가 된다.
    """
    user = user or find_login(db, name or "")
    throttle = throttle_for(_login_key(name, user))
    throttle.check()
    ok = verify_password(password, user.hashed_password if user else _nobody) and user is not None
    throttle.record(ok)
    return user if ok else None
