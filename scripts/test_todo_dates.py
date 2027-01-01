"""Dates and repeats written in a todo line. No database. test_todo_when.cjs reads the same cases for the web side."""
import json
import sys
from datetime import date, timedelta
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "api"))

from app.services.todo_dates import badge, has_plan, read_plan, read_today, read_when, todo_key, write_when  # noqa: E402

for case in json.loads((Path(__file__).parent / "fixtures/todo_dates.json").read_text(encoding="utf-8")):
    day, text = date.fromisoformat(case["day"]), case["text"]
    when = read_when(text, day)
    got = {"label": when.label, "kind": when.kind, "start": when.start and when.start.isoformat(), "end": when.end and when.end.isoformat(),
           "time": when.time, "repeat": when.repeat and when.repeat.label, "due": when.repeat and when.repeat.next(day).isoformat()}
    assert got == {**{"kind": "", "start": None, "end": None, "time": None, "repeat": None, "due": None}, **{k: case[k] for k in got if k in case}}, (case, got)
    if "badge" in case:
        assert badge(when, day)["text"] == case["badge"], (case, badge(when, day))
    # Written into the planned note, it means the same days whenever it is read.
    assert has_plan(text) == case.get("plan", bool(when)), case
    if when:
        when = read_plan(text, day)
        for days in (0, 100, 400):
            moved = read_when(write_when(when), day + timedelta(days=days))
            assert (moved.label, moved.kind, moved.start, moved.end, moved.time) == (when.label, when.kind, when.start, when.end, when.time), (case, days, moved)
            assert (moved.repeat and moved.repeat.label) == (when.repeat and when.repeat.label), (case, moved)
        assert todo_key(write_when(when)) == todo_key(when.label), case
# A daily note only knows the time of the day.
assert read_today("전화 @2시 반 하기") == ("전화 하기", "14:30") and read_today("월세 @매달 1일 9:00") == ("월세 @매달 1일 9:00", None)
# 2027-01-01 is a Friday: the week starts on Monday, the month on the 1st.
week, month = (read_when(f"운동 {tag}", date(2027, 1, 1)).repeat for tag in ("@주3회", "@월2회"))
done = {date(2026, 12, 27), date(2026, 12, 28), date(2026, 12, 31), date(2027, 1, 1), date(2027, 1, 2)}
assert [week.done_by(done, date(*day)) for day in ((2026, 12, 27), (2027, 1, 1), (2027, 1, 3), (2027, 1, 4))] == [1, 3, 4, 0]
assert [month.done_by(done, date(*day)) for day in ((2026, 12, 31), (2027, 1, 1), (2027, 1, 31), (2027, 2, 1))] == [3, 1, 2, 0]
print("PASS: dates and repeats in todo lines")
