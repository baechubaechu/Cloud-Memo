"""여러 기기 동기화 헬퍼.

방식은 Obsidian Sync 와 같다: 노트 단위로 저장하고, 클라이언트가 본 revision 이
서버와 다르면 diff-match-patch 로 3-way 병합한다. 다른 기기의 변경은 전역
카운터(seq) 기준 폴링으로 가져간다.
"""
from __future__ import annotations

from diff_match_patch import diff_match_patch
from sqlalchemy import update
from sqlalchemy.orm import Session

from app.models import Note, NoteTombstone, SyncCounter


def next_seq(db: Session) -> int:
    """전역 카운터를 1 올리고 새 값을 돌려준다. 호출한 트랜잭션과 함께 커밋된다."""
    return int(
        db.execute(
            update(SyncCounter)
            .where(SyncCounter.id == 1)
            .values(seq=SyncCounter.seq + 1)
            .returning(SyncCounter.seq)
        ).scalar_one()
    )


def touch_note(db: Session, note: Note, *, text_changed: bool = False) -> None:
    """노트가 바뀌었음을 기록한다. 제목·본문이 바뀌었으면 revision 도 올린다."""
    note.change_seq = next_seq(db)
    if text_changed:
        note.revision = (note.revision or 1) + 1


def touch_meta(db: Session) -> None:
    """폴더·태그 구조가 바뀌었음을 기록한다."""
    seq = next_seq(db)
    db.execute(update(SyncCounter).where(SyncCounter.id == 1).values(meta_seq=seq))


def add_tombstone(db: Session, note: Note) -> None:
    """다른 기기가 이 노트를 목록·사본에서 치우게 한다 (휴지통으로 옮길 때, 완전히 지울 때)."""
    seq = next_seq(db)
    row = db.get(NoteTombstone, note.id)
    if row is None:
        db.add(NoteTombstone(note_id=note.id, user_id=note.user_id, seq=seq))
    else:
        row.seq = seq


def remove_tombstone(db: Session, note: Note) -> None:
    """휴지통에서 되살린 노트 — 삭제 흔적을 지워 다른 기기가 다시 받게 한다."""
    row = db.get(NoteTombstone, note.id)
    if row is not None:
        db.delete(row)


def merge_text_checked(base: str, theirs: str, mine: str) -> tuple[str, bool]:
    """3-way 병합: base→mine 변경분을 theirs 위에 적용한다.

    돌려주는 값은 (병합 결과, mine 의 변경이 전부 들어갔는지). 같은 곳을 양쪽에서 크게
    고쳐 diff-match-patch 가 자리를 찾지 못한 변경은 결과에서 빠진다 — 이때 False 를
    돌려주고, 호출부가 mine 을 충돌 사본으로 따로 남긴다.
    """
    if mine == base:
        return theirs, True
    if theirs == base:
        return mine, True
    if mine == theirs:
        return mine, True
    # Preserve additions at the boundaries even when automatic link rewrites changed
    # the surrounding text too much for a fuzzy patch to find its old context.
    if base and mine.startswith(base):
        return theirs + mine[len(base):], True
    if base and mine.endswith(base):
        return mine[:-len(base)] + theirs, True
    dmp = diff_match_patch()
    patches = dmp.patch_make(base, mine)
    merged, applied = dmp.patch_apply(patches, theirs)
    return merged, all(applied)


def merge_text(base: str, theirs: str, mine: str) -> str:
    return merge_text_checked(base, theirs, mine)[0]
