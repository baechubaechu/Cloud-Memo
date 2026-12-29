"""검색 쿼리 파서.

`#태그` 토큰과 일반 텍스트를 분리한다. notes.list_notes 와 search.search 가
같은 동작을 공유하기 위해 한 곳에서 관리한다. 찾은 문장을 고르는 규칙은 화면(오프라인 검색)의
web/src/components/memo/searchText.ts 와 같다.
"""
from __future__ import annotations

import re

# `#` 뒤에 공백이나 또 다른 `#` 가 없는 1토큰 (한글/영문/숫자 모두 허용).
_TAG_TOKEN_RE = re.compile(r"#([^\s#]+)")


def split_query(raw: str) -> tuple[list[str], str]:
    """`raw` 입력을 (태그 토큰 목록, 텍스트 부분) 으로 나눈다.

    예) "#일기 #공부 React 메모" -> (["일기", "공부"], "React 메모")
    """
    tags = [t.strip() for t in _TAG_TOKEN_RE.findall(raw) if t.strip()]
    text_q = _TAG_TOKEN_RE.sub(" ", raw).strip()
    return tags, text_q


MAX_MATCHES = 20
_BEFORE = 40
_LENGTH = 160
_ATTACHMENT_URL_RE = re.compile(r"\]\(attachment://[^)\s]*\)")


def like_pattern(text: str) -> str:
    r"""`text` 가 들어 있는지 보는 LIKE 무늬. 글자 그대로의 `%` 와 `_` 를 찾는다 (escape="\\" 와 함께 쓴다)."""
    return "%" + re.sub(r"([\\%_])", r"\\\1", text) + "%"


def find_matches(content: str, text: str) -> tuple[list[tuple[int, str]], int]:
    """`text` 가 든 줄 (줄 번호, 보여 줄 글) 과 그 전체 개수."""
    matches: list[tuple[int, str]] = []
    count = 0
    if not text:
        return matches, count
    pattern = re.compile(re.escape(text), re.IGNORECASE)
    for index, raw in enumerate(content.split("\n")):
        # 첨부의 주소는 화면에 보이지 않는 글자라 빼고 찾는다.
        line = _ATTACHMENT_URL_RE.sub("]", raw).strip()
        hit = pattern.search(line)
        if hit is None:
            continue
        count += 1
        if len(matches) >= MAX_MATCHES:
            continue
        start = hit.start() - _BEFORE if hit.start() > _BEFORE else 0
        end = start + _LENGTH
        matches.append((index, ("…" if start else "") + line[start:end] + ("…" if end < len(line) else "")))
    return matches, count
