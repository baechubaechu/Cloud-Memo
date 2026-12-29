// 비밀번호로 여는 잠금 폴더: 잠그기, 열기, 다시 잠그기(직접 또는 10분 동안 쓰지 않을 때).
// 무엇을 숨길지는 서버가 정한다 (docs/LOCKED_FOLDERS.md). 여기서는 푼 토큰을 버리고 화면에 남은 것을 치운다.

import { useEffect, useRef, useState, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import type { Folder, NoteDetail, NoteListItem, NoteVersion } from "@/lib/api";
import { api } from "@/lib/offlineApi";
import { offlineStore } from "@/lib/offlineStore";
import { setFolderUnlock } from "@/lib/folderUnlock";
import type { FolderLockDialogState } from "./FolderLockDialog";
import type { EditorSession } from "./useEditorSession";

const IDLE_MS = 10 * 60 * 1000;
const IDLE_CHECK_MS = 15 * 1000;

/** none: 잠그지 않음. inside: 잠근 폴더의 하위 폴더 (열려 있을 때만 보인다). */
export type FolderLockState = "none" | "inside" | "closed" | "open";

type Options = {
  token: string;
  folders: Folder[];
  session: EditorSession;
  setDialog: Dispatch<SetStateAction<FolderLockDialogState | null>>;
  flushDraftForNote: (noteId: string, note: NoteDetail, opts?: { commit?: boolean }) => Promise<boolean>;
  flushOverlayForNote: (noteId: string) => Promise<boolean>;
  flushAutosaveRef: MutableRefObject<() => void>;
  pushPendingDrafts: () => Promise<void>;
  /** 노트를 탭에서 빼고, 보고 있었으면 닫는다. */
  forgetNote: (id: string) => void;
  setFolders: Dispatch<SetStateAction<Folder[]>>;
  setNotes: Dispatch<SetStateAction<NoteListItem[]>>;
  /** 전체 노트 목록에서 이 폴더들의 노트를 빼고, 뺀 노트의 id 를 돌려준다. */
  dropLinkNotes: (folderIds: ReadonlySet<string>) => string[];
  setVersions: Dispatch<SetStateAction<NoteVersion[]>>;
  /** 옆 패널과 캘린더에 받아 둔 노트 내용을 치운다. */
  clearPanels: () => void;
  expandFolder: (id: string) => void;
  refreshMeta: () => Promise<void>;
  reloadNotes: () => Promise<void>;
  askConfirm: (opts: { title: string; message: string; confirmLabel?: string }) => Promise<boolean>;
  handleApiError: (e: unknown) => void;
  setError: Dispatch<SetStateAction<string | null>>;
};

export function useFolderLock(options: Options) {
  const {
    token, folders, session, setDialog, flushDraftForNote, flushOverlayForNote, flushAutosaveRef, pushPendingDrafts, forgetNote,
    setFolders, setNotes, dropLinkNotes, setVersions, clearPanels, expandFolder, refreshMeta, reloadNotes, askConfirm,
    handleApiError, setError,
  } = options;
  const [unlocked, setUnlocked] = useState(false);
  const busyRef = useRef(false);

  function lockState(id: string): FolderLockState {
    const folder = folders.find((f) => f.id === id);
    if (folder?.locked) return unlocked ? "open" : "closed";
    return folder?.in_locked ? "inside" : "none";
  }

  /** 잠긴 폴더 전부 (방금 잠글 extra 와 그 하위 폴더 포함). */
  function lockedIds(extra?: string): Set<string> {
    const ids = new Set(folders.filter((f) => f.in_locked || f.id === extra).map((f) => f.id));
    for (let size = -1; size !== ids.size; ) {
      size = ids.size;
      for (const f of folders) if (f.parent_id && ids.has(f.parent_id)) ids.add(f.id);
    }
    return ids;
  }

  /** 보고 있는 노트가 잠길 노트면 저장부터 한다. 저장하지 못했으면 false — 글을 잃느니 잠그지 않는다. */
  async function saveBeforeHiding(ids: ReadonlySet<string>): Promise<boolean> {
    const note = session.activeNoteRef.current;
    if (!note?.folder_id || !ids.has(note.folder_id) || note.deleted_at || note.id !== session.activeNoteIdRef.current) return true;
    return (await flushDraftForNote(note.id, note, { commit: true })) && flushOverlayForNote(note.id);
  }

  function hide(ids: ReadonlySet<string>): void {
    setFolderUnlock(null);
    setUnlocked(false);
    const shown = session.activeNoteRef.current;
    const gone = new Set(dropLinkNotes(ids));
    if (shown?.folder_id && ids.has(shown.folder_id)) gone.add(shown.id);
    setNotes((prev) => prev.filter((n) => !n.folder_id || !ids.has(n.folder_id)));
    setFolders((prev) => prev.filter((f) => f.locked || !ids.has(f.id) || !f.parent_id || !ids.has(f.parent_id)));
    setVersions([]);
    clearPanels();
    for (const id of gone) void offlineStore.deleteNote(id);
    // 보고 있던 노트는 마지막에 뺀다. 먼저 빼면 옆 탭의 잠긴 노트를 열려고 한다.
    const active = session.activeNoteIdRef.current;
    for (const id of gone) if (id !== active) forgetNote(id);
    if (active && gone.has(active)) forgetNote(active);
  }

  async function relock(quiet = false): Promise<void> {
    if (busyRef.current) return;
    busyRef.current = true;
    try {
      const ids = lockedIds();
      if (!(await saveBeforeHiding(ids))) {
        if (!quiet) setError("저장하지 못한 글이 있어 아직 잠그지 않았습니다. 저장된 뒤에 다시 잠가 주세요.");
        return;
      }
      hide(ids);
      await Promise.all([refreshMeta(), reloadNotes()]);
    } finally {
      busyRef.current = false;
    }
  }

  async function lockNow(id: string): Promise<void> {
    const ids = lockedIds(id);
    if (!(await saveBeforeHiding(ids))) {
      setError("저장하지 못한 글이 있어 잠그지 않았습니다. 저장된 뒤에 다시 시도해 주세요.");
      return;
    }
    try {
      await api.setFolderLock(token, id, true);
    } catch (e) {
      handleApiError(e);
      return;
    }
    hide(ids);
    await Promise.all([refreshMeta(), reloadNotes()]);
  }

  async function lockFolder(id: string): Promise<void> {
    try {
      const { has_password: hasPassword } = await api.lockStatus(token);
      if (!hasPassword) setDialog({ mode: "set", folderId: id });
      else await lockNow(id);
    } catch (e) {
      handleApiError(e);
    }
  }

  async function removeLock(id: string): Promise<void> {
    const name = folders.find((f) => f.id === id)?.name ?? "";
    const ok = await askConfirm({
      title: "잠금 없애기",
      message: `'${name}' 폴더를 비밀번호 없이 열리게 할까요? 검색과 바탕화면 위젯, AI 연결에서도 다시 보입니다.`,
      confirmLabel: "잠금 없애기",
    });
    if (!ok) return;
    try {
      await api.setFolderLock(token, id, false);
      await Promise.all([refreshMeta(), reloadNotes()]);
    } catch (e) {
      handleApiError(e);
    }
  }

  async function dialogDone(state: FolderLockDialogState, unlockToken: string): Promise<void> {
    setDialog(null);
    if (state.mode === "set" && state.folderId) {
      await lockNow(state.folderId);
      return;
    }
    setFolderUnlock(unlockToken);
    setUnlocked(true);
    setError(null);
    await Promise.all([refreshMeta(), reloadNotes()]);
    if (state.folderId) expandFolder(state.folderId);
    // 잠긴 동안 저장하지 못한 글이 있으면 지금 올린다.
    flushAutosaveRef.current();
    void pushPendingDrafts();
  }

  const relockRef = useRef(relock);
  relockRef.current = relock;
  useEffect(() => {
    if (!unlocked) return;
    let last = Date.now();
    const touch = () => {
      // 자리를 비운 뒤의 첫 동작이 시간을 되돌리지 않게, 이미 지났으면 잠근다.
      if (Date.now() - last > IDLE_MS) void relockRef.current(true);
      else last = Date.now();
    };
    const check = () => {
      if (Date.now() - last > IDLE_MS) void relockRef.current(true);
    };
    const events = ["pointerdown", "keydown", "wheel", "touchmove"] as const;
    for (const name of events) document.addEventListener(name, touch, { capture: true, passive: true });
    document.addEventListener("visibilitychange", check);
    const timer = window.setInterval(check, IDLE_CHECK_MS);
    return () => {
      for (const name of events) document.removeEventListener(name, touch, { capture: true });
      document.removeEventListener("visibilitychange", check);
      window.clearInterval(timer);
    };
  }, [unlocked]);
  // 로그아웃하거나 화면을 떠나면 잠근다.
  useEffect(() => () => setFolderUnlock(null), []);

  return { unlocked, lockState, lockFolder, relock, removeLock, dialogDone };
}
