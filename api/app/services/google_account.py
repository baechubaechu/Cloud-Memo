"""구글 계정 연결 (OAuth) — 구글 캘린더 일정을 읽고, 만들고, 고치고, 지운다.

사용자가 구글에 등록한 자기 앱(개인용)의 클라이언트 ID·비밀번호를 쓴다. 비밀번호와 갱신 토큰은
JWT_SECRET 으로 만든 키로 암호화해 users.metadata_json 에 둔다 — DB 백업만으로는 쓸 수 없다.
JWT_SECRET 을 바꾸면 다시 연결해야 한다. 비밀값은 응답·오류 문구·로그에 넣지 않는다.

참석자가 있거나 다른 사람이 만든 일정은 고치지 않는다. 고치면 다른 사람에게 알림이 갈 수 있다.
"""
from __future__ import annotations

import base64
import hashlib
import json
import secrets
import threading
import time
import urllib.error
import urllib.request
import uuid
from datetime import date, datetime, timedelta
from urllib.parse import quote, urlencode
from zoneinfo import ZoneInfo

from cryptography.fernet import Fernet, InvalidToken
from sqlalchemy.orm import Session

from app.config import settings
from app.models import User
from app.services.google_calendar import CalendarError, _moment, _NoRedirect

KEY = "google_account"
SCOPES = [
    "https://www.googleapis.com/auth/calendar.calendarlist.readonly",
    "https://www.googleapis.com/auth/calendar.events",
]
STATE_SECONDS = 15 * 60
CALENDARS_TTL = 5 * 60
EVENTS_TTL = 60
MAX_PAGES = 10
RECONNECT = "구글 연결이 풀렸습니다. 구글 캘린더 연결 창에서 다시 연결해 주세요."

_opener = urllib.request.build_opener(_NoRedirect)


class NeedsReconnect(CalendarError):
    def __init__(self) -> None:
        super().__init__(RECONNECT)


class GoogleRefused(CalendarError):
    def __init__(self, status: int, message: str) -> None:
        super().__init__(message)
        self.status = status


# ---------- 저장 ----------


def _fernet() -> Fernet:
    digest = hashlib.sha256(b"cloud-memo google account\0" + settings.jwt_secret.encode()).digest()
    return Fernet(base64.urlsafe_b64encode(digest))


def _seal(value: str) -> str:
    return _fernet().encrypt(value.encode()).decode()


def _unseal(value: str | None) -> str | None:
    try:
        return _fernet().decrypt(value.encode()).decode() if value else None
    except InvalidToken:
        return None


def load(db: Session, user: User) -> dict:
    db.refresh(user, attribute_names=["meta"])
    return dict((user.meta or {}).get(KEY, {}))


def save(user: User, account: dict) -> None:
    user.meta = {**(user.meta or {}), KEY: account}


def set_client(client_id: str, client_secret: str) -> dict:
    return {"client_id": client_id, "client_secret": _seal(client_secret)}


def has_client(account: dict) -> bool:
    return bool(account.get("client_id") and _unseal(account.get("client_secret")))


def is_connected(account: dict) -> bool:
    return bool(has_client(account) and _unseal(account.get("refresh_token")))


# ---------- 구글에 요청 ----------


def _url(host: str, path: str) -> str:
    return (settings.google_test_base or f"https://{host}") + path


def _send(request: urllib.request.Request) -> dict:
    try:
        with _opener.open(request, timeout=15) as response:
            raw = response.read()
    except urllib.error.HTTPError as exc:
        try:
            body = json.loads(exc.read(65536))
        except ValueError:
            body = {}
        error = body.get("error") if isinstance(body, dict) else None
        reason = error if isinstance(error, str) else ""
        if isinstance(error, dict):
            reason = next((str(e.get("reason", "")) for e in error.get("errors") or []), "") or str(error.get("status", ""))
        raise GoogleRefused(exc.code, reason) from None
    except (OSError, ValueError):
        raise CalendarError("구글에 연결하지 못했습니다. 잠시 뒤 다시 시도해 주세요.") from None
    return json.loads(raw) if raw else {}


