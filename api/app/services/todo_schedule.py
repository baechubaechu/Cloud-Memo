"""날짜나 반복을 정한 할 일이 어느 날에 나올지 정한다. 읽기만 한다. 만들고 고치는 것은 todo_plan.py.

정해 둔 것은 노트가 아니라 설정(TemplateSettings.plans)에 있고, 그날이 되면 데일리 노트에 날짜 표시 없이
들어간다. 끝냈는지는 데일리 노트의 체크가 원본이다. 둘은 표시를 뺀 글(todo_key)로 같은 할 일인지 안다.
데일리 노트에 넣은 날은 TemplateSettings.daily_dated 에 적는다. 그 노트에 더는 없으면 사용자가 지운 것이라,
반복은 이번만 건너뛰고 나머지는 거기서 끝난다.
"""
from __future__ import annotations

import uuid
from dataclasses import dataclass, field
from datetime import date, datetime, time, timedelta

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import Note, User
from app.schemas import TemplateSettings
from app.services.daily_notes import checklist, daily_notes
from app.services.locks import hidden
from app.services.templates import load_settings
from app.services.todo_dates import Repeat, When, badge, read_today, read_when, todo_key, write_today
from app.services.wikilinks import text_with_link_names

# 매년 반복하는 일도 지난번에 끝낸 줄을 찾을 수 있을 만큼.
LOOK_BACK = timedelta(days=400)
DAY = timedelta(days=1)
# 세션에 적어 두는, 알림이 달라졌을 수 있는 사용자들. 커밋한 뒤 push.py 가 다시 정한다.
CHANGED = "push_changed_users"

Days = list[tuple[date, Note]]
# 데일리 노트가 하나도 없을 때. 깔린 앱은 모양이 맞는 id 만 받는다.
NO_NOTE = str(uuid.UUID(int=0))


@dataclass
class Planned:
    """정해 둔 할 일 하나."""
    key: str
    # 데일리 노트의 줄(checklist)과 같은 모양. 노트의 줄 번호와 겹치지 않게 line_index 는 음수다.
    item: dict
    # 정한 것은 노트에 없으므로, 그 글의 링크를 풀고 알림을 눌렀을 때 열 노트: 가장 나중 데일리 노트.
    home: str
    when: When
    # 정한 날.
    added: date
    # 이 할 일이 있는 데일리 노트의 날들과, 그 가운데 끝낸 날들.
    days: set[date] = field(default_factory=set)
    done: set[date] = field(default_factory=set)
    # 정한 뒤의 가장 나중 데일리 노트에 있는 줄.
    last: tuple[date, Note, dict] | None = None
    # 반복을 여기부터 찾는다: 정한 날, 또는 마지막으로 끝냈거나 건너뛴 다음 날.
    since: date = date.min
    # 반복이 아닌데 데일리 노트에서 지웠다.
    dropped: bool = False

    @property
    def repeat(self) -> Repeat | None:
        return self.when.repeat

    @property
    def finished(self) -> bool:
        return self.dropped or (self.repeat is None and self.last is not None and self.last[2]["checked"])

    def over(self, day: date) -> bool:
        """day 부터는 나올 일이 없는지."""
        ended = self.when.end is not None and self.when.end < day and (self.repeat is not None or self.when.kind == "range")
        return ended or self.finished or (self.repeat is not None and not self.when.shows_on(self.next_day(day)))

    def filled(self, day: date) -> bool:
        return bool(self.repeat and self.repeat.times) and self.repeat.done_by(self.done, day) >= self.repeat.times

    def comes_on(self, day: date) -> bool:
        """반복이 day 에 해당하는지. 횟수를 채운 것은 다음 주나 달까지 해당하지 않는다."""
        return self.repeat is not None and self.repeat.matches(day) and self.when.shows_on(day) and not self.filled(day)

    def belongs_in(self, day: date) -> bool:
        """day 의 노트에 있어야 하는지. 해당하는 날을 놓친 반복은 끝낼 때까지 있다."""
        if self.finished or not self.when.shows_on(day) or self.filled(day):
            return False
        return self.repeat is None or self.repeat.next(max(self.since, self.when.start or self.since)) <= day

    def starts_on(self, day: date) -> bool:
        """앞날의 노트를 미리 만들 때 넣을지. 오늘 노트에도 있는 일이 두 벌이 되지 않게 그날 시작하는 것만."""
        return self.belongs_in(day) and (self.comes_on(day) if self.repeat else self.when.start == day)

    def next_day(self, today: date) -> date:
        """다음에 할 날. 놓친 것은 오늘, 마감은 마감 날."""
        if self.repeat is None:
            return self.when.end if self.when.kind == "until" else self.when.start if self.when.kind == "on" else max(self.when.start, today)
        day = max(self.repeat.next(max(self.since, self.when.start or self.since)), today)
        while self.filled(day):
            day += DAY
        return day

    @property
    def text(self) -> str:
        """데일리 노트에 적을 글."""
        return write_today(self.when.label, self.when.time)


