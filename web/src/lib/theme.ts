"use client";
// 밝은 화면과 어두운 화면. 고른 값은 이 기기에만 두고, 실제로 보일 쪽을 <html data-theme> 에 적는다.
// 색은 globals.css 와 tailwind.config.ts 에 있다.

import { useSyncExternalStore } from "react";
import { DARK_QUERY, STORAGE_KEY, WIDGET_KEY, WIDGET_PATH } from "./themeScript";

export type ThemeChoice = "system" | "light" | "dark";
/** 위젯은 따로 고를 수 있다. "app" 은 메모 창과 같게. */
export type WidgetThemeChoice = ThemeChoice | "app";

const listeners = new Set<() => void>();

declare global {
  interface Window {
    /** Windows 앱(WebView2)과 맥 앱 안에서만 있다. 맥 앱은 같은 모양을 흉내 낸다 (mac/Sources/MemoView.swift). */
    chrome?: {
      webview?: {
        postMessage: (message: unknown) => void;
        addEventListener: (type: "message", listener: (event: MessageEvent) => void) => void;
        removeEventListener: (type: "message", listener: (event: MessageEvent) => void) => void;
      };
    };
  }
}

export function themeChoice(): ThemeChoice {
  try {
    const saved = window.localStorage.getItem(STORAGE_KEY);
    return saved === "light" || saved === "dark" ? saved : "system";
  } catch {
    return "system";
  }
}

export function widgetThemeChoice(): WidgetThemeChoice {
  try {
    const saved = window.localStorage.getItem(WIDGET_KEY);
    return saved === "system" || saved === "light" || saved === "dark" ? saved : "app";
  } catch {
    return "app";
  }
}

function apply() {
  const own = window.location.pathname.startsWith(WIDGET_PATH) ? widgetThemeChoice() : "app";
  const choice = own === "app" ? themeChoice() : own;
  const theme = choice === "system" ? (window.matchMedia(DARK_QUERY).matches ? "dark" : "light") : choice;
  document.documentElement.dataset.theme = theme;
  // 앱의 제목 줄이나 상태 표시줄도 같은 색으로 맞춘다. 옛 버전의 앱은 이 말을 듣지 않을 뿐이다.
  window.chrome?.webview?.postMessage(`theme:${theme}`);
  window.cloudMemoAndroid?.setTheme?.(theme);
  listeners.forEach((listener) => listener());
}

function save(key: string, value: string | null) {
  try {
    if (value === null) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, value);
  } catch {
    /* 저장소를 못 쓰면 고를 수 없다 */
  }
  apply();
}

export const setThemeChoice = (choice: ThemeChoice) => save(STORAGE_KEY, choice === "system" ? null : choice);

export const setWidgetThemeChoice = (choice: WidgetThemeChoice) => save(WIDGET_KEY, choice === "app" ? null : choice);

export function toggleTheme() {
  setThemeChoice(document.documentElement.dataset.theme === "dark" ? "light" : "dark");
}

/** 기기 설정이 바뀌거나 다른 창(위젯 등)에서 바꾸면 따라간다. */
export function watchTheme(): () => void {
  const media = window.matchMedia(DARK_QUERY);
  const onStorage = (event: StorageEvent) => {
    if (event.key === STORAGE_KEY || event.key === WIDGET_KEY || event.key === null) apply();
  };
  apply();
  media.addEventListener("change", apply);
  window.addEventListener("storage", onStorage);
  return () => {
    media.removeEventListener("change", apply);
    window.removeEventListener("storage", onStorage);
  };
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export function useThemeChoice(): ThemeChoice {
  return useSyncExternalStore(subscribe, themeChoice, () => "system");
}

export function useWidgetThemeChoice(): WidgetThemeChoice {
  return useSyncExternalStore(subscribe, widgetThemeChoice, () => "app");
}
