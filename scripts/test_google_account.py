"""Live test for the Google account link: login round trip, reading, writing, refusals, disconnect.

Needs the API started with GOOGLE_TEST_BASE=http://127.0.0.1:8765 (scripts/test-live.sh does this).
"""
import uuid
from urllib.parse import parse_qs, urlparse

import httpx

from fake_google import CLIENT_ID, CLIENT_SECRET, ICAL_SECRET, SCOPES, google, serve

BASE = "http://localhost:8000"
ME = "me@example.com"
SPAN = {"start": "2031-05-01", "end": "2031-05-31"}


def main() -> None:
    server = serve()
    google.ical = b"BEGIN:VCALENDAR\r\nX-WR-CALNAME:ical\r\nBEGIN:VEVENT\r\nUID:i\r\nSUMMARY:ical copy\r\nDTSTART:20310502T010000Z\r\nDTEND:20310502T020000Z\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n"
    google.put(ME, {"id": "party", "summary": "초대받은 일정", "start": {"dateTime": "2031-05-03T10:00:00+09:00"}, "end": {"dateTime": "2031-05-03T11:00:00+09:00"}, "attendees": [{"email": "a@example.com"}]})
    google.put("holiday#x@group.v.calendar.google.com", {"id": "holiday", "summary": "어린이날", "start": {"date": "2031-05-05"}, "end": {"date": "2031-05-06"}})
    google.put("off@example.com", {"id": "off", "summary": "꺼 둔 일정", "start": {"date": "2031-05-05"}, "end": {"date": "2031-05-06"}})
    sources = []
    with httpx.Client(base_url=BASE, timeout=30) as client:
        login = client.post("/api/auth/login", data={"username": "local", "password": "1234"})
        client.headers["Authorization"] = "Bearer " + login.json()["access_token"]

        def connect(**extra) -> httpx.Response:
            return client.post("/api/calendar/google/connect", json={"client_id": CLIENT_ID, "return_to": "https://evil.example", **extra})

        def go(url: str) -> str:
            """Follow Google's login back to the app; return the ?calendar= result."""
            callback = httpx.get(url).headers["location"]
            home = httpx.get(callback).headers["location"]
            assert home.startswith(BASE + "/memo?"), home
            return parse_qs(urlparse(home).query)["calendar"][0]

        def rows(**extra) -> list[dict]:
            reply = client.get("/api/calendar/events", params={**SPAN, **extra})
            assert reply.status_code == 200 and "secret" not in reply.text, reply.text
            assert reply.json()["errors"] == [], reply.text
            return reply.json()["events"]

        try:
            assert client.post("/api/calendar/google/events", json={
                "calendar_id": ME, "event_id": uuid.uuid4().hex, "title": "x", "when": {"all_day": True, "start": "2031-05-01", "end": "2031-05-01"},
            }).status_code == 409
            assert connect(client_id="nope", client_secret="x").status_code == 400
            assert connect().status_code == 400  # no secret saved yet

            # A wrong secret, a partial consent, and a refusal each come back with their own reason.
            assert go(connect(client_secret="wrong").json()["url"]) == "client"
            url = connect(client_secret=CLIENT_SECRET).json()["url"]
            assert CLIENT_SECRET not in url and url.count("calendar.events") == 1
            google.granted = SCOPES.split()[1]
            assert go(url) == "scope"
            google.granted = SCOPES
            state = parse_qs(urlparse(connect().json()["url"]).query)["state"][0]
            callback = BASE + "/api/calendar/google/callback"
            refused = httpx.get(callback, params={"error": "access_denied", "state": state})
            assert refused.headers["location"].endswith("calendar=denied")
            # The state works once, and a made-up one never does.
            for bad in (state, state[:-3] + "xyz", "nonsense", ""):
                assert httpx.get(callback, params={"code": "good-code", "state": bad}).headers["location"].endswith("calendar=expired")
            assert client.get("/api/calendar/google").json()["connected"] is False

            assert go(connect().json()["url"]) == "connected"
            status = client.get("/api/calendar/google")
            assert "secret" not in status.text.replace("has_secret", ""), status.text
            status = status.json()
            assert status["connected"] and status["redirect_uri"] == callback, status
            assert [(c["name"], c["writable"]) for c in status["calendars"]] == [("내 일정", True), ("대한민국의 휴일", False)], status

            # The same calendar linked by its iCal address is not shown twice.
            address = f"https://calendar.google.com/calendar/ical/me%40example.com/{ICAL_SECRET}/basic.ics"
            sources = [s["id"] for s in client.post("/api/calendar/sources", json={"url": address}).json()]
            seen = {e["title"]: e for e in rows()}
            assert set(seen) == {"초대받은 일정", "어린이날"}, seen
            assert not seen["초대받은 일정"]["editable"] and not seen["어린이날"]["editable"]
            assert seen["어린이날"]["last_day"] == "2031-05-05" and seen["어린이날"]["color"] == "#d50000"

            # Create, and send the same request again as after a lost reply.
            body = {"calendar_id": ME, "event_id": uuid.uuid4().hex, "title": "치과", "location": "강남",
                    "when": {"all_day": False, "start": "2031-05-10T15:30", "end": "2031-05-10T16:00", "tz": "Asia/Seoul"}}
            for title in ("칫과", "치과"):
                reply = client.post("/api/calendar/google/events", json={**body, "title": title})
                assert reply.status_code == 200, reply.text
            [event] = [e for e in rows() if e["location"] == "강남"]
            assert event["title"] == "치과" and event["start"] == "2031-05-10T15:30:00+09:00" and event["editable"] and event["location"] == "강남", event

            def patch(**changes) -> httpx.Response:
                return client.patch("/api/calendar/google/events", json={"calendar_id": ME, "event_id": body["event_id"], "etag": event["etag"], **changes})

            # Timed to all-day (end date included), leaving the other fields alone.
            assert patch(when={"all_day": True, "start": "2031-05-10", "end": "2031-05-12"}).status_code == 200
            stale = patch(title="낡은 화면")
            assert stale.status_code == 412, stale.text
            [event] = [e for e in rows() if e["title"] == "치과"]
            assert (event["first_day"], event["last_day"], event["all_day"], event["location"]) == ("2031-05-10", "2031-05-12", True, "강남"), event
            assert patch(when={"all_day": False, "start": "2031-05-11T09:00", "end": "2031-05-11T08:00"}).status_code == 422
            assert patch(when={"all_day": False, "start": "2031-05-11T09:00", "end": "2031-05-11T10:00"}, title="치과 다시").status_code == 200
            [event] = [e for e in rows() if e["title"] == "치과 다시"]

            # Events with guests, and calendars that are read-only, are left to Google.
            party = seen["초대받은 일정"]
            keys = {"calendar_id": ME, "event_id": "party", "etag": party["etag"]}
            assert client.patch("/api/calendar/google/events", json={**keys, "title": "x"}).status_code == 400
            assert client.delete("/api/calendar/google/events", params=keys).status_code == 400
            assert client.post("/api/calendar/google/events", json={**body, "calendar_id": seen["어린이날"]["calendar_id"]}).status_code == 400

            keys = {"calendar_id": ME, "event_id": body["event_id"], "etag": event["etag"]}
            assert client.delete("/api/calendar/google/events", params=keys).status_code == 200
            assert "치과 다시" not in {e["title"] for e in rows()}
            assert client.delete("/api/calendar/google/events", params=keys).status_code == 404

            # Google's failures are explained, and a withdrawn permission asks to reconnect.
            google.api_status = 403
            broken = client.get("/api/calendar/events", params={**SPAN, "refresh": "true"}).json()
            assert "Google Calendar API" in broken["errors"][0]["message"], broken
            google.api_status = 200
            google.revoked = True
            gone = client.get("/api/calendar/events", params={**SPAN, "refresh": "true"}).json()
            assert "다시 연결" in gone["errors"][0]["message"], gone
            assert [e["title"] for e in gone["events"]] == ["ical copy"], gone
            google.revoked = False

            assert client.delete("/api/calendar/google").status_code == 204
            assert google.revoked
            status = client.get("/api/calendar/google").json()
            assert not status["connected"] and not status["has_secret"] and status["client_id"] == "", status
            assert httpx.get(BASE + "/api/calendar/google").status_code == 401
        finally:
            client.delete("/api/calendar/google")
            for source in sources:
                client.delete(f"/api/calendar/sources/{source}")
            server.shutdown()
    print("Google account: OK")


if __name__ == "__main__":
    main()
