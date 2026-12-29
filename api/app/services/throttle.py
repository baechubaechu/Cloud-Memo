"""비밀번호 대입 방어.

연속으로 FREE_ATTEMPTS 번 틀리면 그 뒤로는 틀릴 때마다 기다리는 시간이 두 배로 길어진다 (최대 MAX_LOCK_SECONDS).
기다리는 동안에는 맞는 비밀번호도 받지 않는다 — 그래서 최대 시간은 주인이 기다릴 만한 길이로 둔다.
프로세스 메모리에만 두므로 API 를 다시 시작하면 풀린다.
"""
import threading
import time

from fastapi import HTTPException, status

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
