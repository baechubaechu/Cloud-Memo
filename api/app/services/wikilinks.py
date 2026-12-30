"""Resolve absolute folder paths and legacy title links without guessing a target."""
from dataclasses import dataclass
import re
from urllib.parse import quote, unquote
from uuid import UUID

WIKILINK_RE = re.compile(r"\[\[([^\[\]\n]+)\]\]")


@dataclass(frozen=True)
class NoteRef:
    id: UUID
    title: str
    folder_id: UUID | None


@dataclass(frozen=True)
class FolderRef:
    id: UUID
    name: str
    parent_id: UUID | None


def encode_part(value: str) -> str:
    return "".join(quote(char, safe="") if char in "/%[]|\n\r" else char for char in value.strip())


def folder_path(folder_id: UUID | None, folders: list[FolderRef]) -> str | None:
    by_id = {folder.id: folder for folder in folders}
    parts = []
    seen = set()
    while folder_id is not None:
        if folder_id in seen or folder_id not in by_id:
            return None
        seen.add(folder_id)
        folder = by_id[folder_id]
        parts.insert(0, encode_part(folder.name))
        folder_id = folder.parent_id
    return "/" + "/".join(parts) if parts else ""


def path_key(path: str) -> tuple[str, ...]:
    def decode(part):
        try:
            return unquote(part, errors="strict").strip().lower()
        except UnicodeError:
            return part.strip().lower()
    return tuple(decode(part) for part in path.removeprefix("/").split("/"))


def text_with_link_names(text: str) -> str:
    """링크를 이름만 남긴 글. web wikilinkPaths.ts 의 textWithLinkNames 와 같은 규칙."""
    def name(match: re.Match) -> str:
        target, bar, alias = match[1].partition("|")
        if bar and target:
            if alias.strip():
                return alias.strip()
            target = target.removesuffix("\\")
        else:
            target = match[1]
        return unquote(target.rsplit("/", 1)[1]) if "/" in target else target

    return WIKILINK_RE.sub(name, text)


def target_candidates(target: str) -> list[str]:
    """`[[노트#소제목|별칭]]` 에서 노트를 가리킬 수 있는 부분을 긴 것부터.

    제목 자체에 `#` 나 `|` 가 든 노트가 있으므로 전체를 먼저 찾아보고 없을 때만 잘라 낸다.
    web 의 wikilinkPaths.ts targetCandidates 와 같은 규칙이다.
    """
    out = [target]
    base, bar, _ = target.partition("|")
    # 표 안에서는 옵시디언이 별칭 구분자를 `\\|` 로 쓴다.
    base = base.removesuffix("\\") if bar else base
    if bar and base:
        out.append(base)
    i = base.rfind("#")
    while i > 0:
        out.append(base[:i])
        i = base.rfind("#", 0, i)
    return out


class LinkIndex:
    def __init__(self, notes: list[NoteRef], folders: list[FolderRef]):
        self.titles = {}
        self.paths = {}
        for note in notes:
            parent = folder_path(note.folder_id, folders)
            if parent is not None:
                self.titles.setdefault(note.title.strip().lower(), []).append(note)
                key = path_key(f"{parent}/{encode_part(note.title)}")
                self.paths.setdefault(key, []).append(note)

    def resolve(self, target: str, source_folder: UUID | None) -> list[NoteRef]:
        return self.resolve_with_suffix(target, source_folder)[0]

    def resolve_with_suffix(self, target: str, source_folder: UUID | None) -> tuple[list[NoteRef], str]:
        """찾은 노트와, 링크에서 노트 이름 뒤에 남는 `#소제목|별칭` 부분."""
        target = target.strip()
        for candidate in target_candidates(target):
            found = self._resolve_exact(candidate, source_folder)
            if found:
                return found, target[len(candidate):]
        return [], ""

    def _resolve_exact(self, target: str, source_folder: UUID | None) -> list[NoteRef]:
        target = target.strip()
        if "/" in target:
            return self.paths.get(path_key(target), [])
        matches = self.titles.get(target.lower(), [])
        local = [note for note in matches if note.folder_id == source_folder]
        return local or matches


def rewrite_links(content: str, source_folder: UUID | None, index: LinkIndex,
                  target_id: UUID, new_path: str) -> str:
    return rewrite_link_paths(content, source_folder, index, {target_id: new_path})


def rewrite_link_paths(content: str, source_folder: UUID | None, index: LinkIndex,
                       new_paths: dict[UUID, str]) -> str:
    def replace(match):
        targets, suffix = index.resolve_with_suffix(match[1], source_folder)
        if len(targets) == 1 and targets[0].id in new_paths:
            return f"[[{new_paths[targets[0].id]}{suffix}]]"
        return match[0]
    return WIKILINK_RE.sub(replace, content)
