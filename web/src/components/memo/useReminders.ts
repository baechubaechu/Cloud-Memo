// 시각을 적은 할 일(docs/TODOS.md)을 Windows 앱과 맥 앱에 넘긴다. 제시간에 알리는 것은 앱이 한다(desktop/Reminders.cs, mac/Sources/Reminders.swift).
// 메모 창과 위젯 중 떠 있는 쪽이 넘기고, 둘 다 넘겨도 앱이 한 번만 알린다. 안드로이드 앱은 서버에서 직접 읽는다.

import { useEffect } from "react";
import { api } from "@/lib/api";
import { reminderMessage } from "@/lib/reminderMessage";

const REFRESH_MS = 30 * 60_000;
const SETTLE_MS = 1500;

/** signal 이 바뀌면 (노트가 바뀜) 다시 읽는다. */
export function useReminders({ token, ready, signal }: { token: string; ready: boolean; signal: unknown }) {
  useEffect(() => {
    const app = window.chrome?.webview;
    if (!app || !ready) return;
    let stopped = false;
    const send = async () => {
      try {
        const { reminders } = await api.reminders(token);
        if (!stopped) app.postMessage(reminderMessage(reminders));
      } catch {
        // 연결이 없으면 앱은 마지막으로 받은 것으로 알린다.
      }
    };
    const first = window.setTimeout(() => void send(), SETTLE_MS);
    const timer = window.setInterval(() => void send(), REFRESH_MS);
    return () => {
      stopped = true;
      window.clearTimeout(first);
      window.clearInterval(timer);
    };
  }, [ready, signal, token]);
}
