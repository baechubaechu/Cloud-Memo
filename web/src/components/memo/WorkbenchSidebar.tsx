// 데스크톱 옵시디언풍 사이드바. 트리/검색/DnD/멀티선택 JSX + 두 개의 큰 render
// helper(`renderNoteRow`, `renderTreeItems`). state / handler / selector 는
// ./useSidebarTree 와 Workbench 가 들고 있고, 이 컴포넌트는 props 로만 받는다
// (= 단방향 표시 컴포넌트).

import { memo, useRef, useState, type DragEvent, type MouseEvent, type ReactElement, type RefObject } from "react";
import {
  IconChevronDown,
  IconChevronRight,
  IconFile,
  IconFilePlus,
  IconFolder,
  IconFolderOpen,
  IconFolderPlus,
  IconLock,
  IconLockOpen,
  IconMoreHorizontal,
  IconSearch,
  IconSort,
  IconStar,
  IconX,
} from "./Icons";
import { ChoiceMenu } from "./ChoiceMenu";
import { DragHint, hideDragImage } from "./DragHint";
import { NOTE_SORTS, sortNotes, type NoteSort } from "./noteSort";
import { SearchHighlight } from "./SearchHighlight";
import { searchText, type SearchMatch } from "./searchText";
import { formatBytes, formatDateTime } from "./utils";
import { DND_MIME_FOLDER, DND_MIME_MULTI, DND_MIME_NOTE, dndHasMime } from "./utils";
import { describeSelection } from "./treeSelection";
import { useMarqueeSelect } from "./useMarqueeSelect";
import type { Folder, NoteListItem, StorageUsage, Tag } from "@/lib/api";
import type {
  ContextMenuTarget,
  CreatingFolderState,
  DragItem,
  HoverMeta,
  ListMode,
  ListStatus,
  RenamingState,
} from "./workbenchTypes";

export type WorkbenchSidebarProps = {
  // ---- 검색 ----
  query: string;
  onQueryChange: (next: string) => void;
  searchInputRef: RefObject<HTMLInputElement | null>;
  activeSearchTagToken: string | null;
  tagAutocomplete: Tag[];
  applyTagAutocomplete: (tagName: string) => void;

  // ---- 헤더 (모드 표시 + 전체 펼침/접기 + 새 폴더 + 새 노트 + 정렬) ----
  mode: ListMode;
  folderOptions: Folder[];
  allFoldersExpanded: boolean;
  toggleExpandAllFolders: () => void;
  beginCreateFolder: (parentId: string | null) => void;
  handleNewNoteIn: (folderId: string | null) => void;
  debouncedQuery: string;

  // ---- 트리 데이터 ----
  notes: NoteListItem[];
  noteSort: NoteSort;
  onNoteSortChange: (sort: NoteSort) => void;
  expandedFolders: Set<string>;
  toggleFolderExpanded: (folderId: string) => void;
  /** 비밀번호로 잠근 폴더를 열어 둔 상태인지. */
  locksOpen: boolean;
  openLockedFolder: (folderId: string) => void;
  relockFolders: () => void;
  childrenOf: (parentId: string | null) => Folder[];
  notesInFolder: (folderId: string | null) => NoteListItem[];
  showTree: boolean;
  /** 목록을 아직 못 받았거나 받지 못한 상태를 "노트가 없음"과 구분한다. */
  listStatus: ListStatus;
  onRetryList: () => void;

  // ---- 활성 / 선택 ----
  activeNoteId: string | undefined;
  selectedNoteIds: Set<string>;
  selectedFolderIds: Set<string>;
  setSelection: (noteIds: Set<string>, folderIds: Set<string>) => void;
  toggleFolderSelected: (folderId: string) => void;
  /** 고른 여러 개를 옮기거나 지우는 중. */
  bulkStatus: string | null;
  handleSelectNote: (
    note: NoteListItem,
    opts: { shiftKey: boolean; toggleKey: boolean },
  ) => void;
  loadNote: (id: string) => void;
  /** 검색에서 찾은 줄(0부터)로 간다. */
  openMatch: (id: string, lineIndex: number) => void;
  openNoteInNewTab: (id: string) => void;

  // ---- 인라인 이름 변경 ----
  renaming: RenamingState;
  setRenaming: (
    updater:
      | RenamingState
      | ((prev: RenamingState) => RenamingState),
  ) => void;
  commitRename: () => void;
  cancelRename: () => void;

  // ---- 인라인 새 폴더 생성 ----
  creatingFolder: CreatingFolderState;
  setCreatingFolder: (
    updater:
      | CreatingFolderState
      | ((prev: CreatingFolderState) => CreatingFolderState),
  ) => void;
  commitCreateFolder: () => void;
  cancelCreateFolder: () => void;

  // ---- 컨텍스트 메뉴 / 호버 (트리거만) ----
  setContextMenu: (target: ContextMenuTarget | null) => void;
  scheduleHoverMeta: (
    meta: Omit<HoverMeta, "x" | "y">,
    x: number,
    y: number,
  ) => void;
  setHoverMeta: (
    updater: HoverMeta | null | ((prev: HoverMeta | null) => HoverMeta | null),
  ) => void;
  clearHoverMeta: () => void;

  // ---- 드래그 앤 드롭 ----
  draggedItem: DragItem | null;
  setDraggedItem: (item: DragItem | null) => void;
  draggedItemRef: { current: DragItem | null };
  folderDropHoverId: string | null;
  setFolderDropHoverId: (id: string | null) => void;
  rootDropActive: boolean;
  setRootDropActive: (v: boolean) => void;
  canDropIntoFolder: (folderId: string | null, item: DragItem | null) => boolean;
  /** 끌어 온 항목을 그 폴더 안으로 (null 이면 루트로) 옮긴다. */
  dropOnto: (ev: React.DragEvent, targetFolderId: string | null) => void;

  // ---- 휴지통 (mode === "trash" 일 때 목록 대신 그린다) ----
  onRestoreNote: (id: string) => void;
  onPurgeNote: (id: string, title: string) => void;
  onEmptyTrash: () => void;

  // ---- 푸터 ----
  usage: StorageUsage | null;
  handleExport: () => void;
};

