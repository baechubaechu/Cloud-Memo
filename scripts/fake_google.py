"""구글 대신 쓰는 가짜 서버: 로그인, 토큰, 캘린더 API, iCal. 시험 전용 (GOOGLE_TEST_BASE 로 연결한다).

직접 띄워 화면을 볼 때: python scripts/fake_google.py  (127.0.0.1:8765, iCal 비밀값은 private-0123456789abcdef)
"""
import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, unquote, urlencode, urlparse

CLIENT_ID = "test-client.apps.googleusercontent.com"
CLIENT_SECRET = "test-client-secret"
SCOPES = "https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/calendar.calendarlist.readonly"
ICAL_SECRET = "private-0123456789abcdef"


class Google:
    def __init__(self) -> None:
        self.ical = b""
        self.ical_status = 200
        self.granted = SCOPES
        self.revoked = False
        self.api_status = 200
        self.seq = 0
        self.log: list[tuple] = []
        self.calendars = [
            {"id": "me@example.com", "summary": "me@example.com", "summaryOverride": "내 일정", "backgroundColor": "#0b8043", "selected": True, "primary": True, "accessRole": "owner"},
            {"id": "holiday#x@group.v.calendar.google.com", "summary": "대한민국의 휴일", "backgroundColor": "#d50000", "selected": True, "accessRole": "reader"},
            {"id": "off@example.com", "summary": "꺼 둔 캘린더", "selected": False, "accessRole": "owner"},
        ]
        self.events: dict[str, dict[str, dict]] = {c["id"]: {} for c in self.calendars}

    def put(self, calendar: str, event: dict) -> dict:
        self.seq += 1
        event = {"status": "confirmed", "organizer": {"email": calendar, "self": True}, "htmlLink": "https://calendar.google.com/event?eid=x", **event, "etag": f'"{self.seq}"'}
        self.events[calendar][event["id"]] = event
        return event


google = Google()


def _clean(event: dict) -> dict:
    """null 로 보낸 값은 지운다 (구글의 PATCH 와 같다)."""
    return {k: {a: b for a, b in v.items() if b is not None} if k in ("start", "end") else v for k, v in event.items()}


def _valid(event: dict) -> bool:
    return all(("date" in event[k]) != ("dateTime" in event[k]) for k in ("start", "end")) and ("date" in event["start"]) == ("date" in event["end"])


class Handler(BaseHTTPRequestHandler):
    def reply(self, status: int, body=None, headers=None):
        data = body if isinstance(body, bytes) else json.dumps(body).encode() if body is not None else b""
        self.send_response(status)
        for name, value in (headers or {}).items():
            self.send_header(name, value)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def log_message(self, *args):
        pass

    def handle_any(self):
        url = urlparse(self.path)
        query = {k: v[0] for k, v in parse_qs(url.query).items()}
        raw = self.rfile.read(int(self.headers.get("Content-Length") or 0))
        if url.path.startswith("/calendar/ical/"):
            ok = google.ical_status == 200 and ICAL_SECRET in url.path
            status = 200 if ok else (404 if google.ical_status == 200 else google.ical_status)
            return self.reply(status, google.ical if ok else b"", {"Location": "http://127.0.0.1:8000/api/health"})
        if url.path == "/o/oauth2/v2/auth":
            assert query["access_type"] == "offline" and query["client_id"] == CLIENT_ID
            return self.reply(302, headers={"Location": query["redirect_uri"] + "?" + urlencode({"code": "good-code", "state": query["state"]})})
        if url.path == "/token":
            form = {k: v[0] for k, v in parse_qs(raw.decode()).items()}
            google.log.append(("token", form["grant_type"]))
            if form["client_id"] != CLIENT_ID or form["client_secret"] != CLIENT_SECRET:
                return self.reply(401, {"error": "invalid_client"})
            if form["grant_type"] == "authorization_code" and form["code"] == "good-code":
                google.revoked = False
                return self.reply(200, {"access_token": "access", "refresh_token": "refresh-secret", "expires_in": 3599, "scope": google.granted})
            if form["grant_type"] == "refresh_token" and form["refresh_token"] == "refresh-secret" and not google.revoked:
                return self.reply(200, {"access_token": "access", "expires_in": 3599, "scope": google.granted})
            return self.reply(400, {"error": "invalid_grant"})
        if url.path == "/revoke":
            google.revoked = True
            return self.reply(200, {})
        if url.path.startswith("/calendar/v3/"):
            return self.api(url.path[len("/calendar/v3"):], query, json.loads(raw) if raw else None)
        return self.reply(404, {})

    def api(self, path, query, body):
        google.log.append((self.command, path))
        if google.revoked or self.headers["Authorization"] != "Bearer access":
            return self.reply(401, {"error": {"code": 401, "status": "UNAUTHENTICATED"}})
        if google.api_status != 200:
            return self.reply(google.api_status, {"error": {"code": google.api_status, "errors": [{"reason": "accessNotConfigured"}]}})
        if path == "/users/me/calendarList":
            return self.reply(200, {"items": google.calendars})
        parts = [unquote(p) for p in path.strip("/").split("/")]
        events = google.events[parts[1]]
        if len(parts) == 3 and self.command == "GET":
            return self.reply(200, {"items": list(events.values())})
        if len(parts) == 3:
            if body["id"] in events:
                return self.reply(409, {"error": {"code": 409, "errors": [{"reason": "duplicate"}]}})
            body = _clean(body)
            return self.reply(200, google.put(parts[1], body)) if _valid(body) else self.reply(400, {"error": {"code": 400}})
        event = events.get(parts[3])
        if event is None:
            return self.reply(404, {"error": {"code": 404, "errors": [{"reason": "notFound"}]}})
        if self.command == "GET":
            return self.reply(200, event)
        if self.headers.get("If-Match", event["etag"]) != event["etag"]:
            return self.reply(412, {"error": {"code": 412, "errors": [{"reason": "conditionNotMet"}]}})
        if self.command == "DELETE":
            del events[parts[3]]
            return self.reply(204)
        merged = _clean({**event, **{k: {**event[k], **v} if k in ("start", "end") else v for k, v in body.items()}})
        return self.reply(200, google.put(parts[1], merged)) if _valid(merged) else self.reply(400, {"error": {"code": 400}})

    do_GET = do_POST = do_PATCH = do_DELETE = handle_any


def serve(port: int = 8765) -> ThreadingHTTPServer:
    server = ThreadingHTTPServer(("127.0.0.1", port), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server


if __name__ == "__main__":
    serve()
    threading.Event().wait()
