"use client";
// 계정 창의 "바탕화면 위젯" 칸. 위젯을 띄우는 것은 Windows 앱(desktop/App.cs)이나 맥 앱(mac/Sources/App.swift)이라
// 켜져 있는지 물어보고, 앱이 답할 때만 보인다. 브라우저, 폰, 옛 버전의 앱에서는 나오지 않는다.

import { useEffect, useState } from "react";
import { inMacApp } from "@/lib/desktopApp";

export function WidgetToggle() {
  const [on, setOn] = useState<boolean | null>(null);

  useEffect(() => {
    const app = window.chrome?.webview;
    if (!app) return;
    // 앱 메뉴에서 켜고 껐을 때도 온다.
    const onMessage = ({ data }: MessageEvent) => {
      if (data === "widget:on" || data === "widget:off") setOn(data === "widget:on");
    };
    app.addEventListener("message", onMessage);
    app.postMessage("widget?");
    return () => app.removeEventListener("message", onMessage);
  }, []);

  if (on === null) return null;
  return (
    <section aria-labelledby="account-widget">
      <h3 id="account-widget" className="text-sm font-semibold">바탕화면 위젯</h3>
      <label className="mt-2 flex items-center gap-2 text-[13px] touch:min-h-11">
        <input type="checkbox" checked={on} className="h-4 w-4 accent-emerald-700"
          onChange={(event) => window.chrome?.webview?.postMessage(event.target.checked ? "widget:on" : "widget:off")} />
        바탕화면에 달력과 오늘 할 일 띄우기
      </label>
      <p className="mt-1 text-xs leading-5 text-ink-900/65">
        다른 창 뒤에 있습니다. {inMacApp() ? "바탕화면의 빈 곳을 누르면 보입니다." : <><kbd>Win+D</kbd>를 누르면 바탕화면이 보입니다.</>}
      </p>
    </section>
  );
}