// 본문 입력마다 Workbench 가 다시 그려져도 props 가 같으면 트리를 다시 그리지 않는다.
// 그래서 넘기는 핸들러는 고정돼 있어야 한다 (useStableHandlers).
export const WorkbenchSidebar = memo(function WorkbenchSidebar(props: WorkbenchSidebarProps): ReactElement {
  const {
    query,
    onQueryChange,
    searchInputRef,
    activeSearchTagToken,
    tagAutocomplete,
    applyTagAutocomplete,
    mode,
    folderOptions,
    allFoldersExpanded,
    toggleExpandAllFolders,
    beginCreateFolder,
    handleNewNoteIn,
    debouncedQuery,
    notes,
    noteSort,
    onNoteSortChange,
    expandedFolders,
    toggleFolderExpanded,
    locksOpen,
    openLockedFolder,
    relockFolders,
    childrenOf,
    notesInFolder,
    showTree,
    listStatus,
    onRetryList,
    activeNoteId,
    selectedNoteIds,
    selectedFolderIds,
    setSelection,
    toggleFolderSelected,
    bulkStatus,
    handleSelectNote,
    loadNote,
    openMatch,
    openNoteInNewTab,
    renaming,
    setRenaming,
    commitRename,
    cancelRename,
    creatingFolder,
    setCreatingFolder,
    commitCreateFolder,
    cancelCreateFolder,
    setContextMenu,
    scheduleHoverMeta,
    setHoverMeta,
    clearHoverMeta,
    draggedItem,
    setDraggedItem,
    draggedItemRef,
    folderDropHoverId,
    setFolderDropHoverId,
    rootDropActive,
    setRootDropActive,
    canDropIntoFolder,
    dropOnto,
    onRestoreNote,
    onPurgeNote,
    onEmptyTrash,
    usage,
    handleExport,
  } = props;

  const archiveView = mode === "archive";
  const needle = searchText(debouncedQuery);
  const listRef = useRef<HTMLUListElement>(null);
  const boxRef = useRef<HTMLLIElement>(null);
  const onMarqueeStart = useMarqueeSelect({
    listRef,
    boxRef,
    enabled: listStatus === "ready" && mode !== "trash",
    selectedNoteIds,
    selectedFolderIds,
    onSelect: setSelection,
    onStart: clearHoverMeta,
  });
  // 노트를 열면 그 노트 하나가 골라진 상태가 되므로, 둘 이상일 때만 "여러 개 선택"으로 보인다.
  const multiSelected = selectedNoteIds.size + selectedFolderIds.size >= 2;
  const selectedRow = "bg-sky-100 text-ink-900";

  /** 고른 여러 개 중 하나를 끌면 전부 옮긴다. 그런 끌기였으면 true. */
  const startMultiDrag = (ev: DragEvent, selected: boolean): boolean => {
    if (!selected || !multiSelected) return false;
    clearHoverMeta();
    const item = { kind: "multi" as const, noteIds: [...selectedNoteIds], folderIds: [...selectedFolderIds] };
    ev.dataTransfer.setData(DND_MIME_MULTI, "1");
    ev.dataTransfer.effectAllowed = "move";
    hideDragImage(ev.dataTransfer);
    draggedItemRef.current = item;
    window.setTimeout(() => setDraggedItem(item), 0);
    return true;
  };
  const openSelectionMenu = (ev: MouseEvent, selected: boolean): boolean => {
    if (!selected || !multiSelected) return false;
    setContextMenu({ kind: "selection", x: ev.clientX, y: ev.clientY });
    return true;
  };

  const renderNoteRow = (n: NoteListItem): ReactElement => {
    const isActive = n.id === activeNoteId;
    const isSelected = selectedNoteIds.has(n.id);
    const isRenaming = renaming?.kind === "note" && renaming.id === n.id;
    const isDragging =
      (draggedItem?.kind === "note" && draggedItem.id === n.id) ||
      (draggedItem?.kind === "multi" && draggedItem.noteIds.includes(n.id));
    return (
      <li key={`n-${n.id}`} className="list-none">
        <div
          role="button"
          tabIndex={0}
          data-tree-row="note"
          data-tree-id={n.id}
          draggable={!isRenaming}
          onDragStart={(ev) => {
            if (isRenaming) {
              ev.preventDefault();
              return;
            }
            ev.stopPropagation();
            if (startMultiDrag(ev, isSelected)) return;
            ev.dataTransfer.setData(DND_MIME_NOTE, n.id);
            ev.dataTransfer.setData("text/plain", n.id);
            ev.dataTransfer.effectAllowed = "move";
            hideDragImage(ev.dataTransfer);
            const item: DragItem = { kind: "note", id: n.id };
            draggedItemRef.current = item;
            // dragstart 동기 처리 중 setState로 DOM이 변경되면 일부 브라우저가
            // 드래그를 중단하므로, draggedItem 상태 갱신은 한 틱 미룬다.
            window.setTimeout(() => setDraggedItem(item), 0);
          }}
          onDragEnd={() => {
            draggedItemRef.current = null;
            setDraggedItem(null);
            setFolderDropHoverId(null);
            setRootDropActive(false);
          }}
          onContextMenu={(ev) => {
            ev.preventDefault();
            ev.stopPropagation();
            if (openSelectionMenu(ev, isSelected)) return;
            setContextMenu({ kind: "note", id: n.id, x: ev.clientX, y: ev.clientY });
          }}
          onClick={(ev) => {
            if (isRenaming) return;
            handleSelectNote(n, {
              shiftKey: ev.shiftKey,
              toggleKey: ev.metaKey || ev.ctrlKey,
            });
            loadNote(n.id);
          }}
          // 가운데 버튼은 새 탭. mousedown 을 막지 않으면 자동 스크롤이 켜진다.
          onMouseDown={(ev) => {
            if (ev.button === 1) ev.preventDefault();
          }}
          onAuxClick={(ev) => {
            if (ev.button !== 1 || isRenaming) return;
            ev.preventDefault();
            openNoteInNewTab(n.id);
          }}
          onKeyDown={(ev) => {
            if (isRenaming) return;
            if (ev.key === "Enter" || ev.key === " ") {
              ev.preventDefault();
              handleSelectNote(n, { shiftKey: false, toggleKey: false });
              loadNote(n.id);
            }
          }}
          onMouseEnter={(ev) =>
            scheduleHoverMeta(
              {
                kind: "note",
                id: n.id,
                label: n.title || "무제 노트",
                createdAt: n.created_at,
                updatedAt: n.updated_at,
              },
              ev.clientX,
              ev.clientY,
            )
          }
          onMouseMove={(ev) => {
            setHoverMeta((prev) =>
              prev && prev.kind === "note" && prev.id === n.id
                ? { ...prev, x: ev.clientX, y: ev.clientY }
                : prev,
            );
          }}
          onMouseLeave={clearHoverMeta}
          className={`flex cursor-pointer items-center gap-1 rounded py-1 pr-2 outline-none touch:min-h-11 touch:pr-0 ${
            isSelected && multiSelected
              ? selectedRow
              : isActive
              ? "bg-black/[0.08] text-ink-900"
              : isSelected
                ? "bg-black/[0.05] text-ink-900"
                : "hover:bg-black/5"
          } ${isDragging ? "opacity-40" : ""}`}
          style={{ paddingLeft: 6 }}
        >
          <span className="grid h-5 w-5 shrink-0 place-items-center text-ink-900/40">
            <IconFile size={14} />
          </span>
          {isRenaming && renaming ? (
            <input
              autoFocus
              value={renaming.draft}
              onChange={(ev) =>
                setRenaming((prev) => (prev ? { ...prev, draft: ev.target.value } : prev))
              }
              onFocus={(ev) => ev.currentTarget.select()}
              onClick={(ev) => ev.stopPropagation()}
              onMouseDown={(ev) => ev.stopPropagation()}
              onDragStart={(ev) => ev.stopPropagation()}
              onBlur={() => commitRename()}
              onKeyDown={(ev) => {
                if (ev.key === "Enter") {
                  ev.preventDefault();
                  commitRename();
                } else if (ev.key === "Escape") {
                  ev.preventDefault();
                  cancelRename();
                }
              }}
              className="h-5 min-w-0 flex-1 rounded border touch:h-9 border-sky-400 bg-white px-1 text-[13px] outline-none"
            />
          ) : (
            <span className="line-clamp-1 flex-1 text-[14px]">
              <SearchHighlight text={n.title || "무제 노트"} needle={needle} />
            </span>
          )}
          {!isRenaming && n.is_favorite ? (
            <span className="shrink-0 text-ink-900/55">
              <IconStar size={11} filled />
            </span>
          ) : null}
          {/* 터치 기기에는 우클릭이 없으므로 메뉴 버튼을 보인다. */}
          {isRenaming ? null : (
            <button
              type="button"
              aria-label="노트 메뉴"
              onClick={(ev) => {
                ev.stopPropagation();
                const r = ev.currentTarget.getBoundingClientRect();
                setContextMenu({ kind: "note", id: n.id, x: r.right, y: r.bottom });
              }}
              className="-my-1 hidden h-11 w-11 shrink-0 place-items-center text-ink-900/45 touch:grid"
            >
              <IconMoreHorizontal size={16} />
            </button>
          )}
        </div>
        {needle && n.matches?.length ? (
          <SearchMatches key={needle} note={n} matches={n.matches} needle={needle} onOpen={openMatch} />
        ) : null}
      </li>
    );
  };

  const renderTreeItems = (parentId: string | null): ReactElement[] => {
    const items: ReactElement[] = [];
    const folders = childrenOf(parentId);
    for (const f of folders) {
      const closed = f.locked && !locksOpen;
      const expanded = expandedFolders.has(f.id) && !closed;
      const isRenaming = renaming?.kind === "folder" && renaming.id === f.id;
      const isSelected = selectedFolderIds.has(f.id);
      const isDragging =
        (draggedItem?.kind === "folder" && draggedItem.id === f.id) ||
        (draggedItem?.kind === "multi" && draggedItem.folderIds.includes(f.id));
      const isDropTarget = folderDropHoverId === f.id;
      items.push(
        <li
          key={`f-${f.id}`}
          /* border 로만 표시해 ring(외곽 페인팅)이 스크롤 컨테이너에서 잘리지 않게 함 */
          className={`list-none rounded-md ${
            isDropTarget
              ? "border border-sky-400 bg-sky-100/60"
              : "border border-transparent"
          }`}
          onDragOver={(ev) => {
            const item = draggedItemRef.current;
            if (!item) return;
            // 놓을 수 없는 폴더(이미 들어 있는 폴더, 끌고 있는 폴더 자신) 위에서 놓아도 바깥 폴더나 루트로 가지 않게 한다.
            ev.stopPropagation();
            setRootDropActive(false);
            if (!canDropIntoFolder(f.id, item)) {
              setFolderDropHoverId(null);
              return;
            }
            ev.preventDefault();
            ev.dataTransfer.dropEffect = "move";
            setFolderDropHoverId(f.id);
          }}
          onDragLeave={(ev) => {
            const next = ev.relatedTarget as Node | null;
            if (!next || !(ev.currentTarget as HTMLElement).contains(next)) {
              if (folderDropHoverId === f.id) setFolderDropHoverId(null);
            }
          }}
          onDrop={(ev) => {
            ev.preventDefault();
            ev.stopPropagation();
            dropOnto(ev, f.id);
          }}
        >
          <div
            data-tree-row="folder"
            data-tree-id={f.id}
            draggable={!isRenaming}
            onDragStart={(ev) => {
              if (isRenaming) {
                ev.preventDefault();
                return;
              }
              ev.stopPropagation();
              if (startMultiDrag(ev, isSelected)) return;
              ev.dataTransfer.setData(DND_MIME_FOLDER, f.id);
              ev.dataTransfer.setData("text/plain", f.id);
              ev.dataTransfer.effectAllowed = "move";
              hideDragImage(ev.dataTransfer);
              const item: DragItem = { kind: "folder", id: f.id };
              draggedItemRef.current = item;
              window.setTimeout(() => setDraggedItem(item), 0);
            }}
            onDragEnd={() => {
              draggedItemRef.current = null;
              setDraggedItem(null);
              setFolderDropHoverId(null);
              setRootDropActive(false);
            }}
            onContextMenu={(ev) => {
              ev.preventDefault();
              ev.stopPropagation();
              if (openSelectionMenu(ev, isSelected)) return;
              setContextMenu({ kind: "folder", id: f.id, x: ev.clientX, y: ev.clientY });
            }}
            onClick={(ev) => {
              if (isRenaming) return;
              if (ev.ctrlKey || ev.metaKey) {
                toggleFolderSelected(f.id);
                return;
              }
              if (closed) {
                openLockedFolder(f.id);
                return;
              }
              toggleFolderExpanded(f.id);
            }}
            onMouseEnter={(ev) =>
              scheduleHoverMeta(
                {
                  kind: "folder",
                  id: f.id,
                  label: f.name,
                  closed,
                  folderCount: folderOptions.filter((x) => x.parent_id === f.id).length,
                  noteCount: notes.filter((n) => n.folder_id === f.id).length,
                },
                ev.clientX,
                ev.clientY,
              )
            }
            onMouseMove={(ev) => {
              setHoverMeta((prev) =>
                prev && prev.kind === "folder" && prev.id === f.id
                  ? { ...prev, x: ev.clientX, y: ev.clientY }
                  : prev,
              );
            }}
            onMouseLeave={clearHoverMeta}
            /* 위아래 테두리 1px 씩을 더해 폴더 한 줄이 24px 이 된다. 터치 화면은 누르기 쉽게 44px 그대로. */
            className={`group flex h-[22px] items-center gap-1 rounded pr-1 touch:h-auto touch:min-h-11 touch:py-1 touch:pr-0 ${
              isSelected ? selectedRow : "hover:bg-black/5"
            } ${
              isDragging ? "opacity-40" : ""
            }`}
            style={{ paddingLeft: 4 }}
          >
            <span
              className="grid h-5 w-6 shrink-0 place-items-center rounded text-ink-900/45"
              aria-hidden="true"
            >
              {expanded ? (
                <IconChevronDown size={14} strokeWidth={2.6} />
              ) : (
                <IconChevronRight size={14} strokeWidth={2.6} />
              )}
            </span>
            <span className="flex min-w-0 flex-1 items-center gap-1.5 truncate text-left">
              <span className="shrink-0 text-ink-900/55">
                {closed ? <IconLock size={15} /> : expanded ? <IconFolderOpen size={15} /> : <IconFolder size={15} />}
              </span>
              {isRenaming && renaming ? (
                <input
                  autoFocus
                  value={renaming.draft}
                  onChange={(ev) =>
                    setRenaming((prev) =>
                      prev ? { ...prev, draft: ev.target.value } : prev,
                    )
                  }
                  onFocus={(ev) => ev.currentTarget.select()}
                  onClick={(ev) => ev.stopPropagation()}
                  onMouseDown={(ev) => ev.stopPropagation()}
                  onDragStart={(ev) => ev.stopPropagation()}
                  onBlur={() => commitRename()}
                  onKeyDown={(ev) => {
                    if (ev.key === "Enter") {
                      ev.preventDefault();
                      commitRename();
                    } else if (ev.key === "Escape") {
                      ev.preventDefault();
                      cancelRename();
                    }
                  }}
                  className="h-5 min-w-0 flex-1 rounded border touch:h-9 border-sky-400 bg-white px-1 text-[13px] outline-none"
                />
              ) : (
                <span className="truncate text-[14px] text-ink-900/85">{f.name}</span>
              )}
            </span>
            {f.locked && !closed && !isRenaming ? (
              <button
                type="button"
                title="지금 다시 잠그기"
                aria-label="지금 다시 잠그기"
                onClick={(ev) => {
                  ev.stopPropagation();
                  relockFolders();
                }}
                className="grid h-5 w-5 shrink-0 place-items-center rounded text-emerald-700 hover:bg-black/10 touch:-my-1 touch:h-11 touch:w-11"
              >
                <IconLockOpen size={13} />
              </button>
            ) : null}
            <span className={`hidden gap-0.5 touch:!hidden ${closed || archiveView ? "" : "group-hover:flex"}`}>
              <button
                type="button"
                title="이 폴더에 새 노트"
                aria-label="이 폴더에 새 노트"
                onClick={(ev) => {
                  ev.stopPropagation();
                  handleNewNoteIn(f.id);
                }}
                className="grid h-5 w-5 place-items-center rounded text-ink-900/55 hover:bg-black/10 hover:text-ink-900"
              >
                <IconFilePlus size={12} />
              </button>
              <button
                type="button"
                title="하위 폴더 추가"
                aria-label="하위 폴더 추가"
                onClick={(ev) => {
                  ev.stopPropagation();
                  beginCreateFolder(f.id);
                }}
                className="grid h-5 w-5 place-items-center rounded text-ink-900/55 hover:bg-black/10 hover:text-ink-900"
              >
                <IconFolderPlus size={12} />
              </button>
            </span>
            <button
              type="button"
              aria-label="폴더 메뉴"
              onClick={(ev) => {
                ev.stopPropagation();
                const r = ev.currentTarget.getBoundingClientRect();
                setContextMenu({ kind: "folder", id: f.id, x: r.right, y: r.bottom });
              }}
              className="-my-1 hidden h-11 w-11 shrink-0 place-items-center text-ink-900/45 touch:grid"
            >
              <IconMoreHorizontal size={16} />
            </button>
          </div>
          <div
            data-tree-collapsed={expanded ? undefined : ""}
            className="grid transition-[grid-template-rows,opacity] duration-200 ease-out"
            style={{
              gridTemplateRows: expanded ? "1fr" : "0fr",
              opacity: expanded ? 1 : 0.3,
            }}
          >
            <div className="min-h-0 overflow-hidden">
              {/* 하위 목록이 서로 안에 들어 있어 이 여백만으로 한 단계씩 들어간다. 깊이를 곱하면
                  들여쓰기가 겹쳐 쌓여 깊은 폴더의 이름이 화면 밖으로 밀린다. */}
              <ul
                className="border-l border-ink-900/15"
                style={{ marginLeft: 14 }}
              >
                {renderTreeItems(f.id)}
                {creatingFolder && creatingFolder.parentId === f.id ? (
                  <li className="list-none">
                    <div
                      className="flex h-6 items-center gap-1 rounded pr-1 touch:h-auto touch:py-1"
                      style={{ paddingLeft: 4 }}
                    >
                      <span className="grid h-5 w-5 shrink-0 place-items-center text-ink-900/45">
                        <IconChevronRight size={12} strokeWidth={2.6} />
                      </span>
                      <span className="shrink-0 text-ink-900/55">
                        <IconFolder size={14} />
                      </span>
                      <input
                        autoFocus
                        placeholder="새 폴더 이름"
                        value={creatingFolder.draft}
                        onChange={(ev) =>
                          setCreatingFolder((prev) =>
                            prev ? { ...prev, draft: ev.target.value } : prev,
                          )
                        }
                        onFocus={(ev) => ev.currentTarget.select()}
                        onBlur={() => commitCreateFolder()}
                        onKeyDown={(ev) => {
                          if (ev.key === "Enter") {
                            ev.preventDefault();
                            commitCreateFolder();
                          } else if (ev.key === "Escape") {
                            ev.preventDefault();
                            cancelCreateFolder();
                          }
                        }}
                        className="h-5 min-w-0 flex-1 rounded border touch:h-9 border-sky-400 bg-white px-1 text-[13px] outline-none"
                      />
                    </div>
                  </li>
                ) : null}
                {notesInFolder(f.id).map((n) => renderNoteRow(n))}
              </ul>
            </div>
          </div>
        </li>,
      );
    }
    return items;
  };

  const rootNotesNode = showTree ? notesInFolder(null) : [];
  // 자식이 비어있는 루트 영역에서만 "루트로 이동" landing 을 띄운다 (노트가 이미
  // 루트에 있으면 굳이 안내 띄울 필요 없음).
  const draggingNeedsRootLanding = canDropIntoFolder(null, draggedItem);
  const dropFolderName = folderOptions.find((f) => f.id === folderDropHoverId)?.name;
  const dragWhat = !draggedItem ? ""
    : draggedItem.kind === "multi" ? describeSelection(draggedItem)
    : draggedItem.kind === "note" ? notes.find((n) => n.id === draggedItem.id)?.title || "무제 노트"
    : folderOptions.find((f) => f.id === draggedItem.id)?.name ?? "";
  const dragWhere = dropFolderName ? `"${dropFolderName}" 폴더에 넣기`
    : rootDropActive && draggingNeedsRootLanding ? "루트로 옮기기" : null;

  return (
    // aside 와 목록의 z-[1] 은 글자 선명도 때문이다. 목록에 스크롤바가 생기면 그보다 나중에 그려지는
    // 화면(본문 포함)이 투명한 층으로 밀려 Windows 에서 글자가 흐려진다. 목록을 맨 나중에 그리게 한다.
    <aside className="relative z-[1] flex h-full min-w-0 flex-col border-r border-ink-900/10 bg-sidebar text-ink-900/80">
      <div className="flex h-10 shrink-0 items-center border-b border-ink-900/10 px-2 touch:h-[52px]">
        <div className="relative w-full">
          <span className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-ink-900/40">
            <IconSearch size={14} />
          </span>
          <input
            ref={searchInputRef}
            placeholder={archiveView ? "아카이브에서 검색" : "검색 (#태그 + 텍스트)"}
            aria-label={archiveView ? "아카이브에서 검색" : "노트 검색"}
            value={query}
            onChange={(ev) => onQueryChange(ev.target.value)}
            className="block h-[30px] w-full rounded border touch:h-11 border-ink-900/12 bg-white/70 pl-8 pr-9 text-[14px] outline-none touch:pr-12 focus:border-sky-500"
          />
          {query ? (
            <button
              type="button"
              title="검색어 지우기"
              aria-label="검색어 지우기"
              onClick={() => {
                onQueryChange("");
                searchInputRef.current?.focus();
              }}
              className="absolute right-1 top-1/2 grid h-6 w-6 -translate-y-1/2 place-items-center rounded text-ink-900/45 hover:bg-black/5 hover:text-ink-900 touch:right-0 touch:h-11 touch:w-11"
            >
              <IconX size={14} />
            </button>
          ) : null}
          {activeSearchTagToken !== null && tagAutocomplete.length > 0 ? (
            <div className="absolute left-0 right-0 z-20 mt-1 rounded-md border border-ink-900/15 bg-white p-1 shadow-lg">
              {tagAutocomplete.map((tag) => (
                <button
                  key={tag.id}
                  type="button"
                  className="block w-full rounded px-2 py-1 text-left text-[12px] text-ink-900/80 hover:bg-black/5 touch:min-h-11 touch:text-[15px]"
                  onMouseDown={(ev) => {
                    ev.preventDefault();
                    applyTagAutocomplete(tag.name);
                  }}
                >
                  #{tag.name}
                </button>
              ))}
            </div>
          ) : null}
        </div>
      </div>

      <header className="touch-targets flex h-9 shrink-0 items-center touch:h-12 touch:pr-1 justify-between px-3">
        <span className="text-[14px] font-semibold tracking-tight text-ink-900">
          {mode === "favorite" ? "즐겨찾기" : mode === "archive" ? "아카이브" : mode === "trash" ? "휴지통" : "전체 노트"}
        </span>
        <span className="flex items-center gap-0.5">
          <button
            type="button"
            disabled={folderOptions.length === 0}
            onClick={toggleExpandAllFolders}
            title={allFoldersExpanded ? "모든 폴더 접기" : "모든 폴더 펼치기"}
            aria-label={allFoldersExpanded ? "모든 폴더 접기" : "모든 폴더 펼치기"}
            className="grid h-7 w-7 place-items-center rounded text-ink-900/55 hover:bg-black/5 hover:text-ink-900 disabled:opacity-30"
          >
            {allFoldersExpanded ? (
              <IconChevronDown size={16} strokeWidth={2.6} />
            ) : (
              <IconChevronRight size={16} strokeWidth={2.6} />
            )}
          </button>
          <button
            type="button"
            disabled={archiveView}
            onClick={() => beginCreateFolder(null)}
            title="새 폴더"
            aria-label="새 폴더"
            className="grid h-7 w-7 place-items-center rounded text-ink-900/55 hover:bg-black/5 hover:text-ink-900 disabled:opacity-30"
          >
            <IconFolderPlus size={16} />
          </button>
          <button
            type="button"
            disabled={debouncedQuery.length >= 1 || mode === "trash" || archiveView}
            onClick={() => handleNewNoteIn(null)}
            title="새 노트"
            aria-label="새 노트"
            className="grid h-7 w-7 place-items-center rounded text-ink-900/55 hover:bg-black/5 hover:text-ink-900 disabled:opacity-30"
          >
            <IconFilePlus size={16} />
          </button>
          {/* 휴지통은 늘 버린 순서다. */}
          <ChoiceMenu
            below
            disabled={mode === "trash"}
            icon={<IconSort size={16} />}
            label="정렬 순서"
            title={`정렬: ${NOTE_SORTS.find((item) => item.value === noteSort)?.label}`}
            labelClassName="sr-only"
            choices={NOTE_SORTS}
            choice={noteSort}
            onChoose={onNoteSortChange}
            className="grid h-7 w-7 place-items-center rounded text-ink-900/55 hover:bg-black/5 hover:text-ink-900 disabled:opacity-30"
          />
        </span>
      </header>

      {/* 오른쪽 여백은 끌어서 여러 개를 고르기 시작하는 자리다. */}
      <ul
        ref={listRef}
        tabIndex={-1}
        onPointerDown={onMarqueeStart}
        className={`scrollbar-subtle relative z-[1] flex-1 overflow-y-auto py-1 pl-1 pr-6 !outline-none touch:pr-1 ${
          rootDropActive && draggedItem ? "bg-sky-50/60" : ""
        }`}
        onContextMenu={(ev) => {
          ev.preventDefault();
          if (multiSelected) {
            setContextMenu({ kind: "selection", x: ev.clientX, y: ev.clientY });
            return;
          }
          if (archiveView) return;
          setContextMenu({ kind: "blank", x: ev.clientX, y: ev.clientY });
        }}
        onDragOver={(ev) => {
          const mime =
            dndHasMime(ev.dataTransfer, DND_MIME_NOTE) ||
            dndHasMime(ev.dataTransfer, DND_MIME_MULTI) ||
            dndHasMime(ev.dataTransfer, DND_MIME_FOLDER);
          if (!mime && !draggedItemRef.current) return;
          ev.preventDefault();
          ev.dataTransfer.dropEffect = "move";
          setFolderDropHoverId(null);
          setRootDropActive(true);
        }}
        onDragLeave={(ev) => {
          const next = ev.relatedTarget as Node | null;
          if (!next || !(ev.currentTarget as HTMLElement).contains(next)) {
            setRootDropActive(false);
          }
        }}
        onDrop={(ev) => {
          ev.preventDefault();
          dropOnto(ev, null);
        }}
      >
        <li
          ref={boxRef}
          aria-hidden="true"
          className="pointer-events-none absolute z-[6] hidden list-none rounded-sm border border-sky-500 bg-sky-400/20"
        />
        {listStatus === "loading" ? (
          <li role="status" className="list-none px-3 py-8 text-center text-[13px] text-ink-900/45">
            노트를 불러오는 중입니다.
          </li>
        ) : listStatus === "failed" ? (
          <li role="alert" className="touch-targets list-none px-3 py-8 text-center text-[13px] leading-5 text-ink-900/65">
            <p>노트 목록을 불러오지 못했습니다.</p>
            <p>노트가 지워진 것은 아닙니다.</p>
            <button type="button" className="mt-3 rounded-md border border-ink-900/15 bg-white px-3 py-1.5 hover:bg-black/5" onClick={onRetryList}>
              다시 불러오기
            </button>
          </li>
        ) : showTree ? (
          <>
            {draggingNeedsRootLanding ? (
              <li className="list-none sticky top-0 z-[5] px-1 pb-1 pt-0.5">
                <div
                  onDragOver={(ev) => {
                    const mime =
                      dndHasMime(ev.dataTransfer, DND_MIME_NOTE) ||
                      dndHasMime(ev.dataTransfer, DND_MIME_MULTI) ||
                      dndHasMime(ev.dataTransfer, DND_MIME_FOLDER);
                    if (!mime && !draggedItemRef.current) return;
                    ev.preventDefault();
                    ev.stopPropagation();
                    ev.dataTransfer.dropEffect = "move";
                    setFolderDropHoverId(null);
                    setRootDropActive(true);
                  }}
                  onDrop={(ev) => {
                    ev.preventDefault();
                    ev.stopPropagation();
                    dropOnto(ev, null);
                  }}
                  className={`rounded border border-dashed px-2 py-1.5 text-center text-[11px] text-ink-900/60 ${
                    rootDropActive
                      ? "border-sky-500 bg-sky-100/90"
                      : "border-ink-900/20 bg-white/50"
                  }`}
                >
                  루트로 이동 — 여기에 놓기
                </div>
              </li>
            ) : null}
            {renderTreeItems(null)}
            {creatingFolder && creatingFolder.parentId === null ? (
              <li className="list-none">
                <div
                  className="flex h-6 items-center gap-1 rounded pr-1 touch:h-auto touch:py-1"
                  style={{ paddingLeft: 4 }}
                >
                  <span className="grid h-5 w-5 shrink-0 place-items-center text-ink-900/45">
                    <IconChevronRight size={12} />
                  </span>
                  <span className="shrink-0 text-ink-900/55">
                    <IconFolder size={14} />
                  </span>
                  <input
                    autoFocus
                    placeholder="새 폴더 이름"
                    value={creatingFolder.draft}
                    onChange={(ev) =>
                      setCreatingFolder((prev) =>
                        prev ? { ...prev, draft: ev.target.value } : prev,
                      )
                    }
                    onFocus={(ev) => ev.currentTarget.select()}
                    onBlur={() => commitCreateFolder()}
                    onKeyDown={(ev) => {
                      if (ev.key === "Enter") {
                        ev.preventDefault();
                        commitCreateFolder();
                      } else if (ev.key === "Escape") {
                        ev.preventDefault();
                        cancelCreateFolder();
                      }
                    }}
                    className="h-5 min-w-0 flex-1 rounded border touch:h-9 border-sky-400 bg-white px-1 text-[13px] outline-none"
                  />
                </div>
              </li>
            ) : null}
            {rootNotesNode.map((n) => renderNoteRow(n))}
            {childrenOf(null).length === 0 && rootNotesNode.length === 0 && !creatingFolder ? (
              <li className="list-none px-3 py-8 text-center text-[13px] text-ink-900/45">
                {archiveView ? (
                  <>
                    <p>아카이브가 비어 있습니다.</p>
                    <p>전체 목록에서 폴더를 우클릭하면 폴더째 넣을 수 있습니다.</p>
                  </>
                ) : (
                  "폴더와 노트가 없습니다."
                )}
              </li>
            ) : null}
          </>
        ) : mode === "trash" ? (
          <>
            <li className="list-none px-2 pb-1 pt-0.5 text-[11px] text-ink-900/45">
              휴지통의 노트는 30일 뒤 완전히 지워집니다.
            </li>
            {notes.length === 0 ? (
              <li className="list-none px-3 py-8 text-center text-[13px] text-ink-900/45">
                휴지통이 비어 있습니다.
              </li>
            ) : null}
            {notes.map((n) => (
              <li key={`t-${n.id}`} className="list-none rounded px-2 py-1.5 hover:bg-black/5">
                <p className="line-clamp-1 text-[14px] text-ink-900/85">{n.title || "무제 노트"}</p>
                <div className="touch-targets mt-0.5 flex items-center gap-2 text-[11px] text-ink-900/45 touch:text-[13px]">
                  <span className="min-w-0 flex-1 truncate">{formatDateTime(n.deleted_at)} 삭제</span>
                  <button
                    type="button"
                    className="font-semibold text-sky-700 hover:underline"
                    onClick={() => onRestoreNote(n.id)}
                  >
                    되살리기
                  </button>
                  <button
                    type="button"
                    className="text-red-700 hover:underline"
                    onClick={() => onPurgeNote(n.id, n.title)}
                  >
                    완전 삭제
                  </button>
                </div>
              </li>
            ))}
          </>
        ) : (
          <>
            {notes.length === 0 ? (
              <li className="list-none px-3 py-8 text-center text-[13px] text-ink-900/45">
                {archiveView && debouncedQuery ? "아카이브에서 찾은 노트가 없습니다." : "표시할 노트가 없습니다."}
              </li>
            ) : null}
            {sortNotes(notes, noteSort).map((n) => renderNoteRow(n))}
          </>
        )}
      </ul>

      <footer className="touch-targets flex items-center touch:py-0 touch:text-[13px] justify-between border-t border-ink-900/10 px-3 py-1.5 text-[11px] text-ink-900/45">
        <span role="status">
          {bulkStatus
            ? bulkStatus
            : usage ? formatBytes(usage.total_bytes) : "저장소"}
        </span>
        {mode === "trash" ? (
          <button
            type="button"
            className="hover:text-red-700 disabled:opacity-40"
            disabled={notes.length === 0}
            onClick={onEmptyTrash}
          >
            휴지통 비우기
          </button>
        ) : (
          <button type="button" className="hover:text-ink-900" onClick={handleExport}>
            export
          </button>
        )}
      </footer>
      {draggedItem ? <DragHint what={dragWhat} where={dragWhere} /> : null}
    </aside>
  );
});

