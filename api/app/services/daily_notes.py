"""날짜별 데일리 노트를 제목으로 찾는다. 캘린더 화면과 바탕화면 위젯이 같이 쓴다.

웹의 "오늘 노트 열기" (web dailyNote.ts 의 findDailyNote) 와 같은 폴더에서 찾는다: '오늘 노트'
템플릿의 폴더와 그 하위 폴더만 본다 (AI 가 다른 폴더에 쓴 같은 날짜 기록을 데일리 노트로 착각하지
않게). 폴더가 없는 템플릿이면 최상위만 보되, 본문에서 노트를 옮기는 템플릿이면 전부 본다. 그런
템플릿이 없으면 무엇이 데일리 노트인지 알 수 없다. 제목은 양식 대신 맨 앞의 날짜로 알아본다 —
양식을 바꾸기 전에 쓴 노트도 달력에 보이게.
"""
from __future__ import annotations

import re
import uuid
from datetime import date

from sqlalchemy import select
from sqlalchemy.orm import Session, load_only

from app.models import Folder, Note, User
from app.services.note_names import name_key
from app.services.sync import touch_note
from app.services.templates import load_settings, save_settings
from app.services.versions import maybe_snapshot_before_update

# 2026-12-28, 2026.12.28, 2026년 12월 28일 / 20261228. 날짜 뒤에는 요일 같은 글이 붙어도 된다.
_DATE = re.compile(r"\s*(\d{4})\s*[-./년]\s*(\d{1,2})\s*[-./월]\s*(\d{1,2})(?!\d)\s*일?(.*)$", re.S)
_COMPACT = re.compile(r"\s*(\d{4})(\d{2})(\d{2})(?!\d)(.*)$", re.S)
_WEEKDAY = re.compile(r"[\s,(\[]*(?:[월화수목금토일](?:요일)?|(?:mon|tue|wed|thu|fri|sat|sun)[a-z]*)?[\s)\].]*", re.I)

_CHECKLIST = re.compile(r"^\s*[-*]\s+\[([ xX])\](?:\s+(.*))?$")
_BULLET = re.compile(r"^[-*]\s+(.*)$")
_HEADING = re.compile(r"^(#{1,6})\s+(.*)$")
_TODO_HEADING = re.compile(r"[\W_]*(?:to[-\s]?dos?|(?:오늘\s*)?할\s*일)[\W_]*", re.I)


def title_date(title: str) -> tuple[date, bool] | None:
    """제목 맨 앞의 날짜와, 날짜(와 요일)만 있는 제목인지. 날짜로 시작하지 않으면 None."""
    match = _DATE.match(title) or _COMPACT.match(title)
    if not match:
        return None
    try:
        day = date(int(match[1]), int(match[2]), int(match[3]))
    except ValueError:
        return None
    return day, _WEEKDAY.fullmatch(match[4]) is not None


def checklist(content: str) -> list[dict]:
    """본문의 할 일 줄. 줄 번호는 본문을 "\\n" 으로 나눈 0부터의 번호.

    체크박스 줄은 어디에 있든 할 일이고, "Todos"·"할 일" 제목 아래에서는 들여쓰지 않은 일반
    글머리표도 아직 안 한 할 일로 센다 (다음 같은 단계 이상의 제목까지). 글이 없는 줄은 뺀다.
    체크를 바꾸는 쪽은 웹의 todoLines.ts.
    """
    items = []
    section = 0  # 지금 들어와 있는 할 일 제목의 단계. 밖이면 0.
    for index, line in enumerate(content.split("\n")):
        heading = _HEADING.match(line)
        if heading:
            level = len(heading[1])
            if _TODO_HEADING.fullmatch(heading[2]):
                section = level
            elif level <= section:
                section = 0
            continue
        box = _CHECKLIST.match(line)
        bullet = _BULLET.match(line) if section and not box else None
        text = ((box[2] if box else bullet[1] if bullet else "") or "").strip()
        if text:
            items.append({"line_index": index, "text": text, "checked": bool(box) and box[1] != " ", "checkbox": bool(box)})
    return items


