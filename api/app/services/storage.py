"""On-disk storage helpers.

Layout (relative to UPLOAD_DIR, e.g. /opt/memo-cloud/data/uploads):

    images/{note_id}/{att_id}_{safe}.{ext}
    audio/{note_id}/{att_id}_{safe}.{ext}        (future)
    canvas/{note_id}/{att_id}_{safe}.{ext}       (future)
    attachments/{note_id}/{att_id}_{safe}.{ext}  (generic / non-image)
    thumbnails/{note_id}/{att_id}_thumb.jpg

암호화한 계정의 파일은 통째로 암호화되고 이름도 `{att_id}.bin` 뿐이다 (services/vault.py).

DB stores POSIX-style paths relative to UPLOAD_DIR.
"""
from __future__ import annotations

import io
import uuid
from pathlib import Path
from typing import BinaryIO, Iterable, Literal, Optional, Tuple, Union

from app.config import settings
from app.services import vault

AttachmentKind = Literal["image", "audio", "canvas", "attachment"]
KIND_DIRS = {
    "image": "images",
    "audio": "audio",
    "canvas": "canvas",
    "attachment": "attachments",
}
THUMBS_DIR = "thumbnails"


def upload_root() -> Path:
    root = Path(settings.upload_dir)
    root.mkdir(parents=True, exist_ok=True)
    for sub in (*KIND_DIRS.values(), THUMBS_DIR):
        (root / sub).mkdir(parents=True, exist_ok=True)
    return root


def safe_name(name: str) -> str:
    s = "".join(c for c in name if c.isalnum() or c in "._- ")[:160].strip()
    return s or "file"


def _file_name(att_id: uuid.UUID, original_name: Optional[str]) -> str:
    return f"{att_id.hex}.bin" if original_name is None else f"{att_id.hex}_{safe_name(original_name)}"


def renamed(rel_key: str, att_id: uuid.UUID, original_name: Optional[str]) -> Tuple[str, Path]:
    """암호화를 켜거나 끌 때 같은 폴더 안에서 쓸 다른 이름. 원래 이름은 끌 때만 준다."""
    source = resolve_storage_path(rel_key)
    if rel_key.startswith(THUMBS_DIR + "/"):
        name = f"{att_id.hex}_thumb.{'bin' if original_name is None else 'jpg'}"
    else:
        name = _file_name(att_id, original_name)
    target = source.with_name(name)
    return target.relative_to(upload_root().resolve()).as_posix(), target


def write_stored(path: Path, data: Union[bytes, Iterable[bytes]], key: Optional[bytes]) -> None:
    """임시 이름으로 다 쓴 뒤에 바꾼다. 쓰다 멈춘 파일이 온전한 것처럼 남지 않는다."""
    path.parent.mkdir(parents=True, exist_ok=True)
    part = path.with_name(path.name + ".part")
    try:
        with part.open("wb") as target:
            vault.seal_stream(key, [data] if isinstance(data, bytes) else data, target)
        part.replace(path)
    except BaseException:
        part.unlink(missing_ok=True)
        raise


def open_stored(path: Path, key: Optional[bytes]) -> vault.SealedFile:
    return vault.SealedFile(key, path)


def stored_size(path: Path, key: Optional[bytes]) -> int:
    """풀었을 때의 크기."""
    return path.stat().st_size - (vault.FILE_OVERHEAD if key is not None else 0)


def build_attachment_path(
    note_id: uuid.UUID, original_name: Optional[str], kind: AttachmentKind, att_id: uuid.UUID | None = None
) -> Tuple[str, Path, uuid.UUID]:
    """original_name 이 None 이면 디스크의 이름에 원래 파일 이름을 남기지 않는다."""
    root = upload_root()
    base = root / KIND_DIRS[kind] / str(note_id)
    base.mkdir(parents=True, exist_ok=True)
    att_id = att_id or uuid.uuid4()
    abs_path = (base / _file_name(att_id, original_name)).resolve()
    rel_key = abs_path.relative_to(root.resolve()).as_posix()
    return rel_key, abs_path, att_id


def build_thumbnail_path(note_id: uuid.UUID, attachment_id: uuid.UUID) -> Tuple[str, Path]:
    root = upload_root()
    base = root / THUMBS_DIR / str(note_id)
    base.mkdir(parents=True, exist_ok=True)
    abs_path = (base / f"{attachment_id.hex}_thumb.jpg").resolve()
    rel_key = abs_path.relative_to(root.resolve()).as_posix()
    return rel_key, abs_path


def resolve_storage_path(rel_key: str) -> Path:
    root = upload_root().resolve()
    candidate = (root / rel_key).resolve()
    if not str(candidate).startswith(str(root)):
        raise ValueError("Invalid path")
    return candidate


def write_thumbnail_jpeg(image: Union[bytes, BinaryIO], target: Path, key: Optional[bytes], max_side: int = 480) -> bool:
    """Best-effort thumbnail. Returns False if Pillow is not installed."""
    try:
        from PIL import Image  # type: ignore
    except Exception:
        return False
    try:
        if not isinstance(image, bytes):
            image.seek(0)
        with Image.open(io.BytesIO(image) if isinstance(image, bytes) else image) as im:
            im.thumbnail((max_side, max_side))
            if im.mode in ("RGBA", "P"):
                im = im.convert("RGB")
            out = io.BytesIO()
            im.save(out, format="JPEG", quality=80, optimize=True)
        write_stored(target, out.getvalue(), key)
        return True
    except Exception:
        return False
