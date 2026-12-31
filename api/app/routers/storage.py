"""Storage usage report (filesystem + DB metadata)."""
from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.database import get_db
from app.deps import CurrentUser
from app.models import Attachment
from app.schemas import StorageUsage
from app.services.storage import KIND_DIRS, upload_root

router = APIRouter(prefix="/storage", tags=["storage"])

Db = Annotated[Session, Depends(get_db)]


@router.get("/usage", response_model=StorageUsage)
def usage(db: Db, me: CurrentUser):
    # 폴더를 통째로 재면 다른 사람의 것까지 섞인다. 내 첨부만 센다.
    rows = db.execute(
        select(Attachment.kind, func.count(Attachment.id), func.sum(Attachment.size_bytes))
        .where(Attachment.user_id == me.id, Attachment.deleted_at.is_(None))
        .group_by(Attachment.kind)
        .execution_options(include_locked=True)
    ).all()
    by_kind = {**dict.fromkeys(KIND_DIRS, 0), **{kind: int(size) for kind, _, size in rows}}
    total = sum(by_kind.values())
    count = sum(n for _, n, _ in rows)
    return StorageUsage(
        upload_root=str(upload_root()),
        total_bytes=total,
        by_kind=by_kind,
        attachments_count=int(count),
    )
