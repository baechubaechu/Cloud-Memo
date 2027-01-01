"""날짜나 반복을 적은 할 일을 데일리 노트들에서 모은다. 따로 저장하는 목록은 없고 노트의 글이 원본이다.

같은 할 일이 날마다 이어져 여러 노트에 있으므로 가장 나중 노트의 줄이 지금 상태다. 앱이 새 노트에 넣은 날은
TemplateSettings.daily_dated 에 적어 둔다. 그 노트에 더는 없으면 사용자가 지웠거나 표시를 뗀 것이라, 앞선
노트에 남은 줄 때문에 되살아나지 않게 한다.
"""
from __future__ import annotations

from dataclasses import dataclass
from datetime import date, datetime, time, timedelta

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import Note, User
from app.services.daily_notes import checklist, daily_notes
from app.services.templates import load_settings
from app.services.todo_dates import Repeat, When, badge, for_note_of, read_when, todo_key
from app.services.wikilinks import text_with_link_names

# 매년 반복하는 일도 지난번 줄을 찾을 수 있을 만큼.
LOOK_BACK = timedelta(days=400)
DAY = timedelta(days=1)


@dataclass
class DatedTodo:
    """가장 나중 노트에 적힌 줄."""
    day: date
    note: Note
    item: dict
    when: When
    # 같은 반복으로 끝내지 않은 채 이어진 첫날. 끝냈으면 그다음 날.
    since: date
    # 이 할 일이 적힌 노트의 날들.
    days: set[date]
    # 그 가운데 끝낸 날들.
    done: set[date]

    @property
    def repeat(self) -> Repeat | None:
        return self.when.repeat

    def comes_on(self, day: date) -> bool:
        """반복이 day 에 해당하는지. 횟수를 채운 것은 다음 주나 달까지 해당하지 않는다."""
        return self.repeat is not None and self.repeat.matches(day) and self.when.shows_on(day) and not self.filled(day)

    def filled(self, day: date) -> bool:
        return bool(self.repeat and self.repeat.times) and self.repeat.done_by(self.done, day) >= self.repeat.times

    def belongs_in(self, day: date) -> bool:
        """새로 만드는 day 의 노트에 넣을지. 해당하는 날을 놓친 반복은 끝낼 때까지 넣는다."""
        if not self.when.shows_on(day) or self.filled(day):
            return False
        if self.repeat is None:
            return not self.item["checked"]
        return self.repeat.next(max(self.since, self.when.start or self.since)) <= day


def _texts(db: Session, notes: list[tuple[date, Note]]) -> list[tuple[date, Note, str]]:
    """할 일의 표시가 있을 수 있는 노트의 날, 노트, 본문. 날짜순."""
    by_id = {note.id: (day, note) for day, note in notes}
    if not by_id:
        return []
    texts = db.execute(select(Note.id, Note.content).where(Note.id.in_(by_id))).all()
    return sorted(((*by_id[note_id], content) for note_id, content in texts if "@" in (content or "")), key=lambda row: row[0])


def done_days(db: Session, user: User, start: date, end: date) -> dict[str, set[date]]:
    """start~end 의 데일리 노트에서, 날짜나 반복을 적은 할 일(todo_key)을 끝낸 날들."""
    found: dict[str, set[date]] = {}
    for day, _, content in _texts(db, daily_notes(db, user, start, end) or []):
        for item in checklist(content):
            if item["checked"] and read_when(item["text"], day):
                found.setdefault(todo_key(item["text"], day), set()).add(day)
    return found


def count_from(day: date) -> date:
    """day 까지의 횟수를 세려면 읽어야 하는 첫날: 그 주와 그 달 가운데 이른 쪽."""
    return min(day.replace(day=1), day - timedelta(days=day.weekday()))


def dated_todos(db: Session, user: User, before: date, notes: list[tuple[date, Note]] | None = None) -> list[DatedTodo]:
    """before 앞의 노트들에 있는, 날짜나 반복을 적은 할 일. 지운 것은 뺀다."""
    if notes is None:
        notes = daily_notes(db, user, before - LOOK_BACK, before - DAY) or []
    notes = [(day, note) for day, note in notes if day < before]
    if not notes:
        return []
    found: dict[str, DatedTodo] = {}
    for day, note, content in _texts(db, notes):
        for item in checklist(content):
            when = read_when(item["text"], day)
            if not when or not when.label:
                continue
            key = todo_key(item["text"], day)
            last = found.get(key)
            if last and item["checked"]:
                last.done.add(day)
            if last and last.day == day and not last.item["checked"]:
                continue  # 한 노트에 두 번 있으면 안 끝낸 줄을 본다.
            same = last and last.day < day and not last.item["checked"] and last.repeat and when.repeat and last.repeat.label == when.repeat.label
            since = day + DAY if item["checked"] else last.since if same else day
            found[key] = DatedTodo(day, note, item, when, since, {day, *(last.days if last else ())},
                                   last.done if last else {day} if item["checked"] else set())
    placed = load_settings(db, user).daily_dated
    noted = {day for day, _ in notes}
    return [todo for key, todo in found.items() if not (key in placed and placed[key] > todo.day and placed[key] in noted)]


