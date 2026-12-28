import uuid
from datetime import datetime
from typing import Any, List, Literal, Optional

from pydantic import BaseModel, EmailStr, Field


class TokenRequest(BaseModel):
    username: str
    password: str


class UserOut(BaseModel):
    id: uuid.UUID
    # `str`, not EmailStr — accepts hostnames without TLD like "admin@local"
    email: str

    model_config = {"from_attributes": True}


class FolderCreate(BaseModel):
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

    model_config = {"from_attributes": True}


class TagCreate(BaseModel):
    name: str = Field(min_length=1, max_length=128)


class TagOut(BaseModel):
    id: uuid.UUID
    name: str
    created_at: datetime
    deleted_at: Optional[datetime] = None

    model_config = {"from_attributes": True}


class NoteCreate(BaseModel):
    title: str = ""
    content: str = ""
    folder_id: Optional[uuid.UUID] = None
    tag_ids: List[uuid.UUID] = []
    template_id: Optional[uuid.UUID] = None
    template_timezone_offset: int = Field(default=0, ge=-840, le=840)


class TemplateBody(BaseModel):
    name: str = Field(min_length=1, max_length=128)
    title: str = Field(default="", max_length=512)
    content: str = Field(default="", max_length=1_000_000)
    shortcut: Optional[str] = Field(default=None, pattern=r"^Mod\+Alt\+(Shift\+)?(Key[A-Z]|Digit[0-9])$")
    target_folder_id: Optional[uuid.UUID] = None


class TemplateOut(TemplateBody):
    id: uuid.UUID


class TemplateSettings(BaseModel):
    templates: List[TemplateOut] = Field(default_factory=list)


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

    model_config = {"from_attributes": True}


class NoteDetail(BaseModel):
    id: uuid.UUID
    title: str
    content: str
    folder_id: Optional[uuid.UUID]
    note_type: str
    is_favorite: bool = False
    is_archived: bool = False
    created_at: datetime
    updated_at: datetime
    deleted_at: Optional[datetime] = None
    tags: List[TagOut] = []
    attachments: List[AttachmentOut] = []
    overlay_strokes: List[dict] = []
    revision: int = 1
    change_seq: int = 0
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


class RestoreVersionBody(BaseModel):
    """Body remains optional — version_id may also come as path param."""

    version_id: Optional[uuid.UUID] = None


class NoteTagsBody(BaseModel):
    tag_ids: List[uuid.UUID]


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


class AiJobCreate(BaseModel):
    job_type: str = Field(min_length=1, max_length=64)
    target_note_id: Optional[uuid.UUID] = None
    worker_type: Optional[str] = Field(default=None, max_length=32)
    input_payload: dict[str, Any] = Field(default_factory=dict)


class AiJobOut(BaseModel):
    id: uuid.UUID
    job_type: str
    target_note_id: Optional[uuid.UUID]
    status: Literal["queued", "running", "completed", "failed", "cancelled"]
    worker_type: Optional[str]
    input_payload: dict[str, Any]
    result_payload: Optional[dict[str, Any]] = None
    error_message: Optional[str] = None
    created_at: datetime
    started_at: Optional[datetime]
    completed_at: Optional[datetime]

    model_config = {"from_attributes": True}
