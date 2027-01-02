"use client";

import { openSearchPanel } from "@codemirror/search";
import { useRouter } from "next/navigation";
import { compareName } from "./utils";
import { flushSync } from "react-dom";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import type {
  Folder,
  ListNotesQuery,
  Me,
  NoteDetail,
  NoteListItem,
  NoteVersion,
  StorageUsage,
  Tag,
  ShortcutSettings,
  TemplateSettings,
} from "@/lib/api";
import { ApiError, StaleUnlockError } from "@/lib/api";
import { isWorking } from "@/lib/keepAwake";
import { RECORDING } from "./recordingBackup";
import { CHECKPOINT } from "./transcribe/transcribe";
import { OfflineStorageError, api, localNotes, sendFiles, sendOutbox, subscribeOffline } from "@/lib/offlineApi";
import { offlineStore } from "@/lib/offlineStore";
import { type OverlayDrawingLayerHandle, type OverlayDrawingTool } from "./OverlayDrawingLayer";
import type {
  ConfirmDialogState,
  HoverMeta,
  ListMode,
  ListStatus,
  AppCommand,
} from "./workbenchTypes";
import { buildOfflineNoteList, isTreeMode } from "./workbenchHelpers";
import { CommandPalette } from "./CommandPalette";
import { ConfirmDialog, ContextMenu, HoverTooltip, StatusBanners } from "./WorkbenchOverlays";
import { WorkbenchTopBar } from "./WorkbenchTopBar";
import { AccountManager } from "./AccountManager";
import { CalendarView } from "./CalendarView";
import { dayToDate } from "./calendarDates";
import { useCalendar } from "./useCalendar";
import { useCompactLayout, usePanelOverlay } from "./compactLayout";
import { HistoryButtons, WorkbenchTabs } from "./WorkbenchTabs";
import { activeTab, canStep, leaveScreen, revealNote, revealScreen, tabScreen, type Screen } from "./noteTabs";
import { GraphView } from "./GraphView";
import { LocalGraph } from "./LocalGraph";
import type { GraphNote } from "./noteGraph";
import { useNoteLinks } from "./useNoteLinks";
import { clearStoredTabs, useNoteTabs } from "./useNoteTabs";
import { useTabActions } from "./useTabActions";
import { WorkbenchRibbon } from "./WorkbenchRibbon";
import { WorkbenchSidebar } from "./WorkbenchSidebar";
import { WorkbenchRightPanel, type RightPanelKind } from "./WorkbenchRightPanel";
import { canPrintNote, printNote } from "./notePrint";
import { WorkbenchEditorCard } from "./WorkbenchEditor";
import { buildAppCommands } from "./workbenchCommands";
import type { TemplateSetup } from "./dailySetup";
import { QuickOpen } from "./QuickOpen";
import { clearRecent, rememberRecent } from "./quickOpenIndex";
import { runFormat } from "./editorFormat";
import { searchText } from "./searchText";
import { ShortcutManager } from "./ShortcutManager";
import { TemplateManager } from "./TemplateManager";
import { TemplatePrompt, type TemplatePromptState } from "./TemplatePrompt";
import { AgentManager } from "./AgentManager";
import { useAttachments } from "./useAttachments";
import { insertTextAtCursor, templateInsertRange } from "./editorInsert";
import { useSlashMenu } from "./useSlashMenu";
import { useBacklinks } from "./useBacklinks";
import { FolderLockDialog, type FolderLockDialogState } from "./FolderLockDialog";
import { useFolderLock } from "./useFolderLock";
import { useNoteSync, type DownloadProgress } from "./useNoteSync";
import { useAutosave } from "./useAutosave";
import { useNoteSort } from "./useNoteSort";
import { useSidebarTree } from "./useSidebarTree";
import { useEditorSession } from "./useEditorSession";
import { useAppLinks } from "./useAppLinks";
import { autoSetupDaily } from "./dailyAuto";
import { dailyTemplate } from "./dailyNote";
import { useDailyAuto } from "./useDailyAuto";
import { useReminders } from "./useReminders";
import { useWebPush } from "./useWebPush";
import { ReminderDialog } from "./ReminderDialog";
import { hasOwnReminders, turnPushOff } from "@/lib/push";
import { useNoteLoader } from "./useNoteLoader";
import { TodosView, type TodosTab } from "./TodosView";
import { useTodoPanel } from "./useTodoPanel";
import { useCommandPalette } from "./useCommandPalette";
import { TODAY_COMMAND, shortcutLabel } from "./templateShortcuts";
import { useShortcuts } from "./useShortcuts";
import { useTemplates } from "./useTemplates";
import { useEditorExtensions } from "./useEditorExtensions";
import { useNoteActions } from "./useNoteActions";
import { useSwipePanels } from "./useSwipePanels";
import { useStableHandlers } from "./useStableHandlers";
import { buildLinkCandidates, folderLinkPath, folderNames, linkCreationLocation, resolveLink, type LinkNote } from "./wikilinkPaths";
import { LinkPreview } from "./LinkPreview";

