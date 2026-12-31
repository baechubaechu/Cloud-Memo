"""Accounts: several people on one server

Revision ID: 008
Revises: 007
Create Date: 2026-12-31

- users.name: 로그인할 때 쓰는 이름 (대소문자를 가리지 않고 하나뿐). 주인은 비워 두면 비밀번호만으로 들어온다.
- users.is_owner: 계정을 만들고 지울 수 있는 사람. 지금 있는 (가장 먼저 만든) 사용자가 주인이 된다.
- users.invite_hash, invite_expires_at: 비밀번호를 정하는 한 번 쓰는 링크. 원문은 저장하지 않는다.
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = "008"
down_revision: Union[str, None] = "007a"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column("users", sa.Column("name", sa.String(64), nullable=True))
    op.add_column("users", sa.Column("is_owner", sa.Boolean(), nullable=False, server_default=sa.false()))
    op.add_column("users", sa.Column("invite_hash", sa.String(64), nullable=True))
    op.add_column("users", sa.Column("invite_expires_at", sa.DateTime(timezone=True), nullable=True))
    op.create_index("uq_users_name_lower", "users", [sa.text("lower(name)")], unique=True)
    op.create_unique_constraint("uq_users_invite_hash", "users", ["invite_hash"])
    op.execute("UPDATE users SET is_owner = true WHERE id = (SELECT id FROM users ORDER BY created_at, id LIMIT 1)")


def downgrade() -> None:
    op.drop_constraint("uq_users_invite_hash", "users", type_="unique")
    op.drop_index("uq_users_name_lower", table_name="users")
    for column in ("invite_expires_at", "invite_hash", "is_owner", "name"):
        op.drop_column("users", column)
