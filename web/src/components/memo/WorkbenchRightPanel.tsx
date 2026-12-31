// 데스크톱 옵시디언 풍 레이아웃 우측 토글 패널 (목차 / 첨부 / 버전 / 할 일 / 백링크 / 그래프).
// MemoWorkbench 가 활성 노트와 패널 키 (`rightPanel`) 가 있을 때만 이 컴포넌트를
// 그린다. 컴포넌트 내부에서는 항상 활성 노트 + 패널이 있다고 가정한다.

import { useDeferredValue, useMemo, type ReactElement, type ReactNode } from "react";
import { IconX } from "./Icons";
import { AuthenticatedImagePreview } from "./AuthenticatedImagePreview";
import { noteOutline } from "./outline";
import { textWithLinkNames } from "./wikilinkPaths";
import { REASON_LABEL, formatBytes } from "./utils";
import type { Attachment, NoteDetail, NoteVersion } from "@/lib/api";
import type { BacklinkItem, TodoPanelItem } from "./workbenchTypes";

export type RightPanelKind = "files" | "todos" | "versions" | "backlinks" | "outline" | "graph";

export type WorkbenchRightPanelProps = {
  activeNote: NoteDetail;
  /** 지금 편집 중인 본문 (목차를 뽑는다). */
  content: string;
  /** 목차에서 고른 제목으로 간다. */
  goToHeading: (lineIndex: number) => void;
  rightPanel: RightPanelKind;
  setRightPanel: (next: RightPanelKind | null) => void;
  token: string;
  handleUpload: (files: FileList | null) => Promise<void> | void;
  handleDeleteAttachment: (attachment: Attachment) => Promise<void> | void;
  todoItems: TodoPanelItem[];
  todoLoading: boolean;
  refreshTodoItems: () => Promise<void> | void;
  toggleTodoFromPanel: (item: TodoPanelItem) => Promise<void> | void;
  /** 노트를 열고 해당 줄(0부터)로 캐럿을 옮긴다. */
  openNoteAtLine: (noteId: string, lineIndex: number) => Promise<void> | void;
  versions: NoteVersion[];
  handleRestoreVersion: (version: NoteVersion) => Promise<void> | void;
  backlinks: BacklinkItem[];
  brokenLinks: string[];
  backlinksLoading: boolean;
  refreshBacklinks: () => Promise<void> | void;
  /** 아직 없는 노트를 가리키는 링크를 눌렀을 때 — 그 제목으로 노트를 만들어 연다. */
  openLinkTitle: (title: string) => Promise<void> | void;
  /** 이 노트 주변 그래프 (./LocalGraph). */
  localGraph: ReactNode;
};

