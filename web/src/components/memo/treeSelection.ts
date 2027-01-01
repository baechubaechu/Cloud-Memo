// 사이드바에서 고른 여러 항목(노트와 폴더)을 다루는 순수 함수들.

import type { Folder, NoteListItem } from "@/lib/api";

export type TreeSelection = { noteIds: string[]; folderIds: string[] };

type FolderNode = Pick<Folder, "id" | "parent_id">;
type NoteNode = Pick<NoteListItem, "id" | "folder_id">;

/** startId 부터 루트까지 올라가며 ids 에 든 폴더가 하나라도 있는지. */
function hasAncestorIn(startId: string | null | undefined, ids: Set<string>, parents: Map<string, string | null>): boolean {
  const seen = new Set<string>();
  for (let at = startId ?? null; at && !seen.has(at); at = parents.get(at) ?? null) {
    if (ids.has(at)) return true;
    seen.add(at);
  }
  return false;
}

/** 고른 폴더 안에 든 항목을 뺀다. 폴더를 옮기거나 아카이브하면 안의 것은 함께 가므로 따로 처리하지 않는다. */
export function topLevelSelection(selection: TreeSelection, folders: FolderNode[], notes: NoteNode[]): TreeSelection {
  const parents = new Map(folders.map((f) => [f.id, f.parent_id ?? null]));
  const placeOf = new Map(notes.map((n) => [n.id, n.folder_id ?? null]));
  const chosen = new Set(selection.folderIds);
  return {
    folderIds: selection.folderIds.filter((id) => parents.has(id) && !hasAncestorIn(parents.get(id), chosen, parents)),
    noteIds: selection.noteIds.filter((id) => placeOf.has(id) && !hasAncestorIn(placeOf.get(id), chosen, parents)),
  };
}

/** 고른 항목을 targetId 폴더(null 이면 루트)로 옮길 때 실제로 자리가 바뀌는 것. 자기 자신이나 하위 폴더로는 못 옮긴다(null). */
export function movableInto(
  selection: TreeSelection,
  targetId: string | null,
  folders: FolderNode[],
  notes: NoteNode[],
): TreeSelection | null {
  const parents = new Map(folders.map((f) => [f.id, f.parent_id ?? null]));
  if (hasAncestorIn(targetId, new Set(selection.folderIds), parents)) return null;
  const placeOf = new Map(notes.map((n) => [n.id, n.folder_id ?? null]));
  const top = topLevelSelection(selection, folders, notes);
  return {
    folderIds: top.folderIds.filter((id) => parents.get(id) !== targetId),
    noteIds: top.noteIds.filter((id) => placeOf.get(id) !== targetId),
  };
}

/** "폴더 2개, 노트 5개" */
export function describeSelection({ noteIds, folderIds }: TreeSelection): string {
  return [
    folderIds.length > 0 ? `폴더 ${folderIds.length}개` : "",
    noteIds.length > 0 ? `노트 ${noteIds.length}개` : "",
  ].filter(Boolean).join(", ");
}
