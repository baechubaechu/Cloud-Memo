import uuid
from datetime import date, datetime
from typing import Dict, List, Optional

from pydantic import BaseModel, Field, model_validator


class TokenRequest(BaseModel):
    username: str
    password: str


class UserOut(BaseModel):
    id: uuid.UUID
    # `str`, not EmailStr — accepts hostnames without TLD like "admin@local"
    email: str
    name: Optional[str] = None
    is_owner: bool = False
    encrypted: bool = False

    model_config = {"from_attributes": True}


class FolderCreate(BaseModel):
    # 오프라인에서 먼저 만든 기기가 정한 id. 응답을 못 받아 다시 보내도 하나만 생긴다.
    id: Optional[uuid.UUID] = None
    name: str = Field(min_length=1, max_length=512)
    parent_id: Optional[uuid.UUID] = None
    sort_order: int = 0


class FolderUpdate(BaseModel):
    name: Optional[str] = Field(default=None, min_length=1, max_length=512)
    parent_id: Optional[uuid.UUID] = None
    sort_order: Optional[int] = None


class FolderOut(BaseModel):
    id: uuid.UUID
    parent_id: Optional[uuid.UUID]
    name: str
    sort_order: int
    created_at: datetime
    updated_at: datetime
    deleted_at: Optional[datetime] = None
    updated_link_note_count: Optional[int] = None
    # 직접 잠근 폴더 / 잠근 폴더이거나 그 하위 폴더.
    locked: bool = False
    in_locked: bool = False
    # 폴더째 아카이브에 넣은 폴더.
    archived: bool = False

    model_config = {"from_attributes": True}


class FolderArchive(BaseModel):
    archived: bool


class FolderArchiveResult(BaseModel):
    folder_count: int
    # 아카이브 여부가 실제로 바뀐 노트 수.
    note_count: int


class TagCreate(BaseModel):
    id: Optional[uuid.UUID] = None
    name: str = Field(min_length=1, max_length=128)


class TagOut(BaseModel):
    id: uuid.UUID
    name: str
    created_at: datetime
    deleted_at: Optional[datetime] = None

    model_config = {"from_attributes": True}


class NoteCreate(BaseModel):
    # 오프라인에서 먼저 만든 기기가 정한 id. 응답을 못 받아 다시 보내도 하나만 생긴다.
    id: Optional[uuid.UUID] = None
    title: str = ""
    content: str = ""
    folder_id: Optional[uuid.UUID] = None
    tag_ids: List[uuid.UUID] = []
    template_id: Optional[uuid.UUID] = None
    template_timezone_offset: int = Field(default=0, ge=-840, le=840)


class CarriedTodos(BaseModel):
    """지난 데일리 노트(note_id)에서 오늘 노트로 이어 넣은 할 일."""
    note_id: uuid.UUID
    texts: List[str] = Field(max_length=1000)


class DailyNoteCreate(BaseModel):
    """앱이 템플릿을 실행해 완성한 그날의 노트."""
    date: date
    template_id: uuid.UUID
    title: str = Field(min_length=1, max_length=512)
    content: str = ""
    folder_id: Optional[uuid.UUID] = None
    # 사용자가 누르지 않았는데 만드는 것인지.
    auto: bool = False
    # content 에 이어 넣은 할 일.
    carried: Optional[CarriedTodos] = None


class DailyCarryRequest(BaseModel):
    date: date
    content: str
    # false 면 날짜나 반복을 적은 할 일만 넣는다.
    carry: bool = True


class DailyCarryResult(BaseModel):
    content: str
    carried: Optional[CarriedTodos] = None


class DailyNoteResult(BaseModel):
    created: bool
    # 새로 만들었거나 이미 있던 노트. 자동으로 만들지 않기로 한 날이면 null.
    note_id: Optional[uuid.UUID] = None


# Ctrl/Cmd+Alt(+Shift)+글자·숫자, 또는 Shift·Ctrl·Alt 중 하나 이상과 Enter (web templateShortcuts.ts 와 같은 규칙).
TEMPLATE_SHORTCUT = (
    r"^(Mod\+Alt\+(Shift\+)?(Key[A-Z]|Digit[0-9])|(Mod\+(Alt\+)?(Shift\+)?|Alt\+(Shift\+)?|Shift\+)Enter)$"
)


