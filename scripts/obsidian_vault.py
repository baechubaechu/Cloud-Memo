"""옵시디언 볼트를 읽어 Cloud Memo 형식으로 바꾼다. 원본 파일은 읽기로만 연다.

네트워크도 DB 도 쓰지 않는다. 가져오기 실행은 import_obsidian.py 가 한다.
"""
from __future__ import annotations

import hashlib
import os
import re
import unicodedata
import uuid
from dataclasses import dataclass, field
from datetime import date, datetime, timezone
from pathlib import PurePosixPath
from typing import Callable
from urllib.parse import quote, unquote

import yaml

# 변환 규칙이 바뀌어 예전에 가져온 노트도 다시 만들어야 할 때 올린다.
CONVERTER_VERSION = "1"

SKIP_FILES = {"thumbs.db", "desktop.ini"}
IMAGE_EXT = {".avif", ".bmp", ".gif", ".heic", ".jpeg", ".jpg", ".png", ".svg", ".webp"}
AUDIO_EXT = {".flac", ".m4a", ".mp3", ".oga", ".ogg", ".wav", ".weba"}

_CODE_SPAN = re.compile(r"(?<!`)(`+)(?!`)(.+?)(?<!`)\1(?!`)")
_FENCE = re.compile(r"^[\s>]*(?:[-*+]\s+)?(`{3,}|~{3,})(.*)$")
_LINK = re.compile(
    r"(?P<wbang>!?)\[\[(?P<wiki>[^\[\]\n]+)\]\]"
    r"|(?P<mbang>!?)\[(?P<text>[^\[\]\n]*)\]"
    r"\((?P<dest><[^<>\n]+>|(?:[^()\s]|\([^()\s]*\))+)(?:\s+\"[^\"\n]*\")?\)"
)
_TAG = re.compile(r"(?<!\S)#([^\s#,.;:!?'\"()\[\]{}<>|\\`~@$%^&*+=]+)")
_ONLY_PREFIX = re.compile(r"^[\s>]*(?:(?:[-*+]|\d+[.)])\s*)?$")
_SLOT = "\ue000"

CREATED_KEYS = ("created", "created_at", "created at", "date created", "date_created", "creation date", "생성일", "작성일")
UPDATED_KEYS = ("updated", "updated_at", "updated at", "modified", "date modified", "date_modified", "last modified", "수정일")


def nfc(text: str) -> str:
    return unicodedata.normalize("NFC", text)


