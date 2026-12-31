from sqlalchemy import create_engine
from sqlalchemy.orm import DeclarativeBase, sessionmaker

from app.config import settings

# 연결 수(pool_size + max_overflow)는 동시에 처리하는 요청 수(MAX_REQUESTS_AT_ONCE)보다 많아야 한다.
# 적으면 요청들이 연결과 스레드를 서로 기다리며 멈춘다 (app/request_limit.py). 화면이 노트 수백 개를
# 한꺼번에 요청했을 때 실제로 그랬다: 30초 뒤 전부 실패.
# PostgreSQL 기본 max_connections 는 100 이다.
# hide_parameters: 오류 기록에 노트의 글이 남지 않게 한다.
_pool = {} if settings.database_url.startswith("sqlite") else {"pool_size": 20, "max_overflow": 40}
engine = create_engine(settings.database_url, pool_pre_ping=True, hide_parameters=True, **_pool)
MAX_REQUESTS_AT_ONCE = 40
SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)


class Base(DeclarativeBase):
    pass


def get_db():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()
