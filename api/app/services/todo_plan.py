"""날짜와 반복을 정한 할 일을 만들고, 고치고, 지운다. 어느 날에 나올지는 todo_schedule.py.

정한 것은 설정(TemplateSettings.plans)에 한 줄씩 있다. 노트가 아니라서 어느 노트나 폴더를 옮기거나 지워도 그대로다. 바꾸면 오늘(과 미리 만든 앞날)의 데일리 노트도 맞춘다: 그날 것이면
넣거나 고치고, 아니면 안 끝낸 줄을 뺀다. 지난 노트는 기록이라 건드리지 않는다.
모두 lock_note_names 아래에서 부르고, 부르는 쪽이 커밋한다.
"""
from __future__ import annotations

import logging
from datetime import date, datetime, timedelta, timezone

from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import Note, User
from app.schemas import PlannedLine, TemplateSettings
from app.services.daily_notes import add_todo, checklist, daily_notes
from app.services.locks import locked_error
from app.services.note_names import lock_note_names
from app.services.note_ops import move_to_trash
from app.services.sync import touch_meta, touch_note
from app.services.templates import load_settings, raw_settings, save_settings
from app.services.todo_dates import Repeat, When, has_plan, read_plan, read_when, todo_key, write_today, write_when
from app.services.todo_schedule import CHANGED, DAY, LOOK_BACK, Planned, behind_lock, planned_todos
from app.services.versions import maybe_snapshot_before_update

log = logging.getLogger(__name__)

# 잠깐 "예정된 할 일" 노트에 두던 때, 앱이 그 노트 맨 위에 적던 글.
OLD_INTRO = "날짜나 반복을 정한 할 일이 모여 있습니다. 그날이 되면 오늘 노트에 나옵니다. 왼쪽 막대의 \"할 일\" 화면에서 더하고 고칠 수 있습니다."


def _write(db: Session, note: Note, lines: list[str]) -> None:
    content = "\n".join(lines)
    if content == (note.content or ""):
        return
    # 지운 줄을 되살릴 수 있게 고치기 전을 남긴다. 한꺼번에 여러 줄을 고칠 때는 처음 것만.
    last = note.last_versioned_at
    maybe_snapshot_before_update(db, note, force=last is None or datetime.now(timezone.utc) - last > timedelta(minutes=1))
    note.content = content
    touch_note(db, note, text_changed=True)


def _replaced(line: str, old: str, new: str) -> str:
    at = line.rindex(old)
    return line[:at] + new + line[at + len(old):]


def _has_nested(lines: list[str], index: int) -> bool:
    """아래에 더 들여쓴 글이 딸려 있는지."""
    indent = len(lines[index]) - len(lines[index].lstrip())
    below = lines[index + 1] if index + 1 < len(lines) else ""
    return bool(below.strip()) and len(below) - len(below.lstrip()) > indent


def _save(db: Session, user: User, settings: TemplateSettings) -> None:
    """정한 것이 바뀌었다. 다른 화면과 알림도 다시 읽게 한다."""
    save_settings(user, settings)
    touch_meta(db)
    db.info.setdefault(CHANGED, set()).add(user.id)
    db.flush()


def _put(db: Session, user: User, when: When, added: date, old_key: str | None = None) -> str:
    """정해 둔다. old_key 의 것이 있으면 그 자리에, 없으면 끝에."""
    settings = load_settings(db, user)
    key = todo_key(when.label)
    line = PlannedLine(text=write_when(when), added=added)
    places = [index for index, plan in enumerate(settings.plans) if todo_key(plan.text) in {key, old_key}]
    plans = [line if index in places[:1] else plan for index, plan in enumerate(settings.plans) if index not in places[1:]]
    dated = {name: day for name, day in settings.daily_dated.items() if name != old_key or old_key == key}
    _save(db, user, settings.model_copy(update={"plans": plans if places else [*plans, line], "daily_dated": dated}))
    return key


