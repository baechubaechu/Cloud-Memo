// 명령 팔레트 (Ctrl+K) 와 본문 슬래시(`/`) 메뉴에 뜨는 커맨드 정의를 모아둔다.
// MemoWorkbench 안에 인라인으로 두면 1500줄짜리 함수 본문의 가독성이 망가지고,
// 새로운 커맨드를 추가할 때마다 컴포넌트 본문이 부풀어서 분리한다.
//
// 핵심 설계:
//  - 두 빌더 함수는 모두 "deps" 객체 하나만 받아 배열을 반환하는 순수 함수다.
//  - state 와 핸들러의 소유는 여전히 MemoWorkbench 가 가지고, 호출 시점에
//    그대로 deps 로 넘긴다 (값/참조 변경이 잦아 useMemo 캐싱은 의미가 작음).
//  - todayNoteTitle 같은 가벼운 헬퍼는 빌더 안에서 직접 호출.
//  - 추후 단축키나 라벨이 늘어나면 같은 파일에 정의를 늘려가면 된다.

import { type Dispatch, type RefObject, type SetStateAction } from "react";
import type { RightPanelKind } from "./WorkbenchRightPanel";
import { timeText, type FormatCommand } from "./editorFormat";
import { toggleTheme } from "@/lib/theme";
import { newNoteShortcut, todayNoteTitle } from "./workbenchHelpers";
import type { AppCommand, SlashCommand } from "./workbenchTypes";

/** `appCommands` 빌더가 필요로 하는 외부 의존성. */
export type AppCommandDeps = {
  activeNoteId: string | undefined;
  drawingMode: boolean;
  rightPanel: RightPanelKind | null;
  setRightPanel: (next: RightPanelKind | null) => void;
  setDrawingMode: Dispatch<SetStateAction<boolean>>;
  setSidebarCollapsed: (next: boolean) => void;
  imageInputRef: RefObject<HTMLInputElement | null>;
  searchInputRef: RefObject<HTMLInputElement | null>;
  handleNewNote: () => void | Promise<void>;
  handleOpenTodayNote: () => unknown;
  openNewTab: () => void;
  closeCurrentTab: () => void;
  openCalendar: () => void;
  openGraph: () => void;
  openShortcuts: () => void;
  openQuickOpen: () => void;
  /** 본문에 쓸 수 있는 상태인지. */
  canWrite: boolean;
  format: (command: FormatCommand) => void;
  handleExport: () => void | Promise<void>;
  liveEditor: boolean;
  toggleLiveEditor: () => void;
  reading: boolean;
  toggleReading: () => void;
  /** 인쇄 창이 없는 기기에서는 undefined. */
  printNote: (() => void) | undefined;
};

const FORMATS: Array<Omit<AppCommand, "run"> & { command: FormatCommand }> = [
  { id: "insert-date", command: "date", title: "날짜 넣기", description: "커서 자리에 오늘 날짜", shortcut: "Ctrl+D", keywords: "date today 오늘" },
  { id: "insert-time", command: "time", title: "시간 넣기", description: "커서 자리에 지금 시각", shortcut: "Ctrl+T", keywords: "time now 시각 지금" },
  { id: "bold", command: "bold", title: "굵게", description: "고른 글을 굵게 하거나 되돌리기", shortcut: "Ctrl+B", keywords: "bold strong 서식" },
  { id: "italic", command: "italic", title: "기울임", description: "고른 글을 기울이거나 되돌리기", shortcut: "Ctrl+I", keywords: "italic 서식 기울이기" },
  { id: "toggle-checklist", command: "checklist", title: "체크박스 바꾸기", description: "지금 줄을 체크박스로, 체크박스면 끝냄 표시", shortcut: "Ctrl+L", keywords: "todo checklist checkbox 할일 체크리스트" },
];