def _token_request(fields: dict) -> dict:
    return _send(
        urllib.request.Request(
            _url("oauth2.googleapis.com", "/token"),
            data=urlencode(fields).encode(),
            headers={"Content-Type": "application/x-www-form-urlencoded"},
        )
    )


# ---------- 연결 ----------


def start(account: dict, redirect_uri: str, return_to: str) -> tuple[dict, str, str]:
    """(저장할 계정, state 값, 사용자를 보낼 구글 주소)."""
    nonce = secrets.token_urlsafe(32)
    pending = {
        "hash": hashlib.sha256(nonce.encode()).hexdigest(),
        "expires": time.time() + STATE_SECONDS,
        "redirect_uri": redirect_uri,
        "return_to": return_to,
    }
    return {**account, "pending": pending}, nonce, _url("accounts.google.com", "/o/oauth2/v2/auth")


def authorize_url(base: str, account: dict, state: str) -> str:
    return base + "?" + urlencode(
        {
            "client_id": account["client_id"],
            "redirect_uri": account["pending"]["redirect_uri"],
            "response_type": "code",
            "scope": " ".join(SCOPES),
            "access_type": "offline",
            # 다시 연결할 때도 갱신 토큰을 받으려면 동의 화면을 한 번 더 거쳐야 한다.
            "prompt": "consent",
            "state": state,
        }
    )


def pending_matches(account: dict, nonce: str) -> bool:
    pending = account.get("pending") or {}
    given = hashlib.sha256(nonce.encode()).hexdigest()
    return secrets.compare_digest(pending.get("hash", ""), given) and pending.get("expires", 0) > time.time()


def finish(account: dict, code: str) -> dict:
    """구글이 준 코드를 토큰으로 바꾼다. 돌려주는 것은 저장할 계정."""
    try:
        reply = _token_request(
            {
                "grant_type": "authorization_code",
                "code": code,
                "client_id": account["client_id"],
                "client_secret": _unseal(account.get("client_secret")) or "",
                "redirect_uri": account["pending"]["redirect_uri"],
            }
        )
    except GoogleRefused as exc:
        if str(exc) == "invalid_client":
            raise CalendarError("client") from None
        raise CalendarError("failed") from None
    except CalendarError:
        raise CalendarError("failed") from None
    if not set(SCOPES) <= set(str(reply.get("scope", "")).split()):
        raise CalendarError("scope")
    if not reply.get("refresh_token"):
        raise CalendarError("failed")
    return {
        "client_id": account["client_id"],
        "client_secret": account["client_secret"],
        "refresh_token": _seal(reply["refresh_token"]),
    }


def revoke(account: dict) -> None:
    token = _unseal(account.get("refresh_token"))
    if not token:
        return
    try:
        _send(urllib.request.Request(_url("oauth2.googleapis.com", "/revoke"), data=urlencode({"token": token}).encode()))
    except CalendarError:
        pass  # 이미 풀렸거나 구글에 닿지 않아도 여기서는 지운다


# ---------- 캘린더와 일정 ----------


def _refused_text(exc: GoogleRefused) -> str:
    reason = str(exc)
    if reason == "accessNotConfigured":
        return "구글 프로젝트에서 Google Calendar API 가 꺼져 있습니다. 켠 뒤 몇 분 있다가 다시 시도해 주세요."
    if reason in ("rateLimitExceeded", "userRateLimitExceeded", "quotaExceeded") or exc.status == 429:
        return "구글에 요청이 너무 많았습니다. 잠시 뒤 다시 시도해 주세요."
    if exc.status == 412:
        return "그 사이 구글에서 일정이 바뀌었습니다. 새로 고친 뒤 다시 고쳐 주세요."
    if exc.status in (404, 410):
        return "구글에서 이미 지워진 일정입니다."
    if exc.status == 403:
        return "구글이 이 일정을 고치지 못하게 했습니다."
    return f"구글이 요청을 받아 주지 않았습니다 ({exc.status}). 잠시 뒤 다시 시도해 주세요."