class TemplateBody(BaseModel):
    name: str = Field(min_length=1, max_length=128)
    title: str = Field(default="", max_length=512)
    content: str = Field(default="", max_length=1_000_000)
    shortcut: Optional[str] = Field(default=None, pattern=TEMPLATE_SHORTCUT)
    target_folder_id: Optional[uuid.UUID] = None
    # 이 폴더들(과 하위 폴더)에 새 노트를 만들면 앱이 이 템플릿을 적용한다. 한 폴더에는 템플릿 하나만.
    auto_folder_ids: List[uuid.UUID] = Field(default_factory=list, max_length=200)
    # "오늘 노트 열기" 가 쓰는 템플릿. 사용자마다 한 개만 켜진다.
    daily: bool = False
    # 오늘 노트를 여는 사람이 없어도 daily_time 에 만들어 둔다. 서버가 만들고, 코드가 든 템플릿은 앱이나 위젯이 만든다.
    daily_auto: bool = True
    daily_time: str = Field(default="03:00", pattern=r"^([01]\d|2[0-3]):[0-5]\d$")
    # 지난 데일리 노트에서 못 끝낸 할 일을 오늘 노트에 이어 넣는다.
    daily_carry: bool = False
    # 있으면 content 대신 이 노트의 그때 내용을 본문으로 쓴다.
    content_note_id: Optional[uuid.UUID] = None


class TemplateOut(TemplateBody):
    id: uuid.UUID


class DailyCarry(CarriedTodos):
    # 할 일을 받은 오늘 노트.
    to_note_id: uuid.UUID


class PlannedLine(BaseModel):
    # "월세 @매달 1일 09:00". 읽고 쓰는 것은 services/todo_dates.py.
    text: str
    # 정한 날. 반복은 여기부터 찾는다.
    added: date


class TemplateSettings(BaseModel):
    templates: List[TemplateOut] = Field(default_factory=list)
    # 오늘 노트 템플릿을 한 번이라도 정했는지. 지운 템플릿을 앱이 다시 자동으로 만들지 않게 한다.
    daily_configured: bool = False
    # 마지막으로 오늘 노트를 만든 날. 그날 만든 노트를 지우면 자동으로 다시 만들지 않는다.
    daily_created_on: Optional[date] = None
    # 이어 넣은 뒤 아직 지난 노트에서 끝내지 않은 할 일. 거기서 체크하면 오늘 노트에서도 체크한다.
    daily_carried: Optional[DailyCarry] = None
    # 예정된 할 일(todo_key)을 넣은 가장 나중 노트의 날. 그 노트에서 줄을 지웠는지 알아보는 데 쓴다 (todo_schedule.py).
    daily_dated: Dict[str, date] = Field(default_factory=dict)
    # 할 일 화면에서 날짜나 반복을 정한 할 일.
    plans: List[PlannedLine] = Field(default_factory=list)
    # 예전에 데일리 노트에 적은 것을 여기로 옮겼는지 (todo_plan.move_once).
    planned_moved: bool = False
    # 잠깐 "예정된 할 일" 노트에 두던 때의 노트와, 거기 있는 할 일(todo_key)을 정한 날. 옮기면 비운다 (todo_plan._adopt_note).
    planned_note_id: Optional[uuid.UUID] = None
    planned: Dict[str, date] = Field(default_factory=dict)


class ShortcutBinding(BaseModel):
    """단축키 하나: 앱 명령을 실행하거나 노트를 연다. 템플릿의 단축키는 템플릿에 있다."""
    shortcut: str = Field(pattern=TEMPLATE_SHORTCUT)
    # 웹 workbenchCommands.ts 의 명령 id.
    command: Optional[str] = Field(default=None, pattern=r"^[a-z0-9-]{1,64}$")
    note_id: Optional[uuid.UUID] = None

    @model_validator(mode="after")
    def one_action(self):
        if (self.command is None) == (self.note_id is None):
            raise ValueError("command 와 note_id 중 하나만 적어야 합니다.")
        return self


class ShortcutSettings(BaseModel):
    shortcuts: List[ShortcutBinding] = Field(default_factory=list, max_length=200)


class NoteUpdate(BaseModel):
    title: Optional[str] = None
    # 제목 편집 확정 시 중복이면 사용 가능한 무제 노트 이름으로 저장한다.
    resolve_title_conflict: bool = False
    # 이름·위치 변경을 확정하고 다른 노트의 링크를 고칠지. 제목 칸에서 타이핑하는 동안의
    # 자동 저장은 false 로 보내 중간 제목이 링크에 들어가지 않게 한다 (확정 때 한 번만 고침).
    update_links: bool = True
    content: Optional[str] = None
    folder_id: Optional[uuid.UUID] = None
    tag_ids: Optional[List[uuid.UUID]] = None
    is_favorite: Optional[bool] = None
    is_archived: Optional[bool] = None
    # 동기화: 클라이언트가 마지막으로 서버와 맞췄던 상태. base_revision 이 서버의
    # 현재 revision 과 다르면 base_title/base_content 를 기준으로 3-way 병합한다.
    base_revision: Optional[int] = None
    base_title: Optional[str] = None
    base_content: Optional[str] = None
    # 본문 위 자유 그림 레이어의 stroke 배열. None 이면 미수정.
    overlay_strokes: Optional[List[dict]] = None


