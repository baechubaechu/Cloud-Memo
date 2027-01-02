import uuid
from typing import Annotated, Optional

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, status
from fastapi.security import OAuth2PasswordRequestForm
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.database import get_db
from app.deps import CurrentUser
from app.models import Folder, User
from app.schemas import TemplateOut, TemplateSettings, UserOut
from app.security import create_access_token, token_version_of
from app.services import accounts, encryption, vault
from app.services.note_ops import create_note_record
from app.services.templates import save_settings
from app.services.throttle import check_login

router = APIRouter(prefix="/auth", tags=["auth"])

Db = Annotated[Session, Depends(get_db)]


WELCOME_TITLE = "처음 오셨나요?"
WELCOME = """이 노트는 지워도 됩니다.

- 새 노트를 만들어 바로 적으면 저절로 저장됩니다.
- 줄 앞에 `[]` 를 적고 스페이스를 누르면 할 일이 됩니다.
- 오늘 할 일은 "데일리" 폴더의 오늘 노트에 모입니다. 못 끝낸 일은 다음 날로 이어집니다.
- 사진은 끌어다 놓거나 붙여 넣으면 됩니다.

앱처럼 쓰려면 홈 화면에 추가하세요.

- 아이폰, 아이패드: Safari 의 공유 단추를 누르고 "홈 화면에 추가". 공유 단추가 없으면 오른쪽 아래 ⋯ 안에 있고, "홈 화면에 추가"가 안 보이면 아랫줄의 "더 보기"를 누르세요.
- 갤럭시: Chrome 의 ⋮ 메뉴에서 "홈 화면에 추가"를 누르고 "설치"
- Windows PC, 맥: 이 창 대신 바탕화면 위젯이 있는 앱을 쓸 수 있습니다. 브라우저로 메모 주소를 열고 "계정"에서 "PC 앱 받기"(맥에서는 "맥 앱 받기")를 누르세요.

추가한 앱을 처음 열 때 로그인을 한 번 더 물을 수 있습니다. 이름은 **{name}** 이고, 비밀번호는 방금 정한 것입니다.
"""


def _start_daily_notes(db: Session, user: User) -> None:
    """오늘 노트를 미리 정해 둔다. 정하지 않으면 바탕화면 위젯과 할 일이 비어 있고, 처음 쓰는 사람은 템플릿부터 배워야 한다."""
    folder = Folder(id=uuid.uuid4(), user_id=user.id, name="데일리")
    db.add(folder)
    save_settings(user, TemplateSettings(daily_configured=True, templates=[TemplateOut(
        id=uuid.uuid4(), name="데일리", title="{{date:YYYY-MM-DD ddd}}", content="## 할 일\n\n## 메모\n",
        target_folder_id=folder.id, daily=True, daily_carry=True,
    )]))


def _issue_token(user: User, key: Optional[bytes]):
    """key 는 이 사람의 노트 열쇠. 암호화하지 않은 계정이면 None."""
    subject = str(user.id)
    token = create_access_token(subject, token_version=token_version_of(user.meta), vault_key=vault.for_token(key, subject))
    return {"access_token": token, "token_type": "bearer"}


@router.post("/login")
def login_form(db: Db, form: OAuth2PasswordRequestForm = Depends()):
    """이름과 비밀번호로 로그인한다. 이름을 비우면(또는 옛 화면이 보내던 "local") 주인으로 본다."""
    user = check_login(db, form.username, form.password)
    if user is None:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid credentials")
    return _issue_token(user, encryption.key_from_password(user, form.password))


@router.post("/token")
def token_alias(db: Db, form: OAuth2PasswordRequestForm = Depends()):
    return login_form(db, form)


@router.post("/renew")
def renew(me: CurrentUser):
    """아직 유효한 토큰을 새 토큰으로 바꿔 준다 (만료가 다시 시작된다).

    비밀번호를 바꾼 뒤의 옛 토큰은 여기까지 오지 못한다 — 인증에서 이미 걸러진다.
    """
    return _issue_token(me, vault.current_key())


class InviteBody(BaseModel):
    invite: str = Field(min_length=20, max_length=200)


class AcceptBody(InviteBody):
    password: str = Field(max_length=1000)
    # 이미 쓰던 계정의 비밀번호를 잊었을 때만.
    recovery_code: str = Field(default="", max_length=100)


@router.post("/invite")
def read_invite(body: InviteBody, db: Db):
    """링크가 아직 쓸 수 있는지와 누구의 것인지."""
    user = accounts.invited(db, body.invite)
    return {"name": user.name, "needs_recovery_code": user.encrypted}


