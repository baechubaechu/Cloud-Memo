"""The server makes the daily note by itself. Uses the API's database directly, with a made-up clock."""
import json
import os
import sys
import uuid
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

os.environ.setdefault("DAILY_CHECK_SECONDS", "0")
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "api"))

from sqlalchemy import delete, select  # noqa: E402

from app.database import SessionLocal  # noqa: E402
from app.models import Folder, Note, User  # noqa: E402
from app.schemas import TemplateOut, TemplateSettings  # noqa: E402
from app.services.daily_auto import NeedsApp, create_due_notes, fill_variables  # noqa: E402
from app.services.daily_notes import add_carried, add_todo  # noqa: E402
from app.services.templates import load_settings, save_settings  # noqa: E402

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

db = SessionLocal()
user = db.scalars(select(User)).first()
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
    made = [db.get(Note, note_id) for note_id in create_due_notes(db, when)]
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
        with SessionLocal() as other:
            return create_due_notes(other, at(2, 4))
    with ThreadPoolExecutor(max_workers=4) as pool:
        results = [note_id for made_ids in pool.map(check, range(4)) for note_id in made_ids]
    notes.extend(results)
    assert len(results) == 1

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
