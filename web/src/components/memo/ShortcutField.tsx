"use client";

import type { KeyboardEvent, RefObject } from "react";
import { IconX } from "./Icons";
import { shortcutLabel, templateShortcut } from "./templateShortcuts";

/** 누른 조합이 그대로 들어가는 단축키 칸. Backspace·Delete 나 × 로 비운다. */
export function ShortcutField({ label, value, disabled, onChange, className, inputRef }: {
  label: string;
  value: string | null;
  disabled: boolean;
  onChange: (shortcut: string | null) => void;
  className: string;
  inputRef?: RefObject<HTMLInputElement | null>;
}) {
  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing || event.nativeEvent.getModifierState("AltGraph")) return;
    if (event.key === "Backspace" || event.key === "Delete") {
      event.preventDefault();
      if (value) onChange(null);
      return;
    }
    const shortcut = templateShortcut(event.nativeEvent);
    if (!shortcut) return;
    event.preventDefault();
    event.stopPropagation();
    if (shortcut !== value) onChange(shortcut);
  }
  return (
    <div className="flex gap-1">
      <input ref={inputRef} readOnly disabled={disabled} aria-label={label} title="Shift·Ctrl·Alt + Enter, 또는 Ctrl/Cmd + Alt + 영문자나 숫자" value={shortcutLabel(value)} placeholder="누르면 정해집니다 (예: Shift+Enter)" onKeyDown={onKeyDown} className={className} />
      <button type="button" disabled={disabled || !value} title="단축키 해제" aria-label={`${label} 해제`} onClick={() => onChange(null)} className="grid w-8 shrink-0 place-items-center rounded hover:bg-black/5 disabled:opacity-0"><IconX size={14} /></button>
    </div>
  );
}
