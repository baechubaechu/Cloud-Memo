// 탭 동작: 새 탭, 고르기, 닫기, 앞뒤 이동과 단축키. 노트를 읽고 저장하는 일은 goToTabs 가 한다.

import { useEffect } from "react";
import type { NoteDetail } from "@/lib/api";
import { activateTab, canStep, closeTab, cycleTab, openTab, stepHistory, type TabsUpdate } from "./noteTabs";
import type { NoteTabsControl } from "./useNoteTabs";
import { useStableHandlers } from "./useStableHandlers";

type Options = {
  tabs: NoteTabsControl;
  goToTabs: (update: TabsUpdate) => Promise<void>;
  activeNoteId: string | undefined;
  activeNote: NoteDetail | undefined;
  /** 대화상자나 명령 팔레트가 떠 있으면 단축키를 쓰지 않는다. */
  suspended: boolean;
};

export function useTabActions({ tabs, goToTabs, activeNoteId, activeNote, suspended }: Options) {
  const { tabsRef, patch } = tabs;

  const actions = useStableHandlers({
    open: () => void goToTabs((state) => openTab(state, null)),
    openNote: (id: string) => void goToTabs((state) => openTab(state, id)),
    select: (tabId: string) => {
      // 지금 탭이라도 노트를 읽지 못한 상태(오프라인으로 시작)면 다시 연다.
      if (tabId === tabsRef.current.activeId && activeNote?.id === activeNoteId && activeNote) return;
      void goToTabs((state) => activateTab(state, tabId));
    },
    close: (tabId: string) => {
      if (tabId === tabsRef.current.activeId) void goToTabs((state) => closeTab(state, tabId));
      else patch((state) => closeTab(state, tabId));
    },
    closeCurrent: () => void goToTabs((state) => closeTab(state, state.activeId)),
    step: (delta: 1 | -1) => {
      if (canStep(tabsRef.current, delta)) void goToTabs((state) => stepHistory(state, delta));
    },
    cycle: (delta: 1 | -1) => {
      if (tabsRef.current.tabs.length > 1) void goToTabs((state) => cycleTab(state, delta));
    },
  });

  // Ctrl+T·Ctrl+W·Ctrl+Tab 은 브라우저 창에서는 브라우저가 가져가고, 앱으로 설치한 창에서만 여기로 온다.
  useEffect(() => {
    const onKeyDown = (ev: KeyboardEvent) => {
      if (suspended || ev.isComposing || ev.keyCode === 229 || !(ev.ctrlKey || ev.metaKey)) return;
      let run: (() => void) | null = null;
      if (ev.altKey) {
        if (ev.shiftKey) return;
        if (ev.code === "ArrowLeft") run = () => actions.step(-1);
        else if (ev.code === "ArrowRight") run = () => actions.step(1);
      } else if (ev.code === "Tab") run = () => actions.cycle(ev.shiftKey ? -1 : 1);
      else if (ev.shiftKey) return;
      else if (ev.code === "KeyT") {
        // 본문을 쓰는 중에는 시간 넣기다 (./editorFormat).
        if ((ev.target as HTMLElement | null)?.closest?.(".cm-content")) return;
        run = actions.open;
      }
      else if (ev.code === "KeyW") run = actions.closeCurrent;
      if (!run) return;
      ev.preventDefault();
      ev.stopPropagation();
      if (!ev.repeat) run();
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, [actions, suspended]);

  return actions;
}
