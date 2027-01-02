"use client";
// 위젯 투명도 막대. 창을 비치게 하는 것은 Windows 앱(desktop/WidgetForm.cs)이나 맥 앱(mac/Sources/Windows.swift)이라 값도 앱이 기억한다.
// 화면은 지금 값을 물어보고, 앱이 답할 때만 막대를 보인다. 브라우저나 옛 버전의 앱에서는 나오지 않는다.

import { useEffect, useRef, useState } from "react";
import { transparencyFrom } from "./transparencyMessage";

const MAX = 80; // desktop/Settings.cs 의 MaxTransparency
const STEP = 5;

export function TransparencySlider({ className }: { className: string }) {
  const [value, setValue] = useState<number | null>(null);
  const barRef = useRef<HTMLInputElement>(null);
  const known = value !== null;

  useEffect(() => {
    const app = window.chrome?.webview;
    if (!app) return;
    // 앱 메뉴의 막대로 바꿨을 때도 온다.
    const onMessage = ({ data }: MessageEvent) => {
      const told = transparencyFrom(data);
      if (told !== null) setValue(told);
    };
    app.addEventListener("message", onMessage);
    app.postMessage("transparency?");
    return () => app.removeEventListener("message", onMessage);
  }, []);

  // 끄는 동안에는 보여 주기만 하고, 놓을 때 기억하게 한다. React 의 onChange 는 끄는 내내 와서 놓는 때를 모른다.
  useEffect(() => {
    const bar = barRef.current;
    if (!bar) return;
    const onCommit = () => window.chrome?.webview?.postMessage(`transparency:${bar.value}:save`);
    bar.addEventListener("change", onCommit);
    return () => bar.removeEventListener("change", onCommit);
  }, [known]);

  if (!known) return null;
  return (
    <input
      ref={barRef}
      type="range"
      min={0}
      max={MAX}
      step={STEP}
      value={value}
      title={`위젯 투명도 ${value}%`}
      aria-label="위젯 투명도"
      aria-valuetext={`${value}%`}
      onChange={(event) => {
        setValue(Number(event.target.value));
        window.chrome?.webview?.postMessage(`transparency:${event.target.value}`);
      }}
      className={className}
    />
  );
}