const FIRST_MATCHES = 3;

/** 검색한 노트 아래에, 본문에서 찾은 문장들. */
function SearchMatches({ note, matches, needle, onOpen }: {
  note: NoteListItem;
  matches: SearchMatch[];
  needle: string;
  onOpen: (id: string, lineIndex: number) => void;
}): ReactElement {
  const [all, setAll] = useState(false);
  const shown = all ? matches : matches.slice(0, FIRST_MATCHES);
  const more = matches.length - shown.length;
  const unlisted = (note.match_count ?? matches.length) - matches.length;
  return (
    <ul aria-label={`${note.title || "무제 노트"}에서 찾은 문장`} className="mb-1.5 ml-[30px] border-l border-ink-900/10">
      {shown.map((match) => (
        <li key={match.line_index}>
          <button
            type="button"
            onClick={() => onOpen(note.id, match.line_index)}
            className="block w-full rounded-r py-1 pl-2 pr-1 text-left hover:bg-black/5 touch:min-h-11"
          >
            <span className="line-clamp-2 break-words text-[12px] leading-[18px] text-ink-900/70 touch:text-[14px] touch:leading-5">
              <SearchHighlight text={match.text} needle={needle} />
            </span>
          </button>
        </li>
      ))}
      {more > 0 ? (
        <li>
          <button type="button" onClick={() => setAll(true)} className="rounded-r px-2 py-1 text-[12px] text-ink-900/55 hover:bg-black/5 hover:text-ink-900 touch:min-h-11">
            {more}곳 더 보기
          </button>
        </li>
      ) : unlisted > 0 ? (
        <li className="px-2 py-1 text-[12px] text-ink-900/55">이 밖에 {unlisted}곳이 더 있습니다.</li>
      ) : null}
    </ul>
  );
}
