// 열린 데일리 노트에서 횟수로 적은 할 일(`@주3회`)을 이번 주나 달에 앞서 몇 번 했는지 서버에 묻는다.
// 오늘 줄의 체크는 에디터가 더하므로(liveLines.ts) 체크할 때마다 다시 묻지 않는다.

import { useEffect, useRef, type MutableRefObject } from "react";
import { api } from "@/lib/api";
import { refreshLive } from "./live/liveEffects";
import { findCount, type DoneCounts } from "./todoWhen";
import type { EditorSession } from "./useEditorSession";

export function useTodoCounts(token: string, session: EditorSession): MutableRefObject<DoneCounts | null> {
  const { activeNoteId, content, editorViewRef } = session;
  const counts = useRef<DoneCounts | null>(null);
  const counted = content.includes("@") && content.split("\n").some((line) => findCount(line) !== null);

  useEffect(() => {
    if (!token || !activeNoteId || !counted) return;
    let stopped = false;
    const load = async () => {
      try {
        const { daily, done } = await api.todoCounts(token, activeNoteId);
        if (stopped || !daily) return;
        counts.current = new Map(done.map(({ key, week, month }) => [key, { 주: week, 월: month }]));
        editorViewRef.current?.dispatch({ effects: refreshLive.of(null) });
      } catch {
        // 연결이 없으면 적은 글(@주3회)이 그대로 보인다.
      }
    };
    void load();
    // 다른 기기나 위젯에서 지난 노트를 체크하고 돌아왔을 때.
    const again = () => void load();
    window.addEventListener("focus", again);
    return () => {
      stopped = true;
      counts.current = null;
      window.removeEventListener("focus", again);
    };
  }, [activeNoteId, counted, editorViewRef, token]);

  return counts;
}
