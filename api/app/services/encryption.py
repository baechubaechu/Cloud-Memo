"""계정의 암호화를 켜고 끄고, 비밀번호나 복구 코드로 노트 열쇠를 여는 일 (docs/ENCRYPTION.md).

암호화 자체는 services/vault.py 가 한다. 켜고 끌 때는 그 사람의 모든 행과 파일을 한 트랜잭션으로 바꾼다.
중간에 실패하면 아무것도 바뀌지 않는다. 노트의 수정 날짜와 버전 번호도 그대로다.
"""
from __future__ import annotations

import logging
import time
import uuid
from pathlib import Path
from typing import Callable, Optional

from fastapi import HTTPException
from sqlalchemy import bindparam, column, event, select, table, text
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.exc import OperationalError
from sqlalchemy.orm import Session
from sqlalchemy.types import Text

from app.database import engine
from app.models import AgentToken, OAuthCode, OAuthToken, User
from app.security import MIN_PASSWORD, bump_token_version
from app.services import vault
from app.services.scope import USER_INFO
from app.services.storage import open_stored, renamed, resolve_storage_path, write_stored
from app.services.templates import KEY as TEMPLATES_KEY

log = logging.getLogger(__name__)

SWITCHING = "encryption_switching"
BATCH = 200


# ---------- 열쇠 열기 ----------


def key_from_password(user: User, password: str) -> Optional[bytes]:
    """이미 확인한 비밀번호로 노트 열쇠를 연다. 암호화하지 않은 계정이면 None."""
    if user.vault is None:
        return None
    try:
        return vault.open_with_password(user.vault, password)
    except vault.VaultError:
        raise HTTPException(
            status_code=409, detail="비밀번호는 맞지만 이 비밀번호로 잠근 노트가 아닙니다. 복구 코드가 필요합니다."
        ) from None


def key_from_recovery(user: User, code: str) -> bytes:
    try:
        return vault.open_with_recovery(user.vault or {}, code)
    except (vault.VaultError, KeyError):
        raise HTTPException(status_code=400, detail="복구 코드가 맞지 않습니다. 적어 둔 것을 다시 확인해 주세요.") from None


def set_up(user: User, password: str) -> tuple[bytes, str]:
    """아직 노트가 없는 계정에 열쇠를 만들어 준다. (열쇠, 복구 코드). 복구 코드는 다시 볼 수 없다."""
    key, code = vault.new_key(), vault.new_recovery_code()
    user.vault = vault.wrap_with_recovery(vault.wrap_with_password(None, key, password), key, code)
    return key, code


def new_recovery_code(user: User, key: bytes) -> str:
    """새 복구 코드. 앞서 만든 것은 못 쓰게 된다."""
    code = vault.new_recovery_code()
    user.vault = vault.wrap_with_recovery(user.vault, key, code)
    return code


# ---------- AI 연결 ----------


def _connections(db: Session, user: User) -> list[AgentToken]:
    return list(db.scalars(
        select(AgentToken).where(AgentToken.user_id == user.id, AgentToken.revoked_at.is_(None)).order_by(AgentToken.created_at)
    ))


def _grants(db: Session, connections: list[AgentToken]) -> list[OAuthToken]:
    return list(db.scalars(select(OAuthToken).where(OAuthToken.token_id.in_([c.id for c in connections]))))


def must_reconnect(db: Session, user: User) -> list[str]:
    """암호화를 지금 켜면 다시 연결해야 하는 AI 연결의 이름. 쓰인 적이 있는데 비밀값의 공개 쪽을 아직 모르는 것이다."""
    connections = _connections(db, user)
    known = {g.token_id for g in _grants(db, connections) if "refresh" in (g.vault or {})}
    return [c.name for c in connections if c.last_used_at is not None and c.vault is None and c.id not in known]


def _hand_out(db: Session, user: User, key: Optional[bytes]) -> None:
    """AI 연결마다 그 비밀값으로만 풀리게 열쇠를 넣어 준다. key 가 None 이면 거둔다."""
    connections = _connections(db, user)
    for connection in connections:
        if connection.vault:
            connection.vault = vault.refill(connection.vault, key)
    for grant in _grants(db, connections):
        if grant.vault:
            grant.vault = {name: vault.refill(box, key) for name, box in grant.vault.items()}
    for code in db.scalars(select(OAuthCode).where(OAuthCode.token_id.in_([c.id for c in connections]))):
        db.delete(code)  # 몇 분짜리다. AI 앱이 다시 물으면 된다.


