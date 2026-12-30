// 사이드바 노트 정렬. 옵시디언처럼 폴더는 늘 노트보다 위에 있고 이름으로만 정렬한다 (이름 역순이면 폴더도 역순).

import type { NoteListItem } from "@/lib/api";
import { compareName } from "./utils";

export type NoteSort = "name-asc" | "name-desc" | "updated-desc" | "updated-asc" | "created-desc" | "created-asc";

export const DEFAULT_NOTE_SORT: NoteSort = "name-asc";

export const NOTE_SORTS: Array<{ value: NoteSort; label: string; divider?: boolean }> = [
  { value: "name-asc", label: "이름 (가나다순)" },
  { value: "name-desc", label: "이름 (가나다 역순)" },
  { value: "updated-desc", label: "수정 날짜 (최신순)", divider: true },
  { value: "updated-asc", label: "수정 날짜 (오래된 순)" },
  { value: "created-desc", label: "생성 날짜 (최신순)", divider: true },
  { value: "created-asc", label: "생성 날짜 (오래된 순)" },
];

export function parseNoteSort(value: string | null): NoteSort {
  return NOTE_SORTS.find((item) => item.value === value)?.value ?? DEFAULT_NOTE_SORT;
}

type SortableNote = Pick<NoteListItem, "id" | "title" | "created_at" | "updated_at">;

/** 정렬한 새 배열. 날짜가 같으면 이름순이다. */
export function sortNotes<T extends SortableNote>(notes: T[], sort: NoteSort): T[] {
  const byName = (a: T, b: T) => compareName(a.title || "", b.title || "") || a.id.localeCompare(b.id);
  if (sort === "name-asc") return [...notes].sort(byName);
  if (sort === "name-desc") return [...notes].sort((a, b) => byName(b, a));
  const field = sort.startsWith("updated") ? "updated_at" : "created_at";
  const direction = sort.endsWith("desc") ? -1 : 1;
  // 서버와 기기가 만든 시각은 표기가 달라서 글자로 비교하지 않는다.
  return notes
    .map((note) => ({ note, time: Date.parse(note[field]) || 0 }))
    .sort((a, b) => (a.time - b.time) * direction || byName(a.note, b.note))
    .map((item) => item.note);
}
