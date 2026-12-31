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


def contains(text: str | None, wanted: str) -> bool:
    return wanted.lower() in (text or "").lower()


def note_matches(note, tag_tokens: list[str], text: str) -> bool:
    """제목, 본문, 태그 이름, 첨부 파일 이름 가운데 하나에 text 가 있고, 태그 토큰마다 맞는 태그가 있는지.

    저장된 글은 암호문이라 DB 가 찾을 수 없다. 읽은 노트를 여기서 견준다. 제목부터 봐서 대개는 일찍 끝난다.
    """
    names = [tag.name for tag in note.tags if tag.deleted_at is None]
    if not all(any(contains(name, token) for name in names) for token in tag_tokens):
        return False
    return (
        not text
        or contains(note.title, text)
        or any(contains(name, text) for name in names)
        or contains(note.content, text)
        or any(contains(a.original_filename, text) for a in note.attachments if a.deleted_at is None)
    )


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