# ---------- 켜기, 끄기 ----------

# 저장된 글자를 그대로 읽고 쓰려고 모델 대신 표를 직접 쓴다 (모델의 열은 스스로 풀고 잠근다).
_IDS = UUID(as_uuid=True)


def _raw(name: str, *columns: tuple[str, type]):
    return table(name, column("id"), *(column(c, kind) for c, kind in columns))


_Change = Callable[[object], object]


def _rewrite(db: Session, name: str, changes: dict[str, tuple[type, _Change]], where: str, user_id: uuid.UUID) -> None:
    rows = _raw(name, *((c, kind) for c, (kind, _) in changes.items()))
    ids = db.scalars(select(rows.c.id).where(text(where)).order_by(rows.c.id), {"user_id": user_id}).all()
    statement = rows.update().where(rows.c.id == bindparam("row_id")).values(
        {c: bindparam(f"new_{c}", type_=kind) for c, (kind, _) in changes.items()}
    )
    for start in range(0, len(ids), BATCH):
        batch = db.execute(select(rows).where(rows.c.id.in_(ids[start:start + BATCH]))).mappings().all()
        db.connection().execute(statement, [
            {"row_id": row["id"], **{f"new_{c}": change(row[c]) for c, (_, change) in changes.items()}} for row in batch
        ])


OWN = "user_id = :user_id"
OWN_VERSIONS = "note_id IN (SELECT id FROM notes WHERE user_id = :user_id)"
OWN_LOG = "token_id IN (SELECT id FROM agent_tokens WHERE user_id = :user_id)"
TABLES = ("notes", "note_versions", "folders", "tags", "attachments", "agent_writes", "agent_log")


def _convert(db: Session, user: User, old: Optional[bytes], new: Optional[bytes]) -> tuple[list[Path], list[Path]]:
    """모든 행과 파일을 old 에서 new 로. (새로 쓴 파일, 지울 옛 파일). 커밋은 부른 쪽이 한다."""
    def words(value):
        return vault.seal_text(new, vault.open_text(old, value))

    def data(value):
        return vault.seal_json(new, vault.open_json(old, value))

    def meta(value):
        return vault.seal_meta(new, vault.open_meta(old, value))

    def blind(value):
        # 되돌릴 수 없는 값이라 끌 때는 그대로 둔다. 끈 뒤에 온 같은 요청을 못 알아볼 뿐이다.
        return value if value is None else vault.blind(new, value)

    _rewrite(db, "notes", {"title": (Text, words), "content": (Text, words), "overlay_strokes": (JSONB, data), "metadata_json": (JSONB, meta)}, OWN, user.id)
    _rewrite(db, "note_versions", {"title": (Text, words), "content": (Text, words)}, OWN_VERSIONS, user.id)
    _rewrite(db, "folders", {"name": (Text, words)}, OWN, user.id)
    _rewrite(db, "tags", {"name": (Text, words)}, OWN, user.id)
    _rewrite(db, "agent_writes", {
        "note_title": (Text, words), "text": (Text, words), "response": (JSONB, data),
        "payload_hash": (Text, blind), "idempotency_key": (Text, blind),
    }, OWN, user.id)
    _rewrite(db, "agent_log", {"detail": (Text, words)}, OWN_LOG, user.id)
    _rewrite(db, "attachments", {"original_filename": (Text, words), "checksum_sha256": (Text, blind), "metadata_json": (JSONB, meta)}, OWN, user.id)

    settings = (user.meta or {}).get(TEMPLATES_KEY)
    if settings is not None:
        user.meta = {**user.meta, TEMPLATES_KEY: data(settings)}

    # 파일은 새 이름으로 쓴다. 커밋하기 전에 멈춰도 옛 파일이 그대로 있다.
    written: list[Path] = []
    replaced: list[Path] = []
    files = _raw("attachments", ("original_filename", Text), ("storage_path", Text), ("thumbnail_path", Text), ("user_id", _IDS))
    try:
        for row in db.execute(select(files).where(files.c.user_id == user.id)).mappings().all():
            paths = {}
            for name in ("storage_path", "thumbnail_path"):
                source = resolve_storage_path(row[name]) if row[name] else None
                if source is None or not source.is_file():
                    continue
                paths[name], target = renamed(row[name], row["id"], None if new else row["original_filename"])
                write_stored(target, open_stored(source, old).read(), new)
                written.append(target)
                if target != source:
                    replaced.append(source)
            if paths:
                db.connection().execute(files.update().where(files.c.id == row["id"]).values(paths))
    except BaseException:
        _remove(written)
        raise
    return written, replaced


