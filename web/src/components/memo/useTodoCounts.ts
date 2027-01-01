// 열린 노트가 데일리 노트인지, 거기 있는 할 일을 이번 주나 달에 앞서 몇 번 했는지 서버에 묻는다.
// 오늘 줄의 체크는 에디터가 더하므로(liveLines.ts) 체크할 때마다 다시 묻지 않는다.

import { useEffect, useRef, type MutableRefObject } from "react";
import { api, type TodoCounts } from "@/lib/api";
import { refreshLive } from "./live/liveEffects";
import type { EditorSession } from "./useEditorSession";

export type TodoNote = { kind: TodoCounts["kind"]; counts: ReadonlyMap<string, TodoCounts["counts"][number]> };

export function useTodoCounts(token: string, session: EditorSession): MutableRefObject<TodoNote | null> {
  const { activeNoteId, activeNote, editorViewRef } = session;
  const found = useRef<TodoNote | null>(null);
  // 데일리 노트의 제목은 날짜로 시작한다. 예정된 할 일 노트는 이름을 바꿨을 수 있어 표시가 있으면 묻는다.
  const maybe = !!activeNote && (/^\s*\d{4}/.test(activeNote.title) || activeNote.content.includes("] ") && activeNote.content.includes(" @"));

  useEffect(() => {
    if (!token || !activeNoteId || !maybe) return;
    let stopped = false;
    const load = async () => {
      try {
        const { kind, counts } = await api.todoCounts(token, activeNoteId);
        if (stopped) return;
        found.current = { kind, counts: new Map(counts.map((row) => [row.key, row])) };
        editorViewRef.current?.dispatch({ effects: refreshLive.of(null) });
      } catch {
        // 연결이 없으면 적은 글이 그대로 보인다.
      }
    };
    void load();
    // 다른 기기나 위젯에서 지난 노트를 체크하거나, 할 일 화면에서 횟수를 정하고 돌아왔을 때.
    const again = () => void load();
    window.addEventListener("focus", again);
    return () => {
      stopped = true;
      found.current = null;
      window.removeEventListener("focus", again);
    };
  }, [activeNoteId, editorViewRef, maybe, token]);

  return found;
}
