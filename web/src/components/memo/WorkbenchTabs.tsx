// 본문 위의 탭 줄과 뒤로·앞으로 버튼. props 만 받는 표시용. 상태는 ./useNoteTabs.
// 작은 화면에서는 탭이 둘 이상일 때만 줄을 보이고, 뒤로·앞으로 버튼도 이 줄에 둔다.

import { useEffect, useRef, type ReactElement, type ReactNode } from "react";
import { IconArchive, IconArrowLeft, IconArrowRight, IconPlus, IconX } from "./Icons";
import { SCREENS, tabNote, tabScreen, type NoteTabsState } from "./noteTabs";

const STEP_BUTTON =
  "grid h-7 w-7 shrink-0 place-items-center rounded hover:bg-black/5 hover:text-ink-900 disabled:pointer-events-none disabled:opacity-30 touch:h-11 touch:w-11";

export function HistoryButtons({
  canGoBack,
  canGoForward,
  onStep,
}: {
  canGoBack: boolean;
  canGoForward: boolean;
  onStep: (delta: 1 | -1) => void;
}): ReactElement {
  return (
    <span className="flex shrink-0 items-center">
      <button type="button" title="뒤로 (Ctrl+Alt+←)" aria-label="뒤로" disabled={!canGoBack} onClick={() => onStep(-1)} className={STEP_BUTTON}>
        <IconArrowLeft size={15} />
      </button>
      <button type="button" title="앞으로 (Ctrl+Alt+→)" aria-label="앞으로" disabled={!canGoForward} onClick={() => onStep(1)} className={STEP_BUTTON}>
        <IconArrowRight size={15} />
      </button>
    </span>
  );
}

// 열린 탭은 아래 가로선을 덮고, 양옆 아래 모서리가 바깥으로 휘어 노트 바탕과 이어진다 (옵시디언과 같은 모양).
// 휘는 조각은 막대 색 네모의 한 모서리를 둥글리고, 그 바깥을 노트 색 그림자로 채운 것이다.
const FLARE =
  "before:pointer-events-none before:absolute before:bottom-0 before:-left-2 before:h-2 before:w-2 before:rounded-br-lg before:border-b before:border-r before:border-ink-900/10 before:bg-ribbon before:shadow-[3px_3px_0_0_rgb(var(--surface,255_255_255))] " +
  "after:pointer-events-none after:absolute after:bottom-0 after:-right-2 after:h-2 after:w-2 after:rounded-bl-lg after:border-b after:border-l after:border-ink-900/10 after:bg-ribbon after:shadow-[-3px_3px_0_0_rgb(var(--surface,255_255_255))]";
const ACTIVE_TAB = `z-[1] rounded-t-lg border border-b-0 border-ink-900/10 bg-white text-ink-900 ${FLARE}`;
// 열리지 않은 탭은 이름만 보이고, 마우스를 올리면 가로선 위에 뜬 바탕이 나온다.
const IDLE_TAB =
  "isolate border border-b-0 border-transparent before:absolute before:inset-x-0.5 before:bottom-1 before:top-0 before:-z-[1] before:rounded-md hover:before:bg-black/5";

type Props = {
  state: NoteTabsState;
  titleOf: (noteId: string) => string | undefined;
  isArchived: (noteId: string) => boolean;
  historyButtons: ReactNode;
  onSelect: (tabId: string) => void;
  onClose: (tabId: string) => void;
  onNewTab: () => void;
};

export function WorkbenchTabs({ state, titleOf, isArchived, historyButtons, onSelect, onClose, onNewTab }: Props): ReactElement {
  const activeRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // scrollIntoView 는 바깥 화면까지 밀 수 있어 탭 줄만 직접 움직인다.
    const tab = activeRef.current;
    const strip = tab?.parentElement;
    if (!tab || !strip) return;
    const [box, view] = [tab.getBoundingClientRect(), strip.getBoundingClientRect()];
    if (box.left < view.left) strip.scrollLeft -= view.left - box.left;
    else if (box.right > view.right) strip.scrollLeft += box.right - view.right;
  }, [state.activeId, state.tabs.length]);

  return (
    <nav
      aria-label="열린 탭"
      // 왼쪽 막대, 사이드바 검색칸, 오른쪽 패널의 첫 줄과 높이가 같아야 가로선이 한 줄로 이어진다.
      className={`relative flex h-10 shrink-0 items-end bg-ribbon text-ink-900/60 after:pointer-events-none after:absolute after:inset-x-0 after:bottom-0 after:h-px after:bg-ink-900/10 touch:h-[52px] ${
        state.tabs.length > 1 ? "" : "compact:hidden"
      }`}
    >
      <span className="hidden self-center compact:flex">{historyButtons}</span>
      <div className="relative z-[1] flex h-full min-w-0 items-end gap-0.5 overflow-x-auto px-2 pt-1 [scrollbar-width:none]">
        {state.tabs.map((tab) => {
          const noteId = tabNote(tab);
          const screen = tabScreen(tab);
          const label = noteId ? titleOf(noteId) || "무제 노트" : screen ? SCREENS[screen] : "새 탭";
          const archived = !!noteId && isArchived(noteId);
          const active = tab.id === state.activeId;
          return (
            <div
              key={tab.id}
              ref={active ? activeRef : undefined}
              // 가운데 버튼으로 닫기. mousedown 을 막지 않으면 자동 스크롤이 켜진다.
              onMouseDown={(ev) => {
                if (ev.button === 1) ev.preventDefault();
              }}
              onAuxClick={(ev) => {
                if (ev.button !== 1) return;
                ev.preventDefault();
                onClose(tab.id);
              }}
              className={`group relative flex h-full w-[180px] min-w-[96px] shrink items-center text-[13px] ${
                active ? ACTIVE_TAB : IDLE_TAB
              }`}
            >
              <button
                type="button"
                title={archived ? `${label} (아카이브된 노트)` : label}
                aria-current={active ? "page" : undefined}
                onClick={() => onSelect(tab.id)}
                className="h-full min-w-0 flex-1 truncate pl-3 text-left focus-visible:-outline-offset-2"
              >
                {archived ? <span className="mr-1.5 inline-block align-[-2px] text-amber-700"><IconArchive size={13} /></span> : null}
                {label}
              </button>
              <button
                type="button"
                title="탭 닫기"
                aria-label={`${label} 탭 닫기`}
                onClick={() => onClose(tab.id)}
                // 좁은 탭에서 이름이 더 보이도록, 뒤에 있는 탭은 마우스를 올렸을 때만 자리를 차지한다.
                className={`mr-1 h-5 w-5 shrink-0 place-items-center rounded hover:bg-black/10 touch:grid touch:h-11 touch:w-11 ${
                  active ? "grid" : "hidden group-hover:grid"
                }`}
              >
                <IconX size={12} />
              </button>
            </div>
          );
        })}
      </div>
      <button
        type="button"
        title="새 탭"
        aria-label="새 탭"
        onClick={onNewTab}
        className="mr-1 grid h-7 w-7 shrink-0 place-items-center self-center rounded hover:bg-black/5 hover:text-ink-900 touch:h-11 touch:w-11"
      >
        <IconPlus size={15} />
      </button>
    </nav>
  );
}
