"""앱을 닫아 두어도 할 일 알림을 받을 기기 (services/push.py).

    GET    /push/key             등록할 때 쓰는 서버의 공개 열쇠
    PUT    /push/device          이 기기에서 알림 켜기 (이미 켠 기기는 앱을 열 때마다 다시 부른다)
    POST   /push/device/test     이 기기에 시험 알림 보내기
    POST   /push/device/remove   끄기
"""
from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from app.database import get_db
from app.deps import CurrentUser
from app.models import PushDevice
from app.services import push, web_push

router = APIRouter(prefix="/push", tags=["push"])

Db = Annotated[Session, Depends(get_db)]


class Endpoint(BaseModel):
    endpoint: str = Field(max_length=2000)


class Device(Endpoint):
    p256dh: str = Field(max_length=128)
    auth: str = Field(max_length=64)


@router.get("/key")
def key(_: CurrentUser):
    return {"key": web_push.server_key()}


@router.put("/device")
def turn_on(body: Device, db: Db, me: CurrentUser):
    if not web_push.valid_endpoint(body.endpoint):
        raise HTTPException(status_code=400, detail="이 브라우저의 알림 주소를 알 수 없습니다.")
    try:
        web_push.read_keys(body.p256dh, body.auth)
    except ValueError:
        raise HTTPException(status_code=400, detail="이 브라우저의 알림 열쇠를 읽지 못했습니다.") from None
    device = push.register(db, me, body.endpoint, body.p256dh, body.auth)
    if device.planned_at is None:
        user_id = me.id
        db.commit()
        push.plan(user_id)
    return {"ok": True}


@router.post("/device/test")
def test(body: Endpoint, db: Db, me: CurrentUser):
    device = db.scalar(select(PushDevice).where(PushDevice.endpoint == body.endpoint, PushDevice.user_id == me.id))
    if device is None:
        raise HTTPException(status_code=404, detail="이 기기는 알림이 꺼져 있습니다.")
    sealed = web_push.seal(web_push.message("할 일 알림이 켜졌습니다", "시각을 적은 할 일을 이렇게 알려 드립니다.", tag="test"), device.p256dh, device.auth)
    if not 200 <= web_push.send(device.endpoint, sealed) < 300:
        raise HTTPException(status_code=502, detail="알림 서버가 받지 않았습니다. 잠시 뒤 다시 시도해 주세요.")
    return {"ok": True}


@router.post("/device/remove")
def turn_off(body: Endpoint, db: Db, me: CurrentUser):
    db.execute(delete(PushDevice).where(PushDevice.endpoint == body.endpoint, PushDevice.user_id == me.id))
    db.commit()
    return {"ok": True}
