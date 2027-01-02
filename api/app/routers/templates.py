import uuid
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session

from app.database import get_db
from app.deps import CurrentUser
from app.schemas import TemplateBody, TemplateOut, TemplateSettings
from app.services.note_names import lock_note_names
from app.services.shortcuts import load_shortcuts, save_shortcuts
from app.services.sync import touch_meta
from app.services.templates import live_folder_ids, load_settings, require_folder, save_settings

router = APIRouter(prefix="/templates", tags=["templates"])
Db = Annotated[Session, Depends(get_db)]


def checked_body(body: TemplateBody, settings: TemplateSettings, exclude=None):
    body.name = body.name.strip()
    body.title = body.title.strip()
    if not body.name:
        raise HTTPException(status_code=400, detail="템플릿 이름을 입력해 주세요.")
    if len(body.content) + sum(len(t.content) for t in settings.templates if t.id != exclude) > 2_000_000:
        raise HTTPException(status_code=400, detail="템플릿 본문 전체 용량 제한을 초과했습니다.")
    for other in settings.templates:
        if other.id == exclude:
            continue
        if other.name.lower() == body.name.lower():
            raise HTTPException(status_code=409, detail="같은 이름의 템플릿이 이미 있습니다.")
        if body.shortcut and other.shortcut == body.shortcut:
            raise HTTPException(status_code=409, detail="다른 템플릿에서 사용 중인 단축키입니다.")


def claim_shortcut(db, me, body: TemplateBody):
    """명령·노트에 정한 단축키와 겹치면 막는다. 오늘 노트 템플릿은 '오늘 노트 열기' 명령의 단축키를 이어받는다."""
    if not body.shortcut:
        return
    current = load_shortcuts(db, me)
    rest = [b for b in current.shortcuts if not (body.daily and b.command == "today-note")]
    if any(b.shortcut == body.shortcut for b in rest):
        raise HTTPException(status_code=409, detail="다른 명령이나 노트에서 사용 중인 단축키입니다.")
    if len(rest) != len(current.shortcuts):
        save_shortcuts(me, current.model_copy(update={"shortcuts": rest}))


def commit_settings(db, me, settings, saved=None):
    """방금 저장한 템플릿이 '오늘 노트' 표시나 폴더를 가져가면 다른 템플릿에서는 뗀다."""
    for other in settings.templates:
        if saved is None or other.id == saved.id:
            continue
        if saved.daily:
            other.daily = False
        other.auto_folder_ids = [f for f in other.auto_folder_ids if f not in saved.auto_folder_ids]
    settings.daily_configured = settings.daily_configured or any(t.daily for t in settings.templates)
    save_settings(me, settings)
    touch_meta(db)
    db.commit()
    return settings


# 서버만 쓰는 값.
INTERNAL = {"daily_dated", "plans", "planned_note_id", "planned", "planned_moved"}


@router.get("", response_model=TemplateSettings, response_model_exclude=INTERNAL)
def list_templates(db: Db, me: CurrentUser):
    return load_settings(db, me)


@router.post("", response_model=TemplateSettings, response_model_exclude=INTERNAL)
def create_template(body: TemplateBody, db: Db, me: CurrentUser):
    lock_note_names(db, me.id)
    settings = load_settings(db, me)
    if len(settings.templates) >= 100:
        raise HTTPException(status_code=400, detail="템플릿은 최대 100개까지 만들 수 있습니다.")
    require_folder(db, me.id, body.target_folder_id)
    checked_body(body, settings)
    claim_shortcut(db, me, body)
    body.auto_folder_ids = live_folder_ids(db, me.id, body.auto_folder_ids)
    template = TemplateOut(id=uuid.uuid4(), **body.model_dump())
    settings.templates.append(template)
    return commit_settings(db, me, settings, template)


@router.put("/{template_id}", response_model=TemplateSettings, response_model_exclude=INTERNAL)
def update_template(template_id: uuid.UUID, body: TemplateBody, db: Db, me: CurrentUser):
    lock_note_names(db, me.id)
    settings = load_settings(db, me)
    position = next((i for i, t in enumerate(settings.templates) if t.id == template_id), None)
    if position is None:
        raise HTTPException(status_code=404, detail="템플릿을 찾을 수 없습니다.")
    require_folder(db, me.id, body.target_folder_id)
    checked_body(body, settings, template_id)
    claim_shortcut(db, me, body)
    body.auto_folder_ids = live_folder_ids(db, me.id, body.auto_folder_ids)
    template = TemplateOut(id=template_id, **body.model_dump())
    settings.templates[position] = template
    return commit_settings(db, me, settings, template)


@router.delete("/{template_id}", response_model=TemplateSettings, response_model_exclude=INTERNAL)
def delete_template(template_id: uuid.UUID, db: Db, me: CurrentUser):
    lock_note_names(db, me.id)
    settings = load_settings(db, me)
    if not any(t.id == template_id for t in settings.templates):
        raise HTTPException(status_code=404, detail="템플릿을 찾을 수 없습니다.")
    settings.templates = [t for t in settings.templates if t.id != template_id]
    return commit_settings(db, me, settings)