class NotesMove(BaseModel):
    note_ids: List[uuid.UUID] = Field(min_length=1, max_length=5000)
    # None 이면 루트.
    folder_id: Optional[uuid.UUID]


class MoveFailure(BaseModel):
    id: uuid.UUID
    title: str
    detail: str


class NotesMoveResult(BaseModel):
    moved: List[uuid.UUID]
    failed: List[MoveFailure]
    updated_link_note_count: Optional[int] = None


class AttachmentOut(BaseModel):
    id: uuid.UUID
    original_filename: str
    mime_type: str
    size_bytes: int
    kind: str = "image"
    has_thumbnail: bool = False
    created_at: datetime
    deleted_at: Optional[datetime] = None

    model_config = {"from_attributes": True}


class NoteListItem(BaseModel):
    id: uuid.UUID
    title: str
    folder_id: Optional[uuid.UUID]
    is_favorite: bool = False
    is_archived: bool = False
    created_at: datetime
    updated_at: datetime
    deleted_at: Optional[datetime] = None
    tags: List[TagOut] = []
    revision: int = 1
    change_seq: int = 0
    # 잠근 폴더 안의 노트. 화면은 이 노트를 기기에 보관하지 않는다.
    in_locked: bool = False

    model_config = {"from_attributes": True}


class SearchMatch(BaseModel):
    """본문에서 찾은 한 줄 (line_index 는 0부터). 길면 찾은 자리 둘레만 온다."""

    line_index: int
    text: str


class SearchHit(NoteListItem):
    matches: List[SearchMatch] = []
    # 본문에서 찾은 줄의 전체 개수. matches 에는 앞의 몇 줄만 온다.
    match_count: int = 0


class NoteDetail(BaseModel):
    id: uuid.UUID
    title: str
    content: str
    folder_id: Optional[uuid.UUID]
    note_type: str
    is_favorite: bool = False
    is_archived: bool = False
    # 아카이브에 넣은 때. 모르면 null.
    archived_at: Optional[datetime] = None
    created_at: datetime
    updated_at: datetime
    deleted_at: Optional[datetime] = None
    tags: List[TagOut] = []
    attachments: List[AttachmentOut] = []
    overlay_strokes: List[dict] = []
    revision: int = 1
    change_seq: int = 0
    # 잠근 폴더 안의 노트. 화면은 이 노트를 기기에 보관하지 않는다.
    in_locked: bool = False
    updated_link_note_count: Optional[int] = None
    # 다른 기기의 변경과 합치지 못한 내 변경이 있어 내 본문을 따로 남긴 노트의 제목.
    conflict_copy_title: Optional[str] = None

    model_config = {"from_attributes": True}


class NoteVersionOut(BaseModel):
    id: uuid.UUID
    version_index: int
    title: str
    content: str
    reason: str
    created_at: datetime

    model_config = {"from_attributes": True}


class BacklinkOut(BaseModel):
    """현재 노트를 `[[제목]]` 으로 참조하는 다른 노트의 한 줄."""

    note_id: uuid.UUID
    note_title: str
    line_index: int
    text: str


class GraphOut(BaseModel):
    """노트 사이의 링크 (가리키는 노트, 가리켜지는 노트)."""

    links: list[tuple[uuid.UUID, uuid.UUID]]


class RestoreVersionBody(BaseModel):
    """Body remains optional — version_id may also come as path param."""

    version_id: Optional[uuid.UUID] = None


class NoteTagsBody(BaseModel):
    tag_ids: List[uuid.UUID]


class SyncNotesRequest(BaseModel):
    ids: List[uuid.UUID] = Field(max_length=100)


class SyncChanges(BaseModel):
    """`since` 이후 바뀐 것. 클라이언트는 다음 폴링에 `seq` 를 다시 보낸다."""

    seq: int
    # 폴더·태그가 바뀜 → 클라이언트는 폴더/태그/노트 목록을 통째로 다시 읽는다.
    meta_changed: bool = False
    notes: List[NoteListItem] = []
    deleted: List[uuid.UUID] = []


class StorageUsage(BaseModel):
    upload_root: str
    total_bytes: int
    by_kind: dict[str, int]
    attachments_count: int


class ExportManifestEntry(BaseModel):
    id: uuid.UUID
    title: str
    folder: Optional[str]
    tags: List[str]
    is_favorite: bool
    is_archived: bool
    updated_at: datetime
    file_path: str  # relative path inside the export bundle


class ExportManifest(BaseModel):
    generated_at: datetime
    note_count: int
    notes: List[ExportManifestEntry]
