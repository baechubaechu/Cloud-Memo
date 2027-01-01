"""The server makes the daily note by itself, or on the first access when the account is encrypted. Uses the API's database directly, with a made-up clock."""
import json
import os
import sys
import uuid
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime
from pathlib import Path
from zoneinfo import ZoneInfo

os.environ.setdefault("DAILY_CHECK_SECONDS", "0")
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "api"))

from sqlalchemy import delete, select  # noqa: E402

from app.database import SessionLocal  # noqa: E402
from app.models import Folder, Note, User  # noqa: E402
from app.schemas import TemplateOut, TemplateSettings  # noqa: E402
from app.services import daily_auto, vault  # noqa: E402
from app.services.daily_auto import NeedsApp, create_due_notes, fill_todos, fill_variables  # noqa: E402
from app.services.daily_notes import add_carried, add_todo, checklist  # noqa: E402
from app.services.todo_schedule import describe, done_days, due_items, reminders  # noqa: E402
from app.services.templates import load_settings, save_settings  # noqa: E402
from owner_key import owner_key  # noqa: E402

SEOUL = ZoneInfo("Asia/Seoul")


def at(day: int, hour: int, minute: int = 0) -> datetime:
    return datetime(2031, 5, day, hour, minute, tzinfo=SEOUL)


# Same placement as the web widget (test_daily_carry.cjs reads the same file).
for case in json.loads((Path(__file__).parent / "fixtures/add_todo.json").read_text(encoding="utf-8")):
    assert add_todo(case["content"], case["text"]) == case["expected"], case

form = "# Intro\nToday's Works\n\n# Todos\n- check [[03 Plans]]\n- 블로그 여행기\n-\n\n# Memo & Diary\n- 글"
content, added = add_carried(form, ["블로그  여행기", "치과 예약", "Check [[03 Plans]]", "글", "치과 예약"])
assert added == ["치과 예약", "글"] and content == form.replace("여행기\n-\n", "여행기\n- 치과 예약\n- 글\n")

# 2031-05-01 is a Thursday.
now = at(1, 4, 5)
for text, expected in {
    "{{date:YYYY-MM-DD ddd}}": "2031-05-01 목", "{{date}} {{time}}": "2031-05-01 04:05",
    "{{date:YYYY년 M월 D일 dddd}}": "2031년 5월 1일 목요일", "{{ yesterday }}/{{date+1d:MM.DD}}": "2031-04-30/05.02",
    "{{date:[Week] YYYYMMDD A h:mm}}": "Week 20310501 오전 4:05", "{{title}} {{other}}": "제목 {{other}}",
}.items():
    assert fill_variables(text, "제목", now) == expected, text
for text in ("<% tp.date.now() %>", "{{date:Do}}", "{{date:DDDD}}", "{{date+1M}}"):
    try:
        fill_variables(text, "", now)
    except NeedsApp:
        continue
    raise AssertionError(text)

KEY = owner_key()
opened = vault.using(KEY)  # kept for the whole run
opened.__enter__()
daily_auto._RETRY_SECONDS = 0


def make_due(session, when):
    """One look by the server's own loop, then one request of the person at the same time."""
    ids = select(Note.id).where(Note.user_id == USER_ID)
    before = set(session.scalars(ids))
    made = create_due_notes(session, when)
    if KEY is not None:
        assert made == [], "the server alone must not touch an encrypted account"
        daily_auto.app_settings.daily_check_seconds = 30
        daily_auto.local_now = lambda: when
        daily_auto.make_if_due(session, session.get(User, USER_ID))
        made = [note_id for note_id in session.scalars(ids) if note_id not in before]
    return made


db = SessionLocal()
user = db.scalars(select(User)).first()
USER_ID = user.id
saved_meta = dict(user.meta or {})
folders, notes = [], []


def folder(name, parent=None):
    row = Folder(id=uuid.uuid4(), user_id=user.id, name=name, parent_id=parent)
    db.add(row)
    db.commit()
    folders.append(row.id)
    return row.id


def note(title, text, folder_id):
    row = Note(user_id=user.id, title=title, content=text, folder_id=folder_id)
    db.add(row)
    db.commit()
    notes.append(row.id)
    return row


def use(**fields):
    """A fresh daily template, as if nothing was made yet."""
    template = TemplateOut(**{"id": uuid.uuid4(), "name": "데일리", "title": "{{date:YYYY-MM-DD ddd}}", "target_folder_id": daily, "daily": True, **fields})
    save_settings(user, TemplateSettings(templates=[template]))
    db.commit()


def run(when):
    made = [db.get(Note, note_id) for note_id in make_due(db, when)]
    notes.extend(row.id for row in made)
    return made