def behind_lock(db: Session, settings: TemplateSettings) -> bool:
    """오늘 노트의 폴더가 잠겨 있고 아직 풀지 않았는지. 정한 할 일도 그 노트들과 같이 숨긴다."""
    scope = hidden(db)
    return scope is not None and any(t.daily and t.target_folder_id in scope.folders for t in settings.templates)


def planned_todos(db: Session, user: User, until: date, notes: Days | None = None) -> dict[str, Planned]:
    """정해 둔 할 일과, until 까지의 데일리 노트에서 본 그 상태. 끝난 것도 들어 있다."""
    settings = load_settings(db, user)
    if not settings.plans or behind_lock(db, settings):
        return {}
    if notes is None:
        notes = daily_notes(db, user, until - LOOK_BACK, until) or []
    notes = [(day, row) for day, row in notes if day <= until]
    home = str(notes[-1][1].id) if notes else NO_NOTE
    found: dict[str, Planned] = {}
    for index, line in enumerate(settings.plans):
        when = read_when(line.text, line.added)
        item = {"line_index": -1 - index, "text": line.text, "checked": False, "checkbox": True}
        found[todo_key(line.text)] = Planned(todo_key(line.text), item, home, when, line.added, since=line.added)
    by_id = {row.id: (day, row) for day, row in notes}
    texts = {note_id: content or "" for note_id, content in db.execute(select(Note.id, Note.content).where(Note.id.in_(by_id)))} if by_id else {}
    for day, row in notes:
        for item in checklist(texts.get(row.id, "")):
            todo = found.get(todo_key(item["text"]))
            if todo is None:
                continue
            todo.days.add(day)
            if item["checked"]:
                todo.done.add(day)
            if day < todo.added:
                continue
            if todo.last and todo.last[0] == day and not todo.last[2]["checked"]:
                continue  # 한 노트에 두 번 있으면 안 끝낸 줄을 본다.
            todo.last = (day, row, item)
    noted = {day for day, _ in notes}
    for key, todo in found.items():
        finished = [day for day in todo.done if day >= todo.added and not (todo.last and todo.last[0] == day and not todo.last[2]["checked"])]
        if finished:
            todo.since = max(finished) + DAY
        placed = settings.daily_dated.get(key)
        if placed and placed >= todo.added and placed in noted and not (todo.last and todo.last[0] >= placed):
            todo.dropped = todo.repeat is None
            todo.since = max(todo.since, placed + DAY)
    return found


def _applies(planned: dict[str, Planned], text: str, day: date) -> Planned | None:
    """데일리 노트의 줄이 정해 둔 할 일이면 그것. 글만 같고 아직 그날이 아닌 것은 아니다."""
    todo = planned.get(todo_key(text))
    return todo if todo and todo.when.shows_on(day) else None


def decided_by_plan(planned: dict[str, Planned], text: str, day: date) -> bool:
    """day 의 노트에 있는 못 끝낸 줄을 다음 노트로 옮길지를 일정이 정하는지. 기간이 끝난 것도 옮기지 않는다."""
    todo = planned.get(todo_key(text))
    return todo is not None and day >= todo.added and (todo.when.start is None or day >= todo.when.start)


def _row(item: dict, label: str, when: When, clock: str | None, mark: dict | None) -> dict:
    dates = {"kind": when.kind, "start": when.start, "end": when.end} if when.kind else None
    return {
        **item, "label": label, "plain": text_with_link_names(label), "when": dates, "time": clock,
        "repeat": when.repeat and when.repeat.label, "badge": mark,
    }


def describe(item: dict, day: date, today: date, planned: dict[str, Planned]) -> dict:
    """달력과 위젯에 줄, day 의 노트에 있는 할 일 한 줄."""
    todo = _applies(planned, item["text"], day)
    if todo is None:
        if day < today:  # 예전 노트에는 날짜 표시가 글에 남아 있다.
            when = read_when(item["text"], day)
            return _row(item, when.label or item["text"], When(""), when.time, None)
        label, clock = read_today(item["text"])
        return _row(item, label or item["text"], When(""), clock, {"text": clock, "tone": "plain"} if clock and not item["checked"] else None)
    clock = read_when(item["text"], day).time or todo.when.time
    when = When(todo.when.label, todo.when.kind, todo.when.start, todo.when.end, clock, todo.repeat)
    times = todo.repeat.done_by(todo.done, day) if todo.repeat and todo.repeat.times else 0
    # 이어진 할 일은 나중 노트에서 끝났을 수 있다. 지난 노트의 줄에 "3일 지남" 이라고 하지 않는다.
    # 횟수는 끝낸 뒤에도 보인다: 체크하면 올라간다.
    hidden = day < today or (item["checked"] and not times)
    return _row(item, read_when(item["text"], day).label, when, clock, None if hidden else badge(when, today, times))