class Google:
    """연결된 계정 하나. 접근 토큰과 읽은 결과를 메모리에만 잠깐 둔다."""

    def __init__(self, account: dict) -> None:
        self.client_id = account["client_id"]
        self.client_secret = _unseal(account["client_secret"]) or ""
        self.refresh_token = _unseal(account["refresh_token"]) or ""
        self.lock = threading.Lock()
        self.access: tuple[str, float] | None = None
        self.calendar_cache: tuple[float, list[dict]] | None = None
        self.event_cache: dict[tuple, tuple[float, list[dict]]] = {}

    def _access_token(self, renew: bool = False) -> str:
        with self.lock:
            if self.access and not renew and self.access[1] > time.monotonic():
                return self.access[0]
            try:
                reply = _token_request(
                    {
                        "grant_type": "refresh_token",
                        "refresh_token": self.refresh_token,
                        "client_id": self.client_id,
                        "client_secret": self.client_secret,
                    }
                )
            except GoogleRefused as exc:
                if str(exc) in ("invalid_grant", "invalid_client", "unauthorized_client"):
                    raise NeedsReconnect() from None
                raise CalendarError(_refused_text(exc)) from None
            self.access = (reply["access_token"], time.monotonic() + int(reply.get("expires_in", 3600)) - 60)
            return self.access[0]

    def call(self, method: str, path: str, query: dict | None = None, body: dict | None = None, etag: str | None = None) -> dict:
        url = _url("www.googleapis.com", "/calendar/v3" + path) + ("?" + urlencode(query) if query else "")
        for attempt in (0, 1):
            headers = {"Authorization": f"Bearer {self._access_token(renew=attempt == 1)}", "Accept": "application/json"}
            if body is not None:
                headers["Content-Type"] = "application/json"
            if etag:
                headers["If-Match"] = etag
            data = json.dumps(body).encode() if body is not None else None
            try:
                return _send(urllib.request.Request(url, data=data, headers=headers, method=method))
            except GoogleRefused as exc:
                if exc.status == 401 and attempt == 0:
                    continue
                if exc.status == 401:
                    raise NeedsReconnect() from None
                raise GoogleRefused(exc.status, _refused_text(exc)) from None
        raise NeedsReconnect()

    def _pages(self, path: str, query: dict) -> list[dict]:
        items: list[dict] = []
        for _ in range(MAX_PAGES):
            reply = self.call("GET", path, query)
            items += reply.get("items", [])
            if not reply.get("nextPageToken"):
                break
            query = {**query, "pageToken": reply["nextPageToken"]}
        return items

    def calendars(self, force: bool = False) -> list[dict]:
        """구글 캘린더 화면에서 켜 둔 캘린더. 주 캘린더가 먼저."""
        cached = self.calendar_cache
        if cached and not force and cached[0] > time.monotonic():
            return cached[1]
        rows = [
            {
                "id": item["id"],
                "name": item.get("summaryOverride") or item.get("summary") or item["id"],
                "color": item.get("backgroundColor") or "#2563eb",
                "writable": item.get("accessRole") in ("owner", "writer"),
                "primary": bool(item.get("primary")),
            }
            for item in self._pages("/users/me/calendarList", {"maxResults": 250})
            if (item.get("selected") or item.get("primary")) and item.get("accessRole") != "freeBusyReader"
        ]
        rows.sort(key=lambda c: (not c["primary"], not c["writable"], c["name"]))
        self.calendar_cache = (time.monotonic() + CALENDARS_TTL, rows)
        return rows

    def events(self, calendar: dict, start: date, end: date, tz: ZoneInfo, force: bool = False) -> list[dict]:
        key = (calendar["id"], start, end, tz.key)
        cached = self.event_cache.get(key)
        if cached and not force and cached[0] > time.monotonic():
            return cached[1]
        items = self._pages(
            f"/calendars/{quote(calendar['id'], safe='')}/events",
            {
                "timeMin": datetime(start.year, start.month, start.day, tzinfo=tz).isoformat(),
                "timeMax": (datetime(end.year, end.month, end.day, tzinfo=tz) + timedelta(days=1)).isoformat(),
                "singleEvents": "true",
                "orderBy": "startTime",
                "maxResults": 2500,
                "timeZone": tz.key,
            },
        )
        rows = [row for item in items if (row := event_row(item, calendar, tz)) and row["last_day"] >= start.isoformat() and row["first_day"] <= end.isoformat()]
        if len(self.event_cache) >= 200:
            self.event_cache.clear()
        self.event_cache[key] = (time.monotonic() + EVENTS_TTL, rows)
        return rows

    def _writable(self, calendar_id: str) -> dict:
        calendar = next((c for c in self.calendars() if c["id"] == calendar_id), None)
        if not calendar or not calendar["writable"]:
            raise CalendarError("일정을 쓸 수 있는 캘린더가 아닙니다.")
        return calendar

    def create(self, calendar_id: str, event_id: str, fields: dict) -> None:
        self._writable(calendar_id)
        try:
            self.call("POST", f"/calendars/{quote(calendar_id, safe='')}/events", {"sendUpdates": "none"}, {**fields, "id": event_id})
        except GoogleRefused as exc:
            if exc.status != 409:
                raise
            # 응답을 못 받아 다시 보낸 경우: 처음 것이 이미 들어갔다. 그 사이 고쳐 적었을 수 있어 맞춘다.
            self.update(calendar_id, event_id, None, fields)
        finally:
            self.event_cache.clear()

    def _editable(self, calendar_id: str, event_id: str) -> str:
        calendar = self._writable(calendar_id)
        path = f"/calendars/{quote(calendar_id, safe='')}/events/{quote(event_id, safe='')}"
        item = self.call("GET", path)
        if item.get("status") == "cancelled":
            raise CalendarError("구글에서 이미 지워진 일정입니다.")
        if not _can_edit(item, calendar):
            raise CalendarError("참석자가 있거나 다른 사람이 만든 일정은 구글 캘린더에서 고쳐 주세요.")
        return path

    def update(self, calendar_id: str, event_id: str, etag: str | None, fields: dict) -> None:
        path = self._editable(calendar_id, event_id)
        try:
            self.call("PATCH", path, {"sendUpdates": "none"}, fields, etag)
        finally:
            self.event_cache.clear()

    def delete(self, calendar_id: str, event_id: str, etag: str) -> None:
        path = self._editable(calendar_id, event_id)
        try:
            self.call("DELETE", path, {"sendUpdates": "none"}, etag=etag)
        finally:
            self.event_cache.clear()


