// 왼쪽 세로 아이콘 막대 (작은 화면에서는 서랍 안에서 이름과 함께): 사이드바 접기, 새 노트, 오늘 노트, 목록 모드(전체·즐겨찾기·아카이브·휴지통),
// 템플릿 관리, AI 연결, 단축키, 계정, 로그아웃. props 만 받는 표시용. Workbench 에서 분리.

import type { ReactElement } from "react";
import { IconArchive, IconBell, IconCalendar, IconCalendarMonth, IconChecklist, IconFile, IconGraph, IconKeyboard, IconLink, IconList, IconLogOut, IconPlus, IconSearch, IconSidebarToggle, IconStar, IconTrash, IconUser } from "./Icons";
import { ThemeButton } from "./ThemeButton";
import type { Screen } from "./noteTabs";
import type { ListMode } from "./workbenchTypes";

const RIBBON_MODES: Record<ListMode, { label: string; Icon: typeof IconList }> = {
  active: { label: "전체", Icon: IconList },
  favorite: { label: "즐겨찾기", Icon: IconStar },
  archive: { label: "아카이브", Icon: IconArchive },
  trash: { label: "휴지통", Icon: IconTrash },
};

// 작은 화면에서는 툴팁을 볼 수 없으므로 아이콘 아래에 이름을 적는다.
const BUTTON =
  "grid h-8 w-8 shrink-0 place-items-center rounded-md touch:h-11 touch:w-11 compact:flex compact:h-[52px] compact:w-full compact:flex-col compact:justify-center compact:gap-1";
const LABEL = "hidden text-[11px] leading-none compact:block";

type Props = {
  sidebarCollapsed: boolean;
  onToggleSidebar: () => void;
  /** 검색 중에는 새 노트를 만들지 않는다. */
  newNoteDisabled: boolean;
  onNewNote: () => void;
  onOpenToday: () => void;
  /** 지금 탭이 보여 주는, 노트가 아닌 화면. */
  screen: Screen | null;
  onOpenScreen: (screen: Screen) => void;
  todayShortcut: string;
  mode: ListMode;
  onModeChange: (mode: ListMode) => void;
  onOpenTemplates: () => void;
  onOpenAgents: () => void;
  onOpenShortcuts: () => void;
  /** 스스로 알리는 앱(Windows, 안드로이드) 안에서는 없다. */
  onOpenReminders?: () => void;
  onOpenQuick: () => void;
  /** 단축키(Ctrl+K)를 쓸 수 없는 터치 기기용. */
  onOpenPalette: () => void;
  onOpenAccount: () => void;
  onLogout: () => void;
};

