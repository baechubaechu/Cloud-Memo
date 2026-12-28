"use client";

// 템플릿이 실행 중에 띄우는 창: 글 입력(tp.system.prompt)과 고르기(tp.system.suggester).

import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import type { TemplatePickRequest, TemplatePromptRequest } from "./templateSandbox";

export type TemplateAnswer = { action: "answer"; value: string | number[] } | { action: "skip" } | { action: "cancel" };
export type TemplatePromptState =
  | { id: number; kind: "text"; request: TemplatePromptRequest; resolve: (answer: TemplateAnswer) => void }
  | { id: number; kind: "pick"; request: TemplatePickRequest; resolve: (answer: TemplateAnswer) => void };

const fieldClass = "w-full min-w-0 rounded border border-ink-900/20 bg-white px-2.5 py-2 text-sm outline-none focus:border-emerald-600";
const plainButton = "rounded-md border border-ink-900/20 px-3 py-1.5 text-[13px] text-ink-900/75 hover:bg-black/5";

export function TemplatePrompt({ state }: { state: TemplatePromptState }) {
  const { kind, request, resolve } = state;
  const [text, setText] = useState(kind === "text" ? state.request.value : "");
  const [active, setActive] = useState(0);
  const [checked, setChecked] = useState<number[]>([]);
  const dialogRef = useRef<HTMLFormElement>(null);
  const fieldRef = useRef<HTMLInputElement & HTMLTextAreaElement>(null);
  const multiple = kind === "pick" && state.request.multiple;
  const options = kind === "pick"
    ? state.request.items.map((label, index) => ({ label, index }))
        .filter((item) => item.label.toLowerCase().includes(text.trim().toLowerCase()))
    : [];

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    fieldRef.current?.focus();
    fieldRef.current?.select();
    return () => previous?.focus();
  }, []);
  useEffect(() => {
    dialogRef.current?.querySelector('[data-active="true"]')?.scrollIntoView({ block: "nearest" });
  }, [active]);

  const toggle = (index: number) =>
    setChecked((rows) => (rows.includes(index) ? rows.filter((row) => row !== index) : [...rows, index].sort((a, b) => a - b)));
  function submit() {
    if (kind === "text") resolve({ action: "answer", value: text });
    else if (multiple) resolve({ action: "answer", value: checked });
    else if (options[active]) resolve({ action: "answer", value: [options[active].index] });
  }

  function onKeyDown(event: ReactKeyboardEvent) {
    // 한글 조합 중의 Enter·Esc 는 입력기 것이다.
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); resolve({ action: "cancel" }); return; }
    if (event.key === "Tab") {
      const items = dialogRef.current?.querySelectorAll<HTMLElement>("input,textarea,button:not(:disabled):not([tabindex='-1'])");
      if (!items?.length) return;
      const edge = event.shiftKey ? items[0] : items[items.length - 1];
      if (document.activeElement === edge) { event.preventDefault(); (event.shiftKey ? items[items.length - 1] : items[0]).focus(); }
      return;
    }
    if (event.target !== fieldRef.current) return;
    if (kind === "pick" && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
      event.preventDefault();
      setActive((value) => Math.min(options.length - 1, Math.max(0, value + (event.key === "ArrowDown" ? 1 : -1))));
    } else if (event.key === "Enter") {
      if (kind === "text" && state.request.multiline && !event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      if (multiple && !event.ctrlKey && !event.metaKey) { if (options[active]) toggle(options[active].index); }
      else submit();
    }
  }

  const label = request.text || (kind === "text" ? "내용을 입력하세요" : "하나를 고르세요");
  return (
    <div className="fixed inset-0 z-[70] flex items-start justify-center bg-black/30 px-4 pt-[15dvh]">
      <form ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="template-prompt-label" onKeyDown={onKeyDown}
        onSubmit={(event) => { event.preventDefault(); submit(); }}
        className="w-full max-w-md rounded-md border border-ink-900/15 bg-white p-4 text-ink-900 shadow-xl">
        <label id="template-prompt-label" htmlFor="template-prompt-field" className="block whitespace-pre-line text-sm font-semibold">{label}</label>
        {kind === "text" && state.request.multiline ? (
          <textarea id="template-prompt-field" ref={fieldRef} rows={5} value={text} onChange={(event) => setText(event.target.value)} className={`${fieldClass} mt-2 resize-y leading-6`} />
        ) : (
          <input id="template-prompt-field" ref={fieldRef} autoComplete="off" value={text} placeholder={kind === "pick" ? "검색" : undefined}
            onChange={(event) => { setText(event.target.value); setActive(0); }} className={`${fieldClass} mt-2`} />
        )}
        {kind === "pick" ? (
          <div role="listbox" aria-multiselectable={multiple} aria-labelledby="template-prompt-label" className="mt-2 max-h-[40dvh] overflow-y-auto">
            {options.map((item, row) => (
              <button key={item.index} type="button" role="option" tabIndex={-1} data-active={row === active}
                aria-selected={multiple ? checked.includes(item.index) : row === active}
                onMouseMove={() => setActive(row)}
                onClick={() => (multiple ? toggle(item.index) : resolve({ action: "answer", value: [item.index] }))}
                className={`flex w-full items-center gap-2 rounded px-2.5 py-2 text-left text-sm ${row === active ? "bg-emerald-50 text-emerald-900" : ""}`}>
                {multiple ? <span aria-hidden="true" className={`grid h-4 w-4 shrink-0 place-items-center rounded border text-[11px] ${checked.includes(item.index) ? "border-emerald-600 bg-emerald-600 text-white" : "border-ink-900/25"}`}>{checked.includes(item.index) ? "✓" : ""}</span> : null}
                <span className="min-w-0 break-words">{item.label}</span>
              </button>
            ))}
            {options.length === 0 ? <p className="px-2.5 py-2 text-sm text-ink-900/60">일치하는 항목이 없습니다.</p> : null}
          </div>
        ) : null}
        <div className="mt-4 flex justify-end gap-2">
          <button type="button" className={`${plainButton} mr-auto`} title="템플릿 실행을 그만둡니다 (Esc)" onClick={() => resolve({ action: "cancel" })}>취소</button>
          <button type="button" className={plainButton} title="이 칸을 비워 두고 계속합니다" onClick={() => resolve({ action: "skip" })}>건너뛰기</button>
          <button type="submit" disabled={kind === "pick" && !multiple && options.length === 0} className="rounded-md bg-emerald-700 px-3 py-1.5 text-[13px] font-semibold text-white hover:bg-emerald-800 disabled:opacity-40">{kind === "pick" ? "고르기" : "입력"}</button>
        </div>
      </form>
    </div>
  );
}