export function WorkbenchRightPanel(props: WorkbenchRightPanelProps): ReactElement {
  const {
    activeNote,
    content,
    goToHeading,
    rightPanel,
    setRightPanel,
    token,
    handleUpload,
    handleDeleteAttachment,
    todoItems,
    todoLoading,
    refreshTodoItems,
    toggleTodoFromPanel,
    openNoteAtLine,
    versions,
    handleRestoreVersion,
    backlinks,
    brokenLinks,
    backlinksLoading,
    refreshBacklinks,
    openLinkTitle,
    localGraph,
  } = props;

  return (
    <aside data-right-panel="" className="flex h-full min-w-0 flex-col border-l border-ink-900/10 bg-panel panelover:absolute panelover:inset-y-0 panelover:right-0 panelover:z-[32] panelover:w-[min(380px,100%)] panelover:shadow-xl">
      <header className="touch-targets flex h-10 shrink-0 touch:h-[52px] touch:text-[14px] items-center gap-0.5 border-b border-ink-900/10 px-2 text-[12px]">
        <button
          type="button"
          onClick={() => setRightPanel("outline")}
          className={`whitespace-nowrap rounded px-1.5 py-0.5 ${
            rightPanel === "outline" ? "bg-black/10 text-ink-900" : "text-ink-900/55 hover:bg-black/5"
          }`}
        >
          목차
        </button>
        <button
          type="button"
          onClick={() => setRightPanel("files")}
          className={`whitespace-nowrap rounded px-1.5 py-0.5 ${
            rightPanel === "files" ? "bg-black/10 text-ink-900" : "text-ink-900/55 hover:bg-black/5"
          }`}
        >
          첨부
        </button>
        <button
          type="button"
          onClick={() => setRightPanel("versions")}
          className={`whitespace-nowrap rounded px-1.5 py-0.5 ${
            rightPanel === "versions" ? "bg-black/10 text-ink-900" : "text-ink-900/55 hover:bg-black/5"
          }`}
        >
          버전
        </button>
        <button
          type="button"
          onClick={() => setRightPanel("todos")}
          className={`whitespace-nowrap rounded px-1.5 py-0.5 ${
            rightPanel === "todos" ? "bg-black/10 text-ink-900" : "text-ink-900/55 hover:bg-black/5"
          }`}
        >
          할 일
        </button>
        <button
          type="button"
          onClick={() => setRightPanel("backlinks")}
          className={`whitespace-nowrap rounded px-1.5 py-0.5 ${
            rightPanel === "backlinks" ? "bg-black/10 text-ink-900" : "text-ink-900/55 hover:bg-black/5"
          }`}
        >
          백링크
        </button>
        <button
          type="button"
          onClick={() => setRightPanel("graph")}
          className={`whitespace-nowrap rounded px-1.5 py-0.5 ${
            rightPanel === "graph" ? "bg-black/10 text-ink-900" : "text-ink-900/55 hover:bg-black/5"
          }`}
        >
          그래프
        </button>
        <button
          type="button"
          onClick={() => setRightPanel(null)}
          title="패널 닫기"
          aria-label="패널 닫기"
          className="ml-auto grid h-7 w-7 place-items-center rounded text-ink-900/55 hover:bg-black/5 hover:text-ink-900"
        >
          <IconX size={14} />
        </button>
      </header>

      <div className="flex-1 overflow-y-auto p-3 text-[13px]">
        {rightPanel === "outline" ? (
          <OutlinePanel content={content} goToHeading={goToHeading} />
        ) : rightPanel === "graph" ? (
          localGraph
        ) : rightPanel === "files" ? (
          <FilesPanel
            activeNote={activeNote}
            token={token}
            handleUpload={handleUpload}
            handleDeleteAttachment={handleDeleteAttachment}
          />
        ) : rightPanel === "todos" ? (
          <TodosPanel
            todoItems={todoItems}
            todoLoading={todoLoading}
            refreshTodoItems={refreshTodoItems}
            toggleTodoFromPanel={toggleTodoFromPanel}
            openNoteAtLine={openNoteAtLine}
          />
        ) : rightPanel === "backlinks" ? (
          <BacklinksPanel
            backlinks={backlinks}
            brokenLinks={brokenLinks}
            loading={backlinksLoading}
            refresh={refreshBacklinks}
            openNoteAtLine={openNoteAtLine}
            openLinkTitle={openLinkTitle}
          />
        ) : (
          <VersionsPanel versions={versions} handleRestoreVersion={handleRestoreVersion} />
        )}
      </div>
    </aside>
  );
}

// ---------- 목차 ----------

function OutlinePanel({ content, goToHeading }: { content: string; goToHeading: (lineIndex: number) => void }): ReactElement {
  // 글자를 치는 것이 먼저고, 목차는 틈이 날 때 따라온다.
  const settled = useDeferredValue(content);
  const items = useMemo(() => noteOutline(settled), [settled]);
  if (items.length === 0) {
    return (
      <p className="text-[12px] leading-5 text-ink-900/55">
        제목이 없습니다. 줄 앞에 <span className="font-mono">#</span> 과 빈칸을 넣으면 제목이 됩니다.
      </p>
    );
  }
  return (
    <nav aria-label="목차">
      <ul>
        {items.map((item) => (
          <li key={item.lineIndex}>
            <button
              type="button"
              onClick={() => goToHeading(item.lineIndex)}
              className={`block w-full break-words rounded px-2 py-1 text-left leading-5 hover:bg-black/5 touch:min-h-11 touch:text-[15px] ${
                item.depth === 0 ? "font-semibold text-ink-900" : "text-ink-900/75"
              }`}
              style={{ paddingLeft: 8 + item.depth * 14 }}
            >
              {item.text}
            </button>
          </li>
        ))}
      </ul>
    </nav>
  );
}

// ---------- 첨부 ----------