def todos_for(db: Session, user: User, day: date, *, ahead: bool) -> list[str]:
    """day 의 노트에 넣을, 날짜나 반복을 적은 할 일.

    ahead 는 앞날의 노트를 미리 만들 때다. 오늘 노트에도 있는 일이 두 벌이 되지 않게 그날 시작하는 것만 넣는다.
    """
    return [
        for_note_of(todo.item["text"], todo.day, day)
        for todo in dated_todos(db, user, day)
        if todo.belongs_in(day) and (not ahead or todo.comes_on(day) or (todo.repeat is None and todo.when.start == day))
    ]


def dated_keys(content: str, day: date) -> list[str]:
    """본문에 있는, 날짜나 반복을 적은 할 일들."""
    return [todo_key(item["text"], day) for item in checklist(content) if read_when(item["text"], day)]


def describe(item: dict, day: date, today: date, done: dict[str, set[date]] | None = None) -> dict:
    """달력과 위젯에 줄 할 일 한 줄. day 는 적힌 노트의 날, done 은 done_days 의 결과."""
    when = read_when(item["text"], day)
    times = when.repeat.done_by((done or {}).get(todo_key(item["text"], day), ()), day) if when.repeat and when.repeat.times else 0
    dates = {"kind": when.kind, "start": when.start, "end": when.end} if when.kind else None
    return {
        **item, "label": when.label or item["text"], "plain": text_with_link_names(when.label or item["text"]), "when": dates, "time": when.time, "repeat": when.repeat and when.repeat.label,
        # 횟수는 끝낸 뒤에도 보인다: 체크하면 올라간다.
        "badge": None if item["checked"] and not times else badge(when, today, times),
    }


def _rings_on(todo: DatedTodo, day: date) -> bool:
    """시각을 적은 할 일을 day 에 알릴지. 그날 것은 그날 한 번, 마감은 마감 날, 나머지는 해당하는 날마다 끝낼 때까지."""
    when = todo.when
    if todo.item["checked"] and (todo.repeat is None or todo.day >= day):
        return False
    if todo.repeat:
        return todo.comes_on(day)
    if when.kind == "on":
        return day == when.start
    if when.kind == "until":
        return day == when.end
    return when.shows_on(day)


def reminders(db: Session, user: User, start: datetime, end: datetime) -> list[dict]:
    """start~end 에 알릴, 시각을 적은 안 끝낸 할 일. 시각순. 두 시각은 같은 시간대(DAILY_TIMEZONE)다."""
    days = [start.date() + timedelta(days=i) for i in range((end.date() - start.date()).days + 1)]
    rows = []
    for todo in dated_todos(db, user, end.date() + DAY):
        if not todo.when.time:
            continue
        label = text_with_link_names(todo.when.label)
        for day in days:
            at = datetime.combine(day, time.fromisoformat(todo.when.time), tzinfo=start.tzinfo)
            if start <= at <= end and _rings_on(todo, day):
                rows.append({
                    "at": int(at.timestamp() * 1000), "time": todo.when.time, "label": label, "note_id": str(todo.note.id),
                    "line_index": todo.item["line_index"], "text": todo.item["text"],
                    # 지난번 줄뿐인 반복은 체크할 줄이 아직 없다.
                    "can_check": todo.repeat is None or todo.day >= day,
                })
    return sorted(rows, key=lambda row: (row["at"], row["label"]))


def due_items(db: Session, user: User, start: date, end: date, today: date) -> list[dict]:
    """start~end 의 달력에 더 보일 것: 그날 노트에는 없지만 그날의 할 일과, 앞으로 돌아올 반복."""
    last = max(end, today)
    notes = daily_notes(db, user, min(start, today) - LOOK_BACK, last) or []
    has_note = {day for day, _ in notes}
    rows = []
    for todo in dated_todos(db, user, last + DAY, notes):
        when = todo.when
        row = {**describe(todo.item, todo.day, today), "note_id": str(todo.note.id), "note_date": todo.day, "upcoming": False}
        if todo.repeat is None:
            if when.kind == "range":
                # 끝낸 뒤의 날에는 보이지 않는다. 노트가 있는 날은 그 노트를 따른다.
                stop = min(when.end, todo.day if todo.item["checked"] else when.end)
                days = [when.start + timedelta(days=i) for i in range((stop - when.start).days + 1)]
                days = [day for day in days if day not in has_note]
            elif when.kind == "from":
                days = [when.start] if when.start > todo.day else []  # 시작했으면 노트마다 나온다
            else:
                days = [when.end or when.start]
            rows += [{**row, "date": day} for day in days if start <= day <= end and day not in todo.days]
            continue
        if todo.repeat.frequent:
            continue
        day = todo.repeat.next(max(start, today, todo.day + DAY, todo.since, when.start or start))
        while day <= end and when.shows_on(day):
            if day not in has_note:
                rows.append({**row, "checked": False, "badge": badge(when, day), "date": day, "upcoming": True})
            day = todo.repeat.next(day + DAY)
    return sorted(rows, key=lambda row: (row["date"], row["time"] or "", row["label"]))