export function buildAppCommands(deps: AppCommandDeps): AppCommand[] {
  const {
    activeNoteId,
    drawingMode,
    rightPanel,
    setRightPanel,
    setDrawingMode,
    setSidebarCollapsed,
    imageInputRef,
    searchInputRef,
    handleNewNote,
    handleOpenTodayNote,
    openCalendar,
    openGraph,
    openShortcuts,
    openQuickOpen,
    canWrite,
    format,
    openNewTab,
    closeCurrentTab,
    handleExport,
    liveEditor,
    toggleLiveEditor,
    reading,
    toggleReading,
    printNote,
  } = deps;
  return [
    {
      id: "quick-open",
      title: "빠른 전환기",
      description: "최근 노트를 보고, 몇 글자로 찾아 열거나 새로 만들기",
      shortcut: "Ctrl+O",
      keywords: "open quick switcher 이름으로 노트 찾기 열기 최근 파일 이동",
      run: openQuickOpen,
    },
    {
      id: "new-note",
      title: "새 노트",
      description: "",
      shortcut: newNoteShortcut(),
      keywords: "new note 새노트",
      run: () => void handleNewNote(),
    },
    {
      id: "today-note",
      title: "오늘 노트 열기",
      description: "오늘 노트를 열거나 새로 만들기",
      keywords: "daily today 오늘 데일리 날짜",
      run: () => void handleOpenTodayNote(),
    },
    {
      id: "calendar",
      title: "캘린더 열기",
      description: "월간 달력에서 데일리 노트, 할 일, 구글 일정 보기",
      keywords: "calendar schedule 캘린더 달력 일정 구글",
      run: openCalendar,
    },
    {
      id: "graph",
      title: "그래프 보기",
      description: "모든 노트와 노트 사이의 링크를 탭에서 보기",
      keywords: "graph view network 그래프 연결 지도 링크",
      run: openGraph,
    },
    {
      id: "toggle-theme",
      title: "밝은 화면·어두운 화면 바꾸기",
      description: "지금과 반대쪽으로 바꾸기",
      keywords: "dark light theme 다크 모드 라이트 어둡게 밝게 테마",
      run: toggleTheme,
    },
    {
      id: "shortcuts",
      title: "단축키 설정",
      description: "명령, 노트, 템플릿의 단축키 정하기",
      keywords: "shortcut hotkey keyboard 단축키 설정",
      run: openShortcuts,
    },
    {
      id: "new-tab",
      title: "새 탭",
      description: "보던 노트를 그대로 두고 빈 탭 열기",
      keywords: "new tab 새탭 탭",
      run: openNewTab,
    },
    {
      id: "close-tab",
      title: "지금 탭 닫기",
      description: "노트는 지워지지 않습니다",
      keywords: "close tab 탭 닫기",
      run: closeCurrentTab,
    },
    {
      id: "insert-image",
      title: "이미지 삽입",
      description: "현재 본문 캐럿 위치에 이미지 업로드",
      shortcut: "/이미지",
      keywords: "image photo picture 이미지 사진",
      disabled: !activeNoteId || reading,
      run: () => imageInputRef.current?.click(),
    },
    {
      id: "toggle-drawing",
      title: drawingMode ? "그리기 모드 끄기" : "그리기 모드 켜기",
      description: "본문 위 자유 필기 레이어 토글",
      shortcut: "/그림",
      keywords: "draw canvas pen 그림 필기",
      disabled: !activeNoteId || reading,
      run: () => setDrawingMode((v) => !v),
    },
    {
      id: "todos-panel",
      title: "모든 할 일 보기",
      description: "우측 패널에서 전체 체크리스트 모아보기",
      shortcut: "Todos",
      keywords: "todo checklist 할일 체크리스트",
      disabled: !activeNoteId,
      run: () => setRightPanel(rightPanel === "todos" ? null : "todos"),
    },
    {
      id: "backlinks-panel",
      title: "백링크 보기",
      description: "이 노트를 [[제목]] 으로 참조하는 노트 목록",
      keywords: "backlink link reference 백링크 링크 참조",
      disabled: !activeNoteId,
      run: () => setRightPanel(rightPanel === "backlinks" ? null : "backlinks"),
    },
    {
      id: "graph-panel",
      title: "이 노트 주변 그래프 보기",
      description: "우측 패널에서 이 노트와 이어진 노트만 보기",
      keywords: "local graph 그래프 연결 주변 링크",
      disabled: !activeNoteId,
      run: () => setRightPanel(rightPanel === "graph" ? null : "graph"),
    },
    {
      id: "outline-panel",
      title: "목차 보기",
      description: "이 노트의 제목 목록",
      keywords: "outline toc heading 목차 제목 개요",
      disabled: !activeNoteId,
      run: () => setRightPanel(rightPanel === "outline" ? null : "outline"),
    },
    {
      id: "files-panel",
      title: "첨부 패널 열기",
      description: "현재 노트의 첨부 파일 보기",
      keywords: "file attachment 첨부 파일",
      disabled: !activeNoteId,
      run: () => setRightPanel(rightPanel === "files" ? null : "files"),
    },
    {
      id: "versions-panel",
      title: "버전 히스토리 열기",
      description: "현재 노트의 저장 버전 확인",
      keywords: "version history 버전 히스토리",
      disabled: !activeNoteId,
      run: () => setRightPanel(rightPanel === "versions" ? null : "versions"),
    },
    {
      id: "focus-search",
      title: "검색으로 이동",
      description: "사이드바 검색창에 포커스",
      shortcut: "Search",
      keywords: "search find 검색 찾기",
      run: () => {
        setSidebarCollapsed(false);
        searchInputRef.current?.focus();
      },
    },
    ...FORMATS.map(({ command, ...rest }) => ({ ...rest, disabled: !canWrite, run: () => format(command) })),
    {
      id: "live-editor",
      title: liveEditor ? "새 에디터 끄기" : "새 에디터 켜기 (시험)",
      description: "이 기기에서만 바뀌고, 노트의 원문은 그대로입니다",
      keywords: "editor live preview 에디터 편집기 설정",
      run: toggleLiveEditor,
    },
    {
      id: "toggle-reading",
      title: reading ? "편집 화면으로 바꾸기" : "읽기 화면으로 바꾸기",
      description: "읽기 화면에서는 글을 고칠 수 없습니다",
      keywords: "reading view edit preview 읽기 편집 전환 모드",
      disabled: !activeNoteId,
      run: toggleReading,
    },
    ...(printNote
      ? [{
          id: "export-pdf",
          title: "PDF로 내보내기",
          description: "인쇄 창에서 'PDF로 저장'을 고릅니다",
          keywords: "pdf print export 인쇄 내보내기 프린트",
          disabled: !activeNoteId,
          run: printNote,
        }]
      : []),
    {
      id: "export-markdown",
      title: "Markdown 내보내기",
      description: "전체 노트 Markdown export 다운로드",
      keywords: "export markdown 내보내기 백업",
      run: () => void handleExport(),
    },
  ];
}