export function WorkbenchRibbon(props: Props): ReactElement {
  const { sidebarCollapsed, onToggleSidebar, newNoteDisabled, onNewNote, mode, onModeChange, onOpenTemplates, onOpenAgents, onOpenShortcuts, onOpenReminders, onOpenToday, todayShortcut, screen, onOpenScreen, onOpenQuick, onOpenPalette, onOpenAccount, onLogout } = props;
  const modeButton = (key: ListMode) => {
    const { label, Icon } = RIBBON_MODES[key];
    return (
      <button
        type="button"
        title={label}
        aria-label={label}
        onClick={() => onModeChange(key)}
        className={`${BUTTON} ${mode === key ? "bg-black/10 text-ink-900" : "hover:bg-black/5 hover:text-ink-900"}`}
      >
        <Icon size={16} /><span className={LABEL}>{label}</span>
      </button>
    );
  };
  // 버튼 순서는 사용자가 정한 것.
  return (
    <div className="flex h-full w-11 flex-col items-center gap-1 overflow-y-auto border-r compact:w-[68px] compact:shrink-0 compact:gap-0 border-ink-900/10 bg-ribbon pb-2 text-ink-900/55 compact:pt-2">
      <div className="flex h-10 w-full shrink-0 items-center justify-center border-b border-ink-900/10 touch:h-[52px] compact:h-auto compact:border-b-0">
      <button
        type="button"
        title={sidebarCollapsed ? "사이드바 펼치기" : "사이드바 접기"}
        aria-label={sidebarCollapsed ? "사이드바 펼치기" : "사이드바 접기"}
        onClick={onToggleSidebar}
        className={`${BUTTON} hover:bg-black/5 hover:text-ink-900`}
      >
        <IconSidebarToggle size={16} /><span className={LABEL}>{sidebarCollapsed ? "펼치기" : "접기"}</span>
      </button>
      </div>
      <div className="my-1 hidden h-[1px] w-6 bg-ink-900/10 compact:block" />
      {/* PC 에서는 새 노트가 사이드바 위와 빈 탭에 있어서 숨긴다. 키보드가 없는 기기와 서랍에서만 보인다. */}
      <div className="hidden touch:contents compact:contents">
        <button
          type="button"
          title="새 노트"
          aria-label="새 노트"
          disabled={newNoteDisabled}
          onClick={onNewNote}
          className={`${BUTTON} hover:bg-black/5 hover:text-ink-900 disabled:opacity-30`}
        >
          <IconPlus size={16} /><span className={LABEL}>새 노트</span>
        </button>
      </div>
      <button
        type="button"
        title="빠른 전환기 (Ctrl+O)"
        aria-label="빠른 전환기"
        onClick={onOpenQuick}
        className={`${BUTTON} hover:bg-black/5 hover:text-ink-900`}
      >
        <IconSearch size={16} /><span className={LABEL}>빠른 전환기</span>
      </button>
      {modeButton("active")}
      {modeButton("favorite")}
      {modeButton("archive")}
      <button
        type="button"
        title={todayShortcut ? `오늘 노트 열기 (${todayShortcut})` : "오늘 노트 열기"}
        aria-label="오늘 노트 열기"
        onClick={onOpenToday}
        className={`${BUTTON} hover:bg-black/5 hover:text-ink-900`}
      >
        <IconCalendar size={16} /><span className={LABEL}>오늘 노트</span>
      </button>
      <button
        type="button"
        title="캘린더"
        aria-label="캘린더"
        aria-current={screen === "view:calendar" ? "page" : undefined}
        onClick={() => onOpenScreen("view:calendar")}
        className={`${BUTTON} ${screen === "view:calendar" ? "bg-black/10 text-ink-900" : "hover:bg-black/5 hover:text-ink-900"}`}
      >
        <IconCalendarMonth size={16} /><span className={LABEL}>캘린더</span>
      </button>
      <button
        type="button"
        title="할 일"
        aria-label="할 일"
        aria-current={screen === "view:todos" ? "page" : undefined}
        onClick={() => onOpenScreen("view:todos")}
        className={`${BUTTON} ${screen === "view:todos" ? "bg-black/10 text-ink-900" : "hover:bg-black/5 hover:text-ink-900"}`}
      >
        <IconChecklist size={16} /><span className={LABEL}>할 일</span>
      </button>
      <button
        type="button"
        title="그래프 보기"
        aria-label="그래프 보기"
        aria-current={screen === "view:graph" ? "page" : undefined}
        onClick={() => onOpenScreen("view:graph")}
        className={`${BUTTON} ${screen === "view:graph" ? "bg-black/10 text-ink-900" : "hover:bg-black/5 hover:text-ink-900"}`}
      >
        <IconGraph size={16} /><span className={LABEL}>그래프</span>
      </button>
      <button type="button" title="노트 템플릿" aria-label="노트 템플릿" onClick={onOpenTemplates} className={`${BUTTON} hover:bg-black/5 hover:text-ink-900`}><IconFile size={16} /><span className={LABEL}>템플릿</span></button>
      <button type="button" title="단축키" aria-label="단축키" onClick={onOpenShortcuts} className={`${BUTTON} hover:bg-black/5 hover:text-ink-900`}><IconKeyboard size={16} /><span className={LABEL}>단축키</span></button>
      {onOpenReminders ? <button type="button" title="할 일 알림" aria-label="할 일 알림" onClick={onOpenReminders} className={`${BUTTON} hover:bg-black/5 hover:text-ink-900`}><IconBell size={16} /><span className={LABEL}>알림</span></button> : null}
      <button type="button" title="AI 연결" aria-label="AI 연결" onClick={onOpenAgents} className={`${BUTTON} hover:bg-black/5 hover:text-ink-900`}><IconLink size={16} /><span className={LABEL}>AI 연결</span></button>
      <button type="button" aria-label="명령 찾기" onClick={onOpenPalette} className={`${BUTTON} hidden touch:grid`}>
        <IconSearch size={16} /><span className={LABEL}>명령</span>
      </button>
      {modeButton("trash")}
      <ThemeButton className={`${BUTTON} mt-auto hover:bg-black/5 hover:text-ink-900`} labelClassName={LABEL} />
      <button type="button" title="계정" aria-label="계정" onClick={onOpenAccount} className={`${BUTTON} hover:bg-black/5 hover:text-ink-900`}><IconUser size={16} /><span className={LABEL}>계정</span></button>
      <button
        type="button"
        title="로그아웃"
        aria-label="로그아웃"
        onClick={onLogout}
        className={`${BUTTON} hover:bg-black/5 hover:text-ink-900`}
      >
        <IconLogOut size={16} /><span className={LABEL}>로그아웃</span>
      </button>
    </div>
  );
}
