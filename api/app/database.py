from sqlalchemy import create_engine
from sqlalchemy.orm import DeclarativeBase, sessionmaker

from app.config import settings

# 연결 수(pool_size + max_overflow)는 요청을 처리하는 스레드 수(기본 40)보다 많아야 한다.
# 적으면, 연결을 쥔 요청은 스레드를 기다리고 스레드를 쥔 요청은 연결을 기다리며 서로 멈춘다
# (화면이 노트 수백 개를 한꺼번에 요청했을 때 실제로 그랬다: 30초 뒤 전부 실패).
# PostgreSQL 기본 max_connections 는 100 이다.
_pool = {} if settings.database_url.startswith("sqlite") else {"pool_size": 20, "max_overflow": 40}
engine = create_engine(settings.database_url, pool_pre_ping=True, **_pool)
SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)


class Base(DeclarativeBase):
    pass


def get_db():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()
