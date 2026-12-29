// 노트 열기: 다른 노트로 넘어가기 전 저장(flush), 서버나 기기 사본에서 읽기, 남은 초안
// 이어 보여주기, 새로 만든 노트를 바로 띄우고 제목 칸에 포커스 붙잡아 두기. Workbench 에서 분리.

import { useCallback, useEffect, useLayoutEffect, useRef, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import { flushSync } from "react-dom";
import type { NoteDetail, NoteListItem } from "@/lib/api";
import { ApiError } from "@/lib/api";
import { api, subscribeOffline } from "@/lib/offlineApi";
import { offlineStore, type PendingDraft } from "@/lib/offlineStore";
import { resetLastDocCursor } from "./editor";
import { currentNote, forgetNotes, replaceNote, visitNote, type TabsUpdate } from "./noteTabs";
import type { EditorSession } from "./useEditorSession";
import type { NoteTabsControl } from "./useNoteTabs";
import { overlaySignature } from "./workbenchHelpers";

type Options = {
  token: string;
  session: EditorSession;
  tabs: NoteTabsControl;
  // 자동 저장(./useAutosave) 쪽 — 전환 직전 저장과 기준점
  saveTimerRef: MutableRefObject<number | null>;
  lastSentRef: MutableRefObject<{ title: string; content: string; overlayKey: string }>;
  baseRef: MutableRefObject<{ revision: number; title: string; content: string }>;
  draftKeptOnDeviceRef: MutableRefObject<boolean>;
  flushAutosaveRef: MutableRefObject<() => void>;
  flushDraftForNote: (noteId: string, note: NoteDetail, opts?: { commit?: boolean }) => Promise<boolean>;
  flushOverlayForNote: (noteId: string) => Promise<boolean>;
  /** 목록에 있는 제목으로 제목 칸을 먼저 맞춘다 (읽어 오는 동안 옛 제목이 보이지 않게). */
  notesRef: MutableRefObject<NoteListItem[]>;
  /** 목록에 없는 노트(다른 목록을 보는 중)의 제목. */
  noteTitle: (id: string) => string | undefined;
  reloadNotes: () => Promise<void>;
  offlineRef: MutableRefObject<boolean>;
  setOffline: (next: boolean) => void;
  setError: Dispatch<SetStateAction<string | null>>;
  handleApiError: (e: unknown) => void;
  setDrawingMode: Dispatch<SetStateAction<boolean>>;
};

export function useNoteLoader(options: Options) {
  const {
    token,
    session,
    tabs,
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
  } = options;
  const {
    activeNoteId,
    setActiveNoteId,
    activeNote,
    setActiveNote,
    activeNoteIdRef,
    activeNoteRef,
    setTitle,
    setContent,
    setSaveState,
    draftTitleRef,
    draftContentRef,
    setOverlayStrokes,
    titleInputRef,
    editorViewRef,
    syncDraftFromDom,
  } = session;

  /** create 직후 해당 노트가 마운트되면 제목으로 포커스 (useLayoutEffect에서 소비) */
  const pendingFocusNewNoteRef = useRef<string | null>(null);
  /** 여는 요청 번호. 여는 도중에 다른 노트를 고르면 앞의 요청은 버린다. */
  const openSeqRef = useRef(0);
  /** 화면에 있는 노트의 제목 칸 값. 다른 노트를 열지 못했을 때 되돌린다. */
  const shownTitleRef = useRef("");
  /** 탭으로 돌아왔을 때 보던 자리에서 이어 보게 한다. */
  const scrollTopsRef = useRef(new Map<string, number>());
  const armTitleFocusGuardRef = useRef<{ noteId: string; dispose: () => void } | null>(null);

  /**
   * 노트를 에디터에 띄우고 저장 기준점을 맞춘다. pending(기기에 남은 못 보낸 초안)이 있으면
   * 그 내용을 보여주고, 기준점은 초안이 만들어질 때의 서버 상태로 둔다 — 그 뒤 서버가
   * 바뀌었으면 저장 때 병합된다.
   */
  const showNote = useCallback((note: NoteDetail, pending?: PendingDraft): void => {
    const shownTitle = pending ? pending.title : note.title;
    const shownContent = pending ? pending.content : note.content;
    setActiveNote(note);
    draftTitleRef.current = shownTitle;
    draftContentRef.current = shownContent;
    setTitle(shownTitle);
    setContent(shownContent);
    const incomingOverlay = Array.isArray(note.overlay_strokes) ? note.overlay_strokes : [];
    setOverlayStrokes(incomingOverlay);
    // 다른 노트로 옮기면 그리기 모드는 해제 (실수로 새 노트에 그리는 것 방지).
    setDrawingMode(false);
    const base = pending
      ? { revision: pending.baseRevision, title: pending.baseTitle, content: pending.baseContent }
      : { revision: note.revision, title: note.title, content: note.content };
    lastSentRef.current = { title: base.title, content: base.content, overlayKey: overlaySignature(incomingOverlay) };
    baseRef.current = base;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** ref 는 렌더를 기다리지 않고 바로 맞춘다 — 연달아 탭을 옮길 때 옛 노트를 보지 않게. */
  const setShown = useCallback((id: string | undefined): void => {
    activeNoteIdRef.current = id;
    setActiveNoteId(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const clearSaveTimer = useCallback((): void => {
    if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
    saveTimerRef.current = null;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** 보던 노트를 저장한다. 저장하지 못해 떠나면 안 되면 false. */
  const saveBeforeLeaving = useCallback(async (): Promise<boolean> => {
    clearSaveTimer();
    const prevId = activeNoteIdRef.current;
    const prevNote = activeNoteRef.current;
    // 앞 노트를 아직 읽는 중이면(id 만 바뀐 상태) 입력칸은 그 전 노트의 것이다. 저장하면
    // 엉뚱한 노트에 들어간다. 그 전 노트는 떠날 때 이미 저장했다.
    if (!prevId || !prevNote || prevNote.deleted_at || prevNote.id !== prevId) return true;
    const saved = await flushDraftForNote(prevId, prevNote, { commit: true });
    // 서버에 닿지 못했어도 초안이 기기에 남아 있으면 전환을 막지 않는다.
    if (!saved && !draftKeptOnDeviceRef.current) {
      if (offlineRef.current) {
        setError(
          "서버와 이 기기에 편집 내용을 저장하지 못했습니다. 저장되지 않은 내용이 사라지지 않도록 현재 노트에 머무릅니다. 연결과 기기 저장 공간을 확인해 주세요.",
        );
      }
      return false;
    }
    return flushOverlayForNote(prevId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clearSaveTimer, flushDraftForNote, flushOverlayForNote]);

  const scrollArea = useCallback((): HTMLElement | null => titleInputRef.current?.closest("main") ?? null, []);

  const rememberScroll = useCallback((): void => {
    const area = scrollArea();
    const shown = activeNoteRef.current;
    if (area && shown) scrollTopsRef.current.set(shown.id, area.scrollTop);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scrollArea]);

  /** 본문은 그려지면서 높이가 잡히므로 몇 프레임에 걸쳐 맞춘다. */
  const scrollNoteTo = useCallback(
    (id: string, top: number): void => {
      let frames = 12;
      const apply = () => {
        const area = scrollArea();
        if (activeNoteIdRef.current !== id) return;
        if (area) area.scrollTop = top;
        frames -= 1;
        if (frames > 0 && (!area || Math.abs(area.scrollTop - top) > 1)) window.requestAnimationFrame(apply);
      };
      window.requestAnimationFrame(apply);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [scrollArea],
  );

  /** 노트를 화면에서 치우고 새 탭 상태로 둔다. */
  const clearShown = useCallback((): void => {
    clearSaveTimer();
    pendingFocusNewNoteRef.current = null;
    setShown(undefined);
    activeNoteRef.current = undefined;
    setActiveNote(undefined);
    draftTitleRef.current = "";
    draftContentRef.current = "";
    setTitle("");
    setContent("");
    setDrawingMode(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clearSaveTimer, setShown]);

  /**
   * 노트를 연다. 기본은 지금 탭에서 열고, update 를 주면 그렇게 탭을 바꾼 뒤 연다
   * (update 를 적용한 상태의 지금 탭이 id 를 보여 줘야 한다).
   */
  const loadNote = useCallback(
    async (id: string, update?: TabsUpdate): Promise<void> => {
      const seq = ++openSeqRef.current;
      try {
        setError(null);
        if (!(await saveBeforeLeaving())) return;
        if (seq !== openSeqRef.current) return;

        const stalePending = pendingFocusNewNoteRef.current;
        if (stalePending != null && stalePending !== id) {
          pendingFocusNewNoteRef.current = null;
        }

        // 다른 노트를 여는 중이었다면 제목 칸은 이미 바뀌어 있으므로 그 전에 적어 둔 제목을 쓴다.
        if (activeNoteRef.current?.id === activeNoteIdRef.current) shownTitleRef.current = draftTitleRef.current;
        const reopening = activeNoteRef.current?.id === id;
        rememberScroll();
        tabs.move(visitNote(update ? update(tabs.tabsRef.current) : tabs.tabsRef.current, id));
        // 같은 노트를 보는 탭 사이를 옮길 때는 다시 읽지 않는다.
        if (update && reopening && activeNoteIdRef.current === id) {
          tabs.settle();
          return;
        }
        setShown(id);
        // 노트가 바뀌면 이전 노트에서 두었던 캐럿 위치는 의미가 없다. 사용자가
        // 새 노트 본문에 클릭하기 전까지는 "명시적 캐럿 없음" 상태로 둔다.
        // 이렇게 안 하면 새 노트로 간 직후 툴바/드롭/붙여넣기로 첨부할 때
        // 이전 노트의 오프셋이 새 노트에 적용돼서 예상치 못한 위치(또는 0)에
        // 박히는 사고가 난다.
        resetLastDocCursor();
        // getNote 완료 전까지 React title 이 전 노트(방금 flush 한 값 포함)로 남아
        // 제목 입력칸이 잠깐 잘못 보였다가 바뀌는 현상 방지 — 목록에 있는 제목으로 즉시 맞춤.
        const listHit = notesRef.current.find((n) => n.id === id);
        const optimisticTitle = listHit?.title ?? noteTitle(id) ?? "";
        draftTitleRef.current = optimisticTitle;
        setTitle(optimisticTitle);

        /** 읽지 못했다: 보던 노트와 탭으로 되돌린다. 안 그러면 보던 본문이 열려던 노트에 저장된다. */
        const goBack = () => {
          tabs.rollback();
          setShown(activeNoteRef.current?.id);
          draftTitleRef.current = shownTitleRef.current;
          setTitle(shownTitleRef.current);
        };

        let note: NoteDetail;
        try {
          note = await api.getNote(token, id);
          void offlineStore.putNote(note);
        } catch (e) {
          if (seq !== openSeqRef.current) return;
          if (e instanceof ApiError) {
            goBack();
            if (e.status === 404 || e.status === 423) forgetNoteRef.current(id);
            // 앱을 새로 열 때 남아 있던 잠긴 노트의 탭은 묻지 않고 닫는다.
            if (e.status === 423 && update) return;
            throw e;
          }
          // 오프라인: 기기에 내려받은 사본으로 연다.
          setOffline(true);
          const cached = await offlineStore.getNote(id);
          if (seq !== openSeqRef.current) return;
          if (!cached) {
            goBack();
            setError("이 노트는 아직 이 기기에 내려받지 못해 오프라인에서 열 수 없습니다.");
            return;
          }
          note = cached;
        }
        // 서버에 못 보낸 편집이 기기에 남아 있으면 그 내용을 이어서 보여준다.
        const pending = await offlineStore.getDraft(id);
        if (seq !== openSeqRef.current) return;
        tabs.settle();
        activeNoteRef.current = note;
        showNote(note, pending);
        if (!reopening) scrollNoteTo(id, update ? (scrollTopsRef.current.get(id) ?? 0) : 0);
        if (pending) {
          setSaveState(offlineRef.current ? "offline" : "dirty");
          // activeNote 가 반영된 다음 렌더의 저장 함수로 올린다.
          window.setTimeout(() => flushAutosaveRef.current(), 100);
        } else {
          setSaveState("saved");
        }
      } catch (e) {
        handleApiError(e);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [saveBeforeLeaving, handleApiError, noteTitle, setOffline, token],
  );

  /** 탭을 바꾸고 그 탭의 노트를 연다 (새 탭, 탭 고르기·닫기, 앞뒤 이동). */
  const goToTabs = useCallback(
    async (update: TabsUpdate): Promise<void> => {
      const id = currentNote(update(tabs.tabsRef.current));
      if (id) return loadNote(id, update);
      const seq = ++openSeqRef.current;
      setError(null);
      if (!(await saveBeforeLeaving()) || seq !== openSeqRef.current) return;
      rememberScroll();
      tabs.move(update(tabs.tabsRef.current));
      tabs.settle();
      clearShown();
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [clearShown, loadNote, saveBeforeLeaving],
  );

  /** 지워진 노트를 탭에서 뺀다. 보고 있던 노트였으면 저장하지 않고 닫은 뒤 옆 탭을 연다 (저장하면 404). */
  function forgetNote(id: string): void {
    tabs.patch((state) => forgetNotes(state, new Set([id])));
    if (activeNoteIdRef.current === id) clearShown();
    if (currentNote(tabs.tabsRef.current) !== (activeNoteIdRef.current ?? null)) void goToTabs((state) => state);
  }
  const forgetNoteRef = useRef(forgetNote);
  forgetNoteRef.current = forgetNote;

  /** 오프라인에서 만든 오늘 노트가 서버의 오늘 노트와 합쳐졌다. 보던 중이면 쓰던 글 그대로 새 노트로 옮겨 탄다. */
  function moveToMerged(localId: string, note: NoteDetail, sent: string): void {
    tabs.patch((state) => replaceNote(state, localId, note.id));
    if (activeNoteIdRef.current !== localId) return;
    // 아직 여는 중이면 입력칸은 이 노트의 것이 아니다. 새 id 로 처음부터 연다.
    if (activeNoteRef.current?.id !== localId) {
      void goToTabs((state) => state);
      return;
    }
    syncDraftFromDom();
    clearSaveTimer();
    const content = draftContentRef.current;
    const view = editorViewRef.current;
    const caret = view?.hasFocus ? view.state.selection.main.head : null;
    const unsent = content === sent
      ? undefined
      : { noteId: note.id, title: note.title, content, baseRevision: 0, baseTitle: note.title, baseContent: sent, updatedAt: Date.now() };
    openSeqRef.current += 1;
    setShown(note.id);
    activeNoteRef.current = note;
    showNote(note, unsent);
    setSaveState(unsent ? "dirty" : "saved");
    // 노트가 바뀌면 에디터가 새로 만들어진다. 올라오는 대로 쓰던 자리로 돌려놓는다.
    let frames = 60;
    const resume = () => {
      if (activeNoteIdRef.current !== note.id) return;
      const next = editorViewRef.current;
      frames -= 1;
      if ((!next || next === view) && frames > 0) {
        window.requestAnimationFrame(resume);
        return;
      }
      if (next && caret !== null) {
        const text = next.state.doc.toString();
        // 서버의 글이 앞에 끼어들었으면 커서 뒤의 글을 기준으로 자리를 찾는다.
        const at = text.startsWith(content.slice(0, caret))
          ? caret
          : text.endsWith(content.slice(caret)) ? text.length - (content.length - caret) : Math.min(caret, text.length);
        next.dispatch({ selection: { anchor: at } });
        next.focus();
      }
      if (unsent) flushAutosaveRef.current();
    };
    window.requestAnimationFrame(resume);
  }
  const moveToMergedRef = useRef(moveToMerged);
  moveToMergedRef.current = moveToMerged;
  useEffect(() => subscribeOffline({ replaced: (...args) => moveToMergedRef.current(...args) }), []);

  // 지난번에 보던 탭을 잇는다.
  useEffect(() => {
    if (currentNote(tabs.tabsRef.current)) void goToTabs((state) => state);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /**
   * 새 노트를 만들고 받은 NoteDetail 을 그대로 활성화한다. loadNote 와 달리
   * api.getNote 를 다시 부르지 않아 await 사이의 렌더 사이클을 줄이고,
   * 그 직후 armTitleFocusGuard 로 제목에 포커스를 강제로 머무르게 한다.
   * bodyCursor 를 주면 제목 대신 본문의 그 자리에 캐럿을 둔다 (템플릿의 커서 위치).
   */
  async function activateFreshDraft(draft: NoteDetail, opts: { bodyCursor?: number } = {}): Promise<void> {
    const seq = ++openSeqRef.current;
    if (activeNoteIdRef.current !== draft.id && !(await saveBeforeLeaving())) return;
    if (seq !== openSeqRef.current) return;
    clearSaveTimer();
    rememberScroll();

    const { bodyCursor } = opts;
    armTitleFocusGuardRef.current?.dispose();
    pendingFocusNewNoteRef.current = bodyCursor === undefined ? draft.id : null;

    flushSync(() => {
      resetLastDocCursor();
      tabs.move(visitNote(tabs.tabsRef.current, draft.id));
      tabs.settle();
      setShown(draft.id);
      activeNoteRef.current = draft;
      showNote(draft);
      setSaveState("saved");
    });

    if (bodyCursor !== undefined) {
      // 노트가 바뀌면 에디터가 새로 만들어진다. 화면에 올라온 뒤에 옮긴다.
      window.setTimeout(() => {
        const view = editorViewRef.current;
        if (!view || activeNoteIdRef.current !== draft.id) return;
        view.dispatch({ selection: { anchor: Math.min(bodyCursor, view.state.doc.length) }, scrollIntoView: true });
        view.focus();
      }, 120);
    }

    void reloadNotes();
  }

  /**
   * 새 노트 직후 일정 시간 동안 제목 input 으로 포커스를 강제로 잡아둔다.
   * - CodeMirror 가 마운트되며 본문에 focus 가 들어가는 시점을 capture focusin 으로 즉시 가로채 제목으로 되돌린다.
   * - 약 700ms 간 짧은 간격으로 재시도해서 어떤 비동기 effect 뒤에도 안정적으로 제목에 머문다.
   */
  const armTitleFocusGuard = useCallback((noteId: string) => {
    armTitleFocusGuardRef.current?.dispose();
    pendingFocusNewNoteRef.current = noteId;

    const focusTitle = (): boolean => {
      const el = titleInputRef.current;
      if (!el) return false;
      if (document.activeElement !== el) {
        try {
          el.focus({ preventScroll: true });
        } catch {
          /* noop */
        }
      }
      try {
        el.setSelectionRange(0, el.value.length);
      } catch {
        try {
          el.select();
        } catch {
          /* noop */
        }
      }
      return document.activeElement === el;
    };

    focusTitle();

    const onFocusIn = (ev: FocusEvent) => {
      if (pendingFocusNewNoteRef.current !== noteId) return;
      const titleEl = titleInputRef.current;
      if (!titleEl) return;
      const target = ev.target as Node | null;
      if (target === titleEl) return;
      window.setTimeout(focusTitle, 0);
    };
    document.addEventListener("focusin", onFocusIn, true);
    // 사용자가 직접 클릭하거나 키를 누르면 가드를 즉시 푼다. 안 풀면 새 노트를 만든
    // 직후 본문을 클릭해도 포커스가 제목으로 끌려가 캐럿이 사라진다.
    const onUserIntent = () => armTitleFocusGuardRef.current?.dispose();
    document.addEventListener("pointerdown", onUserIntent, true);
    document.addEventListener("keydown", onUserIntent, true);

    const timers: number[] = [];
    [0, 16, 32, 64, 100, 160, 240, 360, 520, 750, 1100, 1600, 2200].forEach((ms) => {
      timers.push(window.setTimeout(focusTitle, ms));
    });
    const raf = window.requestAnimationFrame(focusTitle);

    const expire = window.setTimeout(() => {
      armTitleFocusGuardRef.current?.dispose();
    }, 2600);

    const dispose = () => {
      document.removeEventListener("focusin", onFocusIn, true);
      document.removeEventListener("pointerdown", onUserIntent, true);
      document.removeEventListener("keydown", onUserIntent, true);
      timers.forEach((t) => window.clearTimeout(t));
      window.cancelAnimationFrame(raf);
      window.clearTimeout(expire);
      if (pendingFocusNewNoteRef.current === noteId) {
        pendingFocusNewNoteRef.current = null;
      }
      if (armTitleFocusGuardRef.current?.noteId === noteId) {
        armTitleFocusGuardRef.current = null;
      }
    };
    armTitleFocusGuardRef.current = { noteId, dispose };
  }, []);

  // 새 노트 activeNote 반영 직후·자식(CodeMirror) 레이아웃까지 끝난 뒤에만 가드를 건다.
  // flushSync 전에 arm 을 걸면 titleInputRef 가 아직 없어 포커스가 전부 스킵된다.
  useLayoutEffect(() => {
    const pending = pendingFocusNewNoteRef.current;
    if (!pending || pending !== activeNoteId || !activeNote || activeNote.id !== pending || activeNote.deleted_at) {
      return;
    }
    const view = editorViewRef.current;
    const ae = document.activeElement;
    if (view && ae instanceof HTMLElement && view.dom.contains(ae)) {
      ae.blur();
    }
    armTitleFocusGuard(pending);
  }, [activeNoteId, activeNote?.id, armTitleFocusGuard]);

  useEffect(() => {
    return () => {
      armTitleFocusGuardRef.current?.dispose();
    };
  }, []);

  return { loadNote, activateFreshDraft, goToTabs, forgetNote };
}
