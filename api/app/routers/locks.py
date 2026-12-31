"""잠금 폴더의 비밀번호와 잠금 풀기 (docs/LOCKED_FOLDERS.md).

    GET  /lock                비밀번호를 정했는지, 이 요청이 잠금을 푼 상태인지
    POST /lock/unlock         비밀번호로 풀기. 받은 토큰을 X-Folder-Unlock 헤더로 보내는 동안만 열린다
    PUT  /lock/password       처음 정하기, 바꾸기(지금 비밀번호), 다시 정하기(로그인 비밀번호)
    PUT  /folders/{id}/lock   폴더 잠그기, 잠금 없애기
"""
import uuid
from typing import Annotated, Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.database import get_db
from app.deps import CurrentUser
from app.models import Folder, User
from app.schemas import FolderOut
from app.security import create_unlock_token, hash_password, verify_password
from app.services import locks
from app.services.note_names import lock_note_names
from app.services.sync import touch_meta
from app.services.throttle import check_login, throttle_for

router = APIRouter(tags=["locks"])
Db = Annotated[Session, Depends(get_db)]


class LockStatus(BaseModel):
    has_password: bool
    unlocked: bool


class Unlock(BaseModel):
    password: str = Field(max_length=200)


class LockPassword(BaseModel):
    password: str = Field(min_length=4, max_length=200)
    current: Optional[str] = Field(default=None, max_length=200)
    # 잠금 비밀번호를 잊었을 때.
    login_password: Optional[str] = Field(default=None, max_length=200)


class UnlockToken(BaseModel):
    token: str


class FolderLock(BaseModel):
    locked: bool


def _stored(user: User) -> dict:
    return (user.meta or {}).get(locks.PASSWORD_KEY) or {}


def _check(me: User, password: str, hashed: str) -> None:
    throttle = throttle_for(f"lock:{me.id}")
    throttle.check()
    ok = verify_password(password, hashed)
    throttle.record(ok)
    _refuse_unless(ok)


def _refuse_unless(ok: bool) -> None:
    if not ok:
        # 401 은 화면이 로그아웃으로 받아들인다.
        raise HTTPException(status_code=403, detail="비밀번호가 맞지 않습니다.")


@router.get("/lock", response_model=LockStatus)
def lock_status(db: Db, me: CurrentUser):
    return LockStatus(has_password=bool(_stored(me)), unlocked=locks.hidden(db) is None)


@router.post("/lock/unlock", response_model=UnlockToken)
def unlock(body: Unlock, me: CurrentUser):
    stored = _stored(me)
    if not stored:
        raise HTTPException(status_code=409, detail="잠금 비밀번호를 아직 정하지 않았습니다.")
    _check(me, body.password, stored["hash"])
    return UnlockToken(token=create_unlock_token(str(me.id), stored["version"]))


@router.put("/lock/password", response_model=UnlockToken)
def set_password(body: LockPassword, db: Db, me: CurrentUser):
    lock_note_names(db, me.id)
    db.refresh(me)
    stored = _stored(me)
    if stored:
        if body.login_password is not None:
            _refuse_unless(check_login(db, None, body.login_password, user=me) is not None)
        elif body.current is not None:
            _check(me, body.current, stored["hash"])
        else:
            raise HTTPException(status_code=403, detail="지금 비밀번호를 입력해 주세요.")
    version = int(stored.get("version", 0)) + 1
    me.meta = {**(me.meta or {}), locks.PASSWORD_KEY: {"hash": hash_password(body.password), "version": version}}
    db.commit()
    return UnlockToken(token=create_unlock_token(str(me.id), version))


@router.put("/folders/{folder_id}/lock", response_model=FolderOut)
def set_folder_lock(folder_id: uuid.UUID, body: FolderLock, db: Db, me: CurrentUser):
    lock_note_names(db, me.id)
    folder = db.get(Folder, folder_id)
    if folder is None or folder.user_id != me.id or folder.deleted_at is not None:
        raise HTTPException(status_code=404, detail="Not found")
    if folder.locked == body.locked:
        return folder
    if body.locked and not _stored(me):
        raise HTTPException(status_code=409, detail="잠금 비밀번호를 먼저 정해 주세요.")
    if not body.locked:
        locks.require_open(db, folder.id)
    before = locks.locked_folder_ids(db, me.id)
    folder.meta = {**(folder.meta or {}), locks.FOLDER_LOCK_KEY: body.locked}
    db.flush()
    locks.touch_notes_in(db, set(before ^ locks.locked_folder_ids(db, me.id)))
    touch_meta(db)
    db.commit()
    locks.apply_scope(db, me, unlocked=db.info["unlock_token_valid"])
    return folder
