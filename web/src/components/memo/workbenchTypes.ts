// Workbench 에서 공유하는 가벼운 타입 정의들. 컴포넌트가 4000줄 가까이 커지면서
// 같은 파일 안에서 타입을 찾기 어려워졌고, 외부 컴포넌트로 일부 JSX 를 분리할 때
// props 타입을 import 해 쓸 수 있도록 별도 파일로 옮긴다. 비즈니스 로직 / state 는
// 그대로 MemoWorkbench 안에 남는다.

/** 노트 리스트 모드: 일반 / 즐겨찾기 / 아카이브 / 휴지통. */
export type ListMode = "active" | "favorite" | "archive" | "trash";

/** 사이드바 목록(폴더와 노트)을 한 번이라도 받았는지. 받은 뒤에는 실패해도 있던 목록을 그대로 보여 준다. */
export type ListStatus = "loading" | "failed" | "ready";

/** 할 일 화면의 "모든 노트"가 들고 있는 한 줄짜리 체크리스트 항목. */
export type TodoPanelItem = {
  id: string;
  noteId: string;
  noteTitle: string;
  lineIndex: number;
  checked: boolean;
  text: string;
};

/** 우측 "백링크" 패널 한 줄 — 현재 노트를 `[[제목]]` 으로 참조하는 다른 노트의 줄. */
export type BacklinkItem = {
  id: string;
  noteId: string;
  noteTitle: string;
  lineIndex: number;
  text: string;
};

/**
 * 슬래시 커맨드 메뉴의 열림 상태 + 입력 쿼리.
 * - from / to: 슬래시 토큰 `(/?)?/{query}` 의 raw doc 좌표.
 *   메뉴를 열 때 잡아두고 클릭/Enter 시점에도 그대로 신뢰한다.
 * - x / y: 캐럿 위치의 뷰포트 픽셀 좌표 (메뉴를 그 옆에 띄움).
 */
export type SlashMenuState = {
  from: number;
  to: number;
  query: string;
  x: number;
  y: number;
} | null;

/** 사이드바에서 폴더 / 노트 / 빈 영역을 우클릭했을 때 뜨는 컨텍스트 메뉴. */
export type ContextMenuTarget =
  | { kind: "folder"; id: string; x: number; y: number }
  | { kind: "note"; id: string; x: number; y: number }
  /** 여러 개를 고른 상태에서 그중 하나를 우클릭했을 때. */
  | { kind: "selection"; x: number; y: number }
  | { kind: "blank"; x: number; y: number };

/** 사이드바 트리 위에 1초 호버 후 뜨는 메타 툴팁. */
export type HoverMeta = {
  kind: "folder" | "note";
  id: string;
  label: string;
  createdAt?: string | null;
  updatedAt?: string | null;
  folderCount?: number;
  noteCount?: number;
  /** 잠겨 있어 안에 무엇이 있는지 모르는 폴더. */
  closed?: boolean;
  x: number;
  y: number;
};

/** 삭제 등 위험한 동작 전에 띄우는 확인 모달의 표시 상태. */
export type ConfirmDialogState = {
  title: string;
  message: string;
  confirmLabel: string;
} | null;

/** 명령 팔레트(Ctrl+K) 한 줄 항목. */
export type AppCommand = {
  id: string;
  title: string;
  description: string;
  shortcut?: string;
  keywords: string;
  disabled?: boolean;
  run: () => void;
};

/**
 * 본문에서 `/` 입력으로 뜨는 슬래시 메뉴 한 줄 항목. AppCommand 와 비슷하지만
 * shortcut / disabled 가 없고 description 이 항상 보인다.
 */
export type SlashCommand = {
  id: string;
  title: string;
  description: string;
  keywords: string;
  run: () => void;
};

/**
 * 사이드바 트리에서 드래그 중인 항목. dragstart 시 dataTransfer 에 박는 mime
 * (DND_MIME_NOTE / DND_MIME_MULTI / DND_MIME_FOLDER) 와 별개로, 컴포넌트
 * 내부 상태로도 들고 다녀서 dragover / drop 핸들러가 즉시 동기 판단을 할 수
 * 있게 한다.
 */
export type DragItem =
  | { kind: "folder"; id: string }
  | { kind: "note"; id: string }
  | { kind: "multi"; noteIds: string[]; folderIds: string[] };

/** 사이드바 인라인 새 폴더 생성 상태. parentId=null 이면 루트. */
export type CreatingFolderState = { parentId: string | null; draft: string } | null;

/** 사이드바 인라인 이름 변경(폴더/노트 통합) 상태. */
export type RenamingState = { kind: "folder" | "note"; id: string; draft: string } | null;

/** 노트 다중선택의 anchor 추적 (Shift 범위 선택의 기준점). */
export type SelectionAnchor = { noteId: string; folderId: string | null } | null;
