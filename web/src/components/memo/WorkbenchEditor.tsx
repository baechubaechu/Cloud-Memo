// 메모 편집 영역: 저장 상태 메타 툴바 · 미디어 툴바 · 그리기 툴바 · 제목/태그 ·
// CodeMirror 본문 · 슬래시 메뉴 오버레이 · OverlayDrawingLayer.
// 상태 소유는 MemoWorkbench 가 유지하고, 이 파일은 표시 + 이벤트 위임만 한다.

import CodeMirror from "@uiw/react-codemirror";
import { EditorView } from "@codemirror/view";
import type { Extension } from "@codemirror/state";
import {
  useCallback,
  useRef,
  type ChangeEvent,
  type CSSProperties,
  type CompositionEvent,
  type Dispatch,
  type ReactNode,
  type RefObject,
  type SetStateAction,
} from "react";
import {
  IconArchive,
  IconBrush,
  IconClock,
  IconEraser,
  IconFile,
  IconGraph,
  IconHighlighter,
  IconImage,
  IconLink,
  IconList,
  IconMic,
  IconMusic,
  IconOutline,
  IconPaperclip,
  IconPencil,
  IconRedo,
  IconStar,
  IconStop,
  IconTrash,
  IconUndo,
} from "./Icons";
import {
  OverlayDrawingLayer,
  penColor,
  type OverlayDrawingLayerHandle,
  type OverlayDrawingTool,
} from "./OverlayDrawingLayer";
import type { Folder, NoteDetail, OverlayStroke, Tag } from "@/lib/api";
import { COMPACT_QUERY } from "./screenQueries";
import { formatDay } from "./utils";
import type { SlashMenuState } from "./workbenchTypes";
import type { RightPanelKind } from "./WorkbenchRightPanel";

// 모듈 상수로 둔다. 렌더마다 새 객체를 넘기면 @uiw/react-codemirror 가 매번
// 확장 전체를 reconfigure 한다 (키 입력마다 에디터 재구성).
const BASIC_SETUP = {
  lineNumbers: false,
  foldGutter: false,
  dropCursor: true,
  searchKeymap: true,
  // 지금 줄 배경은 쓰지 않는다. 켜 두면 커서가 줄을 옮길 때마다 그 줄 맨 앞의 이미지가 새로 만들어진다.
  highlightActiveLine: false,
  highlightActiveLineGutter: false,
} as const;

export type SaveState = "saved" | "saving" | "dirty" | "offline";

export function SaveBadge({ saveState }: { saveState: SaveState }) {
  return (
    <span
      className={`whitespace-nowrap rounded px-1.5 py-0.5 text-[10px] font-semibold ${
        saveState === "offline"
          ? "bg-rose-100 text-rose-800"
          : saveState === "dirty"
          ? "bg-amber-100 text-amber-800"
          : saveState === "saving"
            ? "bg-sky-100 text-sky-900"
            : "bg-emerald-100 text-emerald-800"
      }`}
    >
      {saveState === "offline"
        ? "오프라인 · 연결되면 저장"
        : saveState === "dirty"
          ? "편집 중"
          : saveState === "saving"
            ? "저장 중"
            : "저장됨"}
    </span>
  );
}

// 툴바 버튼. 작은 화면에서는 툴바가 이름이 붙은 메뉴로 바뀌므로 한 줄짜리 항목이 된다.
const TOOL =
  "grid h-7 w-7 min-w-6 place-items-center rounded touch:h-11 touch:w-11 touch:shrink-0 compact:flex compact:h-11 compact:w-full compact:justify-start compact:gap-3 compact:px-3";
const TOOL_LABEL = "hidden compact:inline";

export type SlashMenuEntry = {
  id: string;
  title: string;
  description: string;
  run: () => void;
};

/** 커서 옆 자리. 작은 화면에서는 넘치지 않게 안쪽으로 당기고, 아래가 좁으면 커서 위에 띄운다. */
function slashMenuPosition({ x, y }: { x: number; y: number }): CSSProperties {
  if (!window.matchMedia(COMPACT_QUERY).matches) return { left: x, top: y };
  const left = Math.max(8, Math.min(x, window.innerWidth - 288 - 8));
  const lineHeight = 36;
  return y > window.innerHeight * 0.6 ? { left, bottom: window.innerHeight - y + lineHeight } : { left, top: y };
}