def daily_notes(db: Session, user: User, start: date, end: date) -> list[tuple[date, Note]] | None:
    """start~end(포함) 사이에 데일리 노트가 있는 날과 그 노트. 날짜순, 하루에 하나. 템플릿이 없으면 None."""
    template = next((t for t in load_settings(db, user).templates if t.daily), None)
    if template is None:
        return None
    root = template.target_folder_id
    anywhere = root is None and "tp.file.move" in template.content
    parents = {
        row.id: row.parent_id
        for row in db.execute(select(Folder.id, Folder.parent_id).where(Folder.user_id == user.id, Folder.deleted_at.is_(None)))
    }

    def depth(folder_id: uuid.UUID | None) -> int | None:
        """데일리 폴더에서 몇 단계 아래인지. 그 폴더 밖이면 None."""
        if root is None and folder_id is not None and not anywhere:
            return None
        steps, seen = 0, set()
        while folder_id != root:
            if folder_id is None or folder_id in seen:
                return None
            seen.add(folder_id)
            folder_id, steps = parents.get(folder_id), steps + 1
        return steps

    years = [str(year) for year in range(start.year, end.year + 1)]
    rows = db.execute(
        select(Note)
        .options(load_only(Note.id, Note.title, Note.folder_id, Note.updated_at))
        .where(Note.user_id == user.id, Note.deleted_at.is_(None))
        .where(Note.title.op("~")(r"^\s*(" + "|".join(years) + ")"))
    ).scalars()
    best: dict[date, tuple[tuple, Note]] = {}
    for note in rows:
        found = title_date(note.title)
        steps = depth(note.folder_id)
        if not found or steps is None or not start <= found[0] <= end:
            continue
        day, only_date = found
        # 날짜만 있는 제목, 폴더 바로 아래 노트가 먼저다. 마지막은 순서를 고정하려는 것.
        rank = (not only_date, steps, note.title, str(note.id))
        if day not in best or rank < best[day][0]:
            best[day] = (rank, note)
    return [(day, best[day][1]) for day in sorted(best)]


def existing_daily_note(db: Session, user: User, day: date, title: str, folder_id: uuid.UUID | None) -> Note | None:
    """그날의 데일리 노트가 이미 있으면 그 노트. "2026-12-28 회의" 처럼 다른 글이 붙은 제목은 데일리로 보지 않는다."""
    same_title = db.scalars(
        select(Note).where(
            Note.user_id == user.id, Note.folder_id == folder_id, Note.deleted_at.is_(None)
        ).options(load_only(Note.id, Note.title))
    )
    for note in same_title:
        if name_key(note.title) == name_key(title):
            return note
    for _, note in daily_notes(db, user, day, day) or []:
        found = title_date(note.title)
        if (found and found[1]) or name_key(note.title) == name_key(title):
            return note
    return None


def _todo_key(text: str) -> str:
    return " ".join(text.split()).lower()


_EMPTY_ITEM = re.compile(r"^(\s*[-*](?:\s+\[ \])?)\s*$")
_ANY_BOX = re.compile(r"^\s*[-*]\s+\[[ xX]\](?:\s|$)")


def _todo_section(lines: list[str]) -> tuple[int, int] | None:
    """첫 "Todos"·"할 일" 제목 아래의 줄 범위 [제목 다음 줄, 끝)."""
    start = level = 0
    for index, line in enumerate(lines):
        heading = _HEADING.match(line)
        if not heading:
            continue
        if level and len(heading[1]) <= level:
            return start, index
        if not level and _TODO_HEADING.fullmatch(heading[2]):
            start, level = index + 1, len(heading[1])
    return (start, len(lines)) if level else None


