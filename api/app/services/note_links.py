"""AI 입구에서 노트 사이의 `[[링크]]` 를 다룬다: 이어진 노트 목록, 붙여 쓸 링크, 낱말 여러 개로 관련 노트 고르기.

부르는 쪽(services/agent.py)이 그 연결이 읽을 수 있는 노트만 넘긴다. 링크도 그 노트들 사이에서만 풀기 때문에,
볼 수 없는 노트나 잠긴 노트로 가는 링크는 없는 노트로 가는 링크와 똑같이 보인다.
본문은 SQL 이 아니라 파이썬에서 거른다 (노트를 암호화하면 DB 가 본문을 비교할 수 없다).
"""
from __future__ import annotations

import math
import uuid
from dataclasses import dataclass
from datetime import datetime

from app.services.search_query import find_matches
from app.services.wikilinks import WIKILINK_RE, FolderRef, LinkIndex, NoteRef, encode_part, folder_path

MAX_LINKED = 40
MAX_LINE_CHARS = 200
MAX_LINES = 3
TITLE_WEIGHT = 3


@dataclass(frozen=True)
class LinkNote:
    id: uuid.UUID
    title: str
    folder_id: uuid.UUID | None
    content: str
    updated_at: datetime


def link_text(title: str, folder_id: uuid.UUID | None, folders: list[FolderRef]) -> str:
    """같은 제목이 여럿이어도 한 노트만 가리키는 링크. 화면에는 제목만 보인다."""
    return f"[[{folder_path(folder_id, folders) or ''}/{encode_part(title)}]]"


class VisibleLinks:
    """읽을 수 있는 노트(notes) 사이의 링크. folders 에는 경로를 만들 상위 폴더까지 모두 있어야 한다."""

    def __init__(self, notes: list[LinkNote], folders: list[FolderRef]):
        self.notes = {note.id: note for note in notes}
        self.folders = folders
        self.index = LinkIndex([NoteRef(n.id, n.title, n.folder_id) for n in notes], folders)

    def _target(self, target: str, source_folder: uuid.UUID | None) -> uuid.UUID | None:
        found = self.index.resolve(target, source_folder)
        return found[0].id if len(found) == 1 else None

    def links_from(self, note_id: uuid.UUID) -> list[uuid.UUID]:
        """이 노트가 가리키는 노트. 본문에 나온 순서."""
        note = self.notes[note_id]
        found = (self._target(target, note.folder_id) for target in WIKILINK_RE.findall(note.content))
        return [other for other in dict.fromkeys(found) if other is not None and other != note_id]

    def links_to(self, note_id: uuid.UUID) -> list[tuple[uuid.UUID, str]]:
        """이 노트를 가리키는 노트와 그 링크가 처음 나온 줄. 최근에 고친 노트부터."""
        out = []
        for source in sorted(self.notes.values(), key=lambda n: n.updated_at, reverse=True):
            if source.id == note_id or "[[" not in source.content:
                continue
            for line in source.content.split("\n"):
                if any(self._target(t, source.folder_id) == note_id for t in WIKILINK_RE.findall(line)):
                    out.append((source.id, line.strip()[:MAX_LINE_CHARS]))
                    break
        return out

    def unresolved(self, text: str, source_folder: uuid.UUID | None) -> list[str]:
        """text 의 링크 가운데 노트 하나로 정해지지 않는 것."""
        return [t for t in dict.fromkeys(WIKILINK_RE.findall(text)) if self._target(t, source_folder) is None]


def rank_by_terms(notes: list, terms: list[str]) -> list[tuple[object, list[str]]]:
    """낱말이 하나라도 든 노트를 관련 있어 보이는 순서로. 드문 낱말과 제목에 있는 낱말을 더 친다.

    notes 는 title 과 content 가 있는 것이면 되고, 점수가 같으면 받은 순서를 지킨다.
    """
    lowered = [(term, term.lower()) for term in terms]
    hits = []
    count = dict.fromkeys(terms, 0)
    for note in notes:
        title, content = (note.title or "").lower(), (note.content or "").lower()
        matched = {term: low in title for term, low in lowered if low in title or low in content}
        if matched:
            hits.append((note, matched))
            for term in matched:
                count[term] += 1

    def score(matched: dict[str, bool]) -> float:
        return sum(math.log(1 + len(notes) / count[t]) * (TITLE_WEIGHT if in_title else 1) for t, in_title in matched.items())

    hits.sort(key=lambda hit: score(hit[1]), reverse=True)
    return [(note, list(matched)) for note, matched in hits]


def matching_lines(content: str, terms: list[str]) -> list[str]:
    """낱말마다 처음 나온 줄 하나씩, 겹치지 않게."""
    lines: dict[int, str] = {}
    for term in terms:
        found, _ = find_matches(content or "", term)
        if found:
            lines.setdefault(*found[0])
        if len(lines) >= MAX_LINES:
            break
    return [lines[i] for i in sorted(lines)]
