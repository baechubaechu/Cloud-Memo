// 웹 화면으로 쓰는 기기의 알림을 이어 가고, 알림을 누르면 그 노트를 연다. 켜고 끄는 창은 ./ReminderDialog.

import { useEffect } from "react";
import { keepPushOn } from "@/lib/push";

export function useWebPush({ token, ready }: { token: string; ready: boolean }) {
  useEffect(() => {
    if (ready) void keepPushOn(token).catch(() => undefined);
  }, [ready, token]);

  useEffect(() => {
    const workers = navigator.serviceWorker;
    if (!workers) return;
    const onMessage = (event: MessageEvent) => {
      const data = event.data as { type?: unknown; search?: unknown } | null;
      if (data?.type === "open-note" && typeof data.search === "string") window.cloudMemoHost?.open(data.search);
    };
    workers.addEventListener("message", onMessage);
    return () => workers.removeEventListener("message", onMessage);
  }, []);
}