try:
    root = folder("서버 데일리 " + uuid.uuid4().hex[:6])
    daily, archive = folder("00 Daily", root), folder("Archive", root)
    root_name = db.get(Folder, root).name
    template_note = note("Templates", form, daily)
    note("2031-05-01", "다른 기록", archive)
    old = note("2031-04-28 월", "# Todos\n- 치과 예약\n- [x] 끝난 일\n- 블로그 여행기", daily)

    use(content_note_id=template_note.id, daily_carry=True)
    assert run(at(1, 2, 59)) == []
    [made] = run(at(1, 3))
    assert (made.title, made.folder_id) == ("2031-05-01 목", daily)
    assert made.content == form.replace("여행기\n-\n", "여행기\n- 치과 예약\n")
    carried = load_settings(db, user).daily_carried
    assert (carried.note_id, carried.to_note_id, carried.texts) == (old.id, made.id, ["치과 예약"])
    assert run(at(1, 5)) == []

    # The next day, several checks at once still make one note.
    def check(_):
        with vault.using(KEY), SessionLocal() as other:
            return make_due(other, at(2, 4))
    with ThreadPoolExecutor(max_workers=4) as pool:
        results = [note_id for made_ids in pool.map(check, range(4)) for note_id in made_ids]
    notes.extend(set(results))
    assert len(set(results)) == 1

    # A note made earlier by the person is kept, and does not come back after being deleted.
    own = note("2031-05-03 토", "내가 먼저", daily)
    assert run(at(3, 4)) == []
    db.delete(own)
    db.commit()
    assert run(at(3, 6)) == []

    # One line that loads a note works; its text is not run. Other code is left to the app.
    template_note.content = "{{date}} <% 1 %>"
    db.commit()
    use(content=f'<% tp.file.include("{root_name}/00 Daily/Templates") %>')
    [made] = run(at(4, 4))
    assert made.content == "{{date}} <% 1 %>"
    use(content_note_id=template_note.id)
    assert run(at(5, 4)) == []
    use(content="# <% tp.file.title %>")
    assert run(at(5, 4)) == []
    use(content=f'<% tp.file.include("{root_name}/없는 노트") %>')
    assert run(at(5, 4)) == []

    # Off, another time, a deleted folder.
    use(daily_auto=False)
    assert run(at(5, 23)) == []
    use(daily_time="21:30")
    assert run(at(5, 21)) == []
    assert len(run(at(5, 21, 30))) == 1
    use(target_folder_id=uuid.uuid4())
    assert run(at(6, 4)) == []
    # Dates and repeats. 2031-05-12 is a Monday. They come even with carrying turned off.
    def todos(row):
        return [line.removeprefix("- [ ] ") for line in row.content.split("\n") if line.startswith("- ")]

    def finish(row, *texts):
        for text in texts:
            assert f"- [ ] {text}" in row.content, (text, row.content)
            row.content = row.content.replace(f"- [ ] {text}", f"- [x] {text}")
        db.commit()

    def due(start, end, today):
        return [(r["date"].day, r["label"], r["checked"], r["upcoming"]) for r in due_items(db, user, date(2031, 5, start), date(2031, 5, end), date(2031, 5, today))]

    monday = "# 할 일\n" + "\n".join([
        "- [ ] 물 @매일", "- [x] 약 @매일", "- [ ] 보고서 @매주 수", "- [ ] 신청 @~5/20", "- [ ] 전화 @모레", "- [x] 월세 @매달 12일",
        "- [ ] 그냥", "- [ ] 금연 @5/14~", "- [ ] 전시 @5/13~5/15"])
    note("2031-05-12 월", monday, daily)
    use(content="# 할 일", daily_carry=False)
    [tue] = run(at(13, 4))
    assert todos(tue) == ["물 @매일", "약 @매일", "신청 @~5/20", "전시 @5/13~5/15"], tue.content
    assert [item for item in due(12, 31, 13) if item[1] != "전시"] == [
        (14, "금연", False, False), (14, "보고서", False, True), (14, "전화", False, False), (20, "신청", False, False),
        (21, "보고서", False, True), (28, "보고서", False, True)]
    assert [item[0] for item in due(12, 31, 13) if item[1] == "전시"] == [14, 15]

    use(content="# 할 일", daily_carry=True)
    db.delete(tue)
    db.commit()
    [tue] = run(at(13, 4))
    # The ones for Wednesday wait for it.
    assert todos(tue) == ["그냥", "물 @매일", "약 @매일", "신청 @~5/20", "전시 @5/13~5/15"], tue.content
    assert load_settings(db, user).daily_carried.texts == ["그냥", "신청 @~5/20", "전시 @5/13~5/15"]
    finish(tue, "그냥", "물 @매일")
    # Removing a repeat from the newest note ends it, though Monday's note still has it.
    tue.content = tue.content.replace("\n- [ ] 약 @매일", "")
    db.commit()
    [wed] = run(at(14, 4))
    assert todos(wed) == ["물 @매일", "보고서 @매주 수", "신청 @~5/20", "전화 @5/14", "금연 @5/14~", "전시 @5/13~5/15"], wed.content
    finish(wed, "전화 @5/14")
    assert due(12, 31, 14) == [(15, "전시", False, False), (20, "신청", False, False), (21, "보고서", False, True), (28, "보고서", False, True)]
    # A missed weekly one stays until it is done, and then waits for the next week.
    [thu] = run(at(15, 4))
    assert "보고서 @매주 수" in todos(thu) and "보고서 @매주 수" in load_settings(db, user).daily_carried.texts
    finish(thu, "보고서 @매주 수")
    # Taking the date off makes it an ordinary todo.
    thu.content = thu.content.replace("신청 @~5/20", "신청")
    db.commit()
    [fri] = run(at(16, 4))
    # The period of 전시 is over.
    assert todos(fri) == ["신청", "물 @매일", "금연 @5/14~"], fri.content
    assert due(16, 31, 16) == [(21, "보고서", False, True), (28, "보고서", False, True)]
    # Nobody opened the app for weeks: the monthly and weekly ones are still found.
    [later] = run(datetime(2031, 6, 13, 4, tzinfo=SEOUL))
    assert {"물 @매일", "보고서 @매주 수", "월세 @매달 12일", "금연 @5/14~"} <= set(todos(later)), later.content
    assert "약" not in later.content
    # A note made ahead gets only what starts that day.
    note("2031-06-14 토", "- [ ] 병원 @6/20\n- [ ] 서류 @~6/25", daily)
    content, _ = fill_todos(db, user, date(2031, 6, 20), "", carry=False, today=date(2031, 6, 14))
    assert content == "- [ ] 물 @매일\n- [ ] 병원 @6/20\n", content
    # Reminders: once on the day, on the last day, and on every matching day until done. 2031-06-16 is a Monday.
    note("2031-06-16 월", "\n".join([
        "- [ ] 병원 @6/17 9:00", "- [ ] 제출 @~6/18 18:00", "- [ ] 복용 @6/17~ 8:00", "- [x] 청소 @매일 21:00", "- [ ] 회의 @매주 월 10:00",
        "- [ ] [[a/b|편지]] @11:00", "- [x] 끝남 @6/17 9:30", "- [ ] 시각 없음 @6/17"]), daily)
    rings = reminders(db, user, datetime(2031, 6, 16, 10, tzinfo=SEOUL), datetime(2031, 6, 18, 20, tzinfo=SEOUL))
    assert [(datetime.fromtimestamp(r["at"] / 1000, SEOUL).strftime("%d %H:%M"), r["label"], r["can_check"]) for r in rings] == [
        ("16 10:00", "회의", True), ("16 11:00", "편지", True), ("17 08:00", "복용", True), ("17 09:00", "병원", True),
        ("17 21:00", "청소", False), ("18 08:00", "복용", True), ("18 18:00", "제출", True)], rings
    # A number of times: every day until it is filled, then again from the next Monday. 2031-07-07 is a Monday.
    use(content="# 할 일")
    note("2031-07-06 일", "- [x] 운동 @주2회 7:00\n- [x] 청소 @월2회", daily)
    left, contents = {}, {}
    for day, ticks in ((7, ["운동 @주2회 7:00"]), (8, []), (9, ["운동 @주2회 7:00", "청소 @월2회"]), (10, []), (14, [])):
        [made] = run(datetime(2031, 7, day, 4, tzinfo=SEOUL))
        left[day] = sorted(text for text in todos(made) if "2회" in text)
        finish(made, *ticks)
        contents[day] = made.content
    both = ["운동 @주2회 7:00", "청소 @월2회"]
    assert left == {7: both, 8: both, 9: both, 10: [], 14: both[:1]}, left
    def rings_from(day):
        return [datetime.fromtimestamp(r["at"] / 1000, SEOUL).day for r in reminders(
            db, user, datetime(2031, 7, day, 5, tzinfo=SEOUL), datetime(2031, 7, day + 2, 5, tzinfo=SEOUL)) if r["label"] == "운동"]
    assert rings_from(14) == [14, 15]
    counted = done_days(db, user, date(2031, 7, 1), date(2031, 7, 31))
    assert {key: sorted(day.day for day in days) for key, days in counted.items()} == {"운동": [6, 7, 9], "청소": [6, 9]}, counted
    wed = checklist(contents[9])
    shown = [describe(item, date(2031, 7, 9), date(2031, 7, 9), counted)["badge"]["text"] for item in wed if "2회" in item["text"]]
    assert sorted(shown) == ["월 2/2회", "주 2/2회 07:00"], shown
    print("PASS: server-made daily notes: time, body note, carried todos, one per day, code left to the app")
finally:
    db.rollback()
    db.refresh(user)
    user.meta = saved_meta
    for note_id in notes:
        db.execute(delete(Note).where(Note.id == note_id))
    for folder_id in reversed(folders):
        db.execute(delete(Folder).where(Folder.id == folder_id))
    db.commit()
    db.close()
