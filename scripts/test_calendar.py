"""Live test for /api/calendar: daily notes by date, and Google events through a fake iCal server.

Needs the API started with GOOGLE_TEST_BASE=http://127.0.0.1:8765 (scripts/test-live.sh does this).
"""
import time
import uuid

import httpx

from fake_google import ICAL_SECRET as SECRET
from fake_google import google, serve

ADDRESS = f"https://calendar.google.com/calendar/ical/me%40example.com/{SECRET}/basic.ics"

ICS = """BEGIN:VCALENDAR
PRODID:-//Google Inc//Google Calendar 70.9054//EN
VERSION:2.0
CALSCALE:GREGORIAN
X-WR-CALNAME:내 일정\\, 집
X-WR-TIMEZONE:Asia/Seoul
BEGIN:VTIMEZONE
TZID:Asia/Seoul
BEGIN:STANDARD
TZOFFSETFROM:+0900
TZOFFSETTO:+0900
TZNAME:KST
DTSTART:19700101T000000
END:STANDARD
END:VTIMEZONE
BEGIN:VEVENT
DTSTART:20310304T150000Z
DTEND:20310304T160000Z
UID:utc@google.com
STATUS:CONFIRMED
SUMMARY:자정에 시작
LOCATION:서울
END:VEVENT
BEGIN:VEVENT
DTSTART;VALUE=DATE:20310310
DTEND;VALUE=DATE:20310313
UID:allday@google.com
SUMMARY:여행
END:VEVENT
BEGIN:VEVENT
DTSTART;TZID=Asia/Seoul:20310303T100000
DTEND;TZID=Asia/Seoul:20310303T110000
RRULE:FREQ=WEEKLY;BYDAY=MO
EXDATE;TZID=Asia/Seoul:20310317T100000
UID:weekly@google.com
SUMMARY:주간 회의
END:VEVENT
BEGIN:VEVENT
DTSTART;TZID=Asia/Seoul:20310325T140000
DTEND;TZID=Asia/Seoul:20310325T150000
RECURRENCE-ID;TZID=Asia/Seoul:20310324T100000
UID:weekly@google.com
SUMMARY:주간 회의 (옮김)
END:VEVENT
BEGIN:VEVENT
DTSTART:20310320T010000Z
DTEND:20310320T020000Z
UID:gone@google.com
STATUS:CANCELLED
SUMMARY:취소된 일정
END:VEVENT
BEGIN:VEVENT
DTSTART;TZID=Asia/Seoul:20310328T220000
DTEND;TZID=Asia/Seoul:20310329T000000
UID:midnight@google.com
SUMMARY:자정에 끝남
END:VEVENT
END:VCALENDAR
""".replace("\n", "\r\n")


