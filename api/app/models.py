import uuid
from datetime import datetime
from typing import List, Optional

from sqlalchemy import BigInteger, Boolean, Column, DateTime, ForeignKey, Integer, LargeBinary, String, Table, Text, UniqueConstraint, func, text
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import Mapped, mapped_column, object_session, relationship

from app.database import Base
from app.services.vault import EncryptedJSON, EncryptedText, SealedMeta


# 세션에 적어 둔 잠긴 폴더 id (services/locks.py). AI 입구처럼 적지 않은 세션에서는 비어 있다.
LOCKED_FOLDERS_INFO = "locked_folders"
# Note.meta 안에 아카이브에 넣은 때를 둔다.
ARCHIVED_AT_KEY = "archived_at"
# Note.meta 안에 "아직 링크에 반영하지 않은 이름 변경" 의 원래 이름·위치를 둔다.
PENDING_LINK_KEY = "pending_link_rename"


def _in_locked_folder(row, folder_id) -> bool:
    session = object_session(row)
    return session is not None and folder_id in session.info.get(LOCKED_FOLDERS_INFO, ())


def text_default_false():
    return text("false")


def jsonb_default_empty():
    return text("'{}'::jsonb")


def jsonb_default_empty_array():
    return text("'[]'::jsonb")

note_tags = Table(
    "note_tags",
    Base.metadata,
    Column("note_id", UUID(as_uuid=True), ForeignKey("notes.id", ondelete="CASCADE"), primary_key=True),
    Column("tag_id", UUID(as_uuid=True), ForeignKey("tags.id", ondelete="CASCADE"), primary_key=True),
)


class User(Base):
    __tablename__ = "users"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    email: Mapped[str] = mapped_column(String(255), unique=True, nullable=False)
    hashed_password: Mapped[str] = mapped_column(String(255), nullable=False)
    # 로그인할 때 쓰는 이름. 대소문자만 다른 이름은 만들 수 없다. 주인은 비워 둘 수 있다.
    name: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    # 계정을 만들고 지울 수 있는 사람 (services/accounts.py).
    is_owner: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default=text_default_false())
    # 비밀번호를 정하는 한 번 쓰는 링크 (해시로 저장).
    invite_hash: Mapped[Optional[str]] = mapped_column(String(64), nullable=True, unique=True)
    invite_expires_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    # 비밀번호와 복구 코드로 감싼 노트 열쇠 (services/vault.py). 비어 있으면 노트를 암호화하지 않은 계정이다.
    vault: Mapped[Optional[dict]] = mapped_column(JSONB(none_as_null=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())
    meta: Mapped[dict] = mapped_column("metadata_json", JSONB, nullable=False, default=dict)

    @property
    def encrypted(self) -> bool:
        return self.vault is not None


class Folder(Base):
    __tablename__ = "folders"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    user_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("users.id", ondelete="CASCADE"))
    parent_id: Mapped[Optional[uuid.UUID]] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("folders.id", ondelete="SET NULL"),
        nullable=True,
    )
    name: Mapped[str] = mapped_column(EncryptedText, nullable=False)
    sort_order: Mapped[int] = mapped_column(Integer, server_default="0", default=0)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())
    deleted_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    meta: Mapped[dict] = mapped_column("metadata_json", JSONB, nullable=False, default=dict)

    notes: Mapped[List["Note"]] = relationship(back_populates="folder")

    @property
    def locked(self) -> bool:
        """이 폴더에 직접 건 잠금."""
        return bool((self.meta or {}).get("locked"))

    @property
    def archived(self) -> bool:
        """폴더째 아카이브에 넣었는지. 하위 폴더에도 하나씩 적혀 있다."""
        return bool((self.meta or {}).get("archived"))

    @property
    def in_locked(self) -> bool:
        """잠근 폴더이거나 그 안에 있다."""
        return _in_locked_folder(self, self.id)


