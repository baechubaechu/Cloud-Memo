"""User-owned template settings stored in the existing metadata document."""
import uuid

from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import Folder, User
from app.schemas import TemplateSettings

KEY = "note_templates"


def load_settings(db: Session, user: User) -> TemplateSettings:
    db.refresh(user, attribute_names=["meta"])
    return TemplateSettings.model_validate((user.meta or {}).get(KEY, {}))


def require_folder(db: Session, user_id: uuid.UUID, folder_id: uuid.UUID | None):
    if folder_id is None:
        return
    folder = db.get(Folder, folder_id)
    if not folder or folder.user_id != user_id or folder.deleted_at is not None:
        raise HTTPException(status_code=404, detail="대상 폴더를 찾을 수 없습니다.")


def live_folder_ids(db: Session, user_id: uuid.UUID, folder_ids: list[uuid.UUID]) -> list[uuid.UUID]:
    """중복과 그 사이 지워진 폴더를 뺀다. 지워진 폴더 때문에 템플릿 저장이 막히지 않게 한다."""
    if not folder_ids:
        return []
    live = set(db.scalars(
        select(Folder.id).where(Folder.id.in_(folder_ids), Folder.user_id == user_id, Folder.deleted_at.is_(None))
    ))
    return [folder_id for folder_id in dict.fromkeys(folder_ids) if folder_id in live]


def save_settings(user: User, settings: TemplateSettings):
    user.meta = {**(user.meta or {}), KEY: settings.model_dump(mode="json")}
