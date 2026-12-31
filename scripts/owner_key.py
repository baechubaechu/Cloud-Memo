"""For tests that use the database directly: the key of the owner's notes on a throwaway server.

`python scripts/owner_key.py` encrypts the still empty owner account, so that every other live test
runs against encrypted notes (scripts/test-live.sh, ENCRYPTED=1).
"""
import os
import sys
from pathlib import Path

os.environ.setdefault("DAILY_CHECK_SECONDS", "0")
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "api"))

from sqlalchemy import select  # noqa: E402

from app.database import SessionLocal  # noqa: E402
from app.models import Note, User  # noqa: E402
from app.services import encryption, vault  # noqa: E402

PASSWORD = "1234"


def owner_key():
    """None when the account is not encrypted. Pass it to `vault.using`."""
    with SessionLocal() as db:
        user = db.scalars(select(User).where(User.is_owner)).one()
        return vault.open_with_password(user.vault, PASSWORD) if user.encrypted else None


if __name__ == "__main__":
    with SessionLocal() as db:
        assert db.scalars(select(Note.id)).first() is None, "only for an empty database"
        owner = db.scalars(select(User).where(User.is_owner)).one()
        encryption.set_up(owner, PASSWORD)
        db.commit()