class Tag(Base):
    __tablename__ = "tags"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    user_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("users.id", ondelete="CASCADE"))
    name: Mapped[str] = mapped_column(EncryptedText, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    deleted_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    meta: Mapped[dict] = mapped_column("metadata_json", JSONB, nullable=False, default=dict)

    notes: Mapped[List["Note"]] = relationship(secondary=note_tags, back_populates="tags")


class Note(Base):
    __tablename__ = "notes"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    user_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("users.id", ondelete="CASCADE"))
    folder_id: Mapped[Optional[uuid.UUID]] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("folders.id", ondelete="SET NULL"),
        nullable=True,
    )
    note_type: Mapped[str] = mapped_column(String(32), server_default="text", default="text")
    title: Mapped[str] = mapped_column(EncryptedText, server_default="", default="")
    content: Mapped[str] = mapped_column(EncryptedText, server_default="", default="")
    is_favorite: Mapped[bool] = mapped_column(
        Boolean, server_default=text_default_false(), default=False, nullable=False
    )
    is_archived: Mapped[bool] = mapped_column(
        Boolean, server_default=text_default_false(), default=False, nullable=False
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())
    deleted_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    last_versioned_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    meta: Mapped[dict] = mapped_column("metadata_json", SealedMeta, nullable=False, default=dict)
    # 본문 위에 떠 있는 자유 그림 레이어의 stroke 들. 각 stroke 는 dict 로
    # { id, tool, color, width, opacity, captureWidth, points: [[x,y], ...] }.
    # 본문 텍스트와 무관하므로 NoteVersion 스냅샷 대상에는 넣지 않는다.
    overlay_strokes: Mapped[list] = mapped_column(
        EncryptedJSON,
        nullable=False,
        default=list,
        server_default=jsonb_default_empty_array(),
    )

    # 동기화: revision 은 제목·본문 변경마다 +1 (저장 시 병합 판단용),
    # change_seq 는 어떤 변경이든 전역 카운터 값을 찍는다 (폴링용).
    revision: Mapped[int] = mapped_column(Integer, nullable=False, default=1, server_default="1")
    change_seq: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0, server_default="0")

    folder: Mapped[Optional[Folder]] = relationship(back_populates="notes")
    tags: Mapped[List[Tag]] = relationship(secondary=note_tags, back_populates="notes")
    attachments: Mapped[List["Attachment"]] = relationship(back_populates="note")
    versions: Mapped[List["NoteVersion"]] = relationship(
        back_populates="note",
        order_by="NoteVersion.version_index",
    )

    @property
    def archived_at(self) -> Optional[str]:
        """아카이브에 넣은 때 (ISO). 적기 시작하기 전에 넣은 노트는 None."""
        return (self.meta or {}).get(ARCHIVED_AT_KEY) if self.is_archived else None

    @property
    def in_locked(self) -> bool:
        return _in_locked_folder(self, self.folder_id)


class NoteVersion(Base):
    __tablename__ = "note_versions"
    __table_args__ = (UniqueConstraint("note_id", "version_index", name="uq_note_version_index"),)

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    note_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("notes.id", ondelete="CASCADE"))
    version_index: Mapped[int] = mapped_column(Integer, nullable=False)
    title: Mapped[str] = mapped_column(EncryptedText, nullable=False)
    content: Mapped[str] = mapped_column(EncryptedText, nullable=False)
    reason: Mapped[str] = mapped_column(
        "source_kind",
        String(32),
        server_default="periodic_autosave",
        default="periodic_autosave",
    )
    source_ref: Mapped[Optional[uuid.UUID]] = mapped_column(UUID(as_uuid=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    meta: Mapped[dict] = mapped_column("metadata_json", JSONB, nullable=False, default=dict)

    note: Mapped["Note"] = relationship(back_populates="versions")


class Attachment(Base):
    __tablename__ = "attachments"
    __table_args__ = (UniqueConstraint("storage_path", name="uq_attachments_storage_path"),)

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    user_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("users.id", ondelete="CASCADE"))
    note_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("notes.id", ondelete="CASCADE"))
    original_filename: Mapped[str] = mapped_column(EncryptedText, nullable=False)
    storage_path: Mapped[str] = mapped_column(String(1024), nullable=False)
    thumbnail_path: Mapped[Optional[str]] = mapped_column(String(1024), nullable=True)
    kind: Mapped[str] = mapped_column(String(32), server_default="image", default="image", nullable=False)
    mime_type: Mapped[str] = mapped_column(String(128), nullable=False)
    size_bytes: Mapped[int] = mapped_column(BigInteger, nullable=False)
    # 암호화한 계정이면 열쇠를 섞은 값 (vault.blind).
    checksum_sha256: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    deleted_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    meta: Mapped[dict] = mapped_column("metadata_json", SealedMeta, nullable=False, default=dict)

    note: Mapped["Note"] = relationship(back_populates="attachments")


