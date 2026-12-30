// 메모 편집 영역: 도구 줄(NoteToolbar) · ⋮ 메뉴(NoteMenu) · 그리기 툴바 · 제목/태그 ·
// CodeMirror 본문 · 슬래시 메뉴 오버레이 · OverlayDrawingLayer.
// 상태 소유는 MemoWorkbench 가 유지하고, 이 파일은 표시 + 이벤트 위임만 한다.

import CodeMirror from "@uiw/react-codemirror";
import { EditorView } from "@codemirror/view";
import type { Extension } from "@codemirror/state";
import {
  useCallback,
  useRef,
  useState,
  type CSSProperties,
  type CompositionEvent,
  type Dispatch,
  type ReactNode,
  type RefObject,
  type SetStateAction,
} from "react";
import { IconArchive, IconBrush, IconEraser, IconHighlighter, IconRedo, IconStar, IconUndo } from "./Icons";
import { EDITOR_CLASS } from "./editorTheme";
import { NoteMenu } from "./NoteMenu";
import { NoteToolbar, useAttachActions } from "./NoteToolbar";
import type { Screen } from "./noteTabs";
import type { SaveState } from "./SaveBadge";
import { StartMenu } from "./StartMenu";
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

const TITLE_PLACEHOLDER = "제목";