def _fit_notes(db: Session, user: User, today: date, key: str, old_key: str | None = None, *, insert: bool = True) -> None:
    """오늘부터의 데일리 노트를 정한 것에 맞춘다. key 를 지운 뒤에 부르면 안 끝낸 줄을 뺀다."""
    keys = {key, old_key or key}
    notes = daily_notes(db, user, today, today + LOOK_BACK) or []
    todo = planned_todos(db, user, today + LOOK_BACK).get(key)
    placed = None
    for day, note in notes:
        db.refresh(note, with_for_update=True)
        content = note.content or ""
        lines = content.split("\n")
        here = [item for item in checklist(content) if todo_key(item["text"]) in keys]
        belongs = todo is not None and todo.belongs_in(day)
        gone = []
        for item in here:
            index = item["line_index"]
            if todo is not None and (item["checked"] or belongs):
                if item["checked"]:
                    text = write_today(todo.when.label, read_when(item["text"], day).time)
                else:
                    text = todo.text
                lines[index] = _replaced(lines[index], item["text"], text)
            elif not item["checked"] and not _has_nested(lines, index):
                # 딸린 글이 있으면 사용자가 쓴 것이라 남긴다.
                gone.append(index)
        lines = [line for index, line in enumerate(lines) if index not in gone]
        added = insert and not here and todo is not None and (belongs if day == today else todo.starts_on(day))
        if added:
            lines = add_todo("\n".join(lines), todo.text).split("\n")
        _write(db, note, lines)
        if todo is not None and (added or len(gone) < len(here)):
            placed = day
    settings = load_settings(db, user)
    dated = {name: day for name, day in settings.daily_dated.items() if name not in keys}
    if placed:
        dated[key] = placed
    save_settings(user, settings.model_copy(update={"daily_dated": dated}))
    db.flush()


def _read(text: str, base: date) -> When:
    when = read_plan(" ".join(text.split()), base)
    if not when.label:
        raise HTTPException(status_code=400, detail="할 일을 적어 주세요.")
    if not when:
        raise HTTPException(status_code=400, detail="날짜나 반복을 정해 주세요.")
    return when


def _all(db: Session, user: User, today: date) -> dict[str, Planned]:
    if behind_lock(db, load_settings(db, user)):
        raise locked_error()
    return planned_todos(db, user, today + LOOK_BACK)


def _require_new(planned: dict[str, Planned], key: str, today: date) -> None:
    if key in planned and not planned[key].over(today):
        raise HTTPException(status_code=409, detail="같은 이름의 예정된 할 일이 이미 있습니다.")


def add(db: Session, user: User, text: str, today: date, base: date | None = None) -> str:
    """할 일을 정한다. base 는 "@내일" 을 푸는 날 (적힌 노트의 날, 없으면 오늘)."""
    when = _read(text, base or today)
    key = todo_key(when.label)
    planned = _all(db, user, today)
    if key in planned and not planned[key].over(today) and write_when(planned[key].when) == write_when(when):
        return key  # 답을 못 받아 다시 보낸 것
    _require_new(planned, key, today)
    settings = load_settings(db, user)
    if not any(t.daily for t in settings.templates):
        raise HTTPException(status_code=409, detail="앱에서 오늘 노트를 먼저 정해 주세요.")
    save_settings(user, settings.model_copy(update={"daily_dated": {k: d for k, d in settings.daily_dated.items() if k != key}}))
    _put(db, user, when, today)
    _fit_notes(db, user, today, key)
    return key


def strip_dates(db: Session, note: Note, day: date, text: str | None = None) -> None:
    """day 의 노트에서 할 일의 날짜 표시를 뗀다. text 를 주면 그 글의 줄만."""
    db.refresh(note, with_for_update=True)
    lines = (note.content or "").split("\n")
    for item in checklist(note.content or ""):
        if has_plan(item["text"]) and text in (None, item["text"]):
            when = read_plan(item["text"], day)
            if when.label:
                lines[item["line_index"]] = _replaced(lines[item["line_index"]], item["text"], write_today(when.label, when.time))
    _write(db, note, lines)


