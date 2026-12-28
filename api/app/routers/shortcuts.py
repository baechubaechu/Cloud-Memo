from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session

from app.database import get_db
from app.deps import CurrentUser
from app.schemas import ShortcutSettings
from app.services.note_names import lock_note_names
from app.services.shortcuts import load_shortcuts, save_shortcuts
from app.services.sync import touch_meta
from app.services.templates import load_settings

router = APIRouter(prefix="/shortcuts", tags=["shortcuts"])
Db = Annotated[Session, Depends(get_db)]


@router.get("", response_model=ShortcutSettings)
def list_shortcuts(db: Db, me: CurrentUser):
    return load_shortcuts(db, me)


@router.put("", response_model=ShortcutSettings)
def replace_shortcuts(body: ShortcutSettings, db: Db, me: CurrentUser):
    lock_note_names(db, me.id)
    keys = [binding.shortcut for binding in body.shortcuts]
    if len(set(keys)) != len(keys):
        raise HTTPException(status_code=409, detail="같은 단축키를 두 곳에 정할 수 없습니다.")
    for template in load_settings(db, me).templates:
        if template.shortcut in keys:
            raise HTTPException(status_code=409, detail=f"'{template.name}' 템플릿에서 사용 중인 단축키입니다.")
    save_shortcuts(me, body)
    touch_meta(db)
    db.commit()
    return body