def _line(todo: Planned) -> tuple[str, dict, bool]:
    """(노트, 줄, 체크할 수 있는지). 데일리 노트에 나와 있으면 그 줄이고, 아직이면 정해 둔 것이라 체크할 줄이 없다."""
    if todo.last and not todo.last[2]["checked"]:
        return str(todo.last[1].id), todo.last[2], True
    return todo.home, todo.item, False


def _rings_on(todo: Planned, day: date) -> bool:
    """시각을 정한 할 일을 day 에 알릴지. 그날 것은 그날 한 번, 마감은 마감 날, 나머지는 해당하는 날마다 끝낼 때까지."""
    when = todo.when
    if todo.finished:
        return False
    if todo.repeat:
        return day >= todo.since and todo.comes_on(day)
    if when.kind == "on":
        return day == when.start
    if when.kind == "until":
        return day == when.end
    return when.shows_on(day)


def reminders(db: Session, user: User, start: datetime, end: datetime) -> list[dict]:
    """start~end 에 알릴, 시각을 적은 안 끝낸 할 일. 시각순. 두 시각은 같은 시간대(DAILY_TIMEZONE)다."""
    days = [start.date() + timedelta(days=i) for i in range((end.date() - start.date()).days + 1)]
    notes = daily_notes(db, user, end.date() - LOOK_BACK, end.date()) or []
    planned = planned_todos(db, user, end.date(), notes)
    rows = []

    def ring(day: date, clock: str, label: str, note_id: str, item: dict, can_check: bool) -> None:
        at = datetime.combine(day, time.fromisoformat(clock), tzinfo=start.tzinfo)
        if start <= at <= end:
            rows.append({
                "at": int(at.timestamp() * 1000), "time": clock, "label": text_with_link_names(label), "note_id": note_id,
                "line_index": item["line_index"], "text": item["text"], "can_check": can_check,
            })

    written: set[tuple[str, date]] = set()
    for day, note in notes:
        if day < days[0]:
            continue
        for item in checklist(note.content or ""):
            todo = _applies(planned, item["text"], day)
            if todo:
                # 그날 노트에서 시각만 고쳤으면 그 시각에 알린다.
                clock = read_when(item["text"], day).time or todo.when.time
                if clock and (todo.key, day) not in written and not item["checked"] and _rings_on(todo, day):
                    ring(day, clock, todo.when.label, str(note.id), item, True)
                written.add((todo.key, day))
                continue
            label, clock = read_today(item["text"])
            if clock and not item["checked"]:
                ring(day, clock, label, str(note.id), item, True)
    for todo in planned.values():
        if todo.when.time:
            for day in days:
                if (todo.key, day) not in written and _rings_on(todo, day):
                    note_id, item, can_check = _line(todo)
                    # 반복은 노트에 남은 지난번 줄이 아니라 그날 노트에서 체크한다.
                    ring(day, todo.when.time, todo.when.label, note_id, item, can_check and todo.repeat is None)
    return sorted(rows, key=lambda row: (row["at"], row["label"]))


def due_items(planned: dict[str, Planned], has_note: set[date], start: date, end: date, today: date) -> list[dict]:
    """start~end 의 달력에 더 보일 것: 그날 노트에는 없지만 그날의 할 일과, 앞으로 돌아올 반복."""
    rows = []
    for todo in planned.values():
        when = todo.when
        note_id, item, can_check = _line(todo)
        row = {**_row(item, when.label, when, when.time, None if item["checked"] else badge(when, today)), "note_id": note_id, "upcoming": not can_check}
        if todo.repeat is None:
            if todo.dropped or (todo.last and todo.last[2]["checked"]):
                continue
            if when.kind == "range":
                days = [when.start + timedelta(days=i) for i in range((when.end - when.start).days + 1)]
                days = [day for day in days if day not in has_note]
            elif when.kind == "from":
                days = [] if todo.last else [when.start]  # 시작했으면 노트마다 나온다
            else:
                days = [when.end or when.start]
            rows += [{**row, "date": day} for day in days if start <= day <= end and day not in todo.days]
            continue
        if todo.repeat.frequent or todo.finished:
            continue
        after = todo.last[0] + DAY if todo.last else todo.since
        day = todo.repeat.next(max(start, today, after, todo.since, when.start or start))
        while day <= end and when.shows_on(day):
            if day not in has_note:
                rows.append({**row, "checked": False, "badge": badge(when, day), "date": day, "upcoming": True})
            day = todo.repeat.next(day + DAY)
    return sorted(rows, key=lambda row: (row["date"], row["time"] or "", row["label"]))


def plan_rows(planned: dict[str, Planned], today: date) -> list[dict]:
    """할 일 화면에 보일, 아직 남은 것. 다음에 할 날 순서."""
    rows = []
    for todo in planned.values():
        if todo.over(today):
            continue
        times = todo.repeat.done_by(todo.done, today) if todo.repeat and todo.repeat.times else 0
        rows.append({
            **_row(todo.item, todo.when.label, todo.when, todo.when.time, badge(todo.when, today, times)),
            "next": todo.next_day(today),
        })
    return sorted(rows, key=lambda row: (row["next"], row["time"] or "", row["label"]))