def main() -> None:
    server = serve()
    google.ical = ICS.encode()
    prefix = "calendar-test-" + uuid.uuid4().hex[:8]
    notes, folders, templates, sources = [], [], [], []
    with httpx.Client(base_url="http://localhost:8000", timeout=30) as client:
        login = client.post("/api/auth/login", data={"username": "local", "password": "1234"})
        client.headers["Authorization"] = "Bearer " + login.json()["access_token"]

        def post(path, data):
            result = client.post(path, json=data)
            result.raise_for_status()
            return result.json()

        def note(title, folder, content=""):
            notes.append(post("/api/notes", {"title": title, "content": content, "folder_id": folder})["id"])
            return notes[-1]

        def folder(name, parent=None):
            folders.append(post("/api/folders", {"name": name, "parent_id": parent})["id"])
            return folders[-1]

        try:
            daily, other = folder(prefix + " daily"), folder(prefix + " 헤르메스")
            old = folder("2031", daily)
            before = {t["id"] for t in client.get("/api/templates").json()["templates"]}
            everyday = [t for t in client.get("/api/templates").json()["templates"] if t["daily"]]
            assert everyday or client.get(
                "/api/calendar/days", params={"start": "2031-03-01", "end": "2031-03-31"}
            ).json() == {"configured": False, "days": [], "due": []}
            body = {"name": prefix, "title": "", "content": "", "daily": True, "target_folder_id": daily}
            templates += [t["id"] for t in post("/api/templates", body)["templates"] if t["id"] not in before]

            note("2031-03-05 수", other, "- [ ] 다른 폴더")
            wanted = note("2031-03-05 수", daily, "# 오늘\n- [ ] 장보기\n- [x] 운동 \n본문\n  * [ ] 들여 쓴 것\n- 그냥 목록\n## ✅ Todos:\n- 전화하기\n  - 설명\n- \n- [ ] \n### 집\n* 청소\n## 메모\n- 할 일 아님")
            note("2031-03-05 회의록", daily)
            nested = note("2031-03-07", old)
            note("2031-13-40", daily)
            note("2031-04-01", daily)

            def days(start, end):
                result = client.get("/api/calendar/days", params={"start": start, "end": end})
                result.raise_for_status()
                return result.json()["days"]

            rows = days("2031-03-01", "2031-03-31")
            assert [(d["date"], d["note"]["id"]) for d in rows] == [("2031-03-05", wanted), ("2031-03-07", nested)], rows
            assert rows[0]["todos"] == [
                {"line_index": 1, "text": "장보기", "checked": False, "checkbox": True, "label": "장보기", "plain": "장보기", "when": None, "time": None, "repeat": None, "badge": None},
                {"line_index": 2, "text": "운동", "checked": True, "checkbox": True, "label": "운동", "plain": "운동", "when": None, "time": None, "repeat": None, "badge": None},
                {"line_index": 4, "text": "들여 쓴 것", "checked": False, "checkbox": True, "label": "들여 쓴 것", "plain": "들여 쓴 것", "when": None, "time": None, "repeat": None, "badge": None},
                {"line_index": 7, "text": "전화하기", "checked": False, "checkbox": False, "label": "전화하기", "plain": "전화하기", "when": None, "time": None, "repeat": None, "badge": None},
                {"line_index": 12, "text": "청소", "checked": False, "checkbox": False, "label": "청소", "plain": "청소", "when": None, "time": None, "repeat": None, "badge": None},
            ], rows[0]

            # A planned todo is listed under its day, pointing at the line that holds it. In a daily note a date is only text.
            note("2031-02-20", daily, "- [ ] 글일 뿐 @~3/10 14:00")
            plans = post("/api/calendar/todos", {"text": "신청 @~2031-03-10 14:00"})
            notes.append(plans["note_id"])
            line = client.get(f"/api/notes/{plans['note_id']}").json()["content"].split("\n").index("- [ ] 신청 @~2031-03-10 14:00")
            assert plans["configured"] and [(t["text"], t["next"]) for t in plans["todos"]] == [("신청 @~2031-03-10 14:00", "2031-03-10")], plans
            data = client.get("/api/calendar/days", params={"start": "2031-03-01", "end": "2031-03-31"}).json()
            assert data["due"] == [{
                "line_index": line, "text": "신청 @~2031-03-10 14:00", "checked": False, "checkbox": True, "label": "신청", "plain": "신청",
                "when": {"kind": "until", "start": None, "end": "2031-03-10"}, "time": "14:00", "repeat": None, "badge": data["due"][0]["badge"], "date": "2031-03-10", "note_id": plans["note_id"], "upcoming": False,
            }], data["due"]
            assert data["due"][0]["badge"]["text"].startswith("D-")

            # Changing and removing it. The list answers with what is left.
            def plan(method, path="", **data):
                return client.request(method, f"/api/calendar/todos{path}", json=data)

            texts = lambda result: [t["text"] for t in result.raise_for_status().json()["todos"]]
            assert plan("POST", text="날짜 없음").status_code == plan("POST", text="@3/10").status_code == 400
            assert plan("POST", text="신청 @매달 1일").status_code == 409
            assert texts(plan("PATCH", text="신청 @~2031-03-10 14:00", new_text="신청서 @매년 3/24")) == ["신청서 @매년 3/24"]
            assert plan("PATCH", text="신청 @~2031-03-10 14:00", new_text="x @매일").status_code == 409
            assert client.get("/api/calendar/counts", params={"note_id": plans["note_id"]}).json() == {"kind": "planned", "counts": []}
            assert client.get("/api/calendar/counts", params={"note_id": wanted}).json()["kind"] == "daily"
            assert texts(plan("POST", "/remove", text="신청서 @매년 3/24")) == texts(client.get("/api/calendar/todos")) == []

            # One line for today: the note is made when there is none, and sending it twice adds it once.
            def today(text, **extra):
                result = client.post("/api/calendar/today", json={"text": text, **extra})
                result.raise_for_status()
                return result.json()["note_id"]

            first = today(" [[a/치과|병원]]  예약 ")
            notes.append(first)
            assert today("[[a/치과|병원]] 예약") == today("그냥 한 줄", kind="line") == today("그냥 한 줄", kind="line") == first
            assert client.get(f"/api/notes/{first}").json()["content"] == "- [ ] [[a/치과|병원]] 예약\n그냥 한 줄\n"
            # With a date it is planned instead, and today's note stays as it is.
            today("[[a/치과|병원]] 전화 @내일 14:00")
            [planned] = client.get("/api/calendar/todos").json()["todos"]
            assert (planned["plain"], planned["time"]) == ("병원 전화", "14:00"), planned
            assert client.get(f"/api/notes/{first}").json()["content"] == "- [ ] [[a/치과|병원]] 예약\n그냥 한 줄\n"
            # Putting it off moves the same line.
            [moved] = post("/api/calendar/todos/postpone", {"text": planned["text"], "to": "2031-05-01"})["todos"]
            assert (moved["plain"], moved["next"], moved["time"]) == ("병원 전화", "2031-05-01", "14:00"), moved
            post("/api/calendar/todos/remove", {"text": moved["text"]})
            today("[[a/치과|병원]] 전화 @내일 14:00")
            assert client.post("/api/calendar/today", json={"text": "  "}).status_code == 400
            [ring] = client.get("/api/calendar/reminders").json()["reminders"]
            assert (ring["label"], ring["time"], ring["note_id"], ring["can_check"]) == ("병원 전화", "14:00", plans["note_id"], True), ring
            assert 0 < ring["at"] / 1000 - time.time() < 48 * 3600

            # A daily template without a folder keeps its notes at the root, not in other folders.
            client.put(f"/api/templates/{templates[-1]}", json={**body, "target_folder_id": None}).raise_for_status()
            top = note("2031-03-05 수", None)
            assert [d["note"]["id"] for d in days("2031-03-01", "2031-03-31")] == [top]
            assert client.get("/api/calendar/days", params={"start": "2031-03-02", "end": "2031-03-01"}).status_code == 400

            # Only Google's own iCal addresses are fetched.
            for bad in ("http://127.0.0.1:8000/api/health", "https://calendar.google.com.evil.test/calendar/ical/a/b/basic.ics",
                        "https://calendar.google.com/calendar/ical/../../x/basic.ics?u=1", ADDRESS.replace("https", "http")):
                assert client.post("/api/calendar/sources", json={"url": bad}).status_code == 400, bad
            wrong = client.post("/api/calendar/sources", json={"url": ADDRESS.replace(SECRET, "private-ffff")})
            assert wrong.status_code == 400 and "private-ffff" not in wrong.text, wrong.text

            added = client.post("/api/calendar/sources", json={"url": f" {ADDRESS}\n"})
            assert added.status_code == 200 and SECRET not in added.text, added.text
            source = next(s for s in added.json() if s["name"] == "내 일정, 집")
            sources.append(source["id"])
            assert client.post("/api/calendar/sources", json={"url": ADDRESS}).status_code == 409
            assert SECRET not in client.get("/api/calendar/sources").text

            def events(**extra):
                params = {"start": "2031-03-01", "end": "2031-03-31", **extra}
                result = client.get("/api/calendar/events", params=params)
                result.raise_for_status()
                assert SECRET not in result.text
                return result.json()

            seen = [(e["first_day"][5:], e["last_day"][5:], e["title"]) for e in events()["events"]]
            assert seen == [
                ("03-03", "03-03", "주간 회의"),
                ("03-05", "03-05", "자정에 시작"),
                ("03-10", "03-12", "여행"),
                ("03-10", "03-10", "주간 회의"),
                ("03-25", "03-25", "주간 회의 (옮김)"),
                ("03-28", "03-28", "자정에 끝남"),
                ("03-31", "03-31", "주간 회의"),
            ], seen
            utc = next(e for e in events(tz="UTC")["events"] if e["title"] == "자정에 시작")
            assert utc["first_day"] == "2031-03-04" and utc["location"] == "서울", utc
            assert client.get("/api/calendar/events", params={"start": "2031-03-01", "end": "2031-03-02", "tz": "../x"}).status_code == 400

            # When Google stops answering, the last known events stay on screen with a warning.
            for status in (500, 302):
                google.ical_status = status
                broken = events(refresh="true")
                assert len(broken["events"]) == 7 and broken["errors"][0]["name"] == "내 일정, 집", broken
            google.ical_status = 200
            assert events(refresh="true")["errors"] == []

            renamed = client.patch(f"/api/calendar/sources/{source['id']}", json={"name": "집", "color": "#123456"}).json()
            assert any(s["name"] == "집" and s["color"] == "#123456" for s in renamed), renamed
            assert client.delete(f"/api/calendar/sources/{sources.pop()}").status_code == 200
            assert events()["events"] == []
            assert httpx.get("http://localhost:8000/api/calendar/sources").status_code == 401
        finally:
            for kind, ids in (("calendar/sources", sources), ("notes", notes), ("templates", templates), ("folders", folders[::-1])):
                for value in ids:
                    client.delete(f"/api/{kind}/{value}")
            server.shutdown()
    print("Calendar API: OK")


if __name__ == "__main__":
    main()