function FilesPanel(props: {
  activeNote: NoteDetail;
  token: string;
  handleUpload: (files: FileList | null) => Promise<void> | void;
  handleDeleteAttachment: (attachment: Attachment) => Promise<void> | void;
}): ReactElement {
  const { activeNote, token, handleUpload, handleDeleteAttachment } = props;
  const liveAttachments = activeNote.attachments.filter((a) => !a.deleted_at);
  return (
    <div className="space-y-3">
      <label className="block w-full cursor-pointer rounded border border-dashed border-ink-900/20 bg-white/50 px-3 py-2 text-center text-[12px] text-ink-900/60 hover:bg-white">
        파일 업로드
        <input
          type="file"
          multiple
          className="hidden"
          onChange={(ev) => {
            void handleUpload(ev.target.files);
          }}
        />
      </label>
      {liveAttachments.length === 0 ? (
        <p className="text-[12px] text-ink-900/45">
          첨부가 없습니다. 이미지·오디오·일반 파일 모두 가능합니다.
        </p>
      ) : (
        liveAttachments.map((att) => (
          <div key={att.id} className="rounded border border-ink-900/12 bg-white p-2">
            {att.kind === "image" ? (
              <AuthenticatedImagePreview
                attachmentId={att.id}
                token={token}
                caption={att.original_filename}
              />
            ) : (
              <p className="text-[12px] text-ink-900/70">
                <span className="font-mono">[{att.kind}]</span> {att.original_filename} ·{" "}
                {formatBytes(att.size_bytes)}
              </p>
            )}
            <button
              type="button"
              className="mt-2 w-full rounded border touch:min-h-11 border-amber-200 px-2 py-1 text-[11px] text-amber-800 hover:bg-amber-50"
              onClick={() => {
                void handleDeleteAttachment(att);
              }}
            >
              제거
            </button>
          </div>
        ))
      )}
    </div>
  );
}

// ---------- 할 일 ----------

function TodosPanel(props: {
  todoItems: TodoPanelItem[];
  todoLoading: boolean;
  refreshTodoItems: () => Promise<void> | void;
  toggleTodoFromPanel: (item: TodoPanelItem) => Promise<void> | void;
  openNoteAtLine: (noteId: string, lineIndex: number) => Promise<void> | void;
}): ReactElement {
  const { todoItems, todoLoading, refreshTodoItems, toggleTodoFromPanel, openNoteAtLine } = props;
  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <div>
          <p className="text-[12px] font-semibold text-ink-900">모든 할 일</p>
          <p className="text-[11px] text-ink-900/45">
            미완료 {todoItems.filter((x) => !x.checked).length}개 · 완료{" "}
            {todoItems.filter((x) => x.checked).length}개
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            void refreshTodoItems();
          }}
          className="rounded border border-ink-900/10 bg-white px-2 py-1 text-[11px] touch:min-h-11 touch:px-3 touch:text-[13px] text-ink-900/60 hover:bg-black/5"
        >
          새로고침
        </button>
      </div>
      {todoLoading ? (
        <p className="rounded border border-ink-900/10 bg-white px-3 py-4 text-center text-[12px] text-ink-900/45">
          할 일을 불러오는 중…
        </p>
      ) : todoItems.length === 0 ? (
        <p className="rounded border border-ink-900/10 bg-white px-3 py-4 text-center text-[12px] text-ink-900/45">
          아직 체크리스트가 없습니다. 본문의 줄 앞에 <span className="font-mono">[]</span> 를 적고 스페이스를 눌러 보세요.
        </p>
      ) : (
        <div className="space-y-2">
          {todoItems
            .slice()
            .sort(
              (a, b) =>
                Number(a.checked) - Number(b.checked) || a.noteTitle.localeCompare(b.noteTitle),
            )
            .map((item) => (
              <article
                key={item.id}
                className={`rounded border border-ink-900/10 bg-white p-2 ${
                  item.checked ? "opacity-60" : ""
                }`}
              >
                <div className="flex items-start gap-2">
                  <button
                    type="button"
                    aria-label={item.checked ? "할 일 미완료로 바꾸기" : "할 일 완료로 바꾸기"}
                    aria-pressed={item.checked}
                    onClick={() => {
                      void toggleTodoFromPanel(item);
                    }}
                    className={`relative mt-0.5 grid h-4 w-4 shrink-0 touch:h-5 touch:w-5 touch:after:absolute touch:after:-inset-3 touch:after:content-[''] place-items-center rounded border text-[11px] leading-none ${
                      item.checked
                        ? "border-check bg-check text-white"
                        : "border-ink-900/25 bg-white text-transparent hover:border-check"
                    }`}
                  >
                    ✓
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      void openNoteAtLine(item.noteId, item.lineIndex);
                    }}
                    className="min-w-0 flex-1 text-left"
                  >
                    <p
                      className={`break-words text-[13px] ${
                        item.checked ? "line-through text-ink-900/45" : "text-ink-900"
                      }`}
                    >
                      {textWithLinkNames(item.text)}
                    </p>
                    <p className="mt-1 truncate text-[11px] text-ink-900/40">
                      {item.noteTitle} · {item.lineIndex + 1}번째 줄
                    </p>
                  </button>
                </div>
              </article>
            ))}
        </div>
      )}
    </div>
  );
}