class SyncCounter(Base):
    """전역 변경 카운터 (id=1 단일 행)."""

    __tablename__ = "sync_counter"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    seq: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0, server_default="0")
    # 폴더·태그가 마지막으로 바뀐 seq.
    meta_seq: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0, server_default="0")


class NoteTombstone(Base):
    """영구 삭제된 노트의 흔적 — 다른 기기가 삭제를 알 수 있게 남긴다."""

    __tablename__ = "note_tombstones"

    note_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True)
    user_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("users.id", ondelete="CASCADE"))
    seq: Mapped[int] = mapped_column(BigInteger, nullable=False)
    deleted_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class AgentToken(Base):
    """AI 연결 하나 (AI 마다 따로 발급). 토큰 원문은 저장하지 않고 해시만 둔다."""

    __tablename__ = "agent_tokens"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    user_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("users.id", ondelete="CASCADE"))
    name: Mapped[str] = mapped_column(String(128), nullable=False)
    token_hash: Mapped[str] = mapped_column(String(64), nullable=False, unique=True)
    # 쓸 수 있는 폴더 id 목록 (그 하위 폴더 포함). 최상위(폴더 없음)에는 쓸 수 없다.
    allowed_folder_ids: Mapped[list] = mapped_column(JSONB, nullable=False, default=list)
    # 켜면 (잠긴 폴더를 뺀) 모든 노트를 읽을 수 있다. 쓰기는 여전히 allowed_folder_ids 안에서만.
    read_all: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="false")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    last_used_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    revoked_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    # 이 연결의 토큰으로만 풀리게 감싼 노트 열쇠 (vault.lockbox).
    vault: Mapped[Optional[dict]] = mapped_column(JSONB(none_as_null=True), nullable=True)


class AgentWrite(Base):
    """AI 가 한 번에 쓴 묶음 — 작성자 기록, 중복 방지, 취소의 단위."""

    __tablename__ = "agent_writes"
    __table_args__ = (UniqueConstraint("token_id", "idempotency_key", name="uq_agent_writes_token_key"),)

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    user_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("users.id", ondelete="CASCADE"))
    token_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("agent_tokens.id", ondelete="CASCADE"))
    kind: Mapped[str] = mapped_column(String(16), nullable=False)  # create | append
    # 노트가 완전히 지워져도 기록은 남긴다 (그래서 FK 를 걸지 않는다).
    note_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    note_title: Mapped[str] = mapped_column(EncryptedText, nullable=False, default="")
    # create: 만든 본문 전체. append: 본문에 실제로 들어간 문자열 그대로 (앞뒤 줄바꿈 포함) — 취소할 때 이 문자열을 찾아 지운다.
    text: Mapped[str] = mapped_column(EncryptedText, nullable=False, default="")
    # 이 둘도 암호화한 계정이면 열쇠를 섞은 값 (vault.blind).
    idempotency_key: Mapped[str] = mapped_column(String(200), nullable=False)
    payload_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    response: Mapped[dict] = mapped_column(EncryptedJSON, nullable=False, default=dict)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    undone_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)


