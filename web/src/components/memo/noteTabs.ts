// 노트 탭의 상태와 계산 (React·DOM 없음). 탭마다 지나온 노트 기록이 있어 앞뒤로 이동한다.
// 화면에는 언제나 탭이 하나 이상 있고, 빈 탭은 아직 노트를 고르지 않은 "새 탭"이다.

export type NoteTab = {
  id: string;
  /** 이 탭에서 연 노트 id 들. 비어 있으면 새 탭. */
  history: string[];
  /** history 안의 현재 위치. */
  index: number;
};

/**
 * 노트가 아닌 화면과 그 탭 이름. 기록에는 노트 id 와 똑같이 들어가 앞뒤로 오간다.
 * 본문 자리에 뜨는 화면을 새로 만들면 여기에 더한다. 그래야 탭이 "새 탭" 이 아니라 그 이름으로 보인다.
 */
export const SCREENS = { "view:calendar": "캘린더", "view:todos": "할 일", "view:graph": "그래프 뷰" } as const;
export type Screen = keyof typeof SCREENS;

export function isScreen(entry: string | null): entry is Screen {
  return entry !== null && Object.hasOwn(SCREENS, entry);
}

export type NoteTabsState = { tabs: NoteTab[]; activeId: string };

export type TabsUpdate = (state: NoteTabsState) => NoteTabsState;

const MAX_HISTORY = 50;

let lastTabNumber = 0;

function makeTab(noteId: string | null, taken: NoteTab[] = []): NoteTab {
  do lastTabNumber += 1;
  while (taken.some((tab) => tab.id === `t${lastTabNumber}`));
  return { id: `t${lastTabNumber}`, history: noteId ? [noteId] : [], index: 0 };
}

export function emptyTabs(): NoteTabsState {
  const tab = makeTab(null);
  return { tabs: [tab], activeId: tab.id };
}

/** 이 탭이 보여 주는 것: 노트 id 나 화면, 새 탭이면 null. */
function tabEntry(tab: NoteTab): string | null {
  return tab.history[tab.index] ?? null;
}

/** 이 탭이 보여 주는 노트. 새 탭과 화면은 null. */
export function tabNote(tab: NoteTab): string | null {
  const entry = tabEntry(tab);
  return isScreen(entry) ? null : entry;
}

/** 이 탭이 보여 주는 화면. 노트나 새 탭이면 null. */
export function tabScreen(tab: NoteTab): Screen | null {
  const entry = tabEntry(tab);
  return isScreen(entry) ? entry : null;
}

export function activeTab(state: NoteTabsState): NoteTab {
  return state.tabs.find((tab) => tab.id === state.activeId) ?? state.tabs[0];
}

/** 지금 탭이 보여 줘야 하는 노트. 새 탭이나 화면이면 null. */
export function currentNote(state: NoteTabsState): string | null {
  return tabNote(activeTab(state));
}

function replaceActive(state: NoteTabsState, next: NoteTab): NoteTabsState {
  return { ...state, tabs: state.tabs.map((tab) => (tab.id === next.id ? next : tab)) };
}

/** 앱 바깥에서 고른 노트를 보인다: 이미 보고 있는 탭이 있으면 그 탭, 없으면 새 탭 (noteId 가 null 이면 빈 탭). */
export function revealNote(state: NoteTabsState, noteId: string | null): NoteTabsState {
  return reveal(state, noteId);
}

/** 화면을 보인다: 이미 연 탭이 있으면 그 탭, 새 탭에 있으면 그 자리, 아니면 새 탭. */
export function revealScreen(state: NoteTabsState, screen: Screen): NoteTabsState {
  return reveal(state, screen);
}

/** 보던 화면을 닫고 열기 전 자리로: 이 탭에서 앞서 보던 노트, 없으면 왼쪽 탭 (화면은 보던 탭 오른쪽에 열린다). */
export function leaveScreen(state: NoteTabsState): NoteTabsState {
  if (canStep(state, -1)) return stepHistory(state, -1);
  const left = state.tabs[state.tabs.indexOf(activeTab(state)) - 1];
  const next = closeTab(state, state.activeId);
  return left ? { ...next, activeId: left.id } : next;
}

function reveal(state: NoteTabsState, entry: string | null): NoteTabsState {
  const shown = state.tabs.find((tab) => tabEntry(tab) === entry);
  if (shown) return { ...state, activeId: shown.id };
  return entry && tabEntry(activeTab(state)) === null ? visitNote(state, entry) : openTab(state, entry);
}