export type WorkbenchEditorCardProps = {
  activeNote: NoteDetail | undefined;
  onNewNote: () => void;
  onOpenQuick: () => void;
  onOpenScreen: (screen: Screen) => void;
  /** 뒤로·앞으로 버튼. 작은 화면에서는 탭 줄에 있다. */
  historyButtons: ReactNode;

  /** ⋮ 메뉴 (작은 화면에서는 위쪽 막대의 ⋯ 가 연다). */
  noteMenuOpen: boolean;
  onToggleNoteMenu: () => void;
  onCloseNoteMenu: () => void;

  saveState: SaveState;
  folderOptions: Folder[];
  onMoveNoteFolder: (folderId: string | null) => void;
  /** 읽기 화면: 글을 고칠 수 없다 (editorReading.ts). */
  reading: boolean;
  onToggleReading: () => void;
  onFind: () => void;
  onPrint: (() => void) | undefined;
  /** 제목이 놓인 글줄. 인쇄할 때 손그림 자리를 맞춘다. */
  columnRef: RefObject<HTMLDivElement | null>;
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
    onOpenQuick,
    onOpenScreen,
    historyButtons,
    noteMenuOpen,
    onToggleNoteMenu,
    onCloseNoteMenu,
    saveState,
    folderOptions,
    onMoveNoteFolder,
    reading,
    onToggleReading,
    onFind,
    onPrint,
    columnRef,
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

  const [renaming, setRenaming] = useState(false);
  const { attachActions, fileInputs } = useAttachActions({
    imageInputRef,
    onPickFile: onPickImageFile,
    drawingMode,
    onToggleDrawing: () => setDrawingMode((v) => !v),
    isRecording,
    onToggleRecording: onToggleAudioRecording,
    reading,
  });

  if (!activeNote) {
    return (
      <section className="flex h-full min-h-0 flex-col">
        <div className="flex h-9 shrink-0 items-center gap-2 bg-white px-3 text-[12px] text-ink-900/65 touch:h-12 compact:hidden">
          {historyButtons}
          <span>새 탭</span>
        </div>
        <StartMenu onNewNote={onNewNote} onOpenQuick={onOpenQuick} onOpenScreen={onOpenScreen} />
      </section>
    );
  }

  return (
    <section className="flex h-full min-h-0 relative flex-col bg-white">
      {noteMenuOpen ? (
        <>
          {/* 작은 화면에서는 메뉴 밖을 누를 때 뒤의 글이 눌리지 않게 덮는다. */}
          <div className="absolute inset-0 z-[31] hidden compact:block" aria-hidden="true" />
          <NoteMenu
            onClose={onCloseNoteMenu}
            attachActions={attachActions}
            reading={reading}
            onToggleReading={onToggleReading}
            onFind={onFind}
            onPrint={onPrint}
            rightPanel={rightPanel}
            onTogglePanel={(panel) => setRightPanel(rightPanel === panel ? null : panel)}
            onRename={() => {
              setRenaming(true);
              titleInputRef.current?.focus();
              titleInputRef.current?.select();
            }}
            folders={folderOptions}
            folderId={activeNote.folder_id}
            onMoveFolder={onMoveNoteFolder}
            liveEditor={liveEditor}
            onToggleLiveEditor={onToggleLiveEditor}
            archived={activeNote.is_archived}
            onToggleArchive={() => void onToggleArchive()}
            onDelete={() => void onDeleteNote()}
          />
        </>
      ) : null}
      <NoteToolbar
        historyButtons={historyButtons}
        folders={folderOptions}
        folderId={activeNote.folder_id}
        onMoveFolder={onMoveNoteFolder}
        saveState={saveState}
        attachActions={attachActions}
        reading={reading}
        onToggleReading={onToggleReading}
        menuOpen={noteMenuOpen}
        onToggleMenu={onToggleNoteMenu}
      >
        {fileInputs}
      </NoteToolbar>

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
          if (reading) return;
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
          <div
            ref={columnRef}
            className="mx-auto flex w-full max-w-3xl items-center gap-1.5"
            // 제목 칸은 글자만큼만 넓으므로, 별 오른쪽의 빈 곳을 눌러도 제목을 고칠 수 있게 한다.
            onMouseDown={(ev) => {
              if (ev.target !== ev.currentTarget || ev.button !== 0) return;
              ev.preventDefault();
              const input = titleInputRef.current;
              input?.focus();
              input?.setSelectionRange(input.value.length, input.value.length);
            }}
          >
            <div className="grid min-w-0 text-3xl font-semibold tracking-tight compact:text-2xl">
              {/* 제목 칸의 폭을 글자에 맞춘다. */}
              <span aria-hidden="true" className="invisible col-start-1 row-start-1 h-0 overflow-hidden whitespace-pre pr-1">
                {title || TITLE_PLACEHOLDER}
              </span>
              <input
                ref={titleInputRef}
                type="text"
                size={1}
                autoComplete="off"
                aria-label="제목"
                readOnly={reading && !renaming}
                className="memo-title-input col-start-1 row-start-1 block w-full min-w-0 border-0 bg-transparent px-0 py-2 text-3xl font-semibold compact:text-2xl tracking-tight text-ink-900 outline-none ring-0 placeholder:text-ink-900/25 focus:outline-none focus:ring-0 focus-visible:outline-none focus-visible:ring-0"
                value={title}
                onChange={(ev) => onTitleChange(ev.target.value)}
                onCompositionStart={onTitleCompositionStart}
                onCompositionEnd={onTitleCompositionEnd}
                onBlur={() => {
                  setRenaming(false);
                  onTitleBlur?.();
                }}
                placeholder={TITLE_PLACEHOLDER}
              />
            </div>
            <button
              type="button"
              onClick={() => void onToggleFavorite()}
              title={activeNote.is_favorite ? "즐겨찾기에서 빼기" : "즐겨찾기에 넣기"}
              aria-label="즐겨찾기 토글"
              aria-pressed={activeNote.is_favorite}
              className={`grid h-8 w-8 shrink-0 place-items-center rounded hover:bg-black/5 touch:h-11 touch:w-11 ${
                activeNote.is_favorite ? "text-ink-900" : "text-ink-900/40 hover:text-ink-900"
              }`}
            >
              <IconStar size={18} filled={activeNote.is_favorite} />
            </button>
          </div>

          <div className="mx-auto flex w-full max-w-3xl flex-wrap items-center gap-1.5 pb-4 pt-1 text-[12px] text-ink-900/55">
            {activeNote.tags.length === 0 ? (
              <span className="text-ink-900/30">태그 없음</span>
            ) : (
              activeNote.tags.map((tag) => (
                <button
                  type="button"
                  key={tag.id}
                  disabled={reading}
                  onClick={() => void onToggleTagForActive(tag, false)}
                  title={reading ? undefined : "태그 해제"}
                  className="rounded bg-sky-50 px-1.5 py-0.5 text-[11px] touch:min-h-9 touch:px-3 touch:text-[13px] text-sky-800 enabled:hover:bg-sky-100"
                >
                  #{tag.name}
                </button>
              ))
            )}
            <details className={reading ? "hidden" : "relative"}>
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
              placeholder={reading ? "빈 노트입니다." : "내용은 Markdown 스타일로 자유롭게 작성하세요. 자동 저장이 켜져 있습니다."}
              onCreateEditor={onEditorMount}
              onChange={handleBodyChange}
              className={EDITOR_CLASS}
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
