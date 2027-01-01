// 사이드바 폴더 트리: 펼침 상태, 폴더·노트 이름 변경/이동/삭제, 새 폴더 입력 줄,
// 우클릭 메뉴, 끌어다 놓기(DnD), 노트·폴더 다중 선택과 한꺼번에 옮기기·아카이브·삭제. Workbench 에서 분리.
// 표시는 ./WorkbenchSidebar 가 하고, 이 훅은 상태와 핸들러만 들고 있다.

import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { ApiError, type Folder, type NoteListItem } from "@/lib/api";
import { NOTE_REQUESTS_AT_ONCE, settleLimited } from "@/lib/limitConcurrency";
import { api } from "@/lib/offlineApi";
import type { ContextMenuTarget, DragItem, ListMode, SelectionAnchor } from "./workbenchTypes";
import { describeMoveFailures, describeSelection, draggedSelection, movableInto, topLevelSelection, type TreeSelection } from "./treeSelection";
import { DND_MIME_FOLDER, DND_MIME_NOTE, compareName } from "./utils";
import { sortNotes, type NoteSort } from "./noteSort";
import { visibleFolderIds } from "./workbenchHelpers";
import { useStableHandlers } from "./useStableHandlers";
import type { EditorSession } from "./useEditorSession";

const NO_FOLDERS: Folder[] = [];
const NO_NOTES: NoteListItem[] = [];

/** 순서를 유지한 채 key 별로 묶는다. */
function groupBy<T, K>(items: T[], keyOf: (item: T) => K): Map<K, T[]> {
  const groups = new Map<K, T[]>();
  for (const item of items) {
    const key = keyOf(item);
    const list = groups.get(key);
    if (list) list.push(item);
    else groups.set(key, [item]);
  }
  return groups;
}

type Options = {
  token: string;
  mode: ListMode;
  /** 폴더 트리로 보이는지 (검색 결과와 즐겨찾기는 노트만 늘어놓는다). */
  showTree: boolean;
  folders: Folder[];
  notes: NoteListItem[];
  /** 활성 노트 제목을 편집 중인 값으로 바꾼 목록 (정렬·범위 선택용). */
  notesWithLiveTitle: NoteListItem[];
  noteSort: NoteSort;
  setNotes: Dispatch<SetStateAction<NoteListItem[]>>;
  /** 링크 갱신 알림을 띄우는 api 래퍼. */
  patchNote: typeof api.patchNote;
  moveNotes: typeof api.moveNotes;
  patchFolder: typeof api.patchFolder;
  refreshMeta: () => Promise<void>;
  reloadNotes: () => Promise<void>;
  refreshUsage: () => Promise<void>;
  askConfirm: (opts: { title: string; message: string; confirmLabel?: string }) => Promise<boolean>;
  handleApiError: (e: unknown) => void;
  setError: Dispatch<SetStateAction<string | null>>;
  setTitleWarning: Dispatch<SetStateAction<string | null>>;
  /** 열린 노트의 이름을 사이드바에서 바꾸면 제목 칸도 맞춘다. */
  session: EditorSession;
  /** 열린 노트를 닫는다 (지운 노트가 열려 있을 때). */
  closeActiveNote: () => void;
  /** 다른 대화상자가 떠 있으면 Delete 키 삭제를 멈춘다. */
  suspended: boolean;
};

