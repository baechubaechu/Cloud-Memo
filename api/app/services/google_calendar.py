"""구글 캘린더 일정 읽기 (읽기 전용).

보기만 하는 연결. 구글 캘린더 설정에 있는 "iCal 형식의 비공개 주소" 를 읽는다. 이 주소를
아는 사람은 일정을 볼 수 있으므로 서버에만 저장하고, 응답·오류 문구·로그에 넣지 않는다.
일정을 고치는 연결은 ./google_account.
"""
from __future__ import annotations

import re
import threading
import time
import urllib.error
import urllib.request
import uuid
from datetime import date, datetime, timedelta, timezone
from urllib.parse import unquote
from zoneinfo import ZoneInfo

import icalendar
import recurring_ical_events
from sqlalchemy.orm import Session

from app.config import settings
from app.models import User

KEY = "calendar_sources"
MAX_SOURCES = 20
MAX_BYTES = 20 * 1024 * 1024
TTL_SECONDS = 5 * 60
# 실패한 주소를 화면을 열 때마다 다시 기다리지 않게 한다.
RETRY_SECONDS = 30

# 서버가 아무 주소로나 요청을 보내지 않도록 구글의 iCal 주소만 받는다.
_ADDRESS = re.compile(r"https://(?:calendar|www)\.google\.com/calendar/ical/[A-Za-z0-9%@._+\-]+/[A-Za-z0-9_\-]+/(?:basic|full)\.ics")


class CalendarError(Exception):
    """사용자에게 그대로 보여 줄 문장."""


def check_address(raw: str) -> str:
    url = raw.strip()
    if not _ADDRESS.fullmatch(url):
        raise CalendarError(
            "구글 캘린더의 iCal 주소가 아닙니다. https://calendar.google.com/calendar/ical/ 로 시작하고 .ics 로 끝나는 주소를 붙여 넣어 주세요."
        )
    return url


# ---------- 저장 ----------


def load_sources(db: Session, user: User) -> list[dict]:
    db.refresh(user, attribute_names=["meta"])
    return list((user.meta or {}).get(KEY, []))


def save_sources(user: User, sources: list[dict]) -> None:
    user.meta = {**(user.meta or {}), KEY: sources}


# ---------- 받아 오기 ----------


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


_opener = urllib.request.build_opener(_NoRedirect)


def _download(url: str) -> bytes:
    # 시험용 가짜 구글 서버. 운영에서는 비어 있다.
    if settings.google_test_base:
        url = settings.google_test_base + url.split("google.com", 1)[1]
    request = urllib.request.Request(url, headers={"User-Agent": "cloud-memo", "Accept": "text/calendar"})
    try:
        with _opener.open(request, timeout=15) as response:
            data = response.read(MAX_BYTES + 1)
    except urllib.error.HTTPError as exc:
        if exc.code in (401, 403, 404, 410):
            raise CalendarError("구글이 이 주소를 받아 주지 않습니다. 비공개 주소가 바뀌었는지 확인해 주세요.") from None
        raise CalendarError(f"구글 캘린더가 응답하지 않습니다 ({exc.code}). 잠시 뒤 다시 시도해 주세요.") from None
    except (OSError, ValueError):
        raise CalendarError("구글 캘린더에 연결하지 못했습니다. 잠시 뒤 다시 시도해 주세요.") from None
    if len(data) > MAX_BYTES:
        raise CalendarError("캘린더가 너무 커서 읽을 수 없습니다.")
    if not data.lstrip().startswith(b"BEGIN:VCALENDAR"):
        raise CalendarError("구글이 캘린더가 아닌 내용을 돌려주었습니다. 주소를 확인해 주세요.")
    return data


class _Feed:
    def __init__(self) -> None:
        self.lock = threading.Lock()
        self.data: bytes | None = None
        self.checked_at = 0.0
        self.error: str | None = None
        # 읽은 결과만 둔다. 해석한 캘린더 전체를 들고 있으면 메모리를 많이 쓴다.
        self.events: dict[tuple, list[dict]] = {}


_feeds: dict[str, _Feed] = {}
_feeds_lock = threading.Lock()


def _feed(url: str) -> _Feed:
    with _feeds_lock:
        return _feeds.setdefault(url, _Feed())


def calendar_id(url: str) -> str:
    """iCal 주소 안의 캘린더 id. 계정으로도 연결한 캘린더가 두 번 보이지 않게 비교할 때 쓴다."""
    return unquote(url.split("/calendar/ical/", 1)[-1].split("/", 1)[0])


