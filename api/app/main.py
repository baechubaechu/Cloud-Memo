import asyncio
from contextlib import asynccontextmanager, suppress

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.config import assert_production_safe, settings
from app.database import MAX_REQUESTS_AT_ONCE
from app.request_limit import RequestLimit
from app.routers import agent, attachments, auth, calendar, exports, folders, graph, imports, locks, mcp, notes, oauth, push as push_router, search, shortcuts, storage, sync, tags, templates
from app.services import daily_auto, push

# APP_ENV=production 일 때 약한 기본값(JWT_SECRET 등)을 fail-fast 로 잡아낸다.
assert_production_safe()


@asynccontextmanager
async def lifespan(_app: FastAPI):
    tasks = [asyncio.create_task(watch()) for watch, seconds in (
        (daily_auto.watch, settings.daily_check_seconds), (push.watch, settings.push_check_seconds)) if seconds > 0]
    yield
    for task in tasks:
        task.cancel()
        with suppress(asyncio.CancelledError):
            await task


app = FastAPI(title="Cloud Memo API", version="0.2.0", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origin_list,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.middleware("http")
async def no_store_api_responses(request, call_next):
    """노트·첨부 응답이 브라우저의 HTTP 캐시(디스크)에 남지 않게 한다.

    기기에 무엇을 남길지는 클라이언트의 암호화 보관소만 결정한다.
    """
    response = await call_next(request)
    if request.url.path.startswith(("/api/", "/mcp", "/oauth/")):
        response.headers["Cache-Control"] = "no-store"
    return response


# 마지막에 더해 가장 바깥에서 줄을 세운다.
app.add_middleware(RequestLimit, limit=MAX_REQUESTS_AT_ONCE)


@app.get("/api/health")
def health():
    return {"status": "ok"}


app.include_router(auth.router, prefix="/api")
app.include_router(folders.router, prefix="/api")
app.include_router(locks.router, prefix="/api")
app.include_router(tags.router, prefix="/api")
app.include_router(notes.router, prefix="/api")
app.include_router(graph.router, prefix="/api")
app.include_router(templates.router, prefix="/api")
app.include_router(shortcuts.router, prefix="/api")
app.include_router(calendar.router, prefix="/api")
app.include_router(push_router.router, prefix="/api")
app.include_router(attachments.router, prefix="/api")
app.include_router(search.router, prefix="/api")
app.include_router(storage.router, prefix="/api")
app.include_router(exports.router, prefix="/api")
app.include_router(imports.router, prefix="/api")
app.include_router(agent.router, prefix="/api")
# AI 앱이 붙는 주소는 /api 밖에 둔다 (MCP·OAuth 클라이언트가 정해진 경로를 찾는다).
app.include_router(mcp.router)
app.include_router(oauth.router)
app.include_router(sync.router, prefix="/api")
