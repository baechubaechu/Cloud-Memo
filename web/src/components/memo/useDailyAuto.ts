// 앱이나 위젯이 켜져 있는 동안 날마다 오늘 노트를 만들어 둔다 (./dailyAuto).

import { useEffect, useRef } from "react";
import { ApiError } from "@/lib/api";
import { toDayKey } from "./calendarDates";
import { createTodayNote } from "./dailyAuto";

const CHECK_MS = 20_000;
const RETRY_MS = 60_000;

/** signal 이 바뀌면 (템플릿을 고침 등) 오늘 것을 다시 확인한다. ready 전에는 아무것도 하지 않는다. */
export function useDailyAuto({ token, ready, signal }: { token: string; ready: boolean; signal: unknown }) {
  const busyRef = useRef(false);

  useEffect(() => {
    if (!ready) return;
    // 이번 신호에서 확인을 마친 날. 날이 바뀔 때까지 서버에 묻지 않는다.
    let checkedDay = "";
    let retryAt = 0;
    const check = async () => {
      const today = toDayKey(new Date());
      if (busyRef.current || today === checkedDay || Date.now() < retryAt) return;
      busyRef.current = true;
      try {
        const due = await createTodayNote(token);
        if (due) retryAt = due.getTime();
        else checkedDay = today;
      } catch (error) {
        // 서버가 거절한 것은 신호가 바뀌거나 다음 날에, 연결 문제는 잠시 뒤에 다시 한다.
        if (error instanceof ApiError && error.status < 500) checkedDay = today;
        else retryAt = Date.now() + RETRY_MS;
      } finally {
        busyRef.current = false;
      }
    };
    void check();
    const timer = window.setInterval(() => void check(), CHECK_MS);
    // 잠들었던 기기를 켜면 바로 확인한다.
    const wake = () => { if (document.visibilityState === "visible") void check(); };
    document.addEventListener("visibilitychange", wake);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", wake);
    };
  }, [ready, signal, token]);
}