// ---------- 백링크 ----------

function BacklinksPanel(props: {
  backlinks: BacklinkItem[];
  brokenLinks: string[];
  loading: boolean;
  refresh: () => Promise<void> | void;
  openNoteAtLine: (noteId: string, lineIndex: number) => Promise<void> | void;
  openLinkTitle: (title: string) => Promise<void> | void;
}): ReactElement {
  const { backlinks, brokenLinks, loading, refresh, openNoteAtLine, openLinkTitle } = props;
  const noteCount = new Set(backlinks.map((b) => b.noteId)).size;
  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <div>
          <p className="text-[12px] font-semibold text-ink-900">이 노트를 참조하는 노트</p>
          <p className="text-[11px] text-ink-900/45">
            노트 {noteCount}개 · 링크 {backlinks.length}개
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            void refresh();
          }}
          className="rounded border border-ink-900/10 bg-white px-2 py-1 text-[11px] touch:min-h-11 touch:px-3 touch:text-[13px] text-ink-900/60 hover:bg-black/5"
        >
          새로고침
        </button>
      </div>
      {loading ? (
        <p className="rounded border border-ink-900/10 bg-white px-3 py-4 text-center text-[12px] text-ink-900/45">
          백링크를 찾는 중…
        </p>
      ) : backlinks.length === 0 ? (
        <p className="rounded border border-ink-900/10 bg-white px-3 py-4 text-center text-[12px] text-ink-900/45">
          아직 이 노트를 참조하는 노트가 없습니다. 다른 노트에서{" "}
          <span className="font-mono">[[이 노트 제목]]</span> 으로 연결해 보세요.
        </p>
      ) : (
        <div className="space-y-2">
          {backlinks.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                void openNoteAtLine(item.noteId, item.lineIndex);
              }}
              className="block w-full rounded border border-ink-900/10 bg-white p-2 text-left hover:bg-black/[0.03]"
            >
              <p className="truncate text-[12px] font-semibold text-ink-900">{item.noteTitle}</p>
              <p className="mt-1 line-clamp-2 break-words text-[12px] text-ink-900/65">{item.text}</p>
              <p className="mt-1 text-[11px] text-ink-900/40">{item.lineIndex + 1}번째 줄</p>
            </button>
          ))}
        </div>
      )}
      {brokenLinks.length > 0 ? (
        <div className="space-y-1.5 border-t border-ink-900/10 pt-3">
          <p className="text-[12px] font-semibold text-ink-900">아직 없는 노트로 가는 링크</p>
          <p className="text-[11px] text-ink-900/45">누르면 그 제목으로 노트를 만들어 엽니다.</p>
          <div className="flex flex-wrap gap-1">
            {brokenLinks.map((title) => (
              <button
                key={title}
                type="button"
                onClick={() => {
                  void openLinkTitle(title);
                }}
                className="rounded bg-amber-50 px-1.5 py-0.5 text-[11px] touch:min-h-11 touch:px-3 touch:text-[13px] text-amber-800 hover:bg-amber-100"
              >
                [[{title}]]
              </button>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}

// ---------- 버전 ----------

function VersionsPanel(props: {
  versions: NoteVersion[];
  handleRestoreVersion: (version: NoteVersion) => Promise<void> | void;
}): ReactElement {
  const { versions, handleRestoreVersion } = props;
  if (versions.length === 0) {
    return <p className="text-[12px] text-ink-900/45">아직 저장된 버전이 없습니다.</p>;
  }
  return (
    <div className="space-y-2">
      {versions.slice(0, 32).map((v) => (
        <article key={v.id} className="rounded border border-ink-900/12 bg-white px-2 py-2">
          <div className="flex items-start justify-between gap-2">
            <div>
              <p className="text-[12px] font-semibold text-ink-900">#{v.version_index}</p>
              <p className="text-[11px] text-ink-900/55">
                {new Date(v.created_at).toLocaleString()}
              </p>
              <p className="text-[10px] uppercase tracking-[0.18em] text-ink-900/45">
                {REASON_LABEL[v.reason] ?? v.reason}
              </p>
            </div>
            <button
              type="button"
              className="text-[11px] font-semibold text-sky-700 touch:min-h-11 touch:px-2 touch:text-[13px]"
              onClick={() => {
                void handleRestoreVersion(v);
              }}
            >
              되돌리기
            </button>
          </div>
          <p className="mt-1 line-clamp-2 text-[12px] text-ink-900/65">{v.title}</p>
        </article>
      ))}
    </div>
  );
}
