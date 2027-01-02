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

from fastapi import HTTPException  # noqa: E402
from sqlalchemy import delete, select  # noqa: E402

from app.database import SessionLocal  # noqa: E402
from app.models import Folder, Note, NoteVersion, User  # noqa: E402
from app.schemas import TemplateOut, TemplateSettings  # noqa: E402
from app.services import daily_auto, vault  # noqa: E402
from app.services.daily_auto import NeedsApp, create_due_notes, fill_todos, fill_variables  # noqa: E402
from app.services.daily_notes import add_carried, add_todo, checklist, daily_notes  # noqa: E402
from app.services import todo_plan  # noqa: E402
from app.services.todo_plan import move_once, needs_move  # noqa: E402
from app.services.todo_schedule import describe, due_items, plan_rows, planned_todos, reminders  # noqa: E402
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
    # Dates and repeats live in the settings, not in a note. 2031-05-12 is a Monday. They come even with carrying turned off.
    def todos(row):
        return [line.removeprefix("- [ ] ") for line in row.content.split("\n") if line.startswith("- ")]

    def finish(row, *texts):
        db.refresh(row)
        for text in texts:
            assert f"- [ ] {text}" in row.content, (text, row.content)
            row.content = row.content.replace(f"- [ ] {text}", f"- [x] {text}")
        db.commit()

    def drop(row, text):
        db.refresh(row)
        assert f"- [ ] {text}" in row.content, row.content
        row.content = "\n".join(line for line in row.content.split("\n") if line != f"- [ ] {text}")
        db.commit()

    def plans(today):
        planned = planned_todos(db, user, today)
        return {row["label"]: (row["next"].isoformat()[5:], row["badge"]["text"]) for row in plan_rows(planned, today)}

    def raw(label, today):
        return next(todo.item["text"] for todo in planned_todos(db, user, today).values() if todo.when.label == label)

    def due(start, end, today):
        start, end, today = (date(2031, 5, day) for day in (start, end, today))
        found = daily_notes(db, user, date(2030, 5, 1), end) or []
        rows = due_items(planned_todos(db, user, max(end, today), found), {day for day, _ in found}, start, end, today)
        return [(r["date"].day, r["label"], r["checked"], r["upcoming"]) for r in rows]

    def no_plans():
        save_settings(user, load_settings(db, user).model_copy(update={"plans": []}))
        db.commit()

    def written():
        """What is set, as text."""
        return [plan.text for plan in load_settings(db, user).plans]

    # Lines written into daily notes before are moved out of them once.
    use(content="# 할 일")
    earlier = note("2031-05-11 일", "- [ ] 물 @매일\n- [ ] 옛것 @매일\n- [ ] 지운 것 @매일", daily)
    monday = note("2031-05-12 월", "# 할 일\n" + "\n".join([
        "- [ ] 물 @매일", "- [x] 약 @매일", "- [ ] 보고서 @매주 수", "- [ ] 신청 @~5/20", "- [ ] 전화 @모레", "- [x] 월세 @매달 12일",
        "- [ ] 그냥", "- [ ] 금연 @5/14~", "- [ ] 전시 @5/13~5/15", "- [x] 끝난 것 @5/12", "- [ ] 회의 @14:00", "- [ ] 병원 @매년 5/20\n    - 딸린 글"]), daily)
    settings = load_settings(db, user)
    save_settings(user, settings.model_copy(update={"daily_dated": {"지운 것": date(2031, 5, 12), "물": date(2031, 5, 12)}, "planned_moved": False}))
    db.commit()
    before, kept = monday.content, earlier.content
    assert needs_move(user)
    move_once(db, user, date(2031, 5, 12))
    move_once(db, user, date(2031, 5, 12))
    assert not needs_move(user)
    db.refresh(monday)
    assert monday.content == "# 할 일\n- [ ] 물\n- [x] 약\n- [ ] 신청\n- [x] 월세\n- [ ] 그냥\n- [x] 끝난 것\n- [ ] 회의 @14:00\n- [ ] 병원\n    - 딸린 글", monday.content
    assert db.scalars(select(NoteVersion).where(NoteVersion.note_id == monday.id).order_by(NoteVersion.version_index)).first().content == before
    assert earlier.content == kept, "past notes stay as they were"
    first_plans = [
        "물 @매일", "옛것 @매일", "약 @매일", "보고서 @매주 수", "신청 @~2031-05-20", "전화 @2031-05-14", "월세 @매달 12일", "금연 @2031-05-14~",
        "전시 @2031-05-13~2031-05-15", "병원 @매년 5/20"]
    assert written() == first_plans, written()

    # For a short while they were in a note of their own. That note is emptied into the settings and goes to the trash.
    def in_note(extra=""):
        settings = load_settings(db, user)
        row = note("예정된 할 일", f"{todo_plan.OLD_INTRO}\n\n" + "\n".join(f"- [ ] {text}" for text in first_plans) + f"\n- [x] 끝남 @2031-05-12\n{extra}", daily)
        dates = {plan.text.split(" @")[0]: plan.added for plan in settings.plans}
        save_settings(user, settings.model_copy(update={"plans": [], "planned_note_id": row.id, "planned": dates}))
        db.commit()
        assert needs_move(user)
        return row, settings.plans

    for extra, trashed in (("", True), ("내가 적은 글\n", False)):
        store, plans_before = in_note(extra)
        move_once(db, user, date(2031, 5, 13))
        db.refresh(store)
        now_set = load_settings(db, user)
        assert now_set.plans == plans_before and now_set.planned_note_id is None and not now_set.planned and not needs_move(user)
        assert (store.deleted_at is not None) == trashed
    # A note the person had already put in the trash still counts.
    store, plans_before = in_note()
    store.deleted_at = datetime.now(SEOUL)
    db.commit()
    move_once(db, user, date(2031, 5, 13))
    assert load_settings(db, user).plans == plans_before
    todo_plan.remove(db, user, "옛것 @매일", date(2031, 5, 12))
    todo_plan.remove(db, user, "병원 @매년 5/20", date(2031, 5, 12))
    db.commit()
    assert "옛것 @매일" not in written()
    monday.content = monday.content.replace("- [ ] 회의 @14:00\n- [ ] 병원\n    - 딸린 글", "")
    db.commit()

    def start(**fields):
        """A fresh daily template that keeps the planned todos."""
        old = load_settings(db, user)
        use(**fields)
        save_settings(user, load_settings(db, user).model_copy(update={name: getattr(old, name) for name in ("plans", "planned_moved", "daily_dated")}))
        db.commit()

    start(content="# 할 일", daily_carry=False)
    [tue] = run(at(13, 4))
    assert todos(tue) == ["물", "약", "신청", "전시"], tue.content
    assert [item for item in due(12, 31, 13) if item[1] != "전시"] == [
        (14, "금연", False, True), (14, "보고서", False, True), (14, "전화", False, True), (20, "신청", False, False),
        (21, "보고서", False, True), (28, "보고서", False, True)], due(12, 31, 13)
    assert [item[0] for item in due(12, 31, 13) if item[1] == "전시"] == [14, 15]
    assert plans(date(2031, 5, 13)) == {
        "물": ("05-13", "매일"), "약": ("05-13", "매일"), "신청": ("05-20", "D-7"), "전시": ("05-13", "D-2"), "금연": ("05-14", "D-1"),
        "보고서": ("05-14", "매주 수"), "전화": ("05-14", "D-1"), "월세": ("06-12", "매달 12일")}, plans(date(2031, 5, 13))

    start(content="# 할 일", daily_carry=True)
    db.delete(tue)
    db.commit()
    [tue] = run(at(13, 4))
    assert todos(tue) == ["그냥", "물", "약", "신청", "전시"], tue.content
    assert load_settings(db, user).daily_carried.texts == ["그냥", "신청"]
    finish(tue, "그냥", "물")
    # Removing a repeat from a note skips it once. Removing it from the list ends it.
    drop(tue, "약")
    tue.content += "\n- [ ] 회의 @14:00\n- [ ] 월말 @매달 말일"
    db.commit()
    [wed] = run(at(14, 4))
    # A time belongs to its day, and a repeat typed into a daily note is only text.
    assert todos(wed) == ["회의", "월말 @매달 말일", "물", "약", "보고서", "신청", "전화", "금연", "전시"], wed.content
    todo_plan.remove(db, user, "약 @매일", date(2031, 5, 14))
    db.commit()
    db.refresh(wed)
    assert "약" not in todos(wed)
    for text in ("회의", "월말 @매달 말일"):
        drop(wed, text)
    finish(wed, "전화")
    assert due(12, 31, 14) == [(15, "전시", False, False), (20, "신청", False, False), (21, "보고서", False, True), (28, "보고서", False, True)], due(12, 31, 14)
    # A missed weekly one stays until it is done, and then waits for the next week.
    [thu] = run(at(15, 4))
    assert "보고서" in todos(thu) and "보고서" in load_settings(db, user).daily_carried.texts
    assert "전화 @2031-05-14" not in written(), "what is over leaves the list"
    finish(thu, "보고서")
    # Removing one with a date from a note ends it.
    drop(thu, "신청")
    [fri] = run(at(16, 4))
    # The period of 전시 is over, so it is not carried either.
    assert todos(fri) == ["물", "금연"], fri.content
    assert due(16, 31, 16) == [(21, "보고서", False, True), (28, "보고서", False, True)]
    assert not {"신청", "전시"} & {text.split(" @")[0] for text in written()}, written()

    # Changing the plan changes today's note and no earlier one.
    friday = date(2031, 5, 16)
    todo_plan.edit(db, user, "물 @매일", "물 마시기 @매일 9:00", friday)
    todo_plan.edit(db, user, raw("금연", friday), "금연 @5/20~", friday)
    todo_plan.add(db, user, "세차 @내일", friday)
    todo_plan.add(db, user, "빨래 @매주 금", friday)
    todo_plan.add(db, user, "빨래 @매주 금", friday)
    db.commit()
    db.refresh(fri)
    assert todos(fri) == ["물 마시기 @09:00", "빨래"], fri.content
    db.refresh(thu)
    assert "물" in todos(thu)
    for call in (lambda: todo_plan.add(db, user, "빨래 @매주 월", friday), lambda: todo_plan.edit(db, user, "세차 @2031-05-17", "빨래 @5/20", friday),
                 lambda: todo_plan.add(db, user, "그냥", friday), lambda: todo_plan.add(db, user, "@매일", friday),
                 lambda: todo_plan.edit(db, user, "없는 것 @매일", "a @매일", friday)):
        try:
            call()
        except HTTPException as error:
            assert error.status_code in (400, 409)
            continue
        raise AssertionError("accepted")
    # A done one moved to another weekday waits for that day; renaming it does not bring it back today.
    finish(fri, "빨래")
    todo_plan.edit(db, user, "빨래 @매주 금", "이불 빨래 @매주 금", friday)
    db.commit()
    db.refresh(fri)
    assert "- [x] 이불 빨래" in fri.content and plans(friday)["이불 빨래"][0] == "05-23", fri.content
    todo_plan.edit(db, user, "이불 빨래 @매주 금", "이불 빨래 @매주 수", friday)
    assert plans(friday)["이불 빨래"][0] == "05-21"
    # Postponing: a plain one gets a date, a dated one a later date.
    fri.content += "\n- [ ] 장보기 @15:00"
    db.commit()
    todo_plan.postpone(db, user, "장보기 @15:00", date(2031, 5, 18), friday)
    db.commit()
    db.refresh(fri)
    assert "장보기" not in fri.content and plans(friday)["장보기"] == ("05-18", "D-2 15:00")
    todo_plan.postpone(db, user, raw("장보기", friday), date(2031, 5, 19), friday)
    assert plans(friday)["장보기"][0] == "05-19"
    for label in ("장보기", "세차", "이불 빨래"):
        todo_plan.remove(db, user, raw(label, friday), friday)
    db.commit()

    # Nobody opened the app for weeks: the monthly and weekly ones are still found.
    [later] = run(datetime(2031, 6, 13, 4, tzinfo=SEOUL))
    assert {"물 마시기 @09:00", "보고서", "월세", "금연"} <= set(todos(later)), later.content
    # A note made ahead gets only what starts that day.
    june = date(2031, 6, 14)
    for text in ("병원 @6/20", "서류 @~6/25"):
        todo_plan.add(db, user, text, june)
    content, _ = fill_todos(db, user, date(2031, 6, 20), "", carry=False, today=june)
    assert content == "- [ ] 물 마시기 @09:00\n- [ ] 병원\n", content
    # Reminders: once on the day, on the last day, and on every matching day until done. 2031-06-16 is a Monday.
    no_plans()
    use(content="# 할 일")
    save_settings(user, load_settings(db, user).model_copy(update={"planned_moved": True}))
    sixteen = date(2031, 6, 16)
    made = note("2031-06-16 월", "- [ ] [[a/b|편지]] @11:00\n- [x] 청소\n- [ ] 회의 @10:30", daily)
    for text in ("병원 @6/17 9:00", "제출 @~6/18 18:00", "복용 @6/17~ 8:00", "청소 @매일 21:00", "회의 @매주 월 10:00", "시각 없음 @6/17"):
        todo_plan.add(db, user, text, sixteen)
    db.commit()
    db.refresh(made)
    made.content = made.content.replace("회의 @10:00", "회의 @10:30")  # the time was changed in the note of the day
    db.commit()
    rings = reminders(db, user, datetime(2031, 6, 16, 10, tzinfo=SEOUL), datetime(2031, 6, 18, 20, tzinfo=SEOUL))
    assert [(datetime.fromtimestamp(r["at"] / 1000, SEOUL).strftime("%d %H:%M"), r["label"], r["can_check"]) for r in rings] == [
        ("16 10:30", "회의", True), ("16 11:00", "편지", True), ("17 08:00", "복용", False), ("17 09:00", "병원", False),
        ("17 21:00", "청소", False), ("18 08:00", "복용", False), ("18 18:00", "제출", True)], rings
    # A number of times: every day until it is filled, then again from the next Monday. 2031-07-07 is a Monday.
    no_plans()
    use(content="# 할 일")
    save_settings(user, load_settings(db, user).model_copy(update={"planned_moved": True}))
    note("2031-07-06 일", "- [x] 운동\n- [x] 청소", daily)
    for text in ("운동 @주2회 7:00", "청소 @월2회"):
        todo_plan.add(db, user, text, date(2031, 7, 6))
    db.commit()
    left, contents = {}, {}
    for day, ticks in ((7, ["운동 @07:00"]), (8, []), (9, ["운동 @07:00", "청소"]), (10, []), (14, [])):
        [made] = run(datetime(2031, 7, day, 4, tzinfo=SEOUL))
        left[day] = sorted(todos(made))
        finish(made, *ticks)
        contents[day] = made.content
    both = ["운동 @07:00", "청소"]
    assert left == {7: both, 8: both, 9: both, 10: [], 14: both[:1]}, left
    def rings_from(day):
        return [datetime.fromtimestamp(r["at"] / 1000, SEOUL).day for r in reminders(
            db, user, datetime(2031, 7, day, 5, tzinfo=SEOUL), datetime(2031, 7, day + 2, 5, tzinfo=SEOUL)) if r["label"] == "운동"]
    assert rings_from(14) == [14, 15]
    wednesday = date(2031, 7, 9)
    planned = planned_todos(db, user, wednesday)
    shown = [describe(item, wednesday, wednesday, planned)["badge"]["text"] for item in checklist(contents[9])]
    assert sorted(shown) == ["월 2/2회", "주 2/2회 07:00"], shown
    assert plans(date(2031, 7, 10)) == {"운동": ("07-14", "주 2/2회 07:00"), "청소": ("08-01", "월 2/2회")}, plans(date(2031, 7, 10))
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
