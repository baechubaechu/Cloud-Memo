// 새 에디터(live/)를 쓸지. 기기마다 따로 정하고 기본은 꺼짐이다. 원문은 두 에디터가 같으므로 언제든 되돌릴 수 있다.

import { useCallback, useState } from "react";

const KEY = "cloud_memo_live_editor";

function read(): boolean {
  try {
    return window.localStorage.getItem(KEY) === "1";
  } catch {
    return false;
  }
}

export function useLiveEditor(): { liveEditor: boolean; toggleLiveEditor: () => void } {
  // Workbench 는 로그인한 뒤 브라우저에서만 그려진다.
  const [liveEditor, setLiveEditor] = useState(() => typeof window !== "undefined" && read());
  const toggleLiveEditor = useCallback(() => {
    setLiveEditor((on) => {
      try {
        if (on) window.localStorage.removeItem(KEY);
        else window.localStorage.setItem(KEY, "1");
      } catch {
        /* 저장하지 못하면 이번에만 바뀐다. */
      }
      return !on;
    });
  }, []);
  return { liveEditor, toggleLiveEditor };
}
