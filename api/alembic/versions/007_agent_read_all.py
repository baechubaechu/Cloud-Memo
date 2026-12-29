"""AI connections: optional read access to every note

Revision ID: 007
Revises: 006
Create Date: 2026-12-29

- agent_tokens.read_all: 켜면 이 연결은 (잠긴 폴더를 뺀) 모든 노트를 읽을 수 있다. 쓰기·옮기기·지우기는
  여전히 allowed_folder_ids 안에서만 된다. 기본은 꺼짐 — 기존 연결은 그대로다.
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = "007"
down_revision: Union[str, None] = "006"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column("agent_tokens", sa.Column("read_all", sa.Boolean(), nullable=False, server_default=sa.false()))


def downgrade() -> None:
    op.drop_column("agent_tokens", "read_all")
