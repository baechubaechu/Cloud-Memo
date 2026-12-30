// 고른 노트 정렬을 기기마다 기억한다.

import { useCallback, useState } from "react";
import { DEFAULT_NOTE_SORT, parseNoteSort, type NoteSort } from "./noteSort";

const KEY = "cloud_memo_note_sort";

function read(): NoteSort {
  try {
    return parseNoteSort(window.localStorage.getItem(KEY));
  } catch {
    return DEFAULT_NOTE_SORT;
  }
}

export function useNoteSort(): { noteSort: NoteSort; setNoteSort: (sort: NoteSort) => void } {
  // Workbench 는 로그인한 뒤 브라우저에서만 그려진다.
  const [noteSort, setSort] = useState(() => (typeof window === "undefined" ? DEFAULT_NOTE_SORT : read()));
  const setNoteSort = useCallback((sort: NoteSort) => {
    setSort(sort);
    try {
      window.localStorage.setItem(KEY, sort);
    } catch {
      /* 저장하지 못하면 이번에만 바뀐다. */
    }
  }, []);
  return { noteSort, setNoteSort };
}