class AgentLog(Base):
    """AI 입구로 들어온 요청 기록 (거절된 것 포함). 토큰 값은 남기지 않는다."""

    __tablename__ = "agent_log"

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    token_id: Mapped[Optional[uuid.UUID]] = mapped_column(UUID(as_uuid=True), nullable=True)
    at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    action: Mapped[str] = mapped_column(String(32), nullable=False)
    status: Mapped[int] = mapped_column(Integer, nullable=False)
    note_id: Mapped[Optional[uuid.UUID]] = mapped_column(UUID(as_uuid=True), nullable=True)
    size: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    # 거절한 까닭에 노트 제목이 들어갈 수 있어 services/agent.py 가 암호화해 넣는다. 인증에 실패한 요청은 열쇠가 없다.
    detail: Mapped[str] = mapped_column(Text, nullable=False, default="")


class OAuthClient(Base):
    """OAuth 로 붙는 AI 앱이 스스로 등록한 클라이언트 (동적 등록)."""

    __tablename__ = "oauth_clients"

    client_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    client_name: Mapped[str] = mapped_column(String(200), nullable=False, default="")
    redirect_uris: Mapped[list] = mapped_column(JSONB, nullable=False, default=list)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class OAuthCode(Base):
    """사용자가 승인한 직후 한 번만 토큰으로 바꿀 수 있는 코드 (해시로 저장, 수 분 뒤 만료)."""

    __tablename__ = "oauth_codes"

    code_hash: Mapped[str] = mapped_column(String(64), primary_key=True)
    client_id: Mapped[str] = mapped_column(String(64), ForeignKey("oauth_clients.client_id", ondelete="CASCADE"))
    token_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("agent_tokens.id", ondelete="CASCADE"))
    redirect_uri: Mapped[str] = mapped_column(Text, nullable=False)
    code_challenge: Mapped[str] = mapped_column(String(128), nullable=False)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    # 이 코드로만 풀리게 감싼 노트 열쇠.
    vault: Mapped[Optional[dict]] = mapped_column(JSONB(none_as_null=True), nullable=True)


class OAuthToken(Base):
    """OAuth 로 발급한 접근·갱신 토큰 (해시로 저장). 권한은 연결된 AI 연결(agent_tokens)을 그대로 따른다."""

    __tablename__ = "oauth_tokens"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    client_id: Mapped[str] = mapped_column(String(64), ForeignKey("oauth_clients.client_id", ondelete="CASCADE"))
    token_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("agent_tokens.id", ondelete="CASCADE"))
    access_hash: Mapped[str] = mapped_column(String(64), nullable=False, unique=True)
    refresh_hash: Mapped[Optional[str]] = mapped_column(String(64), nullable=True, unique=True)
    access_expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    # {"access": …, "refresh": …}: 각 토큰으로만 풀리게 감싼 노트 열쇠.
    vault: Mapped[Optional[dict]] = mapped_column(JSONB(none_as_null=True), nullable=True)


class PushDevice(Base):
    """할 일 알림을 켠 브라우저 하나 (services/push.py)."""

    __tablename__ = "push_devices"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    user_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("users.id", ondelete="CASCADE"), index=True)
    # 애플·구글·모질라의 알림 서버 주소와, 그 기기만 풀 수 있게 잠그는 공개 열쇠.
    endpoint: Mapped[str] = mapped_column(Text, nullable=False, unique=True)
    p256dh: Mapped[str] = mapped_column(String(128), nullable=False)
    auth: Mapped[str] = mapped_column(String(64), nullable=False)
    # 켤 때의 토큰 세대. 비밀번호를 바꿔 로그아웃된 기기에는 보내지 않는다.
    token_version: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    # 보낼 것을 마지막으로 정한 때와 그때의 SyncCounter.seq.
    planned_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    planned_seq: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0, server_default="0")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class PushMessage(Base):
    """보낼 알림. body 는 받을 기기만 풀 수 있게 이미 잠근 것이라 서버도 다시 읽지 못한다."""

    __tablename__ = "push_messages"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    device_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("push_devices.id", ondelete="CASCADE"), index=True)
    send_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, index=True)
    body: Mapped[bytes] = mapped_column(LargeBinary, nullable=False)
    attempts: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
