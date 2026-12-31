from __future__ import annotations

import argparse
import sys

from sqlalchemy import select

from app.database import SessionLocal
from app.models import User
from app.security import TOKEN_VERSION_KEY, hash_password, token_version_of


def main() -> int:
    parser = argparse.ArgumentParser(description="Change the password of the owner of this Cloud Memo server.")
    parser.add_argument("--password", required=True, help="New password")
    args = parser.parse_args()

    if not args.password.strip():
        print("ERROR: password must not be empty", file=sys.stderr)
        return 1

    db = SessionLocal()
    try:
        user = db.execute(select(User).where(User.is_owner).order_by(User.created_at.asc(), User.id.asc())).scalars().first()
        if user is None:
            print("ERROR: no user found. bootstrap first", file=sys.stderr)
            return 1
        user.hashed_password = hash_password(args.password)
        # 이전 비밀번호로 발급된 토큰을 모두 무효로 만든다 (모든 기기에서 다시 로그인).
        user.meta = {**(user.meta or {}), TOKEN_VERSION_KEY: token_version_of(user.meta) + 1}
        db.commit()
        print(f"password-updated {user.email}")
        return 0
    finally:
        db.close()


if __name__ == "__main__":
    raise SystemExit(main())