export function MemoWorkbench({
  token,
  onUnauthorized,
}: {
  token: string;
  onUnauthorized: () => void;
}) {
  const router = useRouter();

  const [error, setError] = useState<string | null>(null);
  const [titleWarning, setTitleWarning] = useState<string | null>(null);
  const [linkNotice, setLinkNotice] = useState<{ count: number } | null>(null);
  // 다른 기기의 변경과 합치지 못해 서버가 내 본문을 따로 남긴 노트의 제목 (닫을 때까지 띄워 둔다).
  const [conflictCopyTitle, setConflictCopyTitle] = useState<string | null>(null);
  const patchNote = useCallback(async (...args: Parameters<typeof api.patchNote>) => {
    const updated = await api.patchNote(...args);
    if (updated.updated_link_note_count != null) {
      setLinkNotice({ count: updated.updated_link_note_count });
    }
    if (updated.conflict_copy_title) setConflictCopyTitle(updated.conflict_copy_title);
    return updated;
  }, []);
  const moveNotes = useCallback(async (...args: Parameters<typeof api.moveNotes>) => {
    const result = await api.moveNotes(...args);
    if (result.updated_link_note_count != null) setLinkNotice({ count: result.updated_link_note_count });
    return result;
  }, []);
  const patchFolder = useCallback(async (...args: Parameters<typeof api.patchFolder>) => {
    const updated = await api.patchFolder(...args);
    if (updated.updated_link_note_count != null) {
      setLinkNotice({ count: updated.updated_link_note_count });
    }
    return updated;
  }, []);
  useEffect(() => {
    if (!linkNotice) return;
    const timer = window.setTimeout(() => setLinkNotice(null), 5000);
    return () => window.clearTimeout(timer);
  }, [linkNotice]);
  // 서버에 닿지 않는 동안 true. 이때는 기기에 내려받은 사본으로 동작한다.
  const [offline, setOfflineState] = useState(false);
  const offlineRef = useRef(false);
  const [download, setDownload] = useState<DownloadProgress>(null);
  const setOffline = useCallback((next: boolean) => {
    offlineRef.current = next;
    setOfflineState(next);
  }, []);
  const [folders, setFolders] = useState<Folder[]>([]);
  const [tags, setTags] = useState<Tag[]>([]);
  const [notes, setNotes] = useState<NoteListItem[]>([]);
  const [linkNotes, setLinkNotes] = useState<Array<GraphNote & { updated_at: string }>>([]);
  const [templateSettings, setTemplateSettings] = useState<TemplateSettings>({ templates: [] });
  const [templateDialog, setTemplateDialog] = useState<true | TemplateSetup | null>(null);
  // 오늘 노트를 자동으로 설정했을 때 알릴 폴더 이름.
  const [dailySetupPlace, setDailySetupPlace] = useState<string | null>(null);
  const [shortcutSettings, setShortcutSettings] = useState<ShortcutSettings>({ shortcuts: [] });
  // 단축키 창. noteId 를 주면 그 노트의 단축키부터 정한다.
  const [shortcutDialog, setShortcutDialog] = useState<{ noteId: string | null } | null>(null);
  // 실행 중인 템플릿이 띄운 입력창.
  const [templatePrompt, setTemplatePrompt] = useState<TemplatePromptState | null>(null);
  const [agentDialog, setAgentDialog] = useState(false);
  const [accountDialog, setAccountDialog] = useState(false);
  // 연결이 없으면 모른다(null). 그동안은 구글 연결을 감춘다.
  const [account, setAccount] = useState<Me | null>(null);
  useEffect(() => {
    let stale = false;
    void api.me(token).then((me) => { if (!stale) setAccount(me); }, () => undefined);
    return () => { stale = true; };
  }, [token]);
  const [reminderDialog, setReminderDialog] = useState(false);
  const [lockDialog, setLockDialog] = useState<FolderLockDialogState | null>(null);
  // 구글 로그인에서 돌아오면 주소에 `?calendar=결과` 가 붙어 온다 (docs/CALENDAR.md).
  const [googleResult, setGoogleResult] = useState(() => new URLSearchParams(window.location.search).get("calendar"));
  const linkCandidates = useMemo(() => buildLinkCandidates(linkNotes, folders), [linkNotes, folders]);
  // 확장(위키링크 자동완성)·백링크처럼 목록이 바뀔 때마다 다시 만들면 안 되는 곳은 ref 로 읽는다.
  const linkCandidatesRef = useRef(linkCandidates);
  linkCandidatesRef.current = linkCandidates;
  const notesRef = useRef(notes);

  const [mode, setMode] = useState<ListMode>("active");
  const [selectedTagId, setSelectedTagId] = useState<string | undefined>(undefined);
  const [query, setQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");

  // 지금 열린 노트의 편집 상태 (./useEditorSession) — 아래 훅들에 session 으로 함께 넘긴다.
  const session = useEditorSession();
  const {
    activeNoteId,
    activeNoteIdRef,
    activeNote,
    title,
    setTitle,
    content,
    setContent,
    saveState,
    draftTitleRef,
    draftContentRef,
    overlayStrokes,
    setOverlayStrokes,
    titleInputRef,
    editorViewRef,
    composingRef,
    applyingRemoteRef,
  } = session;
  useEffect(() => setTitleWarning(null), [activeNoteId]);

  useEffect(() => {
    if (activeNote && !activeNote.deleted_at && !activeNote.in_locked) rememberRecent(activeNote.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeNote?.id]);

  // ---------- 탭 ----------
  const noteTabs = useNoteTabs();
  const { pruneDeleted } = noteTabs;
  const linkTitles = useMemo(() => new Map(linkNotes.map((n) => [n.id, n.title])), [linkNotes]);
  const archivedIds = useMemo(() => new Set(linkNotes.filter((n) => n.is_archived).map((n) => n.id)), [linkNotes]);
  // 전체 목록에 없는 노트(휴지통, 방금 만든 노트)도 탭 이름을 잃지 않게 한다.
  const seenTitlesRef = useRef(new Map<string, string>());
  if (activeNote && activeNote.id === activeNoteId) seenTitlesRef.current.set(activeNote.id, title);
  const linkTitlesRef = useRef(linkTitles);
  linkTitlesRef.current = linkTitles;
  const noteTitle = useCallback((id: string) => linkTitlesRef.current.get(id) ?? seenTitlesRef.current.get(id), []);
  const [versions, setVersions] = useState<NoteVersion[]>([]);

  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  // 작은 화면: 사이드바는 서랍, 노트 툴바는 메뉴로 들어간다 (./compactLayout).
  const compact = useCompactLayout();
  const panelOverlay = usePanelOverlay();
  const [drawerRequested, setDrawerOpen] = useState(false);
  const [noteMenuRequested, setNoteMenuOpen] = useState(false);
  const drawerOpen = compact && drawerRequested;
  const noteMenuOpen = noteMenuRequested && !!activeNoteId;
  const [usage, setUsage] = useState<StorageUsage | null>(null);
  // 데스크탑 우측 토글 패널: 평소엔 닫혀있고 버튼으로 파일/버전 중 하나 표시
  const [rightPanel, setRightPanel] = useState<RightPanelKind | null>(null);
  // 노트가 바뀌면 그 위를 덮고 있던 것을 치워 본문이 바로 보이게 한다.
  useEffect(() => {
    setNoteMenuOpen(false);
    if (activeNoteId) setDrawerOpen(false);
    if (panelOverlay) setRightPanel(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeNoteId]);
  useEffect(() => {
    if (!drawerOpen && !noteMenuOpen) return;
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key !== "Escape") return;
      setDrawerOpen(false);
      setNoteMenuOpen(false);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [drawerOpen, noteMenuOpen]);
  // 기기 사본이 바뀔 때마다 +1. 사본에서 계산하는 패널(백링크)이 다시 계산하는 신호.
  const [cacheTick, setCacheTick] = useState(0);
  const [confirmDialog, setConfirmDialog] = useState<ConfirmDialogState>(null);
  const confirmResolverRef = useRef<((ok: boolean) => void) | null>(null);
  // HoverMeta 타입은 ./workbenchTypes 로 이동.
  const [hoverMeta, setHoverMeta] = useState<HoverMeta | null>(null);
  const hoverTimerRef = useRef<number | null>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  const [drawingMode, setDrawingMode] = useState(false);
  // 읽기 화면으로 둔 노트. 노트마다 따로 정하고, 앱을 다시 켜면 모두 편집 화면이다.
  const [readingIds, setReadingIds] = useState<ReadonlySet<string>>(() => new Set());
  const reading = !!activeNoteId && readingIds.has(activeNoteId);
  const toggleReading = () => {
    if (!activeNoteId) return;
    if (!reading) setDrawingMode(false);
    setReadingIds((prev) => {
      const next = new Set(prev);
      if (!next.delete(activeNoteId)) next.add(activeNoteId);
      return next;
    });
  };
  const columnRef = useRef<HTMLDivElement | null>(null);
  const [drawingTool, setDrawingTool] = useState<OverlayDrawingTool>("pen");
  const [drawingColor, setDrawingColor] = useState("#1f2937");
  const [drawingWidth, setDrawingWidth] = useState(2.5);
  const overlayHandleRef = useRef<OverlayDrawingLayerHandle | null>(null);
  const imageInputRef = useRef<HTMLInputElement | null>(null);
  const [quickOpen, setQuickOpen] = useState(false);
  const modalOpen = quickOpen || !!templateDialog || !!shortcutDialog || agentDialog || accountDialog || reminderDialog || !!lockDialog || !!confirmDialog || !!templatePrompt;
  const palette = useCommandPalette({ suspended: modalOpen });
  // Ctrl+O 와 Ctrl+N. 다른 창이 떠 있어도 브라우저의 파일 열기 창과 새 창은 막는다.
  const closePalette = palette.close;
  const newNoteRef = useRef<() => void>(() => {});
  useEffect(() => {
    const onKeyDown = (ev: KeyboardEvent) => {
      if ((ev.code !== "KeyO" && ev.code !== "KeyN") || !(ev.ctrlKey || ev.metaKey) || ev.altKey || ev.shiftKey) return;
      ev.preventDefault();
      ev.stopPropagation();
      if (modalOpen || ev.repeat) return;
      closePalette();
      if (ev.code === "KeyN") newNoteRef.current();
      else setQuickOpen(true);
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [modalOpen]);
  // 위키링크 자동완성은 ./wikilinkExtension 의 CodeMirror autocomplete 확장이
  // 직접 들고 있다. 메뉴 상태 / 키보드 선택 / DOM 좌표 추적 모두 CodeMirror 가
  // 관리하므로 React state 는 두지 않는다.

  const handleApiError = useCallback(
    (e: unknown) => {
      if (e instanceof ApiError && e.status === 401) {
        onUnauthorized();
      } else if (e instanceof StaleUnlockError) {
        return;
      } else if (e instanceof ApiError && e.status === 423) {
        // 잠긴 폴더를 건드렸거나, 풀어 둔 잠금이 서버에서 끝났다.
        setLockDialog((prev) => prev ?? { mode: "unlock", folderId: null });
      } else if (e instanceof ApiError) {
        setError(String(e.message ?? e.payload ?? "요청 오류"));
      } else {
        // fetch 자체가 실패 = 서버에 닿지 않음.
        setOffline(true);
        setError(
          e instanceof OfflineStorageError
            ? e.message
            : offlineStore.isActive()
              ? "서버에 연결할 수 없어 이 작업은 하지 못했습니다. 휴지통, 버전 기록, 올린 첨부 지우기는 연결된 뒤에 쓸 수 있습니다."
              : "서버에 연결할 수 없습니다. 이 기기는 노트 보관이 꺼져 있어, 새 노트와 삭제, 폴더 변경은 연결된 뒤에 할 수 있습니다.",
        );
      }
    },
    [onUnauthorized, setOffline],
  );

  // 폴더와 노트 중 하나라도 못 받으면 "노트가 없음"이 아니라 "못 불러옴"으로 보여 준다.
  const [metaStatus, setMetaStatus] = useState<ListStatus>("loading");
  const [notesStatus, setNotesStatus] = useState<ListStatus>("loading");
  /** 지금 화면의 목록이 어떤 조건(모드·검색·태그·폴더)으로 받은 것인지. 아직 없으면 null. */
  const loadedViewRef = useRef<string | null>(null);

  const refreshMeta = useCallback(async () => {
    try {
      setError(null);
      const [folderRows, tagRows, templates, shortcuts] = await Promise.all([
        api.listFolders(token), api.listTags(token), api.listTemplates(token), api.listShortcuts(token),
      ]);
      const liveFolders = folderRows.filter((f) => !f.deleted_at);
      const liveTags = tagRows.filter((t) => !t.deleted_at);
      setFolders(liveFolders);
      setTags(liveTags);
      setTemplateSettings(templates);
      setShortcutSettings(shortcuts);
      setMetaStatus("ready");
      void offlineStore.setKv("templates", templates);
      void offlineStore.setKv("shortcuts", shortcuts);
      // 새로 잠근 폴더가 있으면, 전에 받아 둔 달력에 그 노트가 남아 있을 수 있다.
      const before = new Set((await offlineStore.getKv<Folder[]>("folders"))?.filter((f) => f.locked).map((f) => f.id));
      if (liveFolders.some((f) => f.locked && !before.has(f.id))) void Promise.all(["calendar-days:", CHECKPOINT, RECORDING].map((prefix) => offlineStore.deleteKv(prefix)));
      // 잠근 폴더 안의 폴더 이름은 기기에 남기지 않는다.
      void offlineStore.setKv("folders", liveFolders.filter((f) => f.locked || !f.in_locked));
      void offlineStore.setKv("tags", liveTags);
    } catch (e) {
      const fail = () => setMetaStatus((prev) => (prev === "ready" ? prev : "failed"));
      if (e instanceof ApiError) {
        handleApiError(e);
        fail();
        return;
      }
      // 오프라인: 지난번에 받아 둔 폴더·태그를 쓴다. 받아 둔 것이 없으면 화면에 있던 것을 그대로 둔다.
      setOffline(true);
      const storedFolders = await offlineStore.getKv<Folder[]>("folders");
      if (!storedFolders) {
        fail();
        return;
      }
      setMetaStatus("ready");
      setFolders(storedFolders);
      setTags((await offlineStore.getKv<Tag[]>("tags")) ?? []);
      setTemplateSettings((await offlineStore.getKv<TemplateSettings>("templates")) ?? { templates: [] });
      setShortcutSettings((await offlineStore.getKv<ShortcutSettings>("shortcuts")) ?? { shortcuts: [] });
    }
  }, [handleApiError, setOffline, token]);

  const setUpDaily = useCallback(async () => {
    const setup = await autoSetupDaily(token);
    const template = setup && dailyTemplate(setup.settings);
    if (!setup || !template) return null;
    const { settings, created } = setup;
    setTemplateSettings(settings);
    if (!created) return settings;
    const place = (await api.listFolders(token)).find((folder) => folder.id === template.target_folder_id);
    setDailySetupPlace(place?.name ?? null);
    return settings;
  }, [token]);

  const refreshUsage = useCallback(async () => {
    try {
      const u = await api.storageUsage(token);
      setUsage(u);
    } catch {
      /* non-critical */
    }
  }, [token]);

  const askConfirm = useCallback(
    (opts: { title: string; message: string; confirmLabel?: string }) =>
      new Promise<boolean>((resolve) => {
        confirmResolverRef.current = resolve;
        setConfirmDialog({
          title: opts.title,
          message: opts.message,
          confirmLabel: opts.confirmLabel ?? "삭제",
        });
      }),
    [],
  );

  const closeConfirm = useCallback((ok: boolean) => {
    const done = confirmResolverRef.current;
    confirmResolverRef.current = null;
    setConfirmDialog(null);
    done?.(ok);
  }, []);

  const clearHoverMeta = useCallback(() => {
    if (hoverTimerRef.current) {
      window.clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = null;
    }
    setHoverMeta(null);
  }, []);

  const scheduleHoverMeta = useCallback(
    (meta: Omit<HoverMeta, "x" | "y">, x: number, y: number) => {
      // 터치 기기는 탭할 때도 마우스 이벤트가 오지만 "벗어남"이 없어 툴팁이 남는다.
      if (window.matchMedia("(hover: none)").matches) return;
      if (hoverTimerRef.current) window.clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = window.setTimeout(() => {
        setHoverMeta({ ...meta, x, y });
      }, 1000);
    },
    [],
  );

  const reloadNotes = useCallback(async () => {
    const view = JSON.stringify([mode, debouncedQuery.trim(), selectedTagId]);
    const show = (rows: NoteListItem[]) => {
      loadedViewRef.current = view;
      setNotesStatus("ready");
      setNotes(rows);
    };
    /** 같은 목록을 이미 보고 있으면 그대로 둔다. 다른 목록이었으면 섞이지 않게 비운다. */
    const fail = () => {
      if (loadedViewRef.current === view) return;
      loadedViewRef.current = null;
      setNotesStatus("failed");
      setNotes([]);
    };
    try {
      setError(null);
      const [live, archived] = await Promise.all([
        api.listNotes(token, { archived: false }), api.listNotes(token, { archived: true }),
      ]);
      setLinkNotes([...live, ...archived]);
      pruneDeleted(new Set([...live, ...archived].map((n) => n.id)));
      const q = debouncedQuery.trim();
      if (q.length >= 1) {
        const rows = await api.searchNotes(token, q, {
          trash: mode === "trash",
          archived: mode === "archive" ? true : false,
          // 아카이브에는 날마다 쌓인 기록처럼 비슷한 노트가 많다. 기본 100개에서 끊기지 않게 한다.
          limit: mode === "archive" ? 500 : undefined,
        });
        show(rows);
        return;
      }
      // 어느 목록이든 폴더로 거르지 않는다. 트리에서는 여러 폴더를 동시에 펼치고,
      // 즐겨찾기와 휴지통은 모든 폴더의 노트를 한 줄로 늘어놓는다.
      const useTreeMode = isTreeMode(mode) && !selectedTagId;
      const params: ListNotesQuery = {
        tagId: selectedTagId,
        trash: mode === "trash",
        favorite: mode === "favorite" || undefined,
        archived: mode === "archive" ? true : false,
      };
      const rows = useTreeMode ? (mode === "archive" ? archived : live) : await api.listNotes(token, params);
      show(rows);
    } catch (e) {
      if (e instanceof ApiError) {
        handleApiError(e);
        fail();
        return;
      }
      // 오프라인: 기기에 내려받은 사본으로 같은 목록을 만든다.
      setOffline(true);
      const cached = await localNotes();
      if (cached.length === 0) {
        fail();
        return;
      }
      setLinkNotes(cached.filter((note) => !note.deleted_at));
      show(buildOfflineNoteList(cached, { mode, query: debouncedQuery, selectedTagId }));
    }
  }, [debouncedQuery, handleApiError, mode, selectedTagId, pruneDeleted, setOffline, token]);

  /**
   * 저장 응답으로 목록의 그 노트 한 줄만 고친다 (저장마다 목록 전체를 다시 받지 않게).
   * 검색 중이면 고친 본문이 검색 결과를 바꿀 수 있으니 다시 읽는다.
   */
  const refreshListAfterSave = useCallback(
    (updated: NoteDetail) => {
      if (debouncedQuery.trim()) {
        void reloadNotes();
        return;
      }
      setError(null);
      setNotes((prev) =>
        prev.map((n) =>
          n.id === updated.id
            ? {
                ...n,
                title: updated.title,
                folder_id: updated.folder_id,
                updated_at: updated.updated_at,
                revision: updated.revision,
                change_seq: updated.change_seq,
              }
            : n,
        ),
      );
      setLinkNotes((prev) =>
        prev.map((n) => (n.id === updated.id ? { ...n, title: updated.title, folder_id: updated.folder_id, updated_at: updated.updated_at } : n)),
      );
    },
    [debouncedQuery, reloadNotes],
  );

  useEffect(() => {
    void refreshMeta();
    void refreshUsage();
  }, [refreshMeta, refreshUsage]);

  // 미디어 paste / drop / dragover 는 editor.ts 의
  // editorMediaInputHandlers (CodeMirror 확장) 에서 처리한다. 이전에 view.dom 에
  // 직접 listener 를 달았더니 CodeMirror 의 default paste/drop 이 먼저 텍스트로
  // 가로채는 케이스가 있어, 확장으로 옮겨 default 보다 먼저 실행되게 했다.

  useEffect(() => {
    const t = window.setTimeout(() => setDebouncedQuery(query), 350);
    return () => window.clearTimeout(t);
  }, [query]);

  useEffect(() => {
    return () => {
      if (hoverTimerRef.current) window.clearTimeout(hoverTimerRef.current);
      if (confirmResolverRef.current) {
        const done = confirmResolverRef.current;
        confirmResolverRef.current = null;
        done(false);
      }
    };
  }, []);

  useEffect(() => {
    void reloadNotes();
  }, [reloadNotes]);

  useEffect(() => {
    notesRef.current = notes;
  }, [notes]);

  const listStatus: ListStatus =
    metaStatus === "failed" || notesStatus === "failed"
      ? "failed"
      : metaStatus === "loading" || notesStatus === "loading"
        ? "loading"
        : "ready";
  const reloadList = useCallback(() => {
    void refreshMeta();
    void reloadNotes();
  }, [refreshMeta, reloadNotes]);
  // 서버가 잠깐 막혔던 것이면 누르지 않아도 돌아오게 한다.
  useEffect(() => {
    if (listStatus !== "failed") return;
    const timer = window.setInterval(reloadList, 10_000);
    return () => window.clearInterval(timer);
  }, [listStatus, reloadList]);

  // 충돌 사본이 새로 생겼으면 목록에 보이게 한다.
  useEffect(() => {
    if (conflictCopyTitle) void reloadNotes();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conflictCopyTitle]);

  // ---------- 자동 저장 ----------
  const {
    saveTimerRef,
    lastSentRef,
    baseRef,
    draftKeptOnDeviceRef,
    flushAutosaveRef,
    flushDraftForNote,
    flushOverlayForNote,
    flushAutosave,
    pushPendingDrafts,
    scheduleAutosave,
  } = useAutosave({
    token,
    onUnauthorized,
    patchNote,
    handleApiError,
    reloadNotes,
    refreshListAfterSave,
    setOffline,
    setError,
    setTitleWarning,
    setCacheTick,
    session,
  });

  /** 열린 노트가 지워졌을 때: 대기 중인 저장을 취소하고 그 노트의 탭을 닫는다. */
  function closeActiveNote(): void {
    if (activeNoteIdRef.current) forgetNote(activeNoteIdRef.current);
  }

  // 편집 중인 제목은 IME 조합 때문에 서버 반영·reloadNotes 가 늦을 수 있다.
  // 사이드바/모바일 목록은 에디터의 title state 와 동기된 표시를 위해 활성 노트만 병합한다.
  const notesWithLiveTitle = useMemo(() => {
    if (!activeNoteId) return notes;
    return notes.map((n) => (n.id === activeNoteId ? { ...n, title } : n));
  }, [notes, activeNoteId, title]);

  // ---------- 사이드바 트리 ----------
  const { noteSort, setNoteSort } = useNoteSort();
  const showTree = isTreeMode(mode) && !debouncedQuery;
  const {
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
    beginCreateFolder,
    cancelCreateFolder,
    commitCreateFolder,
    toggleFolderExpanded,
    beginRename,
    cancelRename,
    commitRename,
    handleNoteContextDelete,
    handleDeleteFolder,
    handleArchiveFolder,
    handleArchiveSelection,
    handleDeleteSelection,
    childrenOf,
    notesInFolder,
    handleSelectNote,
    canDropIntoFolder,
    dropOnto,
    deleteNoteWithConfirm,
    expandFolder,
  } = useSidebarTree({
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
    suspended: modalOpen,
  });

  // ---------- 노트 열기 ----------
  const { loadNote, activateFreshDraft, goToTabs, forgetNote } = useNoteLoader({
    token,
    session,
    tabs: noteTabs,
    saveTimerRef,
    lastSentRef,
    baseRef,
    draftKeptOnDeviceRef,
    flushAutosaveRef,
    flushDraftForNote,
    flushOverlayForNote,
    notesRef,
    noteTitle,
    reloadNotes,
    offlineRef,
    setOffline,
    setError,
    handleApiError,
    setDrawingMode,
  });

  // ---------- 잠금 폴더 ----------
  const folderLock = useFolderLock({
    token,
    folders,
    session,
    setDialog: setLockDialog,
    flushDraftForNote,
    flushOverlayForNote,
    flushAutosaveRef,
    pushPendingDrafts,
    forgetNote,
    setFolders,
    setNotes,
    dropLinkNotes: (folderIds) => {
      const locked = (note: LinkNote) => !!note.folder_id && folderIds.has(note.folder_id);
      const gone = linkNotes.filter(locked).map((note) => note.id);
      for (const id of gone) seenTitlesRef.current.delete(id);
      setLinkNotes((prev) => prev.filter((note) => !locked(note)));
      return gone;
    },
    setVersions,
    clearPanels: () => {
      setRightPanel(null);
      forgetTodoItems();
      forgetBacklinks();
      calendar.forgetDays();
    },
    expandFolder,
    refreshMeta,
    reloadNotes,
    askConfirm,
    handleApiError,
    setError,
  });

  useEffect(() => {
    return () => {
      if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
    };
  }, []);

  // 캘린더와 그래프는 노트처럼 탭 하나를 차지한다 (./noteTabs 의 SCREENS).
  const screen = tabScreen(activeTab(noteTabs.tabs));
  const openScreen = (next: Screen) => {
    setDrawerOpen(false);
    setNoteMenuOpen(false);
    void goToTabs((state) => revealScreen(state, next));
  };

  useEffect(() => {
    newNoteRef.current = () => {
      setDrawerOpen(false);
      void handleNewNote();
    };
  });

  const tabActions = useTabActions({ tabs: noteTabs, goToTabs, activeNoteId, activeNote, suspended: modalOpen || palette.open });

  // ---------- 캘린더 ----------
  // 노트 목록이나 데일리 노트 폴더(템플릿 설정)가 바뀌면 달력도 다시 읽는다.
  const calendarSignal = useMemo(() => ({ linkNotes, templateSettings }), [linkNotes, templateSettings]);
  const calendar = useCalendar({ token, open: screen === "view:calendar", notesSignal: calendarSignal, handleApiError });
  useEffect(() => {
    if (googleResult !== null) window.history.replaceState(null, "", window.location.pathname);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // ---------- 그래프 ----------
  const noteLinks = useNoteLinks({
    token,
    enabled: screen === "view:graph" || (rightPanel === "graph" && !!activeNoteId),
    notes: linkNotes,
    folders,
    handleApiError,
  });

  // ---------- 할 일 화면 ----------
  const [todosTab, setTodosTab] = useState<TodosTab>("planned");
  const { planTodo, forgetTodoItems, todoItems, todoLoading, refreshTodoItems, toggleTodoFromPanel } = useTodoPanel({
    token,
    session,
    open: screen === "view:todos" && todosTab === "all",
    patchNote,
    lastSentRef,
    baseRef,
    flushAutosave,
    reloadNotes,
    setError,
    handleApiError,
  });

  // 버전 목록은 버전 패널이 열려 있을 때만 받는다. 저장·복원으로 revision 이 바뀌면 다시 받는다.
  useEffect(() => {
    if (rightPanel !== "versions" || !activeNoteId) return;
    let cancelled = false;
    api
      .listVersions(token, activeNoteId)
      .then((rows) => {
        if (!cancelled) setVersions(rows);
      })
      .catch((e) => {
        if (cancelled) return;
        if (e instanceof ApiError) handleApiError(e);
        else setVersions([]);
      });
    return () => {
      cancelled = true;
    };
  }, [rightPanel, activeNoteId, activeNote?.revision, token, handleApiError]);

  // ---------- 백링크 ----------
  const { forgetBacklinks, backlinks, brokenLinks, backlinksLoading, refreshBacklinks } = useBacklinks({
    token,
    folders,
    linkCandidatesRef,
    rightPanel,
    session,
    cacheTick,
    handleApiError,
  });

  const handleCompositionStart = useCallback(() => {
    composingRef.current = true;
    if (saveTimerRef.current) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
  }, []);

  const handleTitleCompositionEnd = useCallback(
    (ev: React.CompositionEvent<HTMLInputElement>) => {
      composingRef.current = false;
      const v = ev.currentTarget.value;
      draftTitleRef.current = v;
      setTitle(v);
      scheduleAutosave();
    },
    [scheduleAutosave],
  );

  const activeSearchTagToken = useMemo(() => {
    const m = query.match(/(?:^|\s)#([^\s#]*)$/);
    return m ? m[1] : null;
  }, [query]);
  const tagAutocomplete = useMemo(() => {
    if (activeSearchTagToken == null) return [];
    const needle = activeSearchTagToken.trim().toLowerCase();
    return tags
      .filter((t) => t.name.toLowerCase().includes(needle))
      .slice()
      .sort((a, b) => compareName(a.name, b.name))
      .slice(0, 8);
  }, [activeSearchTagToken, tags]);
  const applyTagAutocomplete = useCallback((tagName: string) => {
    setQuery((prev) =>
      prev.replace(/(?:^|\s)#[^\s#]*$/, (m) => `${m.startsWith(" ") ? " " : ""}#${tagName} `),
    );
    window.setTimeout(() => searchInputRef.current?.focus(), 0);
  }, []);

  const onLogout = async () => {
    // 로그아웃하면 기기 사본을 지운다. 못 보낸 것이 있으면 먼저 보내 보고, 안 되면 물어본다.
    if (offlineStore.isActive()) {
      await flushAutosave();
      await sendOutbox(token).catch(() => false);
      await pushPendingDrafts();
      await sendFiles(token);
      const left = await offlineStore.countUnsent();
      if (left > 0 && !(await askConfirm({
        title: "보내지 못한 변경",
        message: `서버에 보내지 못한 변경이 ${left}개 있습니다. 지금 로그아웃하면 이 기기에서 지워지고 되살릴 수 없습니다.`,
        confirmLabel: "지우고 로그아웃",
      }))) return;
    }
    // 삭제 실패를 완료로 표시하지 않고, 다른 탭을 닫은 뒤 다시 시도할 수 있게 한다.
    try {
      await offlineStore.setKeepOnDevice(false);
    } catch (error) {
      setError(String(error));
      return;
    }
    await turnPushOff(token).catch(() => undefined);
    try {
      await api.logout(token);
    } catch {
      /* ignore */
    }
    try {
      // 개발 모드의 자동 로그인이 곧바로 다시 들어오지 않게 한다 (직접 로그아웃한 경우).
      window.sessionStorage.setItem("cloud_memo_skip_autologin", "1");
    } catch {
      /* noop */
    }
    clearStoredTabs();
    clearRecent();
    onUnauthorized();
    router.replace("/login");
  };

  // ---------- 열린 노트 동작 (새 노트, 폴더·태그·즐겨찾기·아카이브, 버전 복원, 줄로 이동) ----------
  const {
    handleNewNoteIn: createBlankNote,
    handleNewNote,
    handleMoveNoteFolder,
    toggleTagForActive,
    createTagForActive,
    toggleFavorite,
    toggleArchive,
    handleRestoreVersion,
    openNoteAtLine,
  } = useNoteActions({
    token,
    session,
    patchNote,
    activateFreshDraft,
    loadNote,
    reloadNotes,
    refreshMeta,
    tags,
    selectedTagId,
    expandFolder,
    setError,
    setLinkNotice,
    handleApiError,
  });

  // ---------- 첨부·녹음 ----------
  const { handleUpload, uploadAndInsert, handleDeleteAttachment, handleDropFiles, audioRecorder } = useAttachments({
    token,
    session,
    loadNote,
    refreshUsage,
    reloadNotes,
    askConfirm,
    handleApiError,
    setError,
  });

  // ---------- 휴지통 ----------
  async function handleRestoreNote(id: string) {
    try {
      await api.restoreNote(token, id);
      await reloadNotes();
    } catch (e) {
      handleApiError(e);
    }
  }

  async function handlePurgeNote(id: string, noteTitle: string) {
    const ok = await askConfirm({
      title: "완전 삭제",
      message: `'${noteTitle || "(무제 노트)"}' 노트를 첨부·버전과 함께 완전히 지울까요? 이 작업은 되돌릴 수 없습니다.`,
      confirmLabel: "완전 삭제",
    });
    if (!ok) return;
    try {
      await api.deleteNote(token, id, { permanent: true });
      await reloadNotes();
      void refreshUsage();
    } catch (e) {
      handleApiError(e);
    }
  }

  async function handleEmptyTrash() {
    const ok = await askConfirm({
      title: "휴지통 비우기",
      message: "휴지통의 노트를 모두 첨부·버전과 함께 완전히 지울까요? 이 작업은 되돌릴 수 없습니다.",
      confirmLabel: "비우기",
    });
    if (!ok) return;
    try {
      await api.emptyTrash(token);
      await reloadNotes();
      void refreshUsage();
    } catch (e) {
      handleApiError(e);
    }
  }

  async function handleExport() {
    if (!folderLock.unlocked && folders.some((folder) => folder.locked)) {
      const ok = await askConfirm({
        title: "잠긴 폴더 빼고 내보내기",
        message: "잠긴 폴더의 노트는 내보내기에 들어가지 않습니다. 함께 내보내려면 먼저 폴더를 열어 주세요.",
        confirmLabel: "빼고 내보내기",
      });
      if (!ok) return;
    }
    try {
      await api.downloadMarkdownExport(token);
    } catch (e) {
      handleApiError(e);
    }
  }

  // ---------- 동기화: 다른 기기의 변경을 몇 초 간격으로 가져오고, 기기 사본을 최신으로 ----------
  useNoteSync({
    token,
    onUnauthorized,
    offlineRef,
    setOffline,
    setError,
    setCacheTick,
    setDownload,
    refreshMeta,
    reloadNotes,
    pushPendingDrafts,
    flushAutosaveRef,
    closeActiveNote,
    lastSentRef,
    baseRef,
    session,
  });

  // ---------- 템플릿 ----------
  const {
    handleNewNoteIn,
    createLinkedNote,
    handleNoteToTemplate,
    handleOpenDailyNote,
    handleOpenTodayNote,
    handleTemplateNote,
    handleTemplateInsert,
    previewTemplate,
    templateCommands,
    templateSlashCommands,
  } = useTemplates({
    setUpDaily,
    token,
    session,
    templateSettings,
    createBlankNote,
    selectedTagId,
    folders,
    linkCandidatesRef,
    setTemplateDialog,
    setTemplatePrompt,
    loadNote,
    activateFreshDraft,
    flushDraftForNote,
    flushOverlayForNote,
    draftKeptOnDeviceRef,
    refreshMeta,
    setExpandedFolders,
    setError,
    handleApiError,
  });

  const pickableNotes = () =>
    linkNotes.map((note) => ({ id: note.id, title: note.title, path: folderLinkPath(note.folder_id, folders) || "최상위" }));

  // ---------- 빠른 전환기 ----------
  const quickNotes = useMemo(
    () => (quickOpen
      ? linkNotes.map(({ id, title: name, folder_id, updated_at }) => ({ id, title: name, updated_at, path: folderNames(folder_id, folders).join(" / ") || "최상위" }))
      : []),
    [quickOpen, linkNotes, folders],
  );
  const createByName = async (name: string) => {
    setQuickOpen(false);
    // `폴더/이름` 으로 적으면 그 폴더에 만든다. 그런 폴더가 없으면 적은 그대로가 이름이다.
    const place = name.includes("/") ? linkCreationLocation(name, folders) : null;
    try {
      setError(null);
      const { note, failure } = await createLinkedNote(place?.title ?? name, place?.folderId ?? null);
      await activateFreshDraft(note, { bodyCursor: note.content.length });
      if (failure) setError(failure);
    } catch (e) {
      handleApiError(e);
    }
  };

  const online = metaStatus === "ready" && !offline;

  // ---------- 못 보낸 변경 ----------
  const [unsent, setUnsent] = useState(0);
  useEffect(() => {
    const count = () => void offlineStore.countUnsent().then(setUnsent);
    count();
    return offlineStore.onUnsentChange(count);
  }, []);
  useEffect(() => subscribeOffline({
    rejected: (message) => { setTitleWarning(message); void refreshMeta(); void reloadNotes(); },
    conflictCopy: setConflictCopyTitle,
  }), [refreshMeta, reloadNotes]);

  // 오늘 노트 템플릿을 정한 적이 없으면 앱을 켤 때 한 번 자동으로 정해 본다.
  const dailyChosen = !!templateSettings.daily_configured || !!dailyTemplate(templateSettings);
  useEffect(() => {
    if (online && !dailyChosen) void setUpDaily().catch(() => undefined);
  }, [dailyChosen, online, setUpDaily]);
  const daily = dailyTemplate(templateSettings);
  useReminders({ token, ready: online, signal: calendarSignal });
  useWebPush({ token, ready: online });
  useDailyAuto({ token, ready: online, signal: daily ? JSON.stringify(daily) : "" });

  /** 노트가 든 폴더. 그 노트에 적힌 링크를 풀 때 쓴다. */
  const noteFolder = (id: string) => linkNotes.find((note) => note.id === id)?.folder_id ?? null;
  useAppLinks({
    ready: metaStatus === "ready",
    notesReady: metaStatus === "ready" && notesStatus === "ready",
    openNote: (id) => {
      void goToTabs((state) => revealNote(state, id));
    },
    openToday: () => void handleOpenTodayNote(),
    newNote: () => {
      void handleNewNote();
    },
    openDay: (day) => {
      calendar.setSelected(day);
      openScreen("view:calendar");
    },
    openLink: ({ target, from }) => {
      const folder = noteFolder(from);
      const found = resolveLink(target, linkCandidates, folder);
      if (found.length === 1) void goToTabs((state) => revealNote(state, found[0].id));
      else void navigateToWikilink(target, true, folder);
    },
    saveNow: () => flushAutosaveRef.current(),
    isBusy: () => audioRecorder.isRecording || isWorking("transcribe") || saveState !== "saved",
    closeTop: () => {
      if (modalOpen || palette.open) {
        // 창과 명령 찾기는 저마다 Esc 로 닫히게 되어 있다.
        document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
        return true;
      }
      if (noteMenuOpen) setNoteMenuOpen(false);
      else if (drawerOpen) setDrawerOpen(false);
      else if (panelOverlay && rightPanel) setRightPanel(null);
      else return false;
      return true;
    },
  });

  // ---------- 손가락으로 밀어 여닫기 ----------
  const bodyRef = useRef<HTMLDivElement>(null);
  const lastPanelRef = useRef<RightPanelKind>("outline");
  if (rightPanel) lastPanelRef.current = rightPanel;
  useSwipePanels({
    rootRef: bodyRef,
    enabled: !modalOpen && !palette.open && !contextMenu && !noteMenuOpen && !drawingMode,
    sidebar: {
      open: compact ? drawerOpen : !sidebarCollapsed,
      setOpen: (open) => (compact ? setDrawerOpen(open) : setSidebarCollapsed(!open)),
      over: compact,
    },
    right: activeNote && !activeNote.deleted_at && !screen
      ? { open: rightPanel !== null, setOpen: (open) => setRightPanel(open ? lastPanelRef.current : null), over: panelOverlay }
      : null,
  });

  const printActiveNote = () => {
    if (!activeNote) return;
    void printNote({
      id: activeNote.id,
      title,
      tags: activeNote.tags.map((tag) => tag.name),
      content,
      strokes: overlayStrokes,
      token,
      column: columnRef.current?.getBoundingClientRect(),
      layer: columnRef.current?.parentElement?.getBoundingClientRect(),
      body: editorViewRef.current?.contentDOM.getBoundingClientRect(),
    }).catch(() => setError("PDF로 내보내지 못했습니다. 잠시 뒤 다시 시도해 주세요."));
  };
  const onPrint = canPrintNote() ? printActiveNote : undefined;
  const baseCommands = buildAppCommands({
    activeNoteId,
    drawingMode,
    rightPanel,
    setRightPanel,
    setDrawingMode,
    setSidebarCollapsed: (next) => {
      // 바로 뒤에 검색칸으로 포커스가 가므로 서랍을 먼저 그려 둔다.
      if (compact) flushSync(() => setDrawerOpen(!next));
      else setSidebarCollapsed(next);
    },
    imageInputRef,
    searchInputRef,
    handleNewNote,
    handleOpenTodayNote,
    openCalendar: () => openScreen("view:calendar"),
    openTodos: (tab) => {
      setTodosTab(tab);
      openScreen("view:todos");
    },
    openGraph: () => openScreen("view:graph"),
    openShortcuts: () => setShortcutDialog({ noteId: null }),
    openQuickOpen: () => setQuickOpen(true),
    canWrite: !!activeNote && !activeNote.deleted_at && !screen && !reading,
    format: (command) => {
      const view = editorViewRef.current;
      if (!view) return;
      // 본문에 커서를 둔 적이 없으면 첨부를 넣을 때처럼 끝에 넣는다.
      const { from, to } = templateInsertRange(view);
      view.dispatch({ selection: { anchor: from, head: to } });
      runFormat(view, command);
      view.focus();
    },
    openNewTab: tabActions.open,
    closeCurrentTab: tabActions.closeCurrent,
    handleExport,
    reading,
    toggleReading,
    printNote: onPrint,
  });

  // ---------- 단축키 ----------
  const commandShortcut = (id: string) =>
    (id === TODAY_COMMAND ? templateSettings.templates.find((template) => template.daily)?.shortcut : null)
    ?? shortcutSettings.shortcuts.find((item) => item.command === id)?.shortcut ?? null;
  const todayShortcut = shortcutLabel(commandShortcut(TODAY_COMMAND));
  const appCommands = baseCommands
    .map((command): AppCommand => ({ ...command, shortcut: shortcutLabel(commandShortcut(command.id)) || command.shortcut }))
    .concat(templateCommands);
  useShortcuts([
    ...baseCommands.map((command) => ({ shortcut: commandShortcut(command.id), disabled: command.disabled, run: command.run })),
    ...templateSettings.templates.map((template) => ({ shortcut: template.shortcut, run: () => void handleTemplateNote(template) })),
    ...shortcutSettings.shortcuts.flatMap(({ shortcut, note_id: id }) => (id ? [{ shortcut, run: () => void loadNote(id) }] : [])),
  ], modalOpen || palette.open);


  const {
    slashMenu,
    slashSelected,
    setSlashSelected,
    filteredSlashCommands,
    slashMenuExtension,
    updateFromView: updateSlashMenuFromView,
  } = useSlashMenu({
    editorViewRef,
    insertTextAtCursor: (text) => insertTextAtCursor(editorViewRef.current, text),
    imageInputRef,
    setDrawingMode,
    startAudioRecording: audioRecorder.start,
    templateCommands: templateSlashCommands,
    suspended: modalOpen,
  });

  // ---------- 에디터 확장 (위키링크 이동·자동완성, 첨부 넣기, 슬래시 메뉴) ----------
  const { navigateToWikilink, codeMirrorExtensions } = useEditorExtensions({
    mayCreateLinked: async (title) =>
      folderLock.unlocked || !folders.some((folder) => folder.locked) ||
      askConfirm({
        title: "없는 노트의 링크",
        message: `'${title}' 노트를 찾지 못했습니다. 잠긴 폴더 안에 있는 노트일 수 있습니다. 새로 만들까요?`,
        confirmLabel: "새로 만들기",
      }),
    token,
    session,
    folders,
    linkCandidates,
    linkCandidatesRef,
    loadNote,
    reloadNotes,
    createLinkedNote,
    uploadAndInsert,
    slashMenuExtension,
    planTodo: (text) => void planTodo(text),
    reading,
    setError,
    handleApiError,
  });

  // ---------- Render ----------

  // ---------- 데스크탑 옵시디언풍 사이드 ----------

  const ribbonCard = (
    <WorkbenchRibbon
      sidebarCollapsed={sidebarCollapsed && !compact}
      onToggleSidebar={() => (compact ? setDrawerOpen(false) : setSidebarCollapsed((v) => !v))}
      newNoteDisabled={debouncedQuery.length >= 1}
      onNewNote={handleNewNote}
      mode={mode}
      onModeChange={(next) => {
        setMode(next);
        setSelectedTagId(undefined);
      }}
      onOpenTemplates={() => {
        setDrawerOpen(false);
        setTemplateDialog(true);
      }}
      onOpenAgents={() => {
        setDrawerOpen(false);
        setAgentDialog(true);
      }}
      onOpenAccount={() => {
        setDrawerOpen(false);
        setAccountDialog(true);
      }}
      onOpenReminders={hasOwnReminders() ? undefined : () => {
        setDrawerOpen(false);
        setReminderDialog(true);
      }}
      onOpenShortcuts={() => {
        setDrawerOpen(false);
        setShortcutDialog({ noteId: null });
      }}
      todayShortcut={todayShortcut}
      onOpenToday={() => {
        setDrawerOpen(false);
        void handleOpenTodayNote();
      }}
      screen={screen}
      onOpenScreen={openScreen}
      onOpenQuick={() => {
        setDrawerOpen(false);
        setQuickOpen(true);
      }}
      onOpenPalette={() => {
        setDrawerOpen(false);
        palette.show();
      }}
      onLogout={onLogout}
    />
  );

  // ---------- 폴더 트리 빌드 ----------
  // 폴더 트리 / 검색 / DnD / 멀티선택은 ./WorkbenchSidebar 로 분리. 상태와 핸들러
  // 는 ./useSidebarTree 가 들고 있고, 이 컴포넌트는 props 로만 표시한다. (renderNoteRow,
  // renderTreeItems, sidebarCard JSX, 그리고 두 개의 작은 derived 값
  // rootNotesNode / draggingNeedsRootLanding 도 모두 그쪽으로 이사.)
  // 사이드바는 React.memo — 본문 입력으로 Workbench 가 다시 그려질 때 트리 전체를
  // 다시 그리지 않도록 핸들러를 고정해서 넘긴다.
  const sidebarHandlers = useStableHandlers({
    handleNewNoteIn: (id: string | null) => void handleNewNoteIn(id),
    loadNote: (id: string) => {
      setDrawerOpen(false);
      if (panelOverlay) setRightPanel(null);
      void loadNote(id);
    },
    openMatch: (id: string, lineIndex: number) => {
      setDrawerOpen(false);
      if (panelOverlay) setRightPanel(null);
      void openNoteAtLine(id, lineIndex, { needle: searchText(debouncedQuery) });
    },
    openNoteInNewTab: (id: string) => {
      setDrawerOpen(false);
      tabActions.openNote(id);
    },
    handleExport: () => void handleExport(),
    openLockedFolder: (id: string) => setLockDialog({ mode: "unlock", folderId: id }),
    relockFolders: () => void folderLock.relock(),
    handleRestoreNote: (id: string) => void handleRestoreNote(id),
    handlePurgeNote: (id: string, noteTitle: string) => void handlePurgeNote(id, noteTitle),
    handleEmptyTrash: () => void handleEmptyTrash(),
    retryList: () => {
      setMetaStatus((prev) => (prev === "failed" ? "loading" : prev));
      setNotesStatus((prev) => (prev === "failed" ? "loading" : prev));
      reloadList();
    },
  });
  const sidebarCard = (
    <WorkbenchSidebar
      query={query}
      onQueryChange={setQuery}
      searchInputRef={searchInputRef}
      activeSearchTagToken={activeSearchTagToken}
      tagAutocomplete={tagAutocomplete}
      applyTagAutocomplete={applyTagAutocomplete}
      mode={mode}
      folderOptions={folderOptions}
      allFoldersExpanded={allFoldersExpanded}
      toggleExpandAllFolders={toggleExpandAllFolders}
      beginCreateFolder={beginCreateFolder}
      handleNewNoteIn={sidebarHandlers.handleNewNoteIn}
      debouncedQuery={debouncedQuery}
      notes={notesWithLiveTitle}
      noteSort={noteSort}
      onNoteSortChange={setNoteSort}
      expandedFolders={expandedFolders}
      toggleFolderExpanded={toggleFolderExpanded}
      locksOpen={folderLock.unlocked}
      openLockedFolder={sidebarHandlers.openLockedFolder}
      relockFolders={sidebarHandlers.relockFolders}
      childrenOf={childrenOf}
      notesInFolder={notesInFolder}
      showTree={showTree}
      listStatus={listStatus}
      onRetryList={sidebarHandlers.retryList}
      activeNoteId={activeNoteId}
      selectedNoteIds={selectedNoteIds}
      selectedFolderIds={selectedFolderIds}
      setSelection={setSelection}
      toggleFolderSelected={toggleFolderSelected}
      bulkStatus={bulkStatus}
      handleSelectNote={handleSelectNote}
      loadNote={sidebarHandlers.loadNote}
      openMatch={sidebarHandlers.openMatch}
      openNoteInNewTab={sidebarHandlers.openNoteInNewTab}
      renaming={renaming}
      setRenaming={setRenaming}
      commitRename={commitRename}
      cancelRename={cancelRename}
      creatingFolder={creatingFolder}
      setCreatingFolder={setCreatingFolder}
      commitCreateFolder={commitCreateFolder}
      cancelCreateFolder={cancelCreateFolder}
      setContextMenu={setContextMenu}
      scheduleHoverMeta={scheduleHoverMeta}
      setHoverMeta={setHoverMeta}
      clearHoverMeta={clearHoverMeta}
      draggedItem={draggedItem}
      setDraggedItem={setDraggedItem}
      draggedItemRef={draggedItemRef}
      folderDropHoverId={folderDropHoverId}
      setFolderDropHoverId={setFolderDropHoverId}
      rootDropActive={rootDropActive}
      setRootDropActive={setRootDropActive}
      canDropIntoFolder={canDropIntoFolder}
      dropOnto={dropOnto}
      onRestoreNote={sidebarHandlers.handleRestoreNote}
      onPurgeNote={sidebarHandlers.handlePurgeNote}
      onEmptyTrash={sidebarHandlers.handleEmptyTrash}
      usage={usage}
      handleExport={sidebarHandlers.handleExport}
    />
  );

  const historyButtons = (
    <HistoryButtons
      canGoBack={canStep(noteTabs.tabs, -1)}
      canGoForward={canStep(noteTabs.tabs, 1)}
      onStep={tabActions.step}
    />
  );
  const tabBar = (
    <WorkbenchTabs
      state={noteTabs.tabs}
      titleOf={(id) => (id === activeNoteId && activeNote?.id === id ? title : noteTitle(id))}
      isArchived={(id) => (activeNote?.id === id ? activeNote.is_archived : archivedIds.has(id))}
      historyButtons={historyButtons}
      onSelect={tabActions.select}
      onClose={tabActions.close}
      onNewTab={tabActions.open}
    />
  );

  const editorCard = (
    <WorkbenchEditorCard
      activeNote={activeNote}
      onNewNote={handleNewNote}
      onOpenQuick={() => setQuickOpen(true)}
      onOpenScreen={openScreen}
      historyButtons={historyButtons}
      noteMenuOpen={noteMenuOpen}
      onCloseNoteMenu={() => setNoteMenuOpen(false)}
      onToggleNoteMenu={() => setNoteMenuOpen((v) => !v)}
      saveState={saveState}
      folderOptions={folderOptions}
      onMoveNoteFolder={(folderId) => void handleMoveNoteFolder(folderId)}
      reading={reading}
      onToggleReading={toggleReading}
      onFind={() => {
        const view = editorViewRef.current;
        if (view) openSearchPanel(view);
      }}
      onPrint={onPrint}
      columnRef={columnRef}
      onToggleFavorite={() => void toggleFavorite()}
      onToggleArchive={() => void toggleArchive()}
      onDeleteNote={() => {
        if (activeNote) void deleteNoteWithConfirm(activeNote.id, activeNote.title);
      }}
      imageInputRef={imageInputRef}
      onPickImageFile={(file) => void uploadAndInsert(file)}
      onDropFiles={handleDropFiles}
      isRecording={audioRecorder.isRecording}
      onToggleAudioRecording={() => {
        if (audioRecorder.isRecording) audioRecorder.stop();
        else void audioRecorder.start();
      }}
      rightPanel={rightPanel}
      setRightPanel={setRightPanel}
      drawingMode={drawingMode}
      setDrawingMode={setDrawingMode}
      drawingTool={drawingTool}
      setDrawingTool={setDrawingTool}
      drawingColor={drawingColor}
      setDrawingColor={setDrawingColor}
      drawingWidth={drawingWidth}
      setDrawingWidth={setDrawingWidth}
      overlayHandleRef={overlayHandleRef}
      overlayStrokes={overlayStrokes}
      setOverlayStrokes={setOverlayStrokes}
      askConfirm={askConfirm}
      titleInputRef={titleInputRef}
      title={title}
      onTitleChange={(next) => {
        draftTitleRef.current = next;
        setTitle(next);
        const duplicate = notes.some((note) =>
          note.id !== activeNoteId && !note.deleted_at &&
          (note.folder_id ?? null) === (activeNote?.folder_id ?? null) &&
          note.title.trim().toLowerCase() === next.trim().toLowerCase(),
        );
        setTitleWarning(duplicate ? "같은 폴더에 같은 이름의 노트가 이미 있습니다. 다른 곳을 클릭하면 무제 노트 이름으로 변경됩니다." : null);
        scheduleAutosave();
      }}
      onTitleCompositionStart={handleCompositionStart}
      onTitleCompositionEnd={handleTitleCompositionEnd}
      onTitleBlur={() => void flushAutosave()}
      allTags={tags}
      onToggleTagForActive={toggleTagForActive}
      onCreateTagForActive={createTagForActive}
      content={content}
      onBodyChange={(value) => {
        draftContentRef.current = value;
        setContent(value);
        if (!composingRef.current && !applyingRemoteRef.current) scheduleAutosave();
        const view = editorViewRef.current;
        if (view) updateSlashMenuFromView(view);
      }}
      codeMirrorExtensions={codeMirrorExtensions}
      onEditorMount={(view) => {
        editorViewRef.current = view;
      }}
      slashMenu={slashMenu}
      filteredSlashCommands={filteredSlashCommands}
      slashSelected={slashSelected}
      setSlashSelected={setSlashSelected}
    />
  );

  // ---------- 우측 토글 패널: 첨부 / 버전 ----------
  const rightPanelCard =
    activeNote && !activeNote.deleted_at && rightPanel && !screen ? (
      <WorkbenchRightPanel
        activeNote={activeNote}
        content={content}
        goToHeading={(line) => {
          if (panelOverlay) setRightPanel(null);
          void openNoteAtLine(activeNote.id, line, { top: true });
        }}
        rightPanel={rightPanel}
        setRightPanel={setRightPanel}
        token={token}
        handleUpload={handleUpload}
        handleDeleteAttachment={handleDeleteAttachment}
        openNoteAtLine={(id, line) => {
          if (panelOverlay) setRightPanel(null);
          return openNoteAtLine(id, line);
        }}
        versions={versions}
        handleRestoreVersion={handleRestoreVersion}
        backlinks={backlinks}
        brokenLinks={brokenLinks}
        backlinksLoading={backlinksLoading}
        refreshBacklinks={refreshBacklinks}
        openLinkTitle={(title) => navigateToWikilink(title)}
        localGraph={
          <LocalGraph
            noteId={activeNote.id}
            notes={linkNotes}
            links={noteLinks}
            onOpen={(id, newTab) => (newTab ? tabActions.openNote(id) : void loadNote(id))}
          />
        }
      />
    ) : null;

  return (
    <div className="flex h-dvh flex-col overflow-hidden bg-white pb-[var(--safe-bottom)] pl-[var(--safe-left)] pr-[var(--safe-right)] pt-[var(--safe-top)]">
      <StatusBanners
        linkNotice={linkNotice}
        dailySetupPlace={dailySetupPlace}
        onChangeDailySetup={() => {
          const template = dailyTemplate(templateSettings);
          setDailySetupPlace(null);
          if (template) {
            const { id, ...draft } = template;
            setTemplateDialog({ id, draft, notice: "" });
          } else setTemplateDialog(true);
        }}
        onDismissDailySetup={() => setDailySetupPlace(null)}
        offline={offline}
        unsent={unsent}
        download={download}
        keepsDeviceCopy={offlineStore.isActive()}
        warning={
          conflictCopyTitle
            ? `다른 기기의 변경과 자동으로 합치지 못한 부분이 있습니다. 내가 쓴 본문은 '${conflictCopyTitle}' 노트에 그대로 남겨 두었으니 비교해서 정리해 주세요.`
            : titleWarning || error
        }
        onDismissWarning={() => {
          setError(null);
          setTitleWarning(null);
          setConflictCopyTitle(null);
        }}
      />

      <CommandPalette
        open={palette.open}
        query={palette.query}
        onQueryChange={palette.setQuery}
        filteredCommands={palette.filter(appCommands)}
        inputRef={palette.inputRef}
        onClose={palette.close}
        onRun={palette.run}
      />

      {quickOpen ? (
        <QuickOpen
          notes={quickNotes}
          currentId={activeNoteId}
          onOpen={(id, newTab) => {
            setQuickOpen(false);
            setDrawerOpen(false);
            if (newTab) tabActions.openNote(id);
            else void loadNote(id);
          }}
          onCreate={(name) => void createByName(name)}
          onClose={() => setQuickOpen(false)}
        />
      ) : null}

      {templateDialog ? <TemplateManager
        token={token} setup={templateDialog === true ? null : templateDialog} settings={templateSettings} folders={folders} notes={pickableNotes()}
        onSettings={(settings) => { setTemplateSettings(settings); void offlineStore.setKv("templates", settings); }}
        onClose={() => setTemplateDialog(null)} onCreate={handleTemplateNote}
        canInsert={!!activeNote && !activeNote.deleted_at} onInsert={handleTemplateInsert} onPreview={previewTemplate}
        confirm={(message) => askConfirm({ title: "템플릿 변경", message, confirmLabel: "확인" })}
        confirmationOpen={!!confirmDialog || !!templatePrompt}
      /> : null}
      {templatePrompt ? <TemplatePrompt key={templatePrompt.id} state={templatePrompt} /> : null}
      {shortcutDialog ? <ShortcutManager
        token={token} startNoteId={shortcutDialog.noteId} commands={baseCommands}
        notes={pickableNotes()}
        settings={shortcutSettings} templates={templateSettings.templates}
        onSettings={(settings) => { setShortcutSettings(settings); void offlineStore.setKv("shortcuts", settings); }}
        onTemplates={(settings) => { setTemplateSettings(settings); void offlineStore.setKv("templates", settings); }}
        onClose={() => setShortcutDialog(null)}
      /> : null}
      {lockDialog ? (
        <FolderLockDialog
          key={`${lockDialog.mode}:${lockDialog.folderId}`}
          token={token}
          mode={lockDialog.mode}
          onDone={(unlockToken) => void folderLock.dialogDone(lockDialog, unlockToken)}
          onClose={() => setLockDialog(null)}
        />
      ) : null}
      {accountDialog ? <AccountManager token={token} onMe={setAccount} onClose={() => setAccountDialog(false)} /> : null}
      {reminderDialog ? <ReminderDialog token={token} onClose={() => setReminderDialog(false)} /> : null}
      {agentDialog ? (
        <AgentManager
          token={token}
          folders={folders}
          onClose={() => setAgentDialog(false)}
          confirm={askConfirm}
          confirmationOpen={!!confirmDialog}
          onNotesChanged={() => void reloadNotes()}
        />
      ) : null}
      <WorkbenchTopBar
        drawerOpen={drawerOpen}
        onOpenDrawer={() => {
          setNoteMenuOpen(false);
          setDrawerOpen(true);
        }}
        hasNote={!!activeNote}
        saveState={saveState}
        isRecording={audioRecorder.isRecording}
        onStopRecording={() => audioRecorder.stop()}
        onOpenToday={() => void handleOpenTodayNote()}
        onNewNote={() => void handleNewNote()}
        noteMenuOpen={noteMenuOpen}
        onToggleNoteMenu={() => setNoteMenuOpen((v) => !v)}
      />
      <div ref={bodyRef} className="relative flex min-h-0 flex-1 overflow-hidden">
        {drawerOpen ? (
          <div data-drawer-scrim="" className="absolute inset-0 z-[34] bg-black/30" aria-hidden="true" onClick={() => setDrawerOpen(false)} />
        ) : null}
        <div
          className={`grid min-h-0 flex-1 compact:!grid-cols-[minmax(0,1fr)] ${
            rightPanel && !screen
              ? sidebarCollapsed
                ? "grid-cols-[44px_0px_minmax(0,1fr)_320px] panelover:grid-cols-[44px_0px_minmax(0,1fr)]"
                : "grid-cols-[44px_260px_minmax(0,1fr)_320px] panelover:grid-cols-[44px_260px_minmax(0,1fr)]"
              : sidebarCollapsed
                ? "grid-cols-[44px_0px_minmax(0,1fr)]"
                : "grid-cols-[44px_260px_minmax(0,1fr)]"
          }`}
        >
          {/* 데스크톱에서는 contents 라 막대와 사이드바가 그리드 칸이 되고, 작은 화면에서는 서랍이 된다. */}
          <div
            data-sidebar=""
            className={`contents compact:absolute compact:inset-y-0 compact:left-0 compact:z-[35] compact:flex compact:w-[min(360px,calc(100%-44px))] compact:shadow-xl compact:transition-transform compact:duration-200 motion-reduce:compact:transition-none ${
              drawerOpen ? "" : "compact:invisible compact:-translate-x-full"
            }`}
          >
            {ribbonCard}
            <div
              className={
                sidebarCollapsed
                  ? "min-h-0 overflow-hidden border-r-0 compact:min-w-0 compact:flex-1"
                  : "min-h-0 compact:min-w-0 compact:flex-1"
              }
            >
              {sidebarCard}
            </div>
          </div>
          <div className="flex min-h-0 min-w-0 flex-col bg-white" inert={drawerOpen}>
            {tabBar}
            <div className="relative min-h-0 flex-1">
              {screen === "view:calendar" ? (
                <CalendarView
                  token={token}
                  calendar={calendar}
                  googleAllowed={account?.is_owner ?? false}
                  onClose={() => void goToTabs(leaveScreen)}
                  onOpenNote={(id) => void loadNote(id)}
                  onCreateNote={(day) => void handleOpenDailyNote(dayToDate(day))}
                  onOpenLink={(target, newTab, noteId) => void navigateToWikilink(target, newTab, noteFolder(noteId))}
                  onToggleTodo={(noteId, todo) => {
                    calendar.markTodo(noteId, todo.line_index, !todo.checked);
                    void toggleTodoFromPanel({
                      id: `${noteId}:${todo.line_index}`, noteId, lineIndex: todo.line_index, text: todo.text,
                    }).then(calendar.reloadDays);
                  }}
                  confirm={askConfirm}
                  googleResult={googleResult}
                  onGoogleResultSeen={() => setGoogleResult(null)}
                  suspended={modalOpen || palette.open || drawerOpen}
                />
              ) : screen === "view:todos" ? (
                <TodosView
                  token={token}
                  tab={todosTab}
                  onTab={setTodosTab}
                  all={{ todoItems, todoLoading, refreshTodoItems, toggleTodoFromPanel, openNoteAtLine }}
                  signal={calendarSignal}
                  onChanged={() => void reloadNotes()}
                  onClose={() => void goToTabs(leaveScreen)}
                  onOpenLink={(target, newTab) => void navigateToWikilink(target, newTab, templateSettings.templates.find((t) => t.daily)?.target_folder_id ?? null)}
                  onSetUpToday={() => setTemplateDialog(true)}
                  confirm={askConfirm}
                  handleApiError={handleApiError}
                />
              ) : screen === "view:graph" ? (
                <GraphView
                  notes={linkNotes}
                  folders={folders}
                  links={noteLinks}
                  historyButtons={historyButtons}
                  compact={compact}
                  onOpen={(id, newTab) => (newTab ? tabActions.openNote(id) : void loadNote(id))}
                />
              ) : editorCard}
            </div>
          </div>
          {rightPanelCard}
        </div>

        <ContextMenu
          target={contextMenu}
          onClose={() => setContextMenu(null)}
          onNewRootNote={() => void handleNewNoteIn(null)}
          onNewRootFolder={() => beginCreateFolder(null)}
          onNewNoteIn={(id) => void handleNewNoteIn(id)}
          onNewSubfolder={(id) => beginCreateFolder(id)}
          onRenameFolder={(id) => beginRename("folder", id)}
          onDeleteFolder={(id) => void handleDeleteFolder(id)}
          archiveView={mode === "archive"}
          onArchiveFolder={(id, archived) => void handleArchiveFolder(id, archived)}
          selectedCount={selectedNoteIds.size + selectedFolderIds.size}
          onArchiveSelection={handleArchiveSelection}
          onDeleteSelection={handleDeleteSelection}
          onClearSelection={() => setSelection(new Set(), new Set())}
          lockState={folderLock.lockState}
          onLockFolder={(id) => void folderLock.lockFolder(id)}
          onOpenLockedFolder={sidebarHandlers.openLockedFolder}
          onRelock={sidebarHandlers.relockFolders}
          onChangeLockPassword={() => setLockDialog({ mode: "change", folderId: null })}
          onRemoveLock={(id) => void folderLock.removeLock(id)}
          onOpenNoteInNewTab={sidebarHandlers.openNoteInNewTab}
          onRenameNote={(id) => beginRename("note", id)}
          onNoteToTemplate={(id) => void handleNoteToTemplate(id)}
          onNoteShortcut={(id) => setShortcutDialog({ noteId: id })}
          onDeleteNote={(id) => void handleNoteContextDelete(id)}
        />

        <HoverTooltip meta={hoverMeta} />

        <LinkPreview
          // 폴더를 다시 잠그면 떠 있던 창과 받는 중이던 노트를 버린다.
          key={String(folderLock.unlocked)}
          token={token}
          session={session}
          folders={folders}
          linkCandidates={linkCandidates}
          suspended={modalOpen || palette.open || drawerOpen || screen !== null || contextMenu !== null}
          onOpenNote={(id) => void loadNote(id)}
          onOpenLink={(target, newTab, sourceFolder) => void navigateToWikilink(target, newTab, sourceFolder)}
        />

        <ConfirmDialog state={confirmDialog} onResolve={closeConfirm} />
      </div>
    </div>
  );
}

