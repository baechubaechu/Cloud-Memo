"""한꺼번에 처리하는 요청 수의 상한."""
import asyncio

from starlette.types import ASGIApp, Receive, Scope, Send


class RequestLimit:
    """limit 개까지만 동시에 처리하고, 나머지는 DB 연결을 잡기 전에 차례를 기다리게 한다.

    요청 하나는 DB 연결을 쥔 채 일꾼 스레드를 여러 번 기다린다 (사용자 확인, 본 처리, 연결 반납).
    동시 요청이 연결 수보다 많으면, 연결을 쥔 요청은 스레드를 기다리고 스레드를 쥔 요청은 연결을
    기다리며 서로 멈춘다. 그래서 limit 은 연결 수(pool_size + max_overflow)보다 작아야 한다.
    """

    def __init__(self, app: ASGIApp, limit: int) -> None:
        self.app = app
        self.slots = asyncio.Semaphore(limit)

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        # 상태 확인은 DB 를 쓰지 않으니 줄을 세우지 않는다.
        if scope["type"] != "http" or scope["path"] == "/api/health":
            await self.app(scope, receive, send)
            return
        async with self.slots:
            await self.app(scope, receive, send)