def forget(url: str) -> None:
    with _feeds_lock:
        _feeds.pop(url, None)


def _refresh(feed: _Feed, url: str, force: bool) -> None:
    age = time.monotonic() - feed.checked_at
    if feed.checked_at and not force and age < (RETRY_SECONDS if feed.error else TTL_SECONDS):
        return
    try:
        data = _download(url)
        if data != feed.data:
            feed.data = data
            feed.events.clear()
        feed.error = None
    except CalendarError as exc:
        feed.error = str(exc)
    feed.checked_at = time.monotonic()


def _moment(value: date | datetime, tz: ZoneInfo) -> datetime:
    if isinstance(value, datetime):
        # 시간대가 없는 시각은 보는 사람의 시간대로 읽는다.
        return value.astimezone(tz) if value.tzinfo else value.replace(tzinfo=tz)
    return datetime(value.year, value.month, value.day, tzinfo=tz)


def _expand(data: bytes, start: date, end: date, tz: ZoneInfo) -> list[dict]:
    calendar = icalendar.Calendar.from_ical(data)
    # 반복 일정을 펼치고, 옮기거나 지운 회차를 반영한다. 시간대 차이만큼 넉넉히 읽고 아래에서 자른다.
    found = recurring_ical_events.of(calendar, skip_bad_series=True).between(
        start - timedelta(days=1), end + timedelta(days=2)
    )
    events = []
    for item in found:
        if str(item.get("STATUS", "")).upper() == "CANCELLED":
            continue
        first, last = item.start, item.end
        all_day = not isinstance(first, datetime)
        begin, finish = _moment(first, tz), _moment(last, tz)
        first_day = begin.date()
        # 끝나는 시각은 포함하지 않는다: 자정에 끝나면 마지막 날은 전날이다.
        last_day = max(first_day, (finish.replace(tzinfo=None) - timedelta(microseconds=1)).date())
        if last_day < start or first_day > end:
            continue
        events.append(
            {
                "id": f"{item.get('UID', '')}:{begin.isoformat()}",
                "title": str(item.get("SUMMARY", "")).strip() or "(제목 없음)",
                "start": first.isoformat() if all_day else begin.isoformat(),
                "end": last_day.isoformat() if all_day else finish.isoformat(),
                "first_day": first_day.isoformat(),
                "last_day": last_day.isoformat(),
                "all_day": all_day,
                "location": str(item.get("LOCATION", "")).strip(),
            }
        )
    return events


def read_events(url: str, start: date, end: date, tz: ZoneInfo, *, force: bool = False) -> tuple[list[dict], str | None]:
    """(일정, 오류 문장). 새로 받지 못하면 마지막으로 받은 일정을 오류와 함께 돌려준다."""
    feed = _feed(url)
    with feed.lock:
        _refresh(feed, url, force)
        if feed.data is None:
            return [], feed.error
        key = (start, end, tz.key)
        if key not in feed.events:
            try:
                events = _expand(feed.data, start, end, tz)
            except Exception:  # 형식이 깨진 캘린더 하나가 화면 전체를 막지 않게
                return [], "캘린더 내용을 해석하지 못했습니다."
            if len(feed.events) >= 24:
                feed.events.clear()
            feed.events[key] = events
        return feed.events[key], feed.error


def verify(url: str) -> str:
    """처음 연결할 때 주소가 실제로 열리는지 확인하고 캘린더 이름을 돌려준다."""
    feed = _feed(url)
    with feed.lock:
        _refresh(feed, url, True)
        if feed.error or feed.data is None:
            error = feed.error or "캘린더를 읽지 못했습니다."
            forget(url)
            raise CalendarError(error)
        head = feed.data.split(b"BEGIN:VEVENT", 1)[0].decode("utf-8", "replace")
    name = re.search(r"^X-WR-CALNAME:(.*(?:\r?\n[ \t].*)*)", head, re.M)
    if not name:
        return "구글 캘린더"
    text = re.sub(r"\r?\n[ \t]", "", name[1]).strip()
    return re.sub(r"\\([,;\\])", r"\1", text) or "구글 캘린더"


def new_source(name: str, url: str, color: str) -> dict:
    return {
        "id": str(uuid.uuid4()),
        "name": name,
        "url": url,
        "color": color,
        "created_at": datetime.now(timezone.utc).isoformat(),
    }
