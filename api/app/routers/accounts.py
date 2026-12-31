"""계정 관리 — 주인만 쓴다 (docs/ACCOUNTS.md). 다른 사람의 노트 제목이나 내용은 여기서도 나오지 않는다."""
from __future__ import annotations

import shutil
import uuid
from datetime import datetime
from typing import Annotated, Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import delete, func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.database import get_db
from app.deps import CurrentUser
from app.models import AgentLog, AgentToken, Attachment, Note, User
from app.services import accounts
from app.services.note_ops import create_note_record
from app.services.storage import KIND_DIRS, THUMBS_DIR, upload_root

router = APIRouter(prefix="/accounts", tags=["accounts"])

Db = Annotated[Session, Depends(get_db)]

WELCOME_TITLE = "처음 오셨나요?"
WELCOME = """이 노트는 지워도 됩니다.

- 새 노트를 만들어 바로 적으면 저절로 저장됩니다.
- 줄 앞에 `- [ ]` 를 적으면 할 일이 됩니다.
- 사진은 끌어다 놓거나 붙여 넣으면 됩니다.

앱처럼 쓰려면 홈 화면에 추가하세요.

- 아이폰, 아이패드: Safari 의 공유 단추를 누르고 "홈 화면에 추가"
- 갤럭시: Chrome 의 ⋮ 메뉴에서 "홈 화면에 추가"

추가한 앱을 처음 열 때 로그인을 한 번 더 물을 수 있습니다. 이름은 **{name}** 이고, 비밀번호는 방금 정한 것입니다.
"""


def current_owner(me: CurrentUser) -> User:
    if not me.is_owner:
        raise HTTPException(status_code=403, detail="이 서버의 주인만 할 수 있습니다.")
    return me


Owner = Annotated[User, Depends(current_owner)]


class AccountOut(BaseModel):
    id: uuid.UUID
    name: Optional[str]
    is_owner: bool
    created_at: datetime
    # 비밀번호를 정해 들어온 적이 있는지
    joined: bool
    invite_expires_at: Optional[datetime]
    note_count: int
    upload_bytes: int


class InviteOut(BaseModel):
    account: AccountOut
    # 화면이 자기 주소에 붙여 링크를 만든다. 다시 볼 수 없다.
    invite: str


class NameBody(BaseModel):
    name: str = Field(max_length=200)


def _out(db: Session, user: User) -> AccountOut:
    # 세션이 주인의 것으로 묶여 있어 남의 것은 보이지 않는다. 개수와 크기만 따로 센다.
    everyone = {"any_user": True, "include_locked": True}
    notes = db.scalar(
        select(func.count(Note.id)).where(Note.user_id == user.id, Note.deleted_at.is_(None)).execution_options(**everyone)
    )
    size = db.scalar(
        select(func.coalesce(func.sum(Attachment.size_bytes), 0)).where(Attachment.user_id == user.id).execution_options(**everyone)
    )
    return AccountOut(
        id=user.id, name=user.name, is_owner=user.is_owner, created_at=user.created_at,
        joined=user.hashed_password != accounts.NO_PASSWORD, invite_expires_at=user.invite_expires_at,
        note_count=int(notes or 0), upload_bytes=int(size or 0),
    )


def _member(db: Session, account_id: uuid.UUID) -> User:
    user = db.get(User, account_id)
    if user is None:
        raise HTTPException(status_code=404, detail="없는 계정입니다.")
    if user.is_owner:
        raise HTTPException(status_code=400, detail="주인의 계정에는 할 수 없습니다.")
    return user


@router.get("", response_model=list[AccountOut])
def list_accounts(db: Db, _: Owner):
    users = db.scalars(select(User).order_by(User.is_owner.desc(), User.created_at, User.id))
    return [_out(db, user) for user in users]


@router.post("", response_model=InviteOut)
def create_account(body: NameBody, db: Db, _: Owner):
    user_id = uuid.uuid4()
    user = User(
        id=user_id, email=f"{user_id}@member.local", name=accounts.valid_name(db, body.name),
        hashed_password=accounts.NO_PASSWORD, meta={},
    )
    token = accounts.new_invite(user)
    db.add(user)
    try:
        db.flush()
    except IntegrityError:
        db.rollback()
        raise HTTPException(status_code=409, detail="이미 있는 이름입니다.") from None
    create_note_record(db, user.id, title=WELCOME_TITLE, content=WELCOME.format(name=user.name), folder_id=None)
    db.commit()
    return InviteOut(account=_out(db, user), invite=token)


@router.patch("/{account_id}", response_model=AccountOut)
def rename_account(account_id: uuid.UUID, body: NameBody, db: Db, _: Owner):
    user = db.get(User, account_id)
    if user is None:
        raise HTTPException(status_code=404, detail="없는 계정입니다.")
    user.name = accounts.valid_name(db, body.name, but=user.id)
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        raise HTTPException(status_code=409, detail="이미 있는 이름입니다.") from None
    return _out(db, user)


@router.post("/{account_id}/invite", response_model=InviteOut)
def renew_invite(account_id: uuid.UUID, db: Db, _: Owner):
    """새 링크. 지금 비밀번호는 새 비밀번호를 정할 때까지 그대로 쓸 수 있다."""
    user = _member(db, account_id)
    token = accounts.new_invite(user)
    db.commit()
    return InviteOut(account=_out(db, user), invite=token)


@router.delete("/{account_id}", response_model=dict)
def delete_account(account_id: uuid.UUID, body: NameBody, db: Db, _: Owner):
    """계정과 그 사람의 노트, 첨부를 모두 지운다. 되돌릴 수 없어서 이름을 함께 받아 확인한다."""
    user = _member(db, account_id)
    if accounts.clean_name(body.name) != user.name:
        raise HTTPException(status_code=400, detail="이름이 맞지 않아 지우지 않았습니다.")
    everyone = {"any_user": True, "include_locked": True}
    note_ids = db.scalars(select(Note.id).where(Note.user_id == user.id).execution_options(**everyone)).all()
    token_ids = db.scalars(select(AgentToken.id).where(AgentToken.user_id == user.id).execution_options(**everyone)).all()
    if token_ids:
        db.execute(delete(AgentLog).where(AgentLog.token_id.in_(token_ids)))
    # 노트, 폴더, 첨부, AI 연결은 외래 키의 ON DELETE CASCADE 로 함께 지워진다.
    db.execute(delete(User).where(User.id == user.id))
    db.commit()
    root = upload_root()
    for note_id in note_ids:
        for sub in (*KIND_DIRS.values(), THUMBS_DIR):
            shutil.rmtree(root / sub / str(note_id), ignore_errors=True)
    return {"ok": True}