export type WorkbenchEditorCardProps = {
  activeNote: NoteDetail | undefined;
  onNewNote: () => void;
  /** 뒤로·앞으로 버튼. 작은 화면에서는 탭 줄에 있다. */
  historyButtons: ReactNode;

  /** 작은 화면에서 툴바를 메뉴로 펼쳤는지 (데스크톱에서는 늘 툴바로 보인다). */
  noteMenuOpen: boolean;
  onCloseNoteMenu: () => void;

  saveState: SaveState;
  folderOptions: Folder[];
  onMoveNoteFolder: (ev: ChangeEvent<HTMLSelectElement>) => void | Promise<void>;
  onToggleFavorite: () => void | Promise<void>;
  onToggleArchive: () => void | Promise<void>;
  onDeleteNote: () => void | Promise<void>;

  imageInputRef: RefObject<HTMLInputElement | null>;
  onPickImageFile: (file: File) => void | Promise<void>;
  /** 편집 영역에 파일을 끌어다 놓았을 때 (화면 좌표와 함께). */
  onDropFiles: (files: File[], clientX: number, clientY: number, widgetLine?: number) => void;

  isRecording: boolean;
  onToggleAudioRecording: () => void;

  rightPanel: RightPanelKind | null;
  setRightPanel: Dispatch<SetStateAction<RightPanelKind | null>>;

  drawingMode: boolean;
  setDrawingMode: Dispatch<SetStateAction<boolean>>;
  drawingTool: OverlayDrawingTool;
  setDrawingTool: Dispatch<SetStateAction<OverlayDrawingTool>>;
  drawingColor: string;
  setDrawingColor: Dispatch<SetStateAction<string>>;
  drawingWidth: number;
  setDrawingWidth: Dispatch<SetStateAction<number>>;
  overlayHandleRef: RefObject<OverlayDrawingLayerHandle | null>;
  overlayStrokes: OverlayStroke[];
  setOverlayStrokes: Dispatch<SetStateAction<OverlayStroke[]>>;
  askConfirm: (opts: {
    title: string;
    message: string;
    confirmLabel: string;
  }) => Promise<boolean>;

  titleInputRef: RefObject<HTMLInputElement | null>;
  title: string;
  /** setTitle + (조합 입력 중이 아니면) scheduleAutosave — 부모에서 composingRef 처리 */
  onTitleChange: (next: string) => void;
  onTitleCompositionStart: (ev: CompositionEvent<HTMLInputElement>) => void;
  onTitleCompositionEnd: (ev: CompositionEvent<HTMLInputElement>) => void;
  /** 포커스가 빠질 때(예: 본문·사이드바 클릭) 디바운스 없이 저장 반영 */
  onTitleBlur?: () => void;

  allTags: Tag[];
  onToggleTagForActive: (tag: Tag, nextOn: boolean) => void | Promise<void>;
  /** 입력한 이름의 태그를 만들어(있으면 재사용) 현재 노트에 붙인다. */
  onCreateTagForActive: (name: string) => void | Promise<void>;

  content: string;
  onBodyChange: (next: string) => void;
  codeMirrorExtensions: Extension[];
  /** 새 에디터(시험)를 쓰는지. */
  liveEditor: boolean;
  onToggleLiveEditor: () => void;
  onEditorMount: (view: EditorView) => void;

  slashMenu: SlashMenuState;
  filteredSlashCommands: SlashMenuEntry[];
  slashSelected: number;
  setSlashSelected: Dispatch<SetStateAction<number>>;
};

