// 열린 탭 목록을 들고 있고, 새로고침해도 이어지게 기억한다. 탭을 옮길 때 실제로 노트를 읽고
// 저장하는 일은 ./useNoteLoader 가 하고, 여기서는 그 결과에 맞춰 탭 상태만 바꾼다.
//
// 노트를 여는 중에는 탭을 먼저 옮겨 두고(move), 다 읽으면 확정(settle), 못 읽으면 되돌린다(rollback).

import { useCallback, useEffect, useRef, useState } from "react";
import { parseMemoLink } from "@/lib/appLinks";
import { currentNote, emptyTabs, forgetNotes, isScreen, parseTabs, revealNote, revealScreen, type NoteTabsState, type TabsUpdate } from "./noteTabs";

// 노트 제목·본문은 기기에 남기지 않는다. 탭 배치와 노트 id 만 적는다.
const STORAGE_KEY = "cloud_memo_tabs";

/** 이 창에서 쓰던 탭이 먼저고, 창을 새로 열었으면 마지막으로 쓰던 탭을 잇는다. */
function readStoredTabs(): NoteTabsState | null {
  try {
    return parseTabs(window.sessionStorage.getItem(STORAGE_KEY)) ?? parseTabs(window.localStorage.getItem(STORAGE_KEY));
  } catch {
    return null;
  }
}

/** 처음 보일 탭. 구글 로그인에서 돌아왔으면 캘린더를 연다 (docs/CALENDAR.md). 주소가 노트를 가리키면(@/lib/appLinks) 쓰던 탭은 그대로 두고 그 노트를 함께 연다. */
function initialTabs(): NoteTabsState {
  const stored = readStoredTabs() ?? emptyTabs();
  if (new URLSearchParams(window.location.search).has("calendar")) return revealScreen(stored, "view:calendar");
  const link = parseMemoLink(window.location.search);
  if (link.day) return revealScreen(stored, "view:calendar");
  return link.noteId || link.today ? revealNote(stored, link.noteId) : stored;
}

export function clearStoredTabs(): void {
  try {
    window.sessionStorage.removeItem(STORAGE_KEY);
    window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    /* noop */
  }
}

export function useNoteTabs() {
  const [tabs, setTabs] = useState<NoteTabsState>(initialTabs);
  const tabsRef = useRef(tabs);
  const settledRef = useRef(tabs);
  /** 서버에 있다고 확인했던 노트들. 여기 있다가 목록에서 사라지면 지워진 것이다. */
  const knownRef = useRef<ReadonlySet<string> | null>(null);

  useEffect(() => {
    try {
      const raw = JSON.stringify(tabs);
      window.sessionStorage.setItem(STORAGE_KEY, raw);
      window.localStorage.setItem(STORAGE_KEY, raw);
    } catch {
      /* 저장소를 못 쓰는 환경에서는 이번 창에서만 유지된다 */
    }
  }, [tabs]);

  const put = useCallback((next: NoteTabsState) => {
    tabsRef.current = next;
    setTabs(next);
  }, []);

  const move = useCallback((next: NoteTabsState) => put(next), [put]);

  const settle = useCallback(() => {
    settledRef.current = tabsRef.current;
  }, []);

  const rollback = useCallback(() => put(settledRef.current), [put]);

  /** 노트를 새로 열 필요가 없는 변경 (뒤에 있는 탭 닫기 등). 되돌릴 상태에도 같이 반영한다. */
  const patch = useCallback(
    (update: TabsUpdate) => {
      settledRef.current = update(settledRef.current);
      put(update(tabsRef.current));
    },
    [put],
  );

  /** 서버의 노트 목록을 받을 때마다: 그 사이 지워진 노트의 탭을 치운다. 보고 있는 노트는 여는 쪽이 처리한다. */
  const pruneDeleted = useCallback(
    (liveIds: ReadonlySet<string>) => {
      const known = knownRef.current ?? new Set(tabsRef.current.tabs.flatMap((tab) => tab.history).filter((id) => !isScreen(id)));
      knownRef.current = liveIds;
      const shown = new Set([currentNote(tabsRef.current), currentNote(settledRef.current)]);
      const gone = new Set([...known].filter((id) => !liveIds.has(id) && !shown.has(id)));
      if (gone.size > 0) patch((state) => forgetNotes(state, gone));
    },
    [patch],
  );

  return { tabs, tabsRef, move, settle, rollback, patch, pruneDeleted };
}

export type NoteTabsControl = ReturnType<typeof useNoteTabs>;