def _find(db: Session, user: User, text: str, today: date) -> tuple[dict[str, Planned], Planned]:
    planned = _all(db, user, today)
    todo = planned.get(todo_key(text))
    if todo is None or todo.item["text"] != text:
        raise HTTPException(status_code=409, detail="그 사이 바뀌었습니다. 다시 확인해 주세요.")
    return planned, todo


def _rule(repeat: Repeat | None) -> str:
    return repeat.label if repeat else ""


def edit(db: Session, user: User, text: str, new_text: str, today: date) -> str:
    """text 는 목록(TemplateSettings.plans)에 있는 그대로."""
    planned, todo = _find(db, user, text, today)
    return _change(db, user, planned, todo, _read(new_text, today), today)


def _change(db: Session, user: User, planned: dict[str, Planned], todo: Planned, when: When, today: date) -> str:
    key = todo_key(when.label)
    if key != todo.key:
        _require_new(planned, key, today)
    old = todo.when
    same = (old.kind, old.start, old.end, _rule(old.repeat)) == (when.kind, when.start, when.end, _rule(when.repeat))
    # 날짜를 바꾸면 오늘부터 새로 센다. 그러지 않으면 바꾸기 전의 날을 놓친 것으로 본다.
    added = (todo.since if todo.repeat else todo.added) if same else today
    _put(db, user, when, added, todo.key)
    _fit_notes(db, user, today, key, todo.key)
    return key


def remove(db: Session, user: User, text: str, today: date) -> None:
    _, todo = _find(db, user, text, today)
    _drop(db, user, {todo.key})
    _fit_notes(db, user, today, todo.key)


def _drop(db: Session, user: User, keys: set[str]) -> None:
    settings = load_settings(db, user)
    plans = [plan for plan in settings.plans if todo_key(plan.text) not in keys]
    if len(plans) < len(settings.plans):
        _save(db, user, settings.model_copy(update={"plans": plans}))


def postpone(db: Session, user: User, text: str, to: date, today: date) -> str:
    """오늘 할 일을 to 로 미룬다. text 는 데일리 노트에 적힌 글이고, 날짜를 정하지 않았던 것도 된다."""
    planned = _all(db, user, today)
    todo = planned.get(todo_key(text))
    clock = read_when(text, today).time
    if todo is not None and not todo.over(today):
        if todo.repeat or todo.when.kind not in ("on", "until"):
            raise HTTPException(status_code=400, detail="반복하거나 기간을 정한 할 일은 할 일 화면에서 고쳐 주세요.")
        until = todo.when.kind == "until"
        when = When(todo.when.label, todo.when.kind, None if until else to, to if until else None, clock or todo.when.time)
        return _change(db, user, planned, todo, when, today)
    return add(db, user, write_when(When(read_when(text, today).label, "on", to, None, clock)), today)


def note_made(settings: TemplateSettings, planned: dict[str, Planned], content: str, day: date) -> dict:
    """새로 만든 day 의 노트에 들어간 예정된 할 일을 적은 설정."""
    if not planned:
        return {}
    keys = {todo_key(item["text"]) for item in checklist(content)}
    kept = {key: placed for key, placed in settings.daily_dated.items() if key in planned}
    added = {key: max(day, kept.get(key, day)) for key in keys & planned.keys() if planned[key].when.shows_on(day)}
    return {"daily_dated": {**kept, **added}}


def drop_over(db: Session, user: User, planned: dict[str, Planned], day: date) -> None:
    """day 앞에서 끝난 것을 뺀다. 한 일의 기록은 데일리 노트에 있다."""
    _drop(db, user, {key for key, todo in planned.items() if todo.over(day)})


# ---------- 예전에 데일리 노트에 적은 것 옮기기 ----------

def needs_move(user: User) -> bool:
    raw = raw_settings(user)
    return bool(raw.get("planned_note_id")) or not raw.get("planned_moved") and any(t.get("daily") for t in raw.get("templates", []))


