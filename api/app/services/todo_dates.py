"""할 일에 적은 날짜, 시각, 반복(`@~1/10`, `@내일 14:00`, `@매주 월`)을 읽는다. DB 를 모르는 계산만 있다.

날짜와 반복은 "예정된 할 일" 노트에서만 뜻이 있다 (todo_schedule.py). 데일리 노트에서는 그날의 시각(`@14:00`)만 읽는다.

문법과 결과의 보기는 scripts/fixtures/todo_dates.json. 어디까지가 표시인지는 화면의
web/src/components/memo/todoWhen.ts 와 같아야 하고, 두 시험이 그 파일을 같이 읽는다.
날짜는 적힌 노트의 날을 기준으로 푼다: 12월 30일 노트의 "@내일" 은 12월 31일이다.

    @1/10        그날 할 일. 그날까지는 새 노트에 나오지 않는다.      on
    @~1/10       그날까지. 그때까지 날마다 나온다.                    until
    @1/10~       그날부터 끝낼 때까지. 며칠째인지 센다.               from
    @1/10~1/20   그 기간에만.                                          range
    @주3회       한 주(월요일부터)에 세 번. 채우면 다음 주까지 나오지 않는다. 하루에 한 번만 센다.
"""
from __future__ import annotations

import calendar
import re
from dataclasses import dataclass, replace
from datetime import date, timedelta
from typing import Callable, Iterable

WEEKDAYS = "월화수목금토일"
_NAME = r"[월화수목금토일](?:요일)?"
_DATE = (
    r"(?:\d{4}(?:[-./]|년\s*)\d{1,2}(?:[-./]|월\s*)\d{1,2}일?|\d{1,2}(?:/|월\s*)\d{1,2}일?"
    rf"|오늘|내일|모레|글피|(?:이번|다음)\s*주\s*{_NAME}|[월화수목금토일]요일)"
)
_TIME = r"(?:(?:오전|오후)\s*)?(?:(?:[01]?\d|2[0-3]):[0-5]\d|(?:1?\d|2[0-3])시(?:\s*(?:[0-5]?\d분|반))?)"
_REPEAT = (
    rf"(?:매일|평일|주말|매?[주월달]\s*\d{{1,2}}[회번]|매주\s*{_NAME}(?:[,·/]?{_NAME})*|매(?:달|월)\s*(?:말일|\d{{1,2}}일(?:[,·/]\d{{1,2}}일)*)"
    r"|매년\s*\d{1,2}(?:/|월\s*)\d{1,2}일?)"
)
_END = r"(?=$|[\s,.;:!?)\]])"
_TAG = re.compile(
    rf"(?<!\S)@(?:(?P<repeat>{_REPEAT})|~(?P<until>{_DATE})(?:까지)?|(?P<start>{_DATE})~(?P<end>{_DATE}|\d{{1,2}}일?)?"
    rf"|(?P<on>{_DATE})(?P<suffix>까지|부터)?|(?P<alone>{_TIME})){_END}(?:(?<=\S)\s+(?P<time>{_TIME}){_END})?"
)
_FULL = re.compile(r"(\d{4})\D+(\d{1,2})\D+(\d{1,2})")
_SHORT = re.compile(r"(\d{1,2})\D+(\d{1,2})")
_RELATIVE = {"오늘": 0, "내일": 1, "모레": 2, "글피": 3}
# 해를 적지 않은 날짜가 이만큼까지 지났으면 지난 날로 보고, 더 지났으면 다음 해로 본다.
_RECENT = timedelta(days=60)


@dataclass(frozen=True)
class Repeat:
    label: str
    matches: Callable[[date], bool]
    # 거의 날마다 있는 것. 달력에 미리 늘어놓지 않는다.
    frequent: bool = False
    # 횟수로 적은 것(@주3회, @월2회): "주" 나 "월" 과 채울 횟수.
    period: str = ""
    times: int = 0

    def done_by(self, days: Iterable[date], day: date) -> int:
        """day 가 든 주(월요일부터)나 달에, day 까지 끝낸 날의 수."""
        first = day.replace(day=1) if self.period == "월" else day - timedelta(days=day.weekday())
        return sum(first <= done <= day for done in days)

    def next(self, start: date) -> date:
        """start 이후(포함) 처음 해당하는 날."""
        day = start
        while not self.matches(day):
            day += timedelta(days=1)
        return day


@dataclass(frozen=True)
class When:
    # 표시를 뺀 할 일.
    label: str
    # on, until, from, range. 날짜가 없으면 "".
    kind: str = ""
    start: date | None = None
    end: date | None = None
    # "14:00"
    time: str | None = None
    repeat: Repeat | None = None

    def __bool__(self) -> bool:
        return bool(self.kind or self.repeat)

    def shows_on(self, day: date) -> bool:
        """day 의 노트에 나올 때인지. 지난 마감은 끝낼 때까지 나오고, 기간과 반복은 끝난 날 뒤로 나오지 않는다."""
        if self.start and day < self.start:
            return False
        return not (self.end and day > self.end and (self.repeat or self.kind == "range"))


