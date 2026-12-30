export type LinkNote = { id: string; title: string; folder_id: string | null };
export type LinkFolder = { id: string; name: string; parent_id: string | null };
export type LinkCandidate = LinkNote & { path: string };

/**
 * `[[노트#소제목|별칭]]` 에서 노트를 가리킬 수 있는 부분을 긴 것부터 돌려준다. 제목 자체에
 * `#` 나 `|` 가 든 노트가 있으므로 전체를 먼저 찾아보고 없을 때만 잘라 낸다.
 * api/app/services/wikilinks.py 의 target_candidates 와 같은 규칙이다.
 */
function targetCandidates(target: string): string[] {
  const out = [target];
  const bar = target.indexOf("|");
  // 표 안에서는 옵시디언이 별칭 구분자를 `\|` 로 쓴다.
  const base = bar >= 0 ? target.slice(0, bar).replace(/\\$/, "") : target;
  if (bar > 0) out.push(base);
  for (let i = base.lastIndexOf("#"); i > 0; i = base.lastIndexOf("#", i - 1)) out.push(base.slice(0, i));
  return out;
}

/** 같은 노트 안의 소제목 링크 (`[[#소제목]]`). */
export function isSameNoteLink(target: string): boolean {
  return target.trim().startsWith("#");
}

/** 링크가 가리키는 소제목. 없으면 빈 글. `노트#큰 제목#작은 제목` 은 맨 끝의 것이다. */
export function linkHeading(target: string, notes: LinkCandidate[], sourceFolder: string | null): string {
  const text = target.trim();
  const base = text.split("|")[0].replace(/\\$/, "");
  const lastPart = (rest: string) => rest.slice(rest.lastIndexOf("#") + 1).trim();
  if (isSameNoteLink(text)) return lastPart(base);
  const found = targetCandidates(text).find((candidate) => resolveExact(candidate, notes, sourceFolder).length > 0);
  return found !== undefined && found.length < base.length ? lastPart(base.slice(found.length)) : "";
}

/** 없는 노트를 가리키는 링크를 눌러 새로 만들 때 쓸 대상 — 별칭과 소제목은 이름에 넣지 않는다. */
export function linkTargetWithoutSuffix(target: string): string {
  const base = target.split("|")[0].replace(/\\$/, "");
  return base.replace(/^(.+?)#(?=\S).*$/, "$1").trim();
}

export function wikilinkDisplayLabel(target: string): string {
  const bar = target.indexOf("|");
  if (bar > 0) {
    const alias = target.slice(bar + 1).trim();
    if (alias) return alias;
    target = target.slice(0, bar).replace(/\\$/, "");
  }
  if (!target.includes("/")) return target;
  const title = target.slice(target.lastIndexOf("/") + 1);
  try { return decodeURIComponent(title); }
  catch { return title; }
}

/** 글을 `[[링크]]` 와 나머지로 나눈다. 링크의 text 는 화면에 보일 이름이다. */
export function linkParts(text: string): { text: string; target: string | null }[] {
  return text.split(/\[\[([^[\]\n]+)\]\]/).map((part, i) => (i % 2 ? { text: wikilinkDisplayLabel(part), target: part } : { text: part, target: null }))
    .filter((part) => part.text !== "");
}

/** 링크를 이름만 남긴 글 (누를 수 없는 자리와 설명용). */
export function textWithLinkNames(text: string): string {
  return linkParts(text).map((part) => part.text).join("");
}

function encodePart(value: string): string {
  return value.trim().replace(/[/%\[\]|\n\r]/g, (char) => encodeURIComponent(char));
}

export function folderLinkPath(folderId: string | null, folders: LinkFolder[]): string | null {
  const parts: string[] = [];
  const seen = new Set<string>();
  let id = folderId;
  while (id) {
    if (seen.has(id)) return null;
    seen.add(id);
    const folder = folders.find((item) => item.id === id);
    if (!folder) return null;
    parts.unshift(encodePart(folder.name));
    id = folder.parent_id;
  }
  return parts.length ? `/${parts.join("/")}` : "";
}

/** 최상위부터의 폴더 이름 (링크용 인코딩 없이). */
export function folderNames(folderId: string | null, folders: LinkFolder[]): string[] {
  const names: string[] = [];
  const seen = new Set<string>();
  for (let id = folderId; id && !seen.has(id);) {
    seen.add(id);
    const folder = folders.find((item) => item.id === id);
    if (!folder) break;
    names.unshift(folder.name);
    id = folder.parent_id;
  }
  return names;
}

export function buildLinkCandidates(notes: LinkNote[], folders: LinkFolder[]): LinkCandidate[] {
  return notes.flatMap((note) => {
    const parent = folderLinkPath(note.folder_id, folders);
    return parent === null ? [] : [{ ...note, path: `${parent}/${encodePart(note.title)}` }];
  });
}

function pathKey(path: string): string {
  return path.replace(/^\//, "").split("/").map((part) => {
    try { return decodeURIComponent(part).trim().toLowerCase(); }
    catch { return part.trim().toLowerCase(); }
  }).map(encodePart).join("/");
}