def _remove(paths: list[Path]) -> None:
    for path in paths:
        try:
            path.unlink(missing_ok=True)
        except OSError as error:
            log.warning("could not remove a file: %s", type(error).__name__)


def _switch(db: Session, user: User, old: Optional[bytes], new: Optional[bytes], new_vault: Optional[dict]) -> None:
    db.execute(text("SET LOCAL lock_timeout = '15s'"))
    # 쓰던 요청은 먼저 끝나고, 그 뒤에 온 것은 기다렸다가 _same_state 에서 걸러진다.
    db.execute(text(f"LOCK TABLE {', '.join(TABLES)} IN SHARE ROW EXCLUSIVE MODE"))
    written, replaced = _convert(db, user, old, new)
    try:
        _hand_out(db, user, new)
        db.info[SWITCHING] = True
        user.vault = new_vault
        # 다른 기기의 로그인 토큰에는 열쇠가 없거나 옛것이다. 모두 다시 로그인하게 한다.
        user.meta = bump_token_version(user.meta)
        db.commit()
    except BaseException:
        db.rollback()
        _remove(written)
        raise
    finally:
        db.info.pop(SWITCHING, None)
    vault.use(new)
    _remove(replaced)


def turn_on(db: Session, user: User, password: str) -> tuple[bytes, str]:
    """이미 노트가 있는 계정을 암호화한다. 비밀번호는 부른 쪽이 확인했다. (열쇠, 복구 코드)."""
    if len(password) < MIN_PASSWORD:
        raise HTTPException(status_code=422, detail=f"먼저 비밀번호를 {MIN_PASSWORD}자 이상으로 바꿔 주세요. 비밀번호가 노트의 열쇠가 됩니다.")
    db.execute(select(User.id).where(User.id == user.id).with_for_update())
    db.refresh(user)
    if user.vault is not None:
        raise HTTPException(status_code=409, detail="이미 암호화했습니다.")
    key, code = vault.new_key(), vault.new_recovery_code()
    wrapped = vault.wrap_with_recovery(vault.wrap_with_password(None, key, password), key, code)
    _switch(db, user, None, key, wrapped)
    return key, code


def turn_off(db: Session, user: User, key: bytes) -> None:
    """모두 풀어서 암호화하기 전으로 되돌린다."""
    db.execute(select(User.id).where(User.id == user.id).with_for_update())
    db.refresh(user)
    if user.vault is None:
        raise HTTPException(status_code=409, detail="암호화하지 않은 계정입니다.")
    _switch(db, user, key, None, None)


def sweep_old_rows() -> None:
    """바꾸기 전의 글이 DB 파일의 빈자리에 남지 않게 표를 새로 쓴다. 그 표를 쓰는 요청은 그동안(1초 안팎) 기다린다."""
    left = [*TABLES, "users"]
    with engine.connect().execution_options(isolation_level="AUTOCOMMIT") as connection:
        # 오래 걸리는 요청이 표를 쥐고 있으면, 뒤에 온 요청까지 줄을 세우지 않고 물러났다가 다시 한다.
        connection.execute(text("SET lock_timeout = '2s'"))
        try:
            for _ in range(10):
                for name in list(left):
                    try:
                        connection.execute(text(f"VACUUM FULL {name}"))
                        left.remove(name)
                    except OperationalError:
                        time.sleep(1)
                if not left:
                    return
        finally:
            connection.execute(text("RESET lock_timeout"))
    log.warning("could not rewrite these tables, old rows may remain until the next vacuum: %s", ", ".join(left))


# ---------- 켜거나 끄는 순간에 겹친 요청 ----------


@event.listens_for(Session, "after_flush")
def _same_state(session: Session, _context) -> None:
    """이 요청이 시작할 때 본 상태(암호화함, 안 함)가 그 사이 바뀌었으면 쓴 것을 물린다.

    암호화한 계정에 그대로 읽히는 글이 남거나, 끈 계정에 아무도 못 푸는 글이 남지 않게 한다.
    """
    user_id = session.info.get(USER_INFO)
    if user_id is None or not vault.is_set():
        return
    users = User.__table__
    encrypted = session.connection().scalar(select(users.c.vault.is_not(None)).where(users.c.id == user_id))
    if encrypted is not None and encrypted != (vault.current_key() is not None) and not session.info.get(SWITCHING):
        raise HTTPException(status_code=401, detail="Token no longer valid")