def _can_edit(item: dict, calendar: dict) -> bool:
    organizer = item.get("organizer") or {}
    return bool(
        calendar["writable"]
        and item.get("eventType", "default") == "default"
        and not item.get("attendees")
        and not item.get("attendeesOmitted")
        and not item.get("locked")
        and (not organizer or organizer.get("self"))
    )


def event_row(item: dict, calendar: dict, tz: ZoneInfo) -> dict | None:
    if item.get("status") == "cancelled" or not item.get("start") or not item.get("end"):
        return None
    all_day = "date" in item["start"]

    def read(value: dict) -> date | datetime:
        return date.fromisoformat(value["date"]) if all_day else datetime.fromisoformat(value["dateTime"])

    begin, finish = _moment(read(item["start"]), tz), _moment(read(item["end"]), tz)
    first_day = begin.date()
    last_day = max(first_day, (finish.replace(tzinfo=None) - timedelta(microseconds=1)).date())
    return {
        "id": item["id"],
        "title": item.get("summary") or "(제목 없음)",
        "start": first_day.isoformat() if all_day else begin.isoformat(),
        "end": last_day.isoformat() if all_day else finish.isoformat(),
        "first_day": first_day.isoformat(),
        "last_day": last_day.isoformat(),
        "all_day": all_day,
        "location": item.get("location") or "",
        "description": item.get("description") or "",
        "calendar_id": calendar["id"],
        "etag": item.get("etag") or "",
        "editable": _can_edit(item, calendar),
        "recurring": bool(item.get("recurringEventId")),
        "link": item.get("htmlLink") or "",
    }


_accounts: dict[uuid.UUID, tuple[str, Google]] = {}


def client_for(user_id: uuid.UUID, account: dict) -> Google:
    """갱신 토큰이 그대로인 동안 같은 객체를 쓴다 (접근 토큰과 읽은 결과를 이어 쓰려고)."""
    known = _accounts.get(user_id)
    if known and known[0] == account["refresh_token"]:
        return known[1]
    client = Google(account)
    _accounts[user_id] = (account["refresh_token"], client)
    return client


def forget(user_id: uuid.UUID) -> None:
    _accounts.pop(user_id, None)
