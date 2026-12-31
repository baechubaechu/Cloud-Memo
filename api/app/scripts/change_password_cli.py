from __future__ import annotations

import argparse
import sys

from sqlalchemy import select

from app.database import SessionLocal
from app.models import User
from app.security import bump_token_version, hash_password
from app.services import vault


def main() -> int:
    parser = argparse.ArgumentParser(description="Change the password of the owner of this Cloud Memo server.")
    parser.add_argument("--password", required=True, help="New password")
    parser.add_argument("--recovery-code", default="", help="Needed when the notes of the owner are encrypted")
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
        if user.encrypted:
            # 비밀번호만 바꾸면 노트를 열 수 없게 된다. 복구 코드로 연 열쇠를 새 비밀번호로 다시 감싼다.
            try:
                key = vault.open_with_recovery(user.vault, args.recovery_code)
            except vault.VaultError:
                print("ERROR: the notes are encrypted. Give the recovery code with --recovery-code. Nothing was changed.", file=sys.stderr)
                return 1
            user.vault = vault.wrap_with_password(user.vault, key, args.password)
        user.hashed_password = hash_password(args.password)
        # 이전 비밀번호로 발급된 토큰을 모두 무효로 만든다 (모든 기기에서 다시 로그인).
        user.meta = bump_token_version(user.meta)
        db.commit()
        print(f"password-updated {user.email}")
        return 0
    finally:
        db.close()


if __name__ == "__main__":
    raise SystemExit(main())
