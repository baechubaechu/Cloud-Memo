// 그래프의 계산 (React·DOM 없음): 링크 찾기, 이웃, 폴더 묶음. 그리기는 ./GraphCanvas.

import { buildLinkCandidates, folderNames, linkResolver, type LinkFolder, type LinkNote } from "./wikilinkPaths";

export type GraphNote = LinkNote & { is_archived: boolean };
/** [가리키는 노트, 가리켜지는 노트] */
export type NoteLink = [string, string];

/**
 * 폴더 색. 점이 섞여 있어도 색각 이상까지 포함해 서로 구별되는 것은 셋까지라 큰 폴더 셋만 칠하고
 * 나머지는 회색으로 둔다. 어두운 화면의 값은 globals.css 에 있다.
 */
export const GROUP_COLORS = ["var(--graph-1, #257de0)", "var(--graph-2, #f47230)", "var(--graph-3, #00b894)"];

/** 기기 사본에서 링크를 찾는다. api/app/routers/graph.py 와 같은 규칙. */
export function findNoteLinks(notes: Array<LinkNote & { content: string }>, folders: LinkFolder[]): NoteLink[] {
  const resolve = linkResolver(buildLinkCandidates(notes, folders));
  const links: NoteLink[] = [];
  for (const note of notes) {
    const targets = new Set<string>();
    for (const match of note.content.matchAll(/\[\[([^\[\]\n]+)\]\]/g)) {
      const found = resolve(match[1], note.folder_id);
      if (found.length === 1 && found[0].id !== note.id) targets.add(found[0].id);
    }
    for (const target of targets) links.push([note.id, target]);
  }
  return links;
}

/** 두 끝이 모두 보이는 링크만, 서로 가리키는 것은 선 하나로. */
export function visibleLinks(links: NoteLink[], shown: ReadonlySet<string>): NoteLink[] {
  const seen = new Set<string>();
  return links.filter(([a, b]) => {
    const key = a < b ? `${a} ${b}` : `${b} ${a}`;
    if (a === b || !shown.has(a) || !shown.has(b) || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** 노트마다 이어진 노트들 (방향 없이). */
export function neighborsOf(links: NoteLink[]): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  const add = (from: string, to: string) => {
    const set = out.get(from);
    if (set) set.add(to);
    else out.set(from, new Set([to]));
  };
  for (const [a, b] of links) {
    add(a, b);
    add(b, a);
  }
  return out;
}

/** center 에서 depth 번 안에 닿는 노트들 (center 포함). */
export function around(center: string, links: NoteLink[], depth: number): Set<string> {
  const neighbors = neighborsOf(links);
  const found = new Set([center]);
  let edge = [center];
  for (let step = 0; step < depth; step += 1) {
    const next: string[] = [];
    for (const id of edge) {
      for (const other of neighbors.get(id) ?? []) {
        if (found.has(other)) continue;
        found.add(other);
        next.push(other);
      }
    }
    edge = next;
  }
  return found;
}

export type FolderGroup = { id: string; name: string; path: string; count: number };

const ROOT = "root";

/**
 * 노트를 폴더로 묶는다. 보통은 최상위 폴더로 나누고, 한 폴더에 노트가 절반 넘게 몰려 있으면
 * (볼트를 통째로 가져온 폴더) 그 폴더만 한 단계 아래로 나눈다. 묶음은 노트가 많은 것부터.
 */
export function groupByFolder(notes: GraphNote[], folders: LinkFolder[]): { groups: FolderGroup[]; groupOf: Map<string, string> } {
  const byId = new Map(folders.map((folder) => [folder.id, folder]));
  const chains = new Map<string, string[]>();
  /** 최상위 폴더부터의 id 들. */
  const chainOf = (folderId: string | null): string[] => {
    if (!folderId) return [];
    const known = chains.get(folderId);
    if (known) return known;
    const chain: string[] = [];
    for (let id: string | null = folderId; id && !chain.includes(id); id = byId.get(id)?.parent_id ?? null) {
      if (byId.has(id)) chain.unshift(id);
    }
    chains.set(folderId, chain);
    return chain;
  };

  const split = new Set<string>();
  for (;;) {
    const counts = new Map<string, number>();
    const groupOf = new Map<string, string>();
    for (const note of notes) {
      const chain = chainOf(note.folder_id);
      // 나눈 폴더에 바로 들어 있는 노트는 그 폴더의 묶음으로 남는다.
      const group = chain.find((id) => !split.has(id)) ?? chain[chain.length - 1] ?? ROOT;
      groupOf.set(note.id, group);
      counts.set(group, (counts.get(group) ?? 0) + 1);
    }
    const [largest, size] = [...counts].reduce((best, entry) => (entry[1] > best[1] ? entry : best), [ROOT, 0] as [string, number]);
    if (largest !== ROOT && !split.has(largest) && size * 2 > notes.length && folders.some((folder) => folder.parent_id === largest)) {
      split.add(largest);
      continue;
    }
    const groups = [...counts].map(([id, count]) => {
      const names = id === ROOT ? [] : folderNames(id, folders);
      return { id, name: names[names.length - 1] ?? "최상위", path: names.join(" / ") || "최상위", count };
    });
    groups.sort((a, b) => b.count - a.count || a.path.localeCompare(b.path, "ko"));
    return { groups, groupOf };
  }
}