export function useSidebarTree(options: Options) {
  const {
    token,
    mode,
    showTree,
    folders,
    notes,
    notesWithLiveTitle,
    noteSort,
    setNotes,
    patchNote,
    moveNotes,
    patchFolder,
    refreshMeta,
    reloadNotes,
    refreshUsage,
    askConfirm,
    handleApiError,
    setError,
    setTitleWarning,
    session,
    closeActiveNote,
    suspended,
  } = options;
  const { activeNoteId, draftTitleRef, setTitle } = session;

  // 옵시디언풍 폴더 트리: 어떤 폴더가 펼쳐져 있는지
  const [expandedFolders, setExpandedFolders] = useState<Set<string>>(new Set());
  // 우클릭 컨텍스트 메뉴 (폴더 / 노트 / 빈 영역) — 타입은 ./workbenchTypes 로 이동.
  const [contextMenu, setContextMenu] = useState<ContextMenuTarget | null>(null);
  // 인라인 이름 편집 (폴더 / 노트 통합)
  const [renaming, setRenaming] = useState<
    { kind: "folder" | "note"; id: string; draft: string } | null
  >(null);
  // 인라인 새 폴더 생성 (parentId=null이면 루트)
  const [creatingFolder, setCreatingFolder] = useState<
    { parentId: string | null; draft: string } | null
  >(null);
  // 드래그 앤 드롭: 끌고 있는 항목 (DragItem 타입은 ./workbenchTypes 로 이동)
  const [draggedItem, setDraggedItem] = useState<DragItem | null>(null);
  // setState는 비동기라 dragstart 직후 첫 dragover에서 state가 stale.
  // ref로 즉시 동기 업데이트해서 dragover/drop은 ref를 본다.
  const draggedItemRef = useRef<DragItem | null>(null);
  // 드래그하여 폴더 row 위에 호버 중인 타깃 폴더 ID (폴더 안으로 이동만 — 형제 순서 변경 없음)
  const [folderDropHoverId, setFolderDropHoverId] = useState<string | null>(null);
  // 사이드바 헤더(루트) 드롭 활성화 표시
  const [rootDropActive, setRootDropActive] = useState(false);
  // 다중 선택(사이드바): 빈 곳에서 끌기(./useMarqueeSelect), Ctrl+클릭, 같은 폴더의 노트끼리 Shift 범위 선택
  const [selectedNoteIds, setSelectedNoteIds] = useState<Set<string>>(new Set());
  const [selectedFolderIds, setSelectedFolderIds] = useState<Set<string>>(new Set());
  const selectionAnchorRef = useRef<SelectionAnchor>(null);
  /** 고른 항목을 처리하는 동안 사이드바 아래에 보이는 진행 상황. */
  const [bulkStatus, setBulkStatus] = useState<string | null>(null);
  const setSelection = useCallback((noteIds: Set<string>, folderIds: Set<string>) => {
    setSelectedNoteIds(noteIds);
    setSelectedFolderIds(folderIds);
    selectionAnchorRef.current = null;
  }, []);
  // 화면에 없는 폴더가 골라진 채 남아 Delete 키에 지워지지 않게 한다.
  useEffect(() => setSelectedFolderIds(new Set()), [mode, showTree]);
  useEffect(() => {
    setSelectedFolderIds((prev) => {
      const alive = new Set(folders.map((f) => f.id));
      const next = new Set(Array.from(prev).filter((id) => alive.has(id)));
      return next.size === prev.size ? prev : next;
    });
  }, [folders]);

  useEffect(() => {
    setSelectedNoteIds((prev) => {
      if (prev.size === 0) return prev;
      const alive = new Set(notes.map((n) => n.id));
      const next = new Set(Array.from(prev).filter((id) => alive.has(id)));
      return next.size === prev.size ? prev : next;
    });
  }, [notes]);

  // 핸들러는 렌더마다 새로 만들어지므로 ref 로 최신 것을 부른다 (리스너를 매번 다시 달지 않게).
  const deleteSelectedRef = useRef(handleDeleteSelection);
  deleteSelectedRef.current = handleDeleteSelection;
  const selectedCount = selectedNoteIds.size + selectedFolderIds.size;
  const menuOpen = contextMenu !== null;
  useEffect(() => {
    if (selectedCount === 0 || suspended) return;
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key !== "Delete" && ev.key !== "Escape") return;
      const target = ev.target as HTMLElement | null;
      if (target) {
        const tag = target.tagName;
        const editable =
          tag === "INPUT" ||
          tag === "TEXTAREA" ||
          tag === "SELECT" ||
          target.isContentEditable ||
          !!target.closest(".cm-editor");
        if (editable) return;
      }
      if (ev.key === "Escape") {
        // 메뉴가 떠 있으면 Esc 는 메뉴만 닫는다.
        if (!menuOpen) setSelection(new Set(), new Set());
        return;
      }
      ev.preventDefault();
      void deleteSelectedRef.current();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [selectedCount, suspended, menuOpen, setSelection]);

  // 컨텍스트 메뉴: ESC 또는 바깥 클릭으로 닫기.
  // 메뉴 안 클릭은 무시해야 메뉴 버튼 onClick이 정상 발화한다.
  // (React stopPropagation은 document에 native로 등록한 리스너를 막지 못함)
  useEffect(() => {
    if (!contextMenu) return;
    const onDocMouseDown = (ev: MouseEvent) => {
      const menu = document.getElementById("tree-context-menu");
      if (menu && menu.contains(ev.target as Node)) return;
      setContextMenu(null);
    };
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") setContextMenu(null);
    };
    document.addEventListener("mousedown", onDocMouseDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDocMouseDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [contextMenu]);

  const folderOptions = useMemo(
    () =>
      folders
        .slice()
        .sort((a, b) => compareName(a.name, b.name) || a.id.localeCompare(b.id)),
    [folders],
  );
  const allFoldersExpanded =
    folderOptions.length > 0 && folderOptions.every((f) => expandedFolders.has(f.id));
  const toggleExpandAllFolders = useCallback(() => {
    setExpandedFolders(() => {
      if (allFoldersExpanded) return new Set<string>();
      return new Set(folderOptions.map((f) => f.id));
    });
  }, [allFoldersExpanded, folderOptions]);
  /** 폴더를 펼친 상태로 둔다 (새 항목을 넣거나 옮긴 뒤 보이게). */
  function expandFolder(folderId: string) {
    setExpandedFolders((prev) => {
      const next = new Set(prev);
      next.add(folderId);
      return next;
    });
  }

  // 새 폴더 생성: 인라인 input row를 띄워 사용자가 이름을 입력하게 함
  function beginCreateFolder(parentId: string | null) {
    setRenaming(null);
    if (parentId) {
      expandFolder(parentId);
    }
    setCreatingFolder({ parentId, draft: "" });
  }
  function cancelCreateFolder() {
    setCreatingFolder(null);
  }
  async function commitCreateFolder() {
    const c = creatingFolder;
    if (!c) return;
    const name = c.draft.trim();
    setCreatingFolder(null);
    if (!name) return;
    try {
      await api.createFolder(token, name, c.parentId);
      await refreshMeta();
    } catch (e) {
      handleApiError(e);
    }
  }

  function toggleFolderExpanded(folderId: string) {
    setExpandedFolders((prev) => {
      const next = new Set(prev);
      if (next.has(folderId)) next.delete(folderId);
      else next.add(folderId);
      return next;
    });
  }

  // 인라인 이름 편집 (폴더/노트 공통)
  function beginRename(kind: "folder" | "note", id: string) {
    if (kind === "folder") {
      const f = folderOptions.find((x) => x.id === id);
      if (!f) return;
      setRenaming({ kind: "folder", id, draft: f.name });
    } else {
      const n = notes.find((x) => x.id === id);
      if (!n) return;
      setRenaming({ kind: "note", id, draft: n.title || "" });
    }
  }
  function cancelRename() {
    setRenaming(null);
  }
  async function commitRename() {
    const r = renaming;
    if (!r) return;
    const draft = r.draft.trim();
    setRenaming(null);
    try {
      if (r.kind === "folder") {
        const f = folderOptions.find((x) => x.id === r.id);
        if (!f || !draft || draft === f.name) return;
        await patchFolder(token, r.id, { name: draft });
        await refreshMeta();
      } else {
        const n = notes.find((x) => x.id === r.id);
        if (!n || draft === (n.title || "")) return;
        const updated = await patchNote(token, r.id, { title: draft, resolve_title_conflict: true });
        setError(null);
        await reloadNotes();
        if (draft && updated.title !== draft) {
          setTitleWarning(`같은 폴더에 '${draft}' 이름의 노트가 이미 있어 '${updated.title}'로 변경했습니다.`);
        }
        if (activeNoteId === r.id) {
          draftTitleRef.current = updated.title;
          setTitle(updated.title);
        }
      }
    } catch (e) {
      handleApiError(e);
    }
  }

  /** 확인을 받고 노트 하나를 휴지통으로 옮긴다. 열려 있던 노트면 닫는다 (에디터의 삭제 버튼도 쓴다). */
  async function deleteNoteWithConfirm(noteId: string, title: string) {
    const label = title || "(무제 노트)";
    const msg = `'${label}' 노트를 휴지통으로 옮길까요? 30일 동안 휴지통에서 되살릴 수 있습니다.`;
    if (!(await askConfirm({ title: "노트 삭제", message: msg, confirmLabel: "휴지통으로" }))) return;
    try {
      await api.deleteNote(token, noteId);
      await reloadNotes();
      void refreshUsage();
      if (activeNoteId === noteId) closeActiveNote();
    } catch (e) {
      handleApiError(e);
    }
  }

  async function handleNoteContextDelete(noteId: string) {
    const n = notes.find((x) => x.id === noteId);
    if (!n) return;
    await deleteNoteWithConfirm(n.id, n.title);
  }

  /**
   * 고른 항목을 한꺼번에 처리한다. 폴더는 서버가 하나씩 잠그고 고치므로 차례로, 노트는 몇 개씩만 동시에 보낸다.
   * 일부가 실패해도 나머지는 계속하고, 실패한 것은 고른 채로 남긴다.
   */
  async function runOnSelection(
    target: TreeSelection,
    onNote: (id: string) => Promise<unknown>,
    onFolder: (id: string) => Promise<unknown>,
  ): Promise<{ doneNotes: Set<string>; doneFolders: Set<string> }> {
    const all = target.noteIds.length + target.folderIds.length;
    let done = 0;
    const showProgress = (count: number) => setBulkStatus(`처리하는 중 ${count} / ${all}`);
    const counted = (work: (id: string) => Promise<unknown>) => (id: string) =>
      work(id).finally(() => showProgress((done += 1)));
    showProgress(0);
    let noteResults: PromiseSettledResult<unknown>[];
    let folderResults: PromiseSettledResult<unknown>[];
    try {
      noteResults = await settleLimited(target.noteIds, NOTE_REQUESTS_AT_ONCE, counted(onNote));
      folderResults = await settleLimited(target.folderIds, 1, counted(onFolder));
      await Promise.all([refreshMeta(), reloadNotes()]);
    } finally {
      setBulkStatus(null);
    }
    const doneNotes = new Set(target.noteIds.filter((_, i) => noteResults[i].status === "fulfilled"));
    const doneFolders = new Set(target.folderIds.filter((_, i) => folderResults[i].status === "fulfilled"));
    const failures = [...noteResults, ...folderResults].filter((result) => result.status === "rejected");
    if (failures.length > 0) {
      handleApiError(failures[0].reason);
      setSelection(
        new Set(target.noteIds.filter((id) => !doneNotes.has(id))),
        new Set(target.folderIds.filter((id) => !doneFolders.has(id))),
      );
      if (all > 1) {
        const reason = failures[0].reason instanceof Error ? ` ${failures[0].reason.message}` : "";
        setTitleWarning(`${all}개 중 ${failures.length}개는 처리하지 못해 고른 채로 두었습니다.${reason}`);
      }
    }
    return { doneNotes, doneFolders };
  }

  /** 노트와 폴더를 옮긴다. 노트는 먼저 화면에서 옮겨 보이고 서버에는 요청 하나로 보낸다. 폴더는 하나씩 보낸다. */
  async function handleMoveSelection(selection: TreeSelection, folderId: string | null) {
    const target = movableInto(selection, folderId, folderOptions, notes);
    if (!target || target.noteIds.length + target.folderIds.length === 0) return;
    const cameFrom = new Map(notes.filter((n) => target.noteIds.includes(n.id)).map((n) => [n.id, n.folder_id]));
    setNotes((prev) => prev.map((n) => (cameFrom.has(n.id) ? { ...n, folder_id: folderId } : n)));
    if (folderId) expandFolder(folderId);
    setBulkStatus(`${describeSelection(target)} 옮기는 중`);
    const failed: Array<{ id: string; title: string; detail: string }> = [];
    let problem: unknown = null;
    try {
      if (target.noteIds.length > 0) {
        try {
          failed.push(...(await moveNotes(token, target.noteIds, folderId)).failed);
        } catch (e) {
          problem = e;
          // 목록을 다시 받지 못해도 옮겨진 것처럼 남지 않게 되돌린다.
          setNotes((prev) => prev.map((n) => (cameFrom.has(n.id) ? { ...n, folder_id: cameFrom.get(n.id) ?? null } : n)));
        }
      }
      for (const id of problem ? [] : target.folderIds) {
        try {
          await patchFolder(token, id, { parent_id: folderId });
        } catch (e) {
          if (!(e instanceof ApiError) || e.status === 401 || e.status === 423) {
            problem = e;
            break;
          }
          failed.push({ id, title: folderOptions.find((f) => f.id === id)?.name ?? "", detail: e.message });
        }
      }
      await Promise.all([target.folderIds.length > 0 ? refreshMeta() : null, reloadNotes()]);
    } finally {
      setBulkStatus(null);
    }
    // 목록을 다시 받으면 앞의 오류 표시가 지워지므로 그 뒤에 알린다.
    if (problem) handleApiError(problem);
    if (failed.length === 0) return;
    const left = new Set(failed.map((item) => item.id));
    setSelection(new Set(target.noteIds.filter((id) => left.has(id))), new Set(target.folderIds.filter((id) => left.has(id))));
    setTitleWarning(describeMoveFailures(failed, target.noteIds.length + target.folderIds.length));
  }

  async function handleDeleteFolder(folderId: string) {
    const f = folderOptions.find((x) => x.id === folderId);
    if (!f) return;
    const childFolders = folderOptions.filter((x) => x.parent_id === folderId).length;
    const childNotes = notes.filter((n) => n.folder_id === folderId).length;
    let confirmMsg = `'${f.name}' 폴더를 삭제하시겠어요? 이 작업은 되돌릴 수 없습니다.`;
    if (childFolders > 0 || childNotes > 0) {
      confirmMsg =
        `'${f.name}' 폴더 안에 하위 폴더 ${childFolders}개, 노트 ${childNotes}개가 있습니다.\n` +
        `폴더를 삭제하면 안의 항목은 그대로 남고 루트로 이동합니다.\n` +
        `정말 삭제할까요? (되돌릴 수 없음)`;
    }
    if (!(await askConfirm({ title: "폴더 삭제", message: confirmMsg }))) return;
    try {
      await api.deleteFolder(token, folderId);
      await refreshMeta();
    } catch (e) {
      handleApiError(e);
    }
  }

  /** 확인을 받고 폴더를 하위 폴더, 노트와 함께 아카이브에 넣거나 꺼낸다. */
  async function handleArchiveFolder(folderId: string, archived: boolean) {
    const f = folderOptions.find((x) => x.id === folderId);
    if (!f) return;
    const inside = new Set([folderId]);
    for (let size = 0; size !== inside.size; ) {
      size = inside.size;
      for (const x of folderOptions) if (x.parent_id && inside.has(x.parent_id)) inside.add(x.id);
    }
    const noteCount = notes.filter((n) => n.folder_id && inside.has(n.folder_id) && n.is_archived !== archived).length;
    const what = `'${f.name}' 폴더${inside.size > 1 ? `와 하위 폴더 ${inside.size - 1}개` : ""}, 노트 ${noteCount}개`;
    const ok = await askConfirm(
      archived
        ? {
            title: "폴더째 아카이브에 넣기",
            message: `${what}를 아카이브에 넣을까요?\n전체 목록과 검색에서 빠지고, 왼쪽 막대의 아카이브에서 보고 검색할 수 있습니다. 언제든 다시 꺼낼 수 있습니다.`,
            confirmLabel: "아카이브에 넣기",
          }
        : {
            title: "아카이브에서 꺼내기",
            message: `${what}를 전체 목록으로 꺼낼까요?\n이 안에 따로 아카이브해 둔 노트가 있으면 함께 나옵니다.`,
            confirmLabel: "꺼내기",
          },
    );
    if (!ok) return;
    try {
      await api.setFolderArchive(token, folderId, archived);
      await Promise.all([refreshMeta(), reloadNotes()]);
    } catch (e) {
      handleApiError(e);
    }
  }

  const selection = (): TreeSelection => ({
    noteIds: notes.filter((n) => selectedNoteIds.has(n.id)).map((n) => n.id),
    folderIds: folderOptions.filter((f) => selectedFolderIds.has(f.id)).map((f) => f.id),
  });

  /** 확인을 받고 고른 노트와 폴더를 아카이브에 넣거나 꺼낸다. 폴더는 안의 것까지 함께 간다. */
  async function handleArchiveSelection(archived: boolean) {
    const target = topLevelSelection(selection(), folderOptions, notes);
    if (target.noteIds.length + target.folderIds.length === 0) return;
    const inside = target.folderIds.length > 0 ? " 폴더 안의 하위 폴더와 노트도 함께 갑니다." : "";
    const ok = await askConfirm({
      title: archived ? "아카이브에 넣기" : "아카이브에서 꺼내기",
      message: `고른 ${describeSelection(target)}를 ${archived ? "아카이브에 넣을까요?" : "전체 목록으로 꺼낼까요?"}${inside}`,
      confirmLabel: archived ? "아카이브에 넣기" : "꺼내기",
    });
    if (!ok) return;
    try {
      await runOnSelection(
        target,
        (id) => patchNote(token, id, { is_archived: archived }),
        (id) => api.setFolderArchive(token, id, archived),
      );
    } catch (e) {
      handleApiError(e);
    }
  }

  async function handleDeleteSelection() {
    const target = selection();
    const { noteIds, folderIds } = target;
    if (noteIds.length + folderIds.length === 0) return;
    const lines: string[] = [];
    if (noteIds.length === 1) {
      const title = notes.find((n) => n.id === noteIds[0])?.title || "(무제 노트)";
      lines.push(`'${title}' 노트를 휴지통으로 옮길까요? 30일 동안 휴지통에서 되살릴 수 있습니다.`);
    } else if (noteIds.length > 1) {
      lines.push(`고른 노트 ${noteIds.length}개를 휴지통으로 옮길까요? 30일 동안 휴지통에서 되살릴 수 있습니다.`);
    }
    if (folderIds.length > 0) {
      lines.push(`고른 폴더 ${folderIds.length}개를 삭제할까요? 폴더는 되살릴 수 없습니다.`);
      const gone = { notes: new Set(noteIds), folders: new Set(folderIds) };
      const left = {
        noteIds: notes.filter((n) => n.folder_id && gone.folders.has(n.folder_id) && !gone.notes.has(n.id)).map((n) => n.id),
        folderIds: folderOptions.filter((f) => f.parent_id && gone.folders.has(f.parent_id) && !gone.folders.has(f.id)).map((f) => f.id),
      };
      if (left.noteIds.length + left.folderIds.length > 0) {
        lines.push(`그 안에 있지만 고르지 않은 ${describeSelection(left)}는 지우지 않고 루트로 옮깁니다.`);
      }
    }
    const title = folderIds.length === 0 ? "노트 삭제" : noteIds.length === 0 ? "폴더 삭제" : "폴더와 노트 삭제";
    const confirmLabel = folderIds.length === 0 ? "휴지통으로" : "삭제";
    if (!(await askConfirm({ title, message: lines.join("\n"), confirmLabel }))) return;
    try {
      const { doneNotes } = await runOnSelection(
        target,
        (id) => api.deleteNote(token, id),
        (id) => api.deleteFolder(token, id),
      );
      void refreshUsage();
      if (activeNoteId && doneNotes.has(activeNoteId)) closeActiveNote();
    } catch (e) {
      handleApiError(e);
    }
  }

  // 폴더는 folderOptions에서 compareName(숫자→영문→한글)으로만 정렬됨. 이름 역순일 때만
  // 뒤집어 부모별로 묶어 둔다 (트리를 그릴 때마다 전체를 다시 거르지 않게).
  const archiveView = mode === "archive";
  // 목록을 바꾼 직후에는 아직 앞 목록의 노트가 들어 있다. 트리에 섞이지 않게 거른다.
  const treeNotes = useMemo(
    () => notesWithLiveTitle.filter((n) => n.is_archived === archiveView),
    [notesWithLiveTitle, archiveView],
  );
  const foldersReversed = noteSort === "name-desc";
  const foldersByParent = useMemo(() => {
    const visible = visibleFolderIds(folderOptions, treeNotes, archiveView);
    const shown = folderOptions.filter((f) => visible.has(f.id));
    return groupBy(foldersReversed ? shown.reverse() : shown, (f) => f.parent_id ?? null);
  }, [folderOptions, treeNotes, archiveView, foldersReversed]);
  const childrenOf = useCallback(
    (parentId: string | null) => foldersByParent.get(parentId) ?? NO_FOLDERS,
    [foldersByParent],
  );
  // 목록이나 정렬이 바뀔 때만 한 번 정렬한다. 묶을 때 순서가 유지된다.
  const notesByFolder = useMemo(
    () => groupBy(sortNotes(treeNotes, noteSort), (n) => n.folder_id ?? null),
    [treeNotes, noteSort],
  );
  const notesInFolder = useCallback(
    (folderId: string | null) => notesByFolder.get(folderId) ?? NO_NOTES,
    [notesByFolder],
  );

  const resolveDraggedPayload = useCallback(
    (ev: React.DragEvent): { noteId?: string; folderId?: string } => {
      const plain = ev.dataTransfer.getData("text/plain").trim();
      let folderId = ev.dataTransfer.getData(DND_MIME_FOLDER);
      let noteId = ev.dataTransfer.getData(DND_MIME_NOTE);
      if (!folderId && !noteId && plain) {
        if (notes.some((x) => x.id === plain)) noteId = plain;
        else if (folderOptions.some((x) => x.id === plain)) folderId = plain;
      }
      return { noteId: noteId || undefined, folderId: folderId || undefined };
    },
    [folderOptions, notes],
  );

  /**
   * 끌어 온 노트·노트 묶음·폴더를 targetFolderId 안으로 (null 이면 루트로) 옮긴다.
   * dragstart 때 적어 둔 ref 를 쓰고, 다른 창에서 끌어 와 없으면 dataTransfer 를 본다.
   */
  function dropOnto(ev: React.DragEvent, targetFolderId: string | null) {
    const ghost = draggedItemRef.current;
    const payload = resolveDraggedPayload(ev);
    draggedItemRef.current = null;
    setDraggedItem(null);
    setFolderDropHoverId(null);
    setRootDropActive(false);
    const item = ghost ?? (payload.noteId ? { kind: "note" as const, id: payload.noteId }
      : payload.folderId ? { kind: "folder" as const, id: payload.folderId } : null);
    if (item) void handleMoveSelection(draggedSelection(item), targetFolderId);
  }

  const handleSelectNote = useCallback(
    (note: NoteListItem, opts: { shiftKey: boolean; toggleKey: boolean }) => {
      const folderId = note.folder_id ?? null;
      const { shiftKey, toggleKey } = opts;
      if (toggleKey) {
        setSelectedNoteIds((prev) => {
          const next = new Set(prev);
          if (next.has(note.id)) next.delete(note.id);
          else next.add(note.id);
          return next;
        });
        selectionAnchorRef.current = { noteId: note.id, folderId };
        return;
      }
      setSelectedFolderIds(new Set());
      if (!shiftKey) {
        setSelectedNoteIds(new Set([note.id]));
        selectionAnchorRef.current = { noteId: note.id, folderId };
        return;
      }
      const anchor = selectionAnchorRef.current;
      if (!anchor || anchor.folderId !== folderId) {
        setSelectedNoteIds(new Set([note.id]));
        selectionAnchorRef.current = { noteId: note.id, folderId };
        return;
      }
      const siblings = notesInFolder(folderId);
      const from = siblings.findIndex((n) => n.id === anchor.noteId);
      const to = siblings.findIndex((n) => n.id === note.id);
      if (from < 0 || to < 0) {
        setSelectedNoteIds(new Set([note.id]));
        selectionAnchorRef.current = { noteId: note.id, folderId };
        return;
      }
      const [start, end] = from <= to ? [from, to] : [to, from];
      setSelectedNoteIds(new Set(siblings.slice(start, end + 1).map((n) => n.id)));
    },
    [notesInFolder],
  );

  const toggleFolderSelected = useCallback((folderId: string) => {
    setSelectedFolderIds((prev) => {
      const next = new Set(prev);
      if (next.has(folderId)) next.delete(folderId);
      else next.add(folderId);
      return next;
    });
  }, []);

  const canDropIntoFolder = useCallback(
    (folderId: string | null, item: DragItem | null): boolean => {
      if (!item) return false;
      const moving = movableInto(draggedSelection(item), folderId, folderOptions, notes);
      return !!moving && moving.noteIds.length + moving.folderIds.length > 0;
    },
    [folderOptions, notes],
  );

  // 사이드바(React.memo)에 넘기는 이벤트 핸들러는 렌더마다 새로 만들지 않는다.
  const handlers = useStableHandlers({
    beginCreateFolder,
    cancelCreateFolder,
    commitCreateFolder,
    toggleFolderExpanded,
    beginRename,
    cancelRename,
    commitRename,
    handleNoteContextDelete,
    deleteNoteWithConfirm,
    expandFolder,
    handleDeleteFolder,
    handleArchiveFolder,
    handleArchiveSelection: (archived: boolean) => void handleArchiveSelection(archived),
    handleDeleteSelection: () => void handleDeleteSelection(),
    dropOnto,
  });

  return {
    ...handlers,
    expandedFolders,
    setExpandedFolders,
    contextMenu,
    setContextMenu,
    renaming,
    setRenaming,
    creatingFolder,
    setCreatingFolder,
    draggedItem,
    setDraggedItem,
    draggedItemRef,
    folderDropHoverId,
    setFolderDropHoverId,
    rootDropActive,
    setRootDropActive,
    selectedNoteIds,
    selectedFolderIds,
    setSelection,
    toggleFolderSelected,
    bulkStatus,
    folderOptions,
    allFoldersExpanded,
    toggleExpandAllFolders,
    childrenOf,
    notesInFolder,
    handleSelectNote,
    canDropIntoFolder,
  };
}