# ---------- 읽기 ----------

def _days_in(year: int, month: int) -> int:
    return calendar.monthrange(year, month)[1]


def _make(year: int, month: int, day: int) -> date | None:
    try:
        return date(year, month, day)
    except ValueError:
        return None


def _yearless(month: int, day: int, earliest: date) -> date | None:
    """earliest 이후 처음 오는 그 월일."""
    years = range(earliest.year, earliest.year + 9)
    return next((found for year in years if (found := _make(year, month, day)) and found >= earliest), None)


def _read_date(text: str, base: date, earliest: date) -> date | None:
    if text in _RELATIVE:
        return base + timedelta(days=_RELATIVE[text])
    if week := re.fullmatch(r"(이번|다음)\s*주\s*(.).*", text):
        monday = base - timedelta(days=base.weekday())
        return monday + timedelta(weeks=week[1] == "다음", days=WEEKDAYS.index(week[2]))
    if text.endswith("요일"):
        return base + timedelta(days=(WEEKDAYS.index(text[0]) - base.weekday()) % 7)
    if full := _FULL.match(text):
        return _make(int(full[1]), int(full[2]), int(full[3]))
    if short := _SHORT.match(text):
        return _yearless(int(short[1]), int(short[2]), earliest)
    # 기간의 끝에 날만 적은 것 (1/10~20).
    number = int(re.match(r"\d+", text)[0])
    months = [(earliest.year + (earliest.month - 1 + i) // 12, (earliest.month - 1 + i) % 12 + 1) for i in range(3)]
    return next((found for year, month in months if (found := _make(year, month, number)) and found >= earliest), None)


def _read_time(text: str) -> str:
    numbers = [int(n) for n in re.findall(r"\d+", text)]
    hour, minute = numbers[0], numbers[1] if len(numbers) > 1 else 30 if "반" in text else 0
    if text.startswith("오후"):
        hour = hour + 12 if hour < 12 else hour
    elif text.startswith("오전"):
        hour = 0 if hour == 12 else hour
    elif "시" in text and 1 <= hour <= 6:
        hour += 12  # "2시" 는 오후로 본다. 새벽은 "오전 2시" 나 "2:00".
    return f"{hour:02d}:{minute:02d}"


def _read_repeat(text: str) -> Repeat | None:
    if text == "매일":
        return Repeat("매일", lambda day: True, True)
    if text == "평일":
        return Repeat("평일", lambda day: day.weekday() < 5, True)
    if text == "주말":
        return Repeat("주말", lambda day: day.weekday() >= 5)
    if counted := re.fullmatch(r"매?([주월달])\s*(\d+)[회번]", text):
        period, times = "주" if counted[1] == "주" else "월", int(counted[2])
        if not 1 <= times <= (7 if period == "주" else 31):
            return None
        return Repeat(f"{period} {times}회", lambda day: True, True, period, times)
    if text.startswith("매주"):
        days = {WEEKDAYS.index(c) for c in text[2:].replace("요일", "") if c in WEEKDAYS}
        return Repeat("매주 " + "·".join(WEEKDAYS[i] for i in sorted(days)), lambda day: day.weekday() in days, len(days) > 4)
    numbers = [int(n) for n in re.findall(r"\d+", text)]
    if text.startswith("매년"):
        month, number = numbers
        if _make(2000, month, number) is None:
            return None
        return Repeat(f"매년 {month}/{number}", lambda day: day.month == month and day.day == min(number, _days_in(day.year, month)))
    # 31일처럼 그 달에 없는 날은 말일로 친다.
    last = text.endswith("말일")
    wanted = {31} if last else set(numbers)
    if not all(1 <= n <= 31 for n in wanted):
        return None
    name = "말일" if last else "·".join(f"{n}일" for n in sorted(wanted))
    return Repeat(f"매달 {name}", lambda day: day.day in {min(n, _days_in(day.year, day.month)) for n in wanted}, len(wanted) > 15)


def _read_dates(match: re.Match, base: date) -> tuple[str, date | None, date | None] | None:
    """이 표시의 종류와 처음, 끝. 없는 날짜(2/30)면 None."""
    recent = base - _RECENT
    if match["until"]:
        end = _read_date(match["until"], base, recent)
        return ("until", None, end) if end else None
    if match["on"]:
        day = _read_date(match["on"], base, recent)
        if day is None:
            return None
        return ("until", None, day) if match["suffix"] == "까지" else ("from" if match["suffix"] else "on", day, None)
    start = _read_date(match["start"], base, recent)
    if start is None or not match["end"]:
        return ("from", start, None) if start else None
    end = _read_date(match["end"], base, start)
    return ("range", start, end) if end and end >= start else None


@dataclass
class _Found:
    spans: list[tuple[int, int]]
    kind: str = ""
    start: date | None = None
    end: date | None = None
    time: str | None = None
    repeat: Repeat | None = None


def _scan(text: str, base: date) -> _Found:
    """날짜, 반복, 시각을 처음 것 하나씩 읽는다. 나머지는 글로 둔다."""
    found = _Found([])
    alone = False
    for match in _TAG.finditer(text):
        if match["repeat"]:
            repeat = None if found.repeat else _read_repeat(match["repeat"])
            if repeat is None:
                continue
            found.repeat = repeat
        elif match["alone"]:
            if found.time:
                continue
            alone = True
            found.time = _read_time(match["alone"])
        else:
            dates = None if found.kind else _read_dates(match, base)
            if dates is None:
                continue
            found.kind, found.start, found.end = dates
        end = match.end()
        if match["time"]:
            if found.time:
                end = match.start("time")
            else:
                found.time = _read_time(match["time"])
        found.spans.append((match.start(), end))
    if alone and not found.kind and not found.repeat:
        # 시각만 적으면 그 노트의 날이다.
        found.kind, found.start = "on", base
    return found


def read_when(text: str, base: date) -> When:
    found = _scan(text, base)
    label = text
    for start, end in reversed(found.spans):
        label = f"{label[:start]} {label[end:]}"
    return When(" ".join(label.split()) if found.spans else text, found.kind, found.start, found.end, found.time, found.repeat)


def todo_key(text: str, base: date | None = None) -> str:
    """같은 할 일인지 견줄 값. 날짜와 반복 표시는 빼고 본다."""
    return " ".join(read_when(text, base or date(2000, 1, 1)).label.split()).lower()


def read_today(text: str) -> tuple[str, str | None]:
    """데일리 노트의 할 일: 시각(`@14:00`)을 뺀 글과 시각. 날짜와 반복은 글로 둔다."""
    for match in _TAG.finditer(text):
        if match["alone"]:
            return " ".join(f"{text[:match.start()]} {text[match.end():]}".split()), _read_time(match["alone"])
    return text, None


def has_plan(text: str) -> bool:
    """시각만이 아니라 날짜나 반복을 적었는지."""
    return bool(read_when(read_today(text)[0], date(2000, 1, 1)))


def read_plan(text: str, base: date) -> When:
    """정할 할 일. 날짜를 여러 번 적었으면 처음 것만 쓰고 나머지는 버린다. 남겨 두면 다시 읽을 때 달라진다."""
    when = read_when(text, base)
    label = when.label
    while (rest := read_when(label, base).label) != label:
        label = rest
    return replace(when, label=label)


# ---------- 쓰기 ----------

def write_when(when: When) -> str:
    """"예정된 할 일" 노트에 적을 글. 언제 읽어도 같은 날이게 해까지 적는다."""
    tags = []
    if when.kind == "on":
        tags.append(f"@{when.start}")
    elif when.kind == "until":
        tags.append(f"@~{when.end}")
    elif when.kind:
        tags.append(f"@{when.start}~{when.end or ''}")
    if when.repeat:
        tags.append(f"@{when.repeat.label}")
    return " ".join([when.label, *tags, *([when.time] if when.time else [])])


def write_today(label: str, time: str | None) -> str:
    """데일리 노트에 적을 글."""
    return f"{label} @{time}" if time else label


def badge(when: When, today: date, done: int = 0) -> dict | None:
    """할 일 옆에 작게 보일 글: 남은 날, 며칠째, 반복, 시각. tone 은 late, soon, plain. done 은 횟수로 적은 것을 이번에 한 횟수."""
    text, tone = "", "plain"
    if when.repeat:
        text = f"{when.repeat.period} {done}/{when.repeat.times}회" if when.repeat.times else when.repeat.label
        if when.kind == "from" and today >= when.start:
            text += f" · {(today - when.start).days + 1}일째"
    elif when.start and today < when.start:
        text = f"D-{(when.start - today).days}"
    elif when.kind == "from":
        text = f"{(today - when.start).days + 1}일째"
    elif when.kind:
        left = ((when.end or when.start) - today).days
        if left < 0:
            text, tone = ("기간 끝", "plain") if when.kind == "range" else (f"{-left}일 지남", "late")
        elif left == 0:
            text, tone = "오늘" if when.kind == "on" else "오늘까지", "soon"
        else:
            text, tone = f"D-{left}", "soon" if left <= 3 else "plain"
    if when.time:
        text = f"{text} {when.time}".strip()
    return {"text": text, "tone": tone} if text else None