/** 지금 탭에서 노트를 연다. 앞으로 갈 기록은 브라우저처럼 버린다. */
export function visitNote(state: NoteTabsState, noteId: string): NoteTabsState {
  const tab = activeTab(state);
  if (tabEntry(tab) === noteId) return state;
  const history = [...tab.history.slice(0, tab.index + 1), noteId].slice(-MAX_HISTORY);
  return replaceActive(state, { ...tab, history, index: history.length - 1 });
}

/** 지금 탭 바로 오른쪽에 탭을 만들고 그 탭으로 옮긴다. */
export function openTab(state: NoteTabsState, noteId: string | null): NoteTabsState {
  const tab = makeTab(noteId, state.tabs);
  const at = state.tabs.indexOf(activeTab(state)) + 1;
  return { tabs: [...state.tabs.slice(0, at), tab, ...state.tabs.slice(at)], activeId: tab.id };
}

export function activateTab(state: NoteTabsState, tabId: string): NoteTabsState {
  return state.tabs.some((tab) => tab.id === tabId) ? { ...state, activeId: tabId } : state;
}

/** 옆 탭으로 (끝에서는 반대쪽 끝으로). */
export function cycleTab(state: NoteTabsState, delta: 1 | -1): NoteTabsState {
  const at = state.tabs.indexOf(activeTab(state));
  return { ...state, activeId: state.tabs[(at + delta + state.tabs.length) % state.tabs.length].id };
}

/** 보던 탭을 닫으면 오른쪽 탭, 없으면 왼쪽 탭으로 간다. 마지막 탭을 닫으면 새 탭이 남는다. */
export function closeTab(state: NoteTabsState, tabId: string): NoteTabsState {
  const at = state.tabs.findIndex((tab) => tab.id === tabId);
  if (at < 0) return state;
  const tabs = state.tabs.filter((tab) => tab.id !== tabId);
  if (tabs.length === 0) return emptyTabs();
  return { tabs, activeId: state.activeId === tabId ? tabs[Math.min(at, tabs.length - 1)].id : state.activeId };
}

export function canStep(state: NoteTabsState, delta: 1 | -1): boolean {
  const tab = activeTab(state);
  return tab.history[tab.index + delta] !== undefined;
}

/** 지금 탭의 기록에서 뒤로(-1)·앞으로(1). */
export function stepHistory(state: NoteTabsState, delta: 1 | -1): NoteTabsState {
  if (!canStep(state, delta)) return state;
  const tab = activeTab(state);
  return replaceActive(state, { ...tab, index: tab.index + delta });
}

/** 노트의 id 가 바뀌었다 (오프라인에서 만든 오늘 노트가 서버의 것과 합쳐짐). */
export function replaceNote(state: NoteTabsState, from: string, to: string): NoteTabsState {
  if (!state.tabs.some((tab) => tab.history.includes(from))) return state;
  return { ...state, tabs: state.tabs.map((tab) => ({ ...tab, history: tab.history.map((id) => (id === from ? to : id)) })) };
}

/** 지워진 노트를 모든 기록에서 빼고, 그 노트를 보여 주던 탭은 닫는다. */
export function forgetNotes(state: NoteTabsState, gone: ReadonlySet<string>): NoteTabsState {
  if (!state.tabs.some((tab) => tab.history.some((id) => gone.has(id)))) return state;
  let next = state;
  for (const tab of state.tabs) {
    const shown = tabNote(tab);
    if (shown && gone.has(shown)) next = closeTab(next, tab.id);
  }
  const tabs = next.tabs.map((tab) => {
    const history: string[] = [];
    let index = 0;
    tab.history.forEach((id, i) => {
      if (!gone.has(id) && history[history.length - 1] !== id) history.push(id);
      if (i === tab.index) index = Math.max(0, history.length - 1);
    });
    return { ...tab, history, index };
  });
  return { ...next, tabs };
}

/** 저장해 둔 탭을 읽는다. 모양이 맞지 않으면 null. */
export function parseTabs(raw: string | null): NoteTabsState | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as NoteTabsState;
    const ok =
      Array.isArray(value.tabs) &&
      value.tabs.length > 0 &&
      value.tabs.every(
        (tab) =>
          typeof tab.id === "string" &&
          Array.isArray(tab.history) &&
          tab.history.every((id) => typeof id === "string") &&
          Number.isInteger(tab.index) &&
          tab.index >= 0 &&
          tab.index < Math.max(1, tab.history.length),
      ) &&
      new Set(value.tabs.map((tab) => tab.id)).size === value.tabs.length &&
      value.tabs.some((tab) => tab.id === value.activeId);
    return ok ? { tabs: value.tabs, activeId: value.activeId } : null;
  } catch {
    return null;
  }
}
