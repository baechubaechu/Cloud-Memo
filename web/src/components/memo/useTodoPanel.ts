// 우측 "할 일" 패널: 모든 노트의 체크리스트 줄을 모아 보여주고, 패널에서 체크를 바꾸면
// 그 노트에 저장한다 (열린 노트면 에디터·저장 기준점도 같이 맞춘다). Workbench 에서 분리.

import { useCallback, useEffect, useState, type MutableRefObject } from "react";
import { ApiError, type NoteDetail } from "@/lib/api";
import { api, getNoteOrCopy, keepEdit, localNotes } from "@/lib/offlineApi";
import { NOTE_REQUESTS_AT_ONCE, settleLimited } from "@/lib/limitConcurrency";
import { offlineStore } from "@/lib/offlineStore";
import { toggledTodoLine } from "./todoLines";
import type { EditorSession } from "./useEditorSession";
import type { RightPanelKind } from "./WorkbenchRightPanel";
import { EMPTY_TODO_TEXT, extractTodoItems } from "./workbenchHelpers";
import type { TodoPanelItem } from "./workbenchTypes";

type Options = {
  token: string;
  session: EditorSession;
  /** 패널을 "할 일"로 열 때 한 번 훑는다. */
  rightPanel: RightPanelKind | null;
  /** 링크 갱신 알림을 띄우는 api.patchNote 래퍼. */
  patchNote: typeof api.patchNote;
  lastSentRef: MutableRefObject<{ title: string; content: string; overlayKey: string }>;
  baseRef: MutableRefObject<{ revision: number; title: string; content: string }>;
  reloadNotes: () => Promise<void>;
  handleApiError: (e: unknown) => void;
};

/** 체크박스가 있는 노트들. 기기에 받아 둔 사본이 있으면 그것을, 없으면 서버에서 찾아 그 노트만 읽는다. */
async function notesWithTodos(token: string): Promise<NoteDetail[]> {
  // cacheSeq 는 사본을 끝까지 받은 뒤에만 적힌다.
  if (offlineStore.isActive() && (await offlineStore.getKv<number | null>("cacheSeq")) != null) {
    return (await localNotes())
      .filter((note) => !note.deleted_at && !note.is_archived)
      .sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  }
  const [open, done] = await Promise.all(["[ ]", "[x]"].map((box) => api.searchNotes(token, box, { archived: false, limit: 500 })));
  const rows = [...new Map([...open, ...done].map((note) => [note.id, note])).values()];
  const results = await settleLimited(rows, NOTE_REQUESTS_AT_ONCE, (note) => api.getNote(token, note.id));
  const failed = results.find((result) => result.status === "rejected");
  if (failed) throw failed.reason;
  return results.flatMap((result) => (result.status === "fulfilled" ? [result.value] : []));
}

export function useTodoPanel(options: Options) {
  const { token, session, rightPanel, patchNote, lastSentRef, baseRef, reloadNotes, handleApiError } = options;
  const { activeNoteId, activeNote, setActiveNote, content, draftTitleRef, replaceEditorDoc, setSaveState } = session;
  const [todoItems, setTodoItems] = useState<TodoPanelItem[]>([]);
  const [todoLoading, setTodoLoading] = useState(false);

  const refreshTodoItems = useCallback(async () => {
    if (!token) return;
    setTodoLoading(true);
    try {
      const details = await notesWithTodos(token);
      const items = details.flatMap((note) => {
        const sourceContent = activeNoteId === note.id ? content : note.content;
        const sourceTitle = activeNoteId === note.id ? draftTitleRef.current : note.title;
        return extractTodoItems({ id: note.id, title: sourceTitle }, sourceContent);
      });
      setTodoItems(items);
    } catch (e) {
      handleApiError(e);
    } finally {
      setTodoLoading(false);
    }
  }, [activeNoteId, content, handleApiError, token]);

  useEffect(() => {
    if (rightPanel !== "todos") return;
    void refreshTodoItems();
    // 우측 패널을 "할 일"로 열 때 전체 노트를 한 번 훑는다. content 변경마다
    // 전체 노트를 다시 가져오면 입력 중 과도한 API 호출이 생기므로 수동
    // 새로고침과 패널 내 토글로 갱신한다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rightPanel]);

  const toggleTodoFromPanel = useCallback(
    async (item: Pick<TodoPanelItem, "id" | "noteId" | "lineIndex" | "text">) => {
      try {
        const isActive = activeNoteId === item.noteId && !!activeNote;
        const note = isActive ? activeNote : await getNoteOrCopy(token, item.noteId);
        const sourceContent = isActive ? content : note.content;
        const lines = sourceContent.split("\n");
        const nextLine = toggledTodoLine(lines[item.lineIndex] ?? "", item.text === EMPTY_TODO_TEXT ? "" : item.text);
        if (nextLine === null) {
          // 그 사이 노트가 바뀌었다. 줄 번호를 믿을 수 없으니 고치지 않고 다시 읽는다.
          if (rightPanel === "todos") await refreshTodoItems();
          return;
        }
        lines[item.lineIndex] = nextLine;
        const nextContent = lines.join("\n");
        const nextTitle = isActive ? draftTitleRef.current : note.title;
        const base = isActive
          ? baseRef.current
          : { revision: note.revision, title: note.title, content: note.content };
        let updated: NoteDetail | null = null;
        try {
          updated = await patchNote(token, item.noteId, {
            content: nextContent,
            title: nextTitle,
            base_revision: base.revision,
            base_title: base.title,
            base_content: base.content,
          });
        } catch (e) {
          // 연결이 없으면 초안으로 남긴다. 열린 노트는 화면도 고쳐 두면 자동 저장이 이어서 보낸다.
          if (e instanceof ApiError || !(await keepEdit(note, nextContent))) throw e;
          if (isActive) {
            replaceEditorDoc(nextContent);
            setSaveState("offline");
          }
        }
        if (isActive && updated) {
          // 서버가 다른 기기의 변경과 병합했을 수 있으므로 응답 본문을 기준으로 맞춘다.
          replaceEditorDoc(updated.content);
          setActiveNote(updated);
          lastSentRef.current = {
            ...lastSentRef.current,
            title: nextTitle,
            content: updated.content,
          };
          baseRef.current = { revision: updated.revision, title: nextTitle, content: updated.content };
          setSaveState("saved");
        }
        setTodoItems((prev) =>
          prev.map((x) =>
            x.id === item.id
              ? {
                  ...x,
                  checked: !x.checked,
                }
              : x,
          ),
        );
        void reloadNotes();
      } catch (e) {
        handleApiError(e);
      }
    },
    [activeNote, activeNoteId, content, handleApiError, refreshTodoItems, reloadNotes, rightPanel, token],
  );

  /** 폴더를 잠글 때. 패널을 다시 열면 새로 찾는다. */
  const forgetTodoItems = () => setTodoItems([]);

  return { forgetTodoItems, todoItems, todoLoading, refreshTodoItems, toggleTodoFromPanel };
}