export function resolveLink(target: string, notes: LinkCandidate[], sourceFolder: string | null): LinkCandidate[] {
  for (const candidate of targetCandidates(target.trim())) {
    const found = resolveExact(candidate, notes, sourceFolder);
    if (found.length) return found;
  }
  return [];
}

/** resolveLink 와 같은 규칙. 링크를 아주 많이 풀 때(그래프) 노트 목록을 매번 훑지 않는다. */
export function linkResolver(notes: LinkCandidate[]): (target: string, sourceFolder: string | null) => LinkCandidate[] {
  const byTitle = new Map<string, LinkCandidate[]>();
  const byPath = new Map<string, LinkCandidate[]>();
  const add = (map: Map<string, LinkCandidate[]>, key: string, note: LinkCandidate) => {
    const list = map.get(key);
    if (list) list.push(note);
    else map.set(key, [note]);
  };
  for (const note of notes) {
    add(byTitle, note.title.trim().toLowerCase(), note);
    add(byPath, pathKey(note.path), note);
  }
  return (target, sourceFolder) => {
    for (const candidate of targetCandidates(target.trim())) {
      const text = candidate.trim();
      const found = (text.includes("/") ? byPath.get(pathKey(text)) : byTitle.get(text.toLowerCase())) ?? [];
      const local = text.includes("/") ? [] : found.filter((note) => note.folder_id === sourceFolder);
      if (found.length) return local.length ? local : found;
    }
    return [];
  };
}

function resolveExact(target: string, notes: LinkCandidate[], sourceFolder: string | null): LinkCandidate[] {
  const text = target.trim();
  if (text.includes("/")) return notes.filter((note) => pathKey(note.path) === pathKey(text));
  const matches = notes.filter((note) => note.title.trim().toLowerCase() === text.toLowerCase());
  const local = matches.filter((note) => note.folder_id === sourceFolder);
  return local.length ? local : matches;
}

export function newLinkTarget(title: string, sourceFolder: string | null, folders: LinkFolder[]): string {
  if (title.includes("/")) return title.startsWith("/") ? title : `/${title}`;
  const parent = folderLinkPath(sourceFolder, folders);
  return `${parent ?? ""}/${encodePart(title)}`;
}

export function linkCreationLocation(target: string, folders: LinkFolder[]): { title: string; folderId: string | null } | null {
  const parts = target.replace(/^\//, "").split("/");
  let title: string;
  try { title = decodeURIComponent(parts.pop() ?? "").trim(); } catch { return null; }
  if (!title) return null;
  if (!parts.length) return { title, folderId: null };
  const parent = parts.join("/");
  const matched = folders.filter((folder) => {
    const path = folderLinkPath(folder.id, folders);
    return path !== null && pathKey(path) === pathKey(parent);
  });
  return matched.length === 1 ? { title, folderId: matched[0].id } : null;
}
