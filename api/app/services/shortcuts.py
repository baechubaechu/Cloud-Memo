"""User-defined shortcuts for app commands and notes, stored in the existing metadata document."""
from sqlalchemy.orm import Session

from app.models import User
from app.schemas import ShortcutSettings

KEY = "shortcuts"


def load_shortcuts(db: Session, user: User) -> ShortcutSettings:
    db.refresh(user, attribute_names=["meta"])
    return ShortcutSettings.model_validate((user.meta or {}).get(KEY, {}))


def save_shortcuts(user: User, settings: ShortcutSettings):
    user.meta = {**(user.meta or {}), KEY: settings.model_dump(mode="json", exclude_none=True)}
