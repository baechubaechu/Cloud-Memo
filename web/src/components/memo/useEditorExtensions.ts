// 본문 에디터(CodeMirror) 확장 묶음과 위키링크 동작: 링크 클릭으로 노트 열기(없으면 만들기),
// 자동완성의 "새 노트 만들기", 붙여넣기·끌어 놓은 파일 넣기. 확장은 한 번만 만들고 바뀌는
// 데이터·콜백은 ref 로 읽는다. Workbench 에서 분리.

import { useCallback, useMemo, useRef, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { languages } from "@codemirror/language-data";
import type { Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import type { Folder, NoteDetail } from "@/lib/api";
import { loadFile } from "@/lib/offlineApi";
import {
  cmEditorVisualTheme,
  editorBlockTheme,
  editorCursorBackupSync,
  editorCursorTracker,
  editorFormatExtension,
  editorListKeymap,
  editorMediaInputHandlers,
  editorEditKeymap,
  editorQuoteEnterKeymap,
  editorRevealExtension,
  editorSearchPanel,
  editorUndoRedoKeymap,
  memoEditorContextExtension,
  readingExtension,
} from "./editor";
import { liveEditor } from "./live";
import { openTab, type TabsUpdate } from "./noteTabs";
import type { EditorSession } from "./useEditorSession";
import { useTodoCounts } from "./useTodoCounts";
import { wikilinkAutocompleteExtension } from "./wikilinkExtension";
import { isSameNoteLink, linkCreationLocation, linkTargetWithoutSuffix, newLinkTarget, resolveLink, type LinkCandidate } from "./wikilinkPaths";

type Options = {
  token: string;
  session: EditorSession;
  folders: Folder[];
  linkCandidates: LinkCandidate[];
  linkCandidatesRef: MutableRefObject<LinkCandidate[]>;
  loadNote: (id: string, update?: TabsUpdate) => Promise<void>;
  reloadNotes: () => Promise<void>;
  /** 없는 노트의 링크를 눌렀을 때 만들어도 되는지. 잠긴 폴더에 있어 안 보이는 것일 수 있다. */
  mayCreateLinked: (title: string) => Promise<boolean>;
  /** 링크에서 노트를 만든다. 폴더에 정한 템플릿이 실패했으면 failure 에 이유가 온다. */
  createLinkedNote: (title: string, folderId: string | null) => Promise<{ note: NoteDetail; failure: string | null }>;
  /** 붙여넣거나 끌어 놓은 파일을 올리고 캐럿 위치에 넣는다. */
  uploadAndInsert: (file: File) => Promise<unknown>;
  slashMenuExtension: Extension;
  /** 데일리 노트에 적은 날짜나 반복을 예정된 할 일로 옮긴다. */
  planTodo: (text: string) => void;
  /** 읽기 화면인지 (editorReading.ts). */
  reading: boolean;
  setError: Dispatch<SetStateAction<string | null>>;
  handleApiError: (e: unknown) => void;
};

export function useEditorExtensions(options: Options) {
  const {
    token,
    session,
    folders,
    linkCandidates,
    linkCandidatesRef,
    loadNote,
    reloadNotes,
    mayCreateLinked,
    createLinkedNote,
    uploadAndInsert,
    slashMenuExtension,
    planTodo,
    reading,
    setError,
    handleApiError,
  } = options;
  const { activeNoteRef } = session;
  const todoNote = useTodoCounts(token, session);
  // Facet 컨텍스트의 insert/navigate 는 확장이 안정적이어야 하므로, 최신 구현은 ref 로 전달.
  const memoEditorInsertFileRef = useRef<(file: File) => void>(() => {});
  const memoEditorNavigateLinkRef = useRef<(title: string, newTab: boolean) => void>(() => {});

  const planTodoRef = useRef(planTodo);
  planTodoRef.current = planTodo;

  const createLinkedNoteRef = useRef(createLinkedNote);
  createLinkedNoteRef.current = createLinkedNote;
  const mayCreateLinkedRef = useRef(mayCreateLinked);
  mayCreateLinkedRef.current = mayCreateLinked;

  // 같은 제목의 노트가 이미 있으면 그걸 열고, 없으면 새로 만들고 본문에 링크만
  // 박는다. autocomplete 확장에서 "새 노트 만들기" 항목을 고를 때 이 함수를
  // 호출한다. 만든 노트로 곧장 이동하지는 않는다 (사용자가 편집하던 노트의
  // 흐름을 끊지 않기 위해). 그 노트로 가고 싶으면 새로 박힌 위키링크를 클릭하면
  // navigateToWikilink 가 그때 연다.
  const handleCreateNoteFromWikilink = useCallback(
    async (target: string) => {
      const location = linkCreationLocation(target, folders);
      if (!location) {
        setError("링크의 폴더 경로를 찾을 수 없거나 같은 경로가 여러 개 있습니다.");
        return;
      }
      try {
        const { failure } = await createLinkedNoteRef.current(location.title, location.folderId);
        await reloadNotes();
        if (failure) setError(failure);
      } catch (e) {
        handleApiError(e);
      }
    },
    [handleApiError, reloadNotes, folders, setError],
  );

  // 위키링크 클릭 → 같은 제목 노트로 이동. 없으면 그 자리에서 만든다. sourceFolder 는 링크가 적힌 노트의 폴더.
  const navigateToWikilink = useCallback(
    async (rawTitle: string, newTab = false, sourceFolder = activeNoteRef.current?.folder_id ?? null) => {
      const openNote = (id: string) => loadNote(id, newTab ? (state) => openTab(state, id) : undefined);
      const title = rawTitle.trim();
      if (!title) return;
      const matches = resolveLink(title, linkCandidates, sourceFolder);
      if (matches.length > 1) {
        setError(`'${title}' 링크에 여러 노트가 해당합니다. 선택창에서 폴더 경로를 골라 다시 연결해 주세요.`);
        return;
      }
      try {
        if (matches.length === 1) {
          await openNote(matches[0].id);
          return;
        }
        if (isSameNoteLink(title)) return;
        const target = newLinkTarget(linkTargetWithoutSuffix(title), sourceFolder, folders);
        const location = linkCreationLocation(target, folders);
        if (!location) {
          setError("링크의 폴더 경로를 찾을 수 없거나 같은 경로가 여러 개 있습니다.");
          return;
        }
        if (!(await mayCreateLinkedRef.current(location.title))) return;
        const { note, failure } = await createLinkedNoteRef.current(location.title, location.folderId);
        await reloadNotes();
        await openNote(note.id);
        if (failure) setError(failure);
      } catch (e) {
        handleApiError(e);
      }
    },
    [handleApiError, loadNote, linkCandidates, folders, reloadNotes, activeNoteRef, setError],
  );

  memoEditorInsertFileRef.current = (file) => void uploadAndInsert(file);
  memoEditorNavigateLinkRef.current = (title, newTab) => void navigateToWikilink(title, newTab);

  const memoEditorContextExt = useMemo(
    () =>
      memoEditorContextExtension({
        token,
        loadFile: (id) => loadFile(token, activeNoteRef.current?.id, id),
        noteId: () => activeNoteRef.current?.id,
        fileSize: (id) => activeNoteRef.current?.attachments.find((item) => item.id === id)?.size_bytes,
        insertFile: (file) => memoEditorInsertFileRef.current(file),
        navigateLink: (title, newTab) => memoEditorNavigateLinkRef.current(title, newTab),
        todoNote: () => todoNote.current,
        planTodo: (text) => planTodoRef.current(text),
      }),
    [token, todoNote],
  );

  // 위키링크 autocomplete 확장은 한 번만 구성한다. notes 가 바뀔 때마다 확장을
  // 새로 만들면 CodeMirror 가 reconfig 를 일으켜 무겁고, autocomplete 메뉴가
  // 열려 있는 동안 상태가 깨진다. 그래서 실제 데이터(notes / 노트 생성 콜백) 는
  // ref 로 들고, 확장은 ref 를 통해 항상 최신 클로저를 읽는다.
  const wikilinkFoldersRef = useRef(folders);
  wikilinkFoldersRef.current = folders;
  const wikilinkCreateRef = useRef(handleCreateNoteFromWikilink);
  wikilinkCreateRef.current = handleCreateNoteFromWikilink;
  const wikilinkExt = useMemo(
    () =>
      wikilinkAutocompleteExtension({
        getNotes: () => linkCandidatesRef.current,
        getNewNoteTarget: (title) => newLinkTarget(title, activeNoteRef.current?.folder_id ?? null, wikilinkFoldersRef.current),
        createNote: (title) => void wikilinkCreateRef.current(title),
      }),
    [],
  );

  const editing = useMemo(
    () => [
      memoEditorContextExt,
      editorListKeymap,
      markdown({ addKeymap: false, base: markdownLanguage, codeLanguages: languages }),
      liveEditor([memoEditorContextExt, wikilinkExt, editorFormatExtension, editorMediaInputHandlers]),
      EditorView.lineWrapping,
      cmEditorVisualTheme,
      editorBlockTheme,
      editorMediaInputHandlers,
      editorCursorTracker,
      editorCursorBackupSync,
      editorFormatExtension,
      editorRevealExtension,
      editorSearchPanel,
      editorUndoRedoKeymap,
      editorQuoteEnterKeymap,
      editorEditKeymap,
      slashMenuExtension,
      wikilinkExt,
    ],
    [memoEditorContextExt, slashMenuExtension, wikilinkExt],
  );
  const readingOnly = useMemo(
    () => [
      memoEditorContextExt,
      readingExtension,
      markdown({ addKeymap: false, base: markdownLanguage, codeLanguages: languages }),
      liveEditor([]),
      EditorView.lineWrapping,
      cmEditorVisualTheme,
      editorBlockTheme,
      editorRevealExtension,
      editorSearchPanel,
    ],
    [memoEditorContextExt],
  );
  const codeMirrorExtensions = reading ? readingOnly : editing;

  return { navigateToWikilink, codeMirrorExtensions };
}