def add_todo(content: str, raw_text: str) -> str:
    """할 일을 하나 더한다. 넣는 자리는 위젯의 web widgetTodos.ts addTodo 와 같다 (scripts/fixtures/add_todo.json)."""
    text = " ".join(raw_text.split())
    if not text:
        return content
    lines = content.split("\n")
    section = _todo_section(lines)
    if section is None:
        start = next((i for i, line in enumerate(lines) if _ANY_BOX.match(line)), None)
        if start is None:
            body = content.rstrip()
            return f"{body}{chr(10) * 2 if body else ''}- [ ] {text}\n"
        end = next((i for i in range(start, len(lines)) if not _ANY_BOX.match(lines[i])), len(lines))
    else:
        start, end = section

    def is_item(line: str) -> bool:
        box = _CHECKLIST.match(line)
        bullet = None if box else _BULLET.match(line)
        return bool(((box[2] if box else bullet[1] if bullet else "") or "").strip())

    items = []
    for index in range(start, end):
        empty = _EMPTY_ITEM.match(lines[index])
        if empty:
            lines[index] = f"{empty[1]} {text}"
            return "\n".join(lines)
        if is_item(lines[index]):
            items.append(index)
    if not items:
        lines.insert(start, f"- [ ] {text}")
        return "\n".join(lines)
    # 쓰던 모양을 따른다: 일반 글머리표로 적어 온 목록에는 일반 글머리표로.
    first = lines[items[0]]
    marker = re.match(r"\s*[-*]", first)[0]
    last = items[-1]
    while last + 1 < end and re.match(r"\s+\S", lines[last + 1]):
        last += 1
    lines.insert(last + 1, f"{marker} [ ] {text}" if _CHECKLIST.match(first) else f"{marker} {text}")
    return "\n".join(lines)


def add_carried(content: str, texts: list[str]) -> tuple[str, list[str]]:
    """본문에 없는 할 일만 더한다. 새 본문과 실제로 더한 것."""
    seen = {_todo_key(item["text"]) for item in checklist(content)}
    added = []
    for text in texts:
        if _todo_key(text) in seen:
            continue
        seen.add(_todo_key(text))
        added.append(text)
        content = add_todo(content, text)
    return content, added


def finish_carried(db: Session, user: User, source: Note) -> None:
    """지난 노트에서 끝낸 할 일을, 그 할 일을 이어받은 오늘 노트에서도 체크한다.

    오늘 노트는 자정에 만들어지기도 하므로, 그 뒤에 어제 할 일을 마저 끝내도 오늘 노트에 남지 않게
    한다. 한 번 맞춘 할 일은 목록에서 빼서, 사용자가 체크를 다시 풀어도 건드리지 않는다.
    lock_note_names 아래에서 부른다.
    """
    settings = load_settings(db, user)
    carried = settings.daily_carried
    if carried is None or carried.note_id != source.id:
        return
    done = {_todo_key(item["text"]) for item in checklist(source.content or "") if item["checked"]}
    finished = {key for key in map(_todo_key, carried.texts) if key in done}
    if not finished:
        return
    target = db.get(Note, carried.to_note_id)
    if target is not None and target.user_id == user.id and target.deleted_at is None:
        lines = (target.content or "").split("\n")
        changed = False
        for item in checklist(target.content or ""):
            if item["checked"] or _todo_key(item["text"]) not in finished:
                continue
            line = lines[item["line_index"]]
            lines[item["line_index"]] = (
                line.replace("[ ]", "[x]", 1) if item["checkbox"] else re.sub(r"^([-*]\s+)", r"\1[x] ", line)
            )
            changed = True
        if changed:
            maybe_snapshot_before_update(db, target, reason="periodic_autosave")
            target.content = "\n".join(lines)
            touch_note(db, target, text_changed=True)
    left = [text for text in carried.texts if _todo_key(text) not in finished]
    save_settings(user, settings.model_copy(update={"daily_carried": carried.model_copy(update={"texts": left}) if left else None}))