/** `slashCommands` 빌더 deps. */
export type SlashCommandDeps = {
  imageInputRef: RefObject<HTMLInputElement | null>;
  setDrawingMode: Dispatch<SetStateAction<boolean>>;
  startAudioRecording: () => Promise<void> | void;
  /**
   * 활성 슬래시 토큰 (`/{query}`) 을 주어진 텍스트로 교체한다. 빈 문자열이면
   * 토큰만 지운다. 메뉴를 선택했을 때 호출되며, 메뉴 자체는 호출 측에서 닫는다.
   */
  replaceSlashCommand: (text: string) => void;
};

export function buildSlashCommands(deps: SlashCommandDeps): SlashCommand[] {
  const { imageInputRef, setDrawingMode, startAudioRecording, replaceSlashCommand } = deps;
  return [
    {
      id: "todo",
      title: "체크리스트",
      description: "체크박스 할 일 항목 삽입",
      keywords: "todo checklist 체크 할일",
      run: () => replaceSlashCommand("- [ ] "),
    },
    {
      id: "h1",
      title: "제목 1",
      description: "큰 제목 삽입",
      keywords: "heading h1 제목",
      run: () => replaceSlashCommand("# "),
    },
    {
      id: "h2",
      title: "제목 2",
      description: "중간 제목 삽입",
      keywords: "heading h2 제목",
      run: () => replaceSlashCommand("## "),
    },
    {
      id: "quote",
      title: "인용",
      description: "인용 블록 삽입",
      keywords: "quote blockquote 인용",
      run: () => replaceSlashCommand("> "),
    },
    {
      id: "date-link",
      title: "오늘 날짜 링크",
      description: `[[${todayNoteTitle()}]] 삽입`,
      keywords: "date today daily 날짜 오늘",
      run: () => replaceSlashCommand(`[[${todayNoteTitle()}]]`),
    },
    {
      id: "time",
      title: "지금 시각",
      description: `${timeText(new Date())} 삽입`,
      keywords: "time now 시간 시각",
      run: () => replaceSlashCommand(timeText(new Date())),
    },
    {
      id: "image",
      title: "이미지",
      description: "이미지를 업로드해 현재 위치에 삽입",
      keywords: "image photo 이미지 사진",
      run: () => {
        replaceSlashCommand("");
        imageInputRef.current?.click();
      },
    },
    {
      id: "drawing",
      title: "그리기",
      description: "본문 위 자유 필기 모드 켜기",
      keywords: "draw canvas 그림 필기",
      run: () => {
        replaceSlashCommand("");
        setDrawingMode(true);
      },
    },
    {
      id: "audio",
      title: "음성 녹음",
      description: "녹음을 시작하고 완료 후 본문에 첨부",
      keywords: "audio mic voice 음성 녹음",
      run: () => {
        replaceSlashCommand("");
        void startAudioRecording();
      },
    },
  ];
}
