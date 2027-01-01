"""노트 여러 개를 한 폴더로 한 번에 옮긴다.

하나씩 옮기면 노트마다 모든 노트의 본문을 읽어 링크를 고치고 알림도 다시 정한다. 여기서는 그 일을 묶음 전체에
한 번만 한다. 한 트랜잭션이라 중간에 끊겨도 일부만 옮겨진 채로 남지 않는다.
"""
from __future__ import annotations

import uuid

from sqlalchemy import select
from sqlalchemy.orm import Session, defer

from app.models import PENDING_LINK_KEY, Folder, Note
from app.schemas import MoveFailure, NotesMoveResult
from app.services.locks import require_note_open
from app.services.note_names import UNTITLED, free_name, lock_note_names, name_key, names_in_folder, require_folder
from app.services.sync import touch_note
from app.services.versions import maybe_snapshot_before_update
from app.services.wikilinks import FolderRef, LinkIndex, NoteRef, encode_part, folder_path, rewrite_link_paths


def move_notes(db: Session, user_id: uuid.UUID, note_ids: list[uuid.UUID], folder_id: uuid.UUID | None) -> NotesMoveResult:
    """옮기지 못한 노트는 까닭과 함께 failed 로 돌려주고 나머지는 옮긴다. 이미 그 폴더에 있는 노트는 옮긴 것으로 친다."""
    lock_note_names(db, user_id)
    require_folder(db, user_id, folder_id)
    note_ids = list(dict.fromkeys(note_ids))
    found = {
        n.id: n
        for n in db.scalars(
            select(Note)
            .where(Note.id.in_(note_ids), Note.user_id == user_id, Note.deleted_at.is_(None))
            .options(defer(Note.overlay_strokes))
        )
    }
    result = NotesMoveResult(moved=[], failed=[])
    taken = {name_key(title) for title in names_in_folder(db, user_id, folder_id)}
    # 옮기는 노트를 가리키던 링크는 옮기기 전(미뤄 둔 이름 변경이 있으면 그 전)의 이름과 위치로 찾는다.
    before: dict[uuid.UUID, NoteRef] = {}
    moving: list[tuple[Note, str]] = []
    for note_id in note_ids:
        note = found.get(note_id)
        if note is None:
            require_note_open(db, note_id, user_id)
            result.failed.append(MoveFailure(id=note_id, title="", detail="다른 곳에서 지운 노트입니다."))
            continue
        result.moved.append(note_id)
        if note.folder_id == folder_id:
            continue
        title = note.title.strip() or free_name(UNTITLED, taken)
        if name_key(title) in taken:
            result.moved.pop()
            result.failed.append(MoveFailure(id=note_id, title=title, detail="옮길 폴더에 같은 이름의 노트가 이미 있습니다."))
            continue
        taken.add(name_key(title))
        pending = (note.meta or {}).get(PENDING_LINK_KEY)
        if pending is None:
            before[note.id] = NoteRef(note.id, note.title, note.folder_id)
        else:
            old_folder = pending.get("folder_id")
            before[note.id] = NoteRef(note.id, pending["title"], uuid.UUID(old_folder) if old_folder else None)
            note.meta = {k: v for k, v in note.meta.items() if k != PENDING_LINK_KEY}
        moving.append((note, title))
    if not moving:
        return result

    # 잠긴 폴더의 노트에 있는 링크도 함께 고쳐야 나중에 열었을 때 끊어져 있지 않다.
    folders = [FolderRef(f.id, f.name, f.parent_id) for f in db.scalars(
        select(Folder).where(Folder.user_id == user_id, Folder.deleted_at.is_(None)).execution_options(include_locked=True)
    )]
    everything = list(db.scalars(
        select(Note).where(Note.user_id == user_id, Note.deleted_at.is_(None)).options(defer(Note.overlay_strokes))
        .execution_options(include_locked=True)
    ))
    old_index = LinkIndex([before.get(n.id) or NoteRef(n.id, n.title, n.folder_id) for n in everything], folders)

    renamed: set[uuid.UUID] = set()
    for note, title in moving:
        if title != note.title:
            maybe_snapshot_before_update(db, note, reason="periodic_autosave")
            note.title = title
            renamed.add(note.id)
        note.folder_id = folder_id

    parent = folder_path(folder_id, folders)
    rewritten: set[uuid.UUID] = set()
    if parent is not None:
        new_paths = {
            n.id: f"{parent}/{encode_part(n.title)}" for n, _ in moving
            if (n.title, n.folder_id) != (before[n.id].title, before[n.id].folder_id)
        }
        for source in everything:
            if "[[" not in (source.content or ""):
                continue
            source_folder = before[source.id].folder_id if source.id in before else source.folder_id
            content = rewrite_link_paths(source.content, source_folder, old_index, new_paths)
            if content == source.content:
                continue
            maybe_snapshot_before_update(db, source, force=True, reason="before_link_update")
            source.content = content
            rewritten.add(source.id)
            if source.id not in before:
                touch_note(db, source, text_changed=True)
    for note, _ in moving:
        touch_note(db, note, text_changed=note.id in rewritten or note.id in renamed)
    db.commit()
    result.updated_link_note_count = len(rewritten)
    return result