@router.post("/invite/accept")
def accept_invite(body: AcceptBody, db: Db):
    """비밀번호를 정하고 바로 로그인한다. 링크는 여기서 끝난다.

    처음이면 이때 노트 열쇠가 생기고, 복구 코드를 한 번만 보여 준다. 이미 쓰던 계정이면 노트를 열 복구 코드가 있어야 한다.
    링크만으로는 노트를 볼 수 없으므로, 링크를 만든 주인도 볼 수 없다.
    """
    user = accounts.invited(db, body.invite)
    if user.encrypted:
        key = encryption.key_from_recovery(user, body.recovery_code)
        accounts.set_password(user, body.password, key)
        db.commit()
        return _issue_token(user, key)
    accounts.set_password(user, body.password)
    key, code = encryption.set_up(user, body.password)
    vault.use(key)
    welcome = create_note_record(db, user.id, title=WELCOME_TITLE, content=WELCOME.format(name=user.name), folder_id=None)
    _start_daily_notes(db, user)
    db.commit()
    return {**_issue_token(user, key), "recovery_code": code, "welcome_note_id": welcome.id}


class PasswordBody(BaseModel):
    current: str = Field(max_length=1000)
    password: str = Field(max_length=1000)


@router.post("/password")
def change_password(body: PasswordBody, db: Db, me: CurrentUser):
    """내 비밀번호를 바꾼다. 다른 기기는 모두 다시 로그인해야 하고, 이 기기는 새 토큰을 받는다."""
    _confirm(db, me, body.current)
    accounts.set_password(me, body.password, vault.current_key())
    db.commit()
    return _issue_token(me, vault.current_key())


# ---------- 암호화 (docs/ENCRYPTION.md) ----------


class CurrentPassword(BaseModel):
    current: str = Field(max_length=1000)


def _confirm(db: Session, me: User, password: str) -> None:
    if check_login(db, None, password, user=me) is None:
        # 401 이면 화면이 로그인이 풀린 것으로 보고 나가 버린다.
        raise HTTPException(status_code=400, detail="지금 비밀번호가 맞지 않습니다.")


@router.get("/encryption")
def encryption_status(db: Db, me: CurrentUser):
    """must_reconnect: 지금 켜면 다시 연결해야 하는 AI 연결. 켜기 전에 한 번씩 쓰면 여기서 빠진다."""
    return {"on": me.encrypted, "must_reconnect": [] if me.encrypted else encryption.must_reconnect(db, me)}


@router.post("/encryption")
def encryption_on(body: CurrentPassword, db: Db, me: CurrentUser, later: BackgroundTasks):
    """지금 있는 노트를 모두 암호화한다. 복구 코드는 이 응답에서 한 번만 보여 준다. 다른 기기는 다시 로그인해야 한다."""
    _confirm(db, me, body.current)
    key, code = encryption.turn_on(db, me, body.current)
    result = {**_issue_token(me, key), "recovery_code": code}
    db.close()  # 이 요청이 표를 쥐고 있으면 아래 일이 시작하지 못한다
    later.add_task(encryption.sweep_old_rows)
    return result


@router.post("/encryption/off")
def encryption_off(body: CurrentPassword, db: Db, me: CurrentUser):
    """모두 풀어서 켜기 전으로 되돌린다. 주인만 할 수 있다. 초대받은 사람의 노트는 언제나 암호화되어 있다."""
    if not me.is_owner:
        raise HTTPException(status_code=403, detail="이 서버의 주인만 할 수 있습니다.")
    _confirm(db, me, body.current)
    key = vault.current_key()
    if key is None:
        raise HTTPException(status_code=409, detail="암호화하지 않은 계정입니다.")
    encryption.turn_off(db, me, key)
    return _issue_token(me, None)


@router.post("/recovery-code")
def renew_recovery_code(body: CurrentPassword, db: Db, me: CurrentUser):
    """새 복구 코드. 앞서 만든 것은 못 쓰게 된다."""
    _confirm(db, me, body.current)
    key = vault.current_key()
    if key is None:
        raise HTTPException(status_code=409, detail="암호화하지 않은 계정입니다.")
    code = encryption.new_recovery_code(me, key)
    db.commit()
    return {"recovery_code": code}


@router.post("/logout")
def logout(_: CurrentUser):
    """JWT is stateless — client just drops the token. Endpoint exists for completeness/future revocation."""
    return {"ok": True}


@router.get("/me", response_model=UserOut)
def me(me: CurrentUser):
    return me
