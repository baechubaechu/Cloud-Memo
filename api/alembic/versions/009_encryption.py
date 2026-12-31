"""Encryption of notes with each person's own key (docs/ENCRYPTION.md)

Revision ID: 009
Revises: 008
Create Date: 2026-12-31

- users.vault: 비밀번호와 복구 코드로 감싼 노트 열쇠. 비어 있으면 암호화하지 않은 계정이다.
- agent_tokens, oauth_tokens, oauth_codes 의 vault: 그 연결의 비밀값으로만 풀리게 감싼 노트 열쇠.
- 이름 열의 길이 제한을 없앤다 (암호문은 원래 글보다 길다. 길이는 API 가 확인한다).
- 글자 검색용 색인과, 제목과 본문의 낱말을 따로 담아 두던 쓰지 않는 열(search_vector)을 지운다. 검색은 API 가
  풀어서 한다.

기존 노트는 바꾸지 않는다. 암호화는 각자 앱에서 켤 때 시작한다.
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import JSONB

revision: str = "009"
down_revision: Union[str, None] = "008"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

VAULTS = ("users", "agent_tokens", "oauth_tokens", "oauth_codes")
NAMES = (("folders", "name", 512), ("tags", "name", 128), ("attachments", "original_filename", 512))
SEARCH_INDEXES = (
    ("ix_notes_title_trgm", "notes USING gin (title gin_trgm_ops)"),
    ("ix_notes_content_trgm", "notes USING gin (content gin_trgm_ops)"),
    ("ix_tags_name_trgm_live", "tags USING gin (name gin_trgm_ops) WHERE deleted_at IS NULL"),
    ("ix_attachments_filename_trgm_live", "attachments USING gin (original_filename gin_trgm_ops) WHERE deleted_at IS NULL"),
)


SEARCH_VECTOR = """
ALTER TABLE notes ADD COLUMN search_vector tsvector GENERATED ALWAYS AS (
  setweight(to_tsvector('simple', coalesce(title, '')), 'A') || setweight(to_tsvector('simple', coalesce(content, '')), 'B')
) STORED
"""


def upgrade() -> None:
    for table in VAULTS:
        op.add_column(table, sa.Column("vault", JSONB(), nullable=True))
    for name, _ in SEARCH_INDEXES:
        op.execute(f"DROP INDEX IF EXISTS {name}")
    # 색인(ix_notes_search_vector)도 함께 지워진다.
    op.drop_column("notes", "search_vector")
    for table, column, _ in NAMES:
        op.alter_column(table, column, type_=sa.Text(), existing_nullable=False)


def downgrade() -> None:
    # 암호화한 계정이 있으면 되돌리지 않는다. 열쇠를 지우면 그 노트는 다시 읽을 수 없다.
    if op.get_bind().scalar(sa.text("SELECT count(*) FROM users WHERE vault IS NOT NULL")):
        raise RuntimeError("an account is encrypted: turn encryption off first")
    for table, column, length in NAMES:
        op.alter_column(table, column, type_=sa.String(length), existing_nullable=False)
    op.execute(SEARCH_VECTOR)
    op.create_index("ix_notes_search_vector", "notes", ["search_vector"], postgresql_using="gin")
    for name, on in SEARCH_INDEXES:
        op.execute(f"CREATE INDEX IF NOT EXISTS {name} ON {on}")
    for table in VAULTS:
        op.drop_column(table, "vault")