def sha256_text(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


@dataclass
class VaultFile:
    """볼트 안의 파일 하나. rel 은 볼트 기준 경로 (`/` 구분, 원래 글자 그대로)."""

    rel: str
    abs: str
    size: int
    mtime: float
    birth: float
    _sha: str | None = None

    @property
    def name(self) -> str:
        return nfc(PurePosixPath(self.rel).name)

    @property
    def ext(self) -> str:
        return PurePosixPath(self.rel).suffix.lower()

    @property
    def folder(self) -> list[str]:
        return [nfc(p) for p in PurePosixPath(self.rel).parts[:-1]]

    def read(self) -> bytes:
        with open(self.abs, "rb") as f:
            return f.read()

    @property
    def sha(self) -> str:
        if self._sha is None:
            digest = hashlib.sha256()
            with open(self.abs, "rb") as f:
                while chunk := f.read(1 << 20):
                    digest.update(chunk)
            self._sha = digest.hexdigest()
        return self._sha


@dataclass
class SourceNote:
    file: VaultFile
    text: str
    title: str
    tags: list[str]
    created: datetime
    updated: datetime
    # 이 노트가 가리키는 볼트 안의 다른 파일 (첨부만).
    attachments: list[VaultFile]
    # 10개 시험에서 여러 경우가 고루 들어가게 고르는 데 쓴다.
    features: set[str]

    @property
    def rel(self) -> str:
        return self.file.rel

    @property
    def text_sha(self) -> str:
        return sha256_text(self.text)

    def source_sha(self, usable: Callable[[VaultFile], bool]) -> str:
        parts = [CONVERTER_VERSION, self.text]
        parts += sorted(f"{a.rel}\n{a.sha}" for a in self.attachments if usable(a))
        return sha256_text("\0".join(parts))


@dataclass
class Issue:
    kind: str
    path: str
    detail: str = ""


@dataclass
class Vault:
    root: str
    name: str
    notes: list[SourceNote] = field(default_factory=list)
    attachments: list[VaultFile] = field(default_factory=list)
    # 읽지 못한 노트까지 포함한 .md 개수.
    note_file_count: int = 0
    empty_folders: list[list[str]] = field(default_factory=list)
    issues: list[Issue] = field(default_factory=list)
    _by_name: dict[str, list[VaultFile]] = field(default_factory=dict)

    def resolve(self, target: str, source: VaultFile, *, relative_first: bool = False) -> VaultFile | None:
        """옵시디언처럼 링크 대상 파일을 찾는다.

        볼트 기준 전체 경로 → 이름(또는 경로 끝부분)이 같은 파일. 여럿이면 같은 폴더, 그다음 얕은 경로.
        """
        wanted = nfc(target).strip().replace("\\", "/").lower()
        here = "/".join(source.folder).lower()
        relative = wanted.startswith(("./", "../"))
        joined = os.path.normpath(f"{here}/{wanted}" if here else wanted).replace("\\", "/")
        wanted = joined if relative else wanted.strip("/")
        if not wanted or wanted.startswith("../"):
            return None
        for path in (wanted, f"{wanted}.md"):
            matches = [
                (key, f)
                for f in self._by_name.get(path.rsplit("/", 1)[-1], [])
                if (key := nfc(f.rel).lower()) == path or (not relative and key.endswith(f"/{path}"))
            ]
            if not matches:
                continue
            by_key = dict(matches)
            if relative_first and f"{joined}{path[len(wanted):]}" in by_key:
                return by_key[f"{joined}{path[len(wanted):]}"]
            if path in by_key and ("/" in path or len(matches) == 1):
                return by_key[path]
            same = f"{here}/{path}" if here else path
            if same in by_key:
                return by_key[same]
            return min(matches, key=lambda m: (m[0].count("/"), m[0]))[1]
        return None


def scan_vault(root: str) -> Vault:
    root = os.path.abspath(root)
    vault = Vault(root=root, name=nfc(os.path.basename(root)) or "vault")
    # 윈도에서 260자가 넘는 경로도 읽는다.
    walk_root = f"\\\\?\\{root}" if os.name == "nt" and not root.startswith("\\\\") else root
    note_files: list[VaultFile] = []

    def on_error(exc: OSError) -> None:
        vault.issues.append(Issue("읽지 못한 폴더", str(exc.filename), str(exc.strerror)))

    for current, dirs, files in os.walk(walk_root, onerror=on_error):
        # .obsidian(설정), .trash(옵시디언 휴지통), .git 등은 노트가 아니다.
        dirs[:] = sorted(d for d in dirs if not d.startswith("."))
        rel_dir = os.path.relpath(current, walk_root).replace("\\", "/")
        rel_dir = "" if rel_dir == "." else f"{rel_dir}/"
        if not dirs and not files and rel_dir:
            vault.empty_folders.append([nfc(p) for p in rel_dir.strip("/").split("/")])
        for name in sorted(files):
            if name.startswith(".") or name.lower() in SKIP_FILES:
                continue
            path = os.path.join(current, name)
            rel = f"{rel_dir}{name}"
            try:
                rel.encode("utf-8")
                st = os.stat(path)
            except (OSError, UnicodeError) as exc:
                shown = rel.encode("utf-8", "replace").decode("utf-8")
                vault.issues.append(Issue("읽지 못한 파일", shown, str(exc)))
                vault.note_file_count += name.lower().endswith(".md")
                continue
            birth = getattr(st, "st_birthtime", st.st_ctime if os.name == "nt" else st.st_mtime)
            item = VaultFile(rel, path, st.st_size, st.st_mtime, birth)
            vault._by_name.setdefault(item.name.lower(), []).append(item)
            (note_files if item.ext == ".md" else vault.attachments).append(item)

    vault.note_file_count += len(note_files)
    for item in note_files:
        try:
            raw = item.read()
        except OSError as exc:
            vault.issues.append(Issue("읽지 못한 파일", item.rel, str(exc)))
            continue
        vault.notes.append(_parse_note(vault, item, _decode(vault, item, raw)))
    return vault


def _decode(vault: Vault, item: VaultFile, raw: bytes) -> str:
    try:
        text = raw.decode("utf-8-sig")
    except UnicodeDecodeError:
        try:
            text = raw.decode("cp949")
            vault.issues.append(Issue("확인할 것", item.rel, "UTF-8 이 아니어서 한글 윈도 인코딩(CP949)으로 읽었습니다."))
        except UnicodeDecodeError:
            text = raw.decode("utf-8", "replace")
            vault.issues.append(Issue("확인할 것", item.rel, "글자가 깨진 부분이 있습니다. 원본 파일의 인코딩을 확인해 주세요."))
    if "\0" in text:
        text = text.replace("\0", "")
        vault.issues.append(Issue("확인할 것", item.rel, "저장할 수 없는 제어 문자(NUL)를 뺐습니다."))
    return text.replace("\r\n", "\n").replace("\r", "\n")


# ---------------- 노트 한 개 읽기 ----------------


def split_frontmatter(text: str) -> tuple[str, str]:
    """(`---` 줄까지 포함한 속성 부분, 본문). 속성이 없으면 첫 값이 빈 문자열."""
    m = re.match(r"---[ \t]*\n(?:.*\n)*?---[ \t]*(?:\n|$)", text)
    return (m[0], text[m.end():]) if m else ("", text)


def _parse_note(vault: Vault, item: VaultFile, text: str) -> SourceNote:
    front, body = split_frontmatter(text)
    props: dict = {}
    if front:
        try:
            loaded = yaml.safe_load("\n".join(front.strip().split("\n")[1:-1]))
            props = {str(k).strip().lower(): v for k, v in loaded.items()} if isinstance(loaded, dict) else {}
        except (yaml.YAMLError, ValueError):
            vault.issues.append(Issue("확인할 것", item.rel, "속성(YAML)을 해석하지 못했습니다. 본문 맨 위에 글자 그대로 있습니다."))

    raw_tags: list[str] = []
    for key in ("tags", "tag"):
        value = props.get(key)
        if isinstance(value, str):
            raw_tags += re.split(r"[,\s]+", value)
        elif isinstance(value, list):
            raw_tags += [str(v) for v in value if v is not None]
    features = {"속성"} if front else set()
    attachments: dict[str, VaultFile] = {}
    for line, is_code in _lines(body):
        if is_code:
            features.add("코드")
            continue
        plain = _CODE_SPAN.sub(" ", line)
        raw_tags += _TAG.findall(_LINK.sub(" ", plain))
        for m in _LINK.finditer(plain):
            ref = _parse_ref(m)
            if ref is None:
                continue
            found = vault.resolve(ref.target, item, relative_first=ref.markdown)
            if found is None:
                continue
            if found.ext == ".md":
                features.add("노트 끼워 넣기" if ref.embed else "별칭 링크" if ref.alias else "링크")
            else:
                attachments[found.rel] = found
                features.add("이미지" if found.ext in IMAGE_EXT else "첨부")

    tags: dict[str, str] = {}
    for tag in raw_tags:
        tag = nfc(tag).strip().lstrip("#").strip("/")
        # 숫자만으로 된 것은 옵시디언에서도 태그가 아니다.
        if not tag or re.fullmatch(r"[\d/]+", tag):
            continue
        if len(tag) > 128:
            vault.issues.append(Issue("확인할 것", item.rel, f"너무 긴 태그를 뺐습니다: {tag[:40]}…"))
            continue
        tags.setdefault(tag.lower(), tag)
    if tags:
        features.add("태그")
    if len(item.folder) > 1:
        features.add("하위 폴더")

    modified = _local(item.mtime)
    born = min(_local(item.birth), modified)
    return SourceNote(
        file=item,
        text=text,
        title=nfc(PurePosixPath(item.rel).name[: -len(".md")]).strip(),
        tags=list(tags.values()),
        created=_prop_date(props, CREATED_KEYS, born),
        updated=_prop_date(props, UPDATED_KEYS, modified),
        attachments=list(attachments.values()),
        features=features,
    )


def _local(timestamp: float) -> datetime:
    try:
        return datetime.fromtimestamp(timestamp, timezone.utc).astimezone()
    except (OverflowError, OSError, ValueError):
        return datetime.now().astimezone()


def _prop_date(props: dict, keys: tuple[str, ...], file_time: datetime) -> datetime:
    """속성에 적힌 날짜를 먼저 쓴다 (파일 날짜는 복사·동기화로 바뀔 수 있다). 없으면 파일 날짜."""
    for key in keys:
        value = props.get(key)
        if isinstance(value, str):
            text = re.sub(r"^(\d{4})[./](\d{1,2})[./](\d{1,2})\.?", lambda m: f"{m[1]}-{int(m[2]):02}-{int(m[3]):02}", value.strip())
            try:
                value = date.fromisoformat(text) if len(text) == 10 else datetime.fromisoformat(text)
            except ValueError:
                continue
        try:
            if isinstance(value, datetime):
                return value.astimezone()
            if isinstance(value, date):
                # 날짜만 있으면 같은 날인 파일 시각이 더 자세하다.
                return file_time if file_time.date() == value else datetime(value.year, value.month, value.day).astimezone()
        except (OverflowError, OSError, ValueError):
            continue
    return file_time


def _lines(body: str):
    """(줄, 코드 블록 안인지) 를 차례로 돌려준다."""
    fence = ""
    for line in body.split("\n"):
        m = _FENCE.match(line)
        if fence:
            yield line, True
            if m and m[1][0] == fence[0] and len(m[1]) >= len(fence) and not m[2].strip():
                fence = ""
        elif m and not (m[1][0] == "`" and "`" in m[2]):
            fence = m[1]
            yield line, True
        else:
            yield line, False


# ---------------- 링크 ----------------


@dataclass
class Ref:
    target: str
    # `#소제목` (샵 포함) 또는 빈 문자열.
    heading: str
    # `|별칭` 의 별칭.
    alias: str
    embed: bool
    markdown: bool
    # 표 안에서 쓰는 `\|` 를 그대로 지킨다.
    bar: str = "|"


def _parse_ref(m: re.Match) -> Ref | None:
    """볼트 안의 파일을 가리킬 수 있는 링크만. 웹 주소나 같은 노트 안의 링크는 None."""
    if m["wiki"] is not None:
        base, bar, alias = m["wiki"].partition("|")
        escaped = bool(bar) and base.endswith("\\")
        base = base[:-1] if escaped else base
        target, sharp, heading = base.partition("#")
        if not target.strip():
            return None
        return Ref(target.strip(), sharp + heading.strip(), alias.strip(), bool(m["wbang"]), False, "\\|" if escaped else "|")
    dest = m["dest"].strip("<>")
    if re.match(r"[A-Za-z][A-Za-z0-9+.-]*:|//|#", dest):
        return None
    target, sharp, heading = dest.partition("#")
    if not target:
        return None
    return Ref(unquote(target), sharp + unquote(heading), m["text"].strip(), bool(m["mbang"]), True)


def attachment_id(note_id: str, item: VaultFile) -> str:
    """같은 노트의 같은 파일은 다시 실행해도 같은 id — 중간에 끊겨도 빠진 것만 올릴 수 있다."""
    return str(uuid.uuid5(uuid.UUID(note_id), f"{item.rel}\n{item.sha}"))


def attachment_marker(att_id: str, item: VaultFile, *, label: str = "", width: int | None = None, as_link: bool = False) -> str:
    label = re.sub(r"[\[\]\n|]", " ", label or item.name).strip()
    if as_link or item.ext not in IMAGE_EXT | AUDIO_EXT:
        return f"[{label}](attachment://{att_id})"
    if item.ext in AUDIO_EXT:
        return f"![audio:{label}](attachment://{att_id})"
    size = f"|w={min(1200, max(80, width))}" if width else ""
    return f"![{label}{size}](attachment://{att_id})"


@dataclass
class Converted:
    content: str
    # 첨부 id → 원본 파일
    attachments: dict[str, VaultFile]
    issues: list[Issue]
    unresolved_notes: int
    embedded_notes: int


def convert_note(vault: Vault, note: SourceNote, note_id: str, link_paths: dict[str, str],
                 usable: Callable[[VaultFile], bool]) -> Converted:
    """본문의 링크와 첨부를 앱 형식으로 바꾼다. 속성과 나머지 글은 그대로 둔다.

    link_paths: 원본 노트 경로 → 앱에서 `[[...]]` 안에 쓸 경로.
    usable(file): 이 첨부를 올릴 수 있는지 (너무 큰 파일은 원래 글자를 그대로 남긴다).
    """
    out = Converted("", {}, [], 0, 0)
    front, body = split_frontmatter(note.text)

    def convert_links(text: str, markers: list[str] | None) -> str:
        def replace(m: re.Match) -> str:
            ref = _parse_ref(m)
            if ref is None:
                dest = (m["dest"] or "").strip("<>")
                if re.match(r"file:|[A-Za-z]:[\\/]", dest):
                    out.issues.append(Issue("볼트 밖의 파일을 가리키는 링크", note.rel, dest))
                return m[0]
            found = vault.resolve(ref.target, note.file, relative_first=ref.markdown)
            if found is None:
                if PurePosixPath(ref.target).suffix and (ref.embed or ref.markdown):
                    out.issues.append(Issue("원본에도 없는 첨부", note.rel, ref.target))
                else:
                    out.unresolved_notes += 1
                return m[0]
            if found.ext == ".md":
                if found.rel not in link_paths:
                    return m[0]
                out.embedded_notes += ref.embed
                heading = re.sub(r"[/%\[\]|]", lambda c: quote(c[0], safe=""), ref.heading)
                alias = ref.bar + re.sub(r"[\[\]]", "", ref.alias) if ref.alias else ""
                return f"{'!' if ref.embed else ''}[[{link_paths[found.rel]}{heading}{alias}]]"
            if markers is None or not usable(found):
                return m[0]
            att_id = attachment_id(note_id, found)
            out.attachments[att_id] = found
            label, width = ref.alias, None
            # `|300`, `|300x200`, `설명|300`
            size = re.search(r"(?:^|\|)\s*(\d+)(?:x\d+)?\s*$", label)
            if size and found.ext in IMAGE_EXT:
                label, width = label[: size.start()].strip(), int(size[1])
            markers.append(attachment_marker(att_id, found, label=label, width=width))
            shown = re.sub(r"[\[\]\n|]", " ", label or found.name).strip()
            return f"{_SLOT}{shown}{_SLOT}"

        # 인라인 코드 안은 건드리지 않는다.
        parts, last = [], 0
        for code in _CODE_SPAN.finditer(text):
            parts += [_LINK.sub(replace, text[last:code.start()]), code[0]]
            last = code.end()
        parts.append(_LINK.sub(replace, text[last:]))
        return "".join(parts)

    lines: list[str] = []
    after_table: list[str] = []
    for line, is_code in _lines(body):
        in_table = not is_code and line.lstrip().startswith("|")
        if after_table and not in_table:
            lines += after_table
            after_table = []
        if is_code:
            lines.append(line)
            continue
        markers: list[str] = []
        text = convert_links(line.replace(_SLOT, ""), markers)
        if not markers:
            lines.append(text)
            continue
        # 앱은 첨부를 한 줄에 하나씩만 그린다. 글 사이에 있던 첨부는 이름을 남기고 다음 줄에 둔다.
        if not _ONLY_PREFIX.match(re.sub(f"{_SLOT}[^{_SLOT}]*{_SLOT}", "", text)):
            lines.append(text.replace(_SLOT, ""))
        if in_table:
            after_table += markers
        else:
            lines += markers
    lines += after_table
    out.content = convert_links(front, None) + "\n".join(lines)
    return out


def pick_sample(notes: list[SourceNote], limit: int) -> list[SourceNote]:
    """시험용으로 이미지·링크·속성 등 여러 경우가 고루 들어가게 고른다 (매번 같은 결과)."""
    rest = sorted(notes, key=lambda n: (-n.file.mtime, n.rel))
    picked: list[SourceNote] = []
    seen: set[str] = set()
    while rest and len(picked) < limit:
        best = max(rest, key=lambda n: len(n.features - seen))
        if not best.features - seen:
            break
        picked.append(best)
        rest.remove(best)
        seen |= best.features
    return picked + rest[: limit - len(picked)]