export function WorkbenchEditorCard(props: WorkbenchEditorCardProps) {
  const {
    activeNote,
    onNewNote,
    historyButtons,
    noteMenuOpen,
    onCloseNoteMenu,
    saveState,
    folderOptions,
    onMoveNoteFolder,
    onToggleFavorite,
    onToggleArchive,
    onDeleteNote,
    imageInputRef,
    onPickImageFile,
    onDropFiles,
    isRecording,
    onToggleAudioRecording,
    rightPanel,
    setRightPanel,
    drawingMode,
    setDrawingMode,
    drawingTool,
    setDrawingTool,
    drawingColor,
    setDrawingColor,
    drawingWidth,
    setDrawingWidth,
    overlayHandleRef,
    overlayStrokes,
    setOverlayStrokes,
    askConfirm,
    titleInputRef,
    title,
    onTitleChange,
    onTitleCompositionStart,
    onTitleCompositionEnd,
    onTitleBlur,
    allTags,
    onToggleTagForActive,
    onCreateTagForActive,
    content,
    onBodyChange,
    codeMirrorExtensions,
    liveEditor,
    onToggleLiveEditor,
    onEditorMount,
    slashMenu,
    filteredSlashCommands,
    slashSelected,
    setSlashSelected,
  } = props;

  // onChange 도 참조가 바뀌면 reconfigure 가 일어나므로 고정된 함수로 감싼다.
  const onBodyChangeRef = useRef(onBodyChange);
  onBodyChangeRef.current = onBodyChange;
  const handleBodyChange = useCallback((value: string) => onBodyChangeRef.current(value), []);

  if (!activeNote) {
    return (
      <section className="flex h-full min-h-0 flex-col">
        <div className="flex h-9 shrink-0 items-center gap-2 bg-white px-3 text-[12px] text-ink-900/65 touch:h-12 compact:hidden">
          {historyButtons}
          <span>새 탭</span>
        </div>
        <div className="m-auto max-w-sm text-center space-y-3 rounded-2xl bg-white p-8 shadow-pane ring-1 ring-ink-900/10">
          <p className="text-xs uppercase tracking-[0.3em] text-ink-900/35">시작</p>
          <p className="text-lg font-semibold text-ink-900">메모를 선택하거나 새로 만들어 보세요.</p>
          <button
            type="button"
            className="rounded-full bg-ink-900 px-5 py-2 text-sm font-semibold text-white"
            onClick={onNewNote}
          >
            새 노트 만들기
          </button>
        </div>
      </section>
    );
  }

  // 옵시디언처럼 "바깥 폴더 / 안쪽 폴더" 로 보인다. 마지막 폴더는 옮기기 선택칸이 맡는다.
  const parentNames: string[] = [];
  const seen = new Set<string>();
  let folder = folderOptions.find((f) => f.id === activeNote.folder_id);
  while (folder?.parent_id && !seen.has(folder.parent_id)) {
    seen.add(folder.parent_id);
    folder = folderOptions.find((f) => f.id === folder?.parent_id);
    if (folder) parentNames.unshift(folder.name);
  }
  const folderParents = parentNames.join(" / ");

  return (
    <section className="flex h-full min-h-0 flex-col bg-white compact:relative">
      {noteMenuOpen ? (
        <div className="absolute inset-0 z-[31] hidden compact:block" aria-hidden="true" onClick={onCloseNoteMenu} />
      ) : null}
      <div
        className={`flex h-9 shrink-0 items-center gap-1 border-ink-900/10 bg-white px-3 text-[12px] touch:h-12 overflow-x-auto [scrollbar-width:none] text-ink-900/65 ${
          noteMenuOpen
            ? "compact:absolute compact:right-2 compact:top-2 compact:z-[32] compact:grid compact:h-auto compact:max-h-[calc(100%-16px)] compact:w-[min(340px,calc(100%-16px))] compact:grid-cols-2 compact:gap-1 compact:overflow-y-auto compact:rounded-xl compact:border compact:bg-white compact:p-2 compact:text-[14px] compact:shadow-xl"
            : "compact:hidden"
        }`}
        onClick={(ev) => {
          if (noteMenuOpen && (ev.target as HTMLElement).closest("button, label")) onCloseNoteMenu();
        }}
      >
        <span className="flex compact:hidden">{historyButtons}</span>
        {folderParents ? (
          <span className="min-w-0 shrink-[4] truncate text-[13px] text-ink-900/55 compact:hidden" title={folderParents}>
            {folderParents} /
          </span>
        ) : null}
        <select
          value={activeNote.folder_id ?? ""}
          onChange={onMoveNoteFolder}
          aria-label="폴더 배치"
          title="폴더 옮기기"
          className="h-6 min-w-[56px] max-w-[180px] touch:min-w-[112px] rounded border border-transparent bg-transparent px-1 text-[13px] text-ink-900/80 hover:bg-black/5 touch:h-9 compact:col-span-2 compact:h-11 compact:w-full compact:max-w-none compact:border-ink-900/12 compact:bg-white/70"
        >
          <option value="">루트</option>
          {folderOptions.map((f) => (
            <option key={f.id} value={f.id}>
              {f.name}
            </option>
          ))}
        </select>
        <span className="flex shrink-0 compact:hidden">
          <SaveBadge saveState={saveState} />
        </span>
        <button
          type="button"
          onClick={() => void onToggleFavorite()}
          title="즐겨찾기"
          aria-label="즐겨찾기 토글"
          className={`${TOOL} ${
            activeNote.is_favorite ? "bg-black/10 text-ink-900" : "hover:bg-black/5 hover:text-ink-900"
          }`}
        >
          <IconStar size={15} filled={activeNote.is_favorite} />
            <span className={TOOL_LABEL}>즐겨찾기</span>
        </button>
        <button
          type="button"
          onClick={() => void onToggleArchive()}
          title="아카이브"
          aria-label="아카이브 토글"
          className={`${TOOL} ${
            activeNote.is_archived ? "bg-black/10 text-ink-900" : "hover:bg-black/5 hover:text-ink-900"
          }`}
        >
          <IconArchive size={15} />
            <span className={TOOL_LABEL}>아카이브</span>
        </button>
        <button
          type="button"
          onClick={() => void onDeleteNote()}
          title="노트 삭제"
          aria-label="노트 삭제"
          className={`${TOOL} hover:bg-black/5 hover:text-ink-900`}
        >
          <IconTrash size={15} />
            <span className={TOOL_LABEL}>노트 삭제</span>
        </button>

        {/* 그리기 막대는 켰을 때만 보인다. */}
        <button
          type="button"
          onClick={() => setDrawingMode((v) => !v)}
          title={drawingMode ? "그리기 끄기" : "본문 위에 자유 그리기"}
          aria-label={drawingMode ? "그리기 끄기" : "본문 위에 자유 그리기"}
          aria-pressed={drawingMode}
          className={`${TOOL} ${drawingMode ? "bg-indigo-500 text-white" : "hover:bg-black/5 hover:text-ink-900"}`}
        >
          <IconBrush size={15} />
          <span className={TOOL_LABEL}>{drawingMode ? "그리기 끄기" : "그리기"}</span>
        </button>

        <div className="ml-auto flex min-w-[280px] items-center gap-0.5 touch:shrink-0 compact:contents">
          <label
            title="이미지 본문에 삽입"
            aria-label="이미지 본문에 삽입"
            className={`${TOOL} cursor-pointer hover:bg-black/5 hover:text-ink-900`}
          >
            <IconImage size={15} />
            <span className={TOOL_LABEL}>이미지 넣기</span>
            <input
              ref={imageInputRef}
              type="file"
              accept="image/*"
              className="hidden"
              onChange={(ev) => {
                const f = ev.target.files?.[0];
                ev.target.value = "";
                if (f) void onPickImageFile(f);
              }}
            />
          </label>
          <button
            type="button"
            onClick={onToggleAudioRecording}
            title={isRecording ? "녹음 종료" : "음성 녹음 시작"}
            aria-label={isRecording ? "녹음 종료" : "음성 녹음 시작"}
            className={`${TOOL} ${
              isRecording ? "bg-red-500 text-white animate-pulse" : "hover:bg-black/5 hover:text-ink-900"
            }`}
          >
            {isRecording ? <IconStop size={15} /> : <IconMic size={15} />}
            <span className={TOOL_LABEL}>{isRecording ? "녹음 종료" : "음성 녹음"}</span>
          </button>
          <label
            title="오디오 파일 본문에 삽입"
            aria-label="오디오 파일 본문에 삽입"
            className={`${TOOL} cursor-pointer hover:bg-black/5 hover:text-ink-900`}
          >
            <IconMusic size={15} />
            <span className={TOOL_LABEL}>오디오 넣기</span>
            <input
              type="file"
              accept="audio/*"
              className="hidden"
              onChange={(ev) => {
                const f = ev.target.files?.[0];
                ev.target.value = "";
                if (f) void onPickImageFile(f);
              }}
            />
          </label>
          <label
            title="일반 파일 본문에 삽입"
            aria-label="일반 파일 본문에 삽입"
            className={`${TOOL} cursor-pointer hover:bg-black/5 hover:text-ink-900`}
          >
            <IconFile size={15} />
            <span className={TOOL_LABEL}>파일 넣기</span>
            <input
              type="file"
              className="hidden"
              onChange={(ev) => {
                const f = ev.target.files?.[0];
                ev.target.value = "";
                if (f) void onPickImageFile(f);
              }}
            />
          </label>

          <span className="mx-1 h-4 w-px bg-ink-900/10 compact:hidden" aria-hidden="true" />
          <button
            type="button"
            onClick={() => setRightPanel(rightPanel === "outline" ? null : "outline")}
            title="목차"
            aria-label="목차 토글"
            className={`${TOOL} ${
              rightPanel === "outline" ? "bg-black/10 text-ink-900" : "hover:bg-black/5 hover:text-ink-900"
            }`}
          >
            <IconOutline size={15} />
            <span className={TOOL_LABEL}>목차</span>
          </button>
          <button
            type="button"
            onClick={() => setRightPanel(rightPanel === "files" ? null : "files")}
            title="첨부 파일"
            aria-label="첨부 파일 토글"
            className={`${TOOL} ${
              rightPanel === "files" ? "bg-black/10 text-ink-900" : "hover:bg-black/5 hover:text-ink-900"
            }`}
          >
            <IconPaperclip size={15} />
            <span className={TOOL_LABEL}>첨부 파일</span>
          </button>
          <button
            type="button"
            onClick={() => setRightPanel(rightPanel === "todos" ? null : "todos")}
            title="모든 할 일"
            aria-label="모든 할 일 토글"
            className={`${TOOL} ${
              rightPanel === "todos" ? "bg-black/10 text-ink-900" : "hover:bg-black/5 hover:text-ink-900"
            }`}
          >
            <IconList size={15} />
            <span className={TOOL_LABEL}>모든 할 일</span>
          </button>
          <button
            type="button"
            onClick={() => setRightPanel(rightPanel === "backlinks" ? null : "backlinks")}
            title="백링크"
            aria-label="백링크 토글"
            className={`${TOOL} ${
              rightPanel === "backlinks" ? "bg-black/10 text-ink-900" : "hover:bg-black/5 hover:text-ink-900"
            }`}
          >
            <IconLink size={15} />
            <span className={TOOL_LABEL}>백링크</span>
          </button>
          <button
            type="button"
            onClick={() => setRightPanel(rightPanel === "graph" ? null : "graph")}
            title="이 노트 주변 그래프"
            aria-label="이 노트 주변 그래프 토글"
            className={`${TOOL} ${
              rightPanel === "graph" ? "bg-black/10 text-ink-900" : "hover:bg-black/5 hover:text-ink-900"
            }`}
          >
            <IconGraph size={15} />
            <span className={TOOL_LABEL}>주변 그래프</span>
          </button>
          <button
            type="button"
            onClick={() => setRightPanel(rightPanel === "versions" ? null : "versions")}
            title="버전 히스토리"
            aria-label="버전 히스토리 토글"
            className={`${TOOL} ${
              rightPanel === "versions" ? "bg-black/10 text-ink-900" : "hover:bg-black/5 hover:text-ink-900"
            }`}
          >
            <IconClock size={15} />
            <span className={TOOL_LABEL}>버전 기록</span>
          </button>
          <button
            type="button"
            onClick={onToggleLiveEditor}
            title={liveEditor ? "새 에디터 끄기" : "새 에디터 켜기 (시험)"}
            aria-label="새 에디터"
            aria-pressed={liveEditor}
            className={`${TOOL} ${
              liveEditor ? "bg-black/10 text-ink-900" : "hover:bg-black/5 hover:text-ink-900"
            }`}
          >
            <IconPencil size={15} />
            <span className={TOOL_LABEL}>{liveEditor ? "새 에디터 끄기" : "새 에디터 켜기"}</span>
          </button>
        </div>
      </div>

      <div
        className={`touch-targets items-center gap-1 bg-white px-3 pb-1.5 compact:flex-wrap compact:border-b compact:border-ink-900/10 compact:px-2 compact:pt-1.5 ${
          drawingMode ? "flex" : "hidden"
        }`}
      >
        <button
          type="button"
          onClick={() => setDrawingMode((v) => !v)}
          title={drawingMode ? "그리기 끄기" : "본문 위에 자유 그리기"}
          aria-pressed={drawingMode}
          // 넓은 화면에서는 위 줄의 그리기 버튼으로 끈다.
          className={`hidden h-7 w-7 place-items-center rounded compact:grid ${
            drawingMode ? "bg-indigo-500 text-white" : "text-ink-900/65 hover:bg-black/5 hover:text-ink-900"
          }`}
        >
          <IconBrush size={15} />
        </button>
        {drawingMode && (
          <>
            <span className="mx-1 hidden h-4 w-px bg-ink-900/15 compact:block" />
            <button
              type="button"
              onClick={() => setDrawingTool("pen")}
              title="펜"
              aria-pressed={drawingTool === "pen"}
              className={`grid h-7 w-7 place-items-center rounded ${
                drawingTool === "pen" ? "bg-black/10 text-ink-900" : "text-ink-900/65 hover:bg-black/5"
              }`}
            >
              <IconBrush size={15} />
            </button>
            <button
              type="button"
              onClick={() => setDrawingTool("highlighter")}
              title="형광펜"
              aria-pressed={drawingTool === "highlighter"}
              className={`grid h-7 w-7 place-items-center rounded ${
                drawingTool === "highlighter" ? "bg-black/10 text-ink-900" : "text-ink-900/65 hover:bg-black/5"
              }`}
            >
              <IconHighlighter size={15} />
            </button>
            <button
              type="button"
              onClick={() => setDrawingTool("eraser")}
              title="지우개(stroke 단위)"
              aria-pressed={drawingTool === "eraser"}
              className={`grid h-7 w-7 place-items-center rounded ${
                drawingTool === "eraser" ? "bg-black/10 text-ink-900" : "text-ink-900/65 hover:bg-black/5"
              }`}
            >
              <IconEraser size={15} />
            </button>
            <span className="mx-1 h-4 w-px bg-ink-900/15" />
            {["#1f2937", "#dc2626", "#2563eb", "#16a34a", "#f59e0b"].map((c) => (
              <button
                key={c}
                type="button"
                onClick={() => setDrawingColor(c)}
                title={c}
                className={`h-5 w-5 rounded-full border touch:mx-0.5 touch:!min-h-8 touch:!min-w-8 ${
                  drawingColor === c ? "border-ink-900 ring-2 ring-indigo-300" : "border-ink-900/20"
                }`}
                style={{ backgroundColor: penColor(c) }}
              />
            ))}
            <span className="mx-1 h-4 w-px bg-ink-900/15" />
            <input
              type="range"
              min={1}
              max={20}
              step={0.5}
              value={drawingWidth}
              onChange={(ev) => setDrawingWidth(Number(ev.target.value))}
              className="h-5 w-24"
              title={`굵기 ${drawingWidth}px`}
            />
            <span className="text-[11px] tabular-nums text-ink-900/55">{drawingWidth.toFixed(1)}</span>
            <span className="mx-1 h-4 w-px bg-ink-900/15" />
            <button
              type="button"
              onClick={() => overlayHandleRef.current?.undo()}
              title="되돌리기"
              className="grid h-7 w-7 place-items-center rounded text-ink-900/65 hover:bg-black/5 hover:text-ink-900"
            >
              <IconUndo size={15} />
            </button>
            <button
              type="button"
              onClick={() => overlayHandleRef.current?.redo()}
              title="다시 실행"
              className="grid h-7 w-7 place-items-center rounded text-ink-900/65 hover:bg-black/5 hover:text-ink-900"
            >
              <IconRedo size={15} />
            </button>
            <button
              type="button"
              onClick={async () => {
                if (overlayStrokes.length === 0) return;
                const ok = await askConfirm({
                  title: "그림 전체 삭제",
                  message:
                    "이 노트의 그림 레이어를 모두 지우시겠어요? 이 작업은 되돌리기로만 복구할 수 있어요.",
                  confirmLabel: "전부 지우기",
                });
                if (!ok) return;
                overlayHandleRef.current?.clear();
              }}
              title="전부 지우기"
              className="ml-1 rounded px-1.5 text-[11px] text-ink-900/55 hover:bg-black/5 hover:text-ink-900"
            >
              전부 지우기
            </button>
          </>
        )}
      </div>

      <main
        className="scrollbar-subtle relative flex-1 overflow-y-auto overflow-x-hidden px-6 py-6 md:px-10 compact:px-4 compact:py-3 md:compact:px-8"
        // 렌더된 줄(위젯) 위나 여백에 떨어뜨린 파일은 CodeMirror 가 처리하지 않는다.
        // 여기서 받아 주지 않으면 브라우저가 파일을 새 탭으로 연다.
        onDragOver={(ev) => {
          if (Array.from(ev.dataTransfer.types).includes("Files")) {
            ev.preventDefault();
            ev.dataTransfer.dropEffect = "copy";
          }
        }}
        onDrop={(ev) => {
          const files = Array.from(ev.dataTransfer.files);
          if (files.length === 0) return;
          ev.preventDefault();
          // 렌더된 줄 위에 놓았으면 그 줄 번호를 같이 넘긴다 (좌표→위치 변환보다 정확).
          const lineEl = (ev.target as HTMLElement).closest<HTMLElement>("[data-cm-widget-line]");
          const n = lineEl ? Number(lineEl.dataset.cmWidgetLine) : NaN;
          onDropFiles(files, ev.clientX, ev.clientY, Number.isFinite(n) ? n : undefined);
        }}
      >
        {/* 그림 레이어의 기준 칸 밖에 둔다. 안에 두면 띠가 생길 때 글만 밀려 그림과 어긋난다. */}
        {activeNote.is_archived ? (
          <div
            role="status"
            className="mx-auto mb-2 flex w-full max-w-3xl items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 py-1.5 pl-3 pr-1.5 text-[13px] text-amber-900"
          >
            <span className="shrink-0 text-amber-700"><IconArchive size={15} /></span>
            <span className="min-w-0 flex-1">
              <span className="mr-2 inline-block font-medium">아카이브된 노트입니다</span>
              {activeNote.archived_at ? (
                <span className="inline-block text-[12px] text-ink-900/55">{formatDay(activeNote.archived_at)}에 넣음</span>
              ) : null}
            </span>
            <button
              type="button"
              onClick={() => void onToggleArchive()}
              title="아카이브에서 꺼내기"
              className="shrink-0 rounded-md border border-amber-300 px-2.5 py-1 text-[12px] font-medium hover:bg-amber-100 touch:min-h-11 touch:px-4 touch:text-[14px]"
            >
              꺼내기
            </button>
          </div>
        ) : null}
        <div className="relative">
          <input
            ref={titleInputRef}
            type="text"
            autoComplete="off"
            className="memo-title-input mx-auto block w-full max-w-3xl border-0 bg-transparent px-0 py-2 text-3xl font-semibold compact:text-2xl tracking-tight text-ink-900 outline-none ring-0 placeholder:text-ink-900/25 focus:outline-none focus:ring-0 focus-visible:outline-none focus-visible:ring-0"
            value={title}
            onChange={(ev) => onTitleChange(ev.target.value)}
            onCompositionStart={onTitleCompositionStart}
            onCompositionEnd={onTitleCompositionEnd}
            onBlur={() => onTitleBlur?.()}
            placeholder="제목"
          />

          <div className="mx-auto flex w-full max-w-3xl flex-wrap items-center gap-1.5 pb-4 pt-1 text-[12px] text-ink-900/55">
            {activeNote.tags.length === 0 ? (
              <span className="text-ink-900/30">태그 없음</span>
            ) : (
              activeNote.tags.map((tag) => (
                <button
                  type="button"
                  key={tag.id}
                  onClick={() => void onToggleTagForActive(tag, false)}
                  title="태그 해제"
                  className="rounded bg-sky-50 px-1.5 py-0.5 text-[11px] touch:min-h-9 touch:px-3 touch:text-[13px] text-sky-800 hover:bg-sky-100"
                >
                  #{tag.name}
                </button>
              ))
            )}
            <details className="relative">
              <summary className="cursor-pointer rounded px-1.5 py-0.5 text-[11px] touch:px-3 touch:py-2.5 touch:text-[13px] text-ink-900/45 hover:bg-black/5">
                + 태그
              </summary>
              <div className="absolute left-0 z-30 mt-1 w-56 rounded-md border border-ink-900/15 bg-white p-2 shadow-lg">
                <input
                  type="text"
                  placeholder="새 태그 이름 입력 후 Enter"
                  aria-label="새 태그 이름"
                  className="mb-2 h-7 touch:h-11 w-full rounded border border-ink-900/15 bg-white px-2 text-[12px] text-ink-900 outline-none focus:border-sky-500"
                  onKeyDown={(ev) => {
                    // 한글 조합 중 Enter 는 글자 확정용이므로 무시한다.
                    if (ev.key !== "Enter" || ev.nativeEvent.isComposing) return;
                    ev.preventDefault();
                    const input = ev.currentTarget;
                    const name = input.value;
                    if (!name.trim()) return;
                    input.value = "";
                    void onCreateTagForActive(name);
                  }}
                />
                <div className="flex max-h-48 flex-wrap gap-1 overflow-auto">
                  {allTags.length === 0 ? (
                    <p className="text-[11px] text-ink-900/45">아직 태그가 없습니다.</p>
                  ) : (
                    allTags.map((tag) => {
                      const on = !!activeNote.tags.find((x) => x.id === tag.id);
                      return (
                        <button
                          type="button"
                          key={tag.id}
                          onClick={() => void onToggleTagForActive(tag, !on)}
                          className={`rounded px-1.5 py-0.5 text-[11px] touch:min-h-9 touch:px-3 touch:text-[13px] ${
                            on ? "bg-ink-900 text-white" : "bg-black/5 text-ink-900/65 hover:bg-black/10"
                          }`}
                        >
                          #{tag.name}
                        </button>
                      );
                    })
                  )}
                </div>
              </div>
            </details>
          </div>

          <section className="relative mx-auto w-full max-w-3xl min-h-[62dvh] py-2">
            <CodeMirror
              // 노트마다 에디터를 새로 만든다. 같은 인스턴스를 재사용하면 undo
              // 히스토리가 노트 사이에 이어져 Ctrl+Z 가 이전 노트 본문을 불러온다.
              key={activeNote.id}
              value={content}
              height="auto"
              autoFocus={false}
              basicSetup={BASIC_SETUP}
              extensions={codeMirrorExtensions}
              placeholder="내용은 Markdown 스타일로 자유롭게 작성하세요. 자동 저장이 켜져 있습니다."
              onCreateEditor={onEditorMount}
              onChange={handleBodyChange}
              className="[&_.cm-editor]:border-0 [&_.cm-editor]:bg-transparent [&_.cm-editor]:font-inherit [&_.cm-scroller]:text-[16px] [&_.cm-scroller]:leading-[26px] touch:[&_.cm-scroller]:leading-7 [&_.cm-content]:min-h-[58dvh] [&_.cm-content]:px-0 [&_.cm-content]:py-1"
            />
            {slashMenu && filteredSlashCommands.length > 0 ? (
              <div
                className="fixed z-[70] w-72 overflow-hidden rounded-xl border border-ink-900/12 bg-white text-[13px] shadow-xl"
                style={slashMenuPosition(slashMenu)}
              >
                <div className="border-b border-ink-900/8 px-3 py-2 text-[11px] font-semibold uppercase tracking-[0.16em] text-ink-900/40 touch:hidden">
                  슬래시 커맨드 · ↑↓ 이동 · Enter 실행 · Esc 닫기
                </div>
                <div className="max-h-72 overflow-y-auto py-1 compact:max-h-[34dvh]">
                  {filteredSlashCommands.map((cmd, idx) => {
                    const selected = idx === slashSelected;
                    return (
                      <button
                        key={cmd.id}
                        type="button"
                        ref={selected ? (el) => el?.scrollIntoView({ block: "nearest" }) : undefined}
                        className={`block w-full px-3 py-2 text-left ${
                          selected ? "bg-indigo-50" : "hover:bg-black/5"
                        }`}
                        onMouseDown={(ev) => ev.preventDefault()}
                        onMouseEnter={() => setSlashSelected(idx)}
                        onClick={() => cmd.run()}
                      >
                        <span
                          className={`block font-semibold ${
                            selected ? "text-indigo-700" : "text-ink-900"
                          }`}
                        >
                          {cmd.title}
                        </span>
                        <span className="block text-[11px] text-ink-900/45">{cmd.description}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            ) : null}
          </section>
          <OverlayDrawingLayer
            ref={overlayHandleRef}
            enabled={drawingMode}
            tool={drawingTool}
            color={drawingColor}
            width={drawingWidth}
            strokes={overlayStrokes}
            onStrokesChange={setOverlayStrokes}
          />
        </div>
      </main>
    </section>
  );
}