def _written_in_notes(notes: list[tuple[date, Note]], dated: dict[str, date], today: date) -> list[tuple[When, date]]:
    """날짜와 반복을 데일리 노트에 적던 때의 것 가운데 아직 남은 것과, 반복을 찾을 첫날.

    같은 할 일은 가장 나중 노트의 줄이 지금 상태다. 앱이 넣은 노트(dated)에 더는 없으면 지운 것이다.
    """
    found: dict[str, tuple[date, dict, When, date]] = {}
    for day, note in notes:
        if "@" not in (note.content or ""):
            continue
        for item in checklist(note.content):
            when = read_plan(item["text"], day)
            # 시각만 적은 것(@14:00)은 그날 노트에 그대로 둔다.
            if not has_plan(item["text"]) or not when.label:
                continue
            key = todo_key(when.label)
            last = found.get(key)
            if last and last[0] == day and not last[1]["checked"]:
                continue
            same = last and not last[1]["checked"] and _rule(last[2].repeat) == _rule(when.repeat) != ""
            found[key] = (day, item, when, day + DAY if item["checked"] else last[3] if same else day)
    noted = {day for day, _ in notes}
    rows = []
    for key, (day, item, when, since) in found.items():
        placed = dated.get(key)
        ended = when.end and when.end < today and (when.repeat or when.kind == "range")
        if (placed and placed > day and placed in noted) or ended or (item["checked"] and not when.repeat):
            continue
        rows.append((when, since))
    return rows


def _adopt_note(db: Session, user: User) -> None:
    """"예정된 할 일" 노트에 두던 것을 설정으로 옮기고 그 노트를 휴지통에 넣는다. 30일 동안 되살려 볼 수 있다."""
    settings = load_settings(db, user)
    # 사용자가 벌써 휴지통에 넣었어도 읽는다. 노트가 거슬린 것이지 할 일을 지우려던 것이 아닐 수 있다.
    note = db.scalar(select(Note).where(Note.id == settings.planned_note_id, Note.user_id == user.id))
    plans = {todo_key(plan.text): plan for plan in settings.plans}
    others = []
    for line in (note.content or "").split("\n") if note else []:
        item = next(iter(checklist(line)), None)
        key = todo_key(item["text"]) if item else ""
        added = settings.planned.get(key) or note.updated_at.date()
        when = read_when(item["text"], added) if item else None
        if not when or not when.label:
            others += [line] if line.strip() and line.strip() != OLD_INTRO else []
        elif not item["checked"]:
            plans.setdefault(key, PlannedLine(text=write_when(when), added=added))
    _save(db, user, settings.model_copy(update={"plans": list(plans.values()), "planned_note_id": None, "planned": {}}))
    # 사용자가 따로 적어 둔 글이 있으면 보통 노트로 남긴다.
    if note is not None and note.deleted_at is None and not others:
        move_to_trash(db, note)
    db.flush()
    log.info("moved %s planned todos out of their note", len(plans))


def move_once(db: Session, user: User, today: date) -> None:
    """데일리 노트에 적혀 있던 날짜와 반복을 한 번 옮긴다. 커밋한다.

    지난 노트는 그대로 두고, 오늘부터의 노트에서는 날짜 표시를 뗀다. 고치기 전의 노트는 버전에 남는다.
    """
    lock_note_names(db, user.id)
    settings = load_settings(db, user)
    if settings.planned_note_id is not None:
        _adopt_note(db, user)
        db.commit()
        lock_note_names(db, user.id)
        settings = load_settings(db, user)
    if settings.planned_moved:
        db.rollback()
        return
    notes = daily_notes(db, user, today - LOOK_BACK, today + LOOK_BACK)
    if notes is None:
        db.rollback()
        return
    rows = _written_in_notes(notes, settings.daily_dated, today)
    save_settings(user, settings.model_copy(update={"planned_moved": True, "daily_dated": {}}))
    for when, since in rows:
        _put(db, user, when, since)
    for when, _ in rows:
        _fit_notes(db, user, today, todo_key(when.label), insert=False)
    for day, note in notes:
        if day >= today:
            strip_dates(db, note, day)
    db.commit()
    if rows:
        log.info("moved %s planned todos out of the daily notes", len(rows))
