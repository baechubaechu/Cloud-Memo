"use client";
// "화면 모드" 단추와 메뉴. 왼쪽 막대의 것은 메모 창을, 바탕화면 위젯의 것은 위젯만 바꾼다.

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  setThemeChoice, setWidgetThemeChoice, useThemeChoice, useWidgetThemeChoice, type ThemeChoice, type WidgetThemeChoice,
} from "@/lib/theme";
import { IconMoon } from "./Icons";

const CHOICES: Array<{ value: ThemeChoice; label: string }> = [
  { value: "system", label: "기기 설정대로" },
  { value: "light", label: "밝게" },
  { value: "dark", label: "어둡게" },
];

const WIDGET_CHOICES: Array<{ value: WidgetThemeChoice; label: string }> = [{ value: "app", label: "메모 창과 같게" }, ...CHOICES];

export function ThemeButton(props: { className: string; labelClassName: string }) {
  return <ThemeMenu {...props} label="화면 모드" choices={CHOICES} choice={useThemeChoice()} onChoose={setThemeChoice} />;
}

export function WidgetThemeButton({ className }: { className: string }) {
  return (
    <ThemeMenu below className={className} labelClassName="sr-only" label="위젯 화면 모드"
      choices={WIDGET_CHOICES} choice={useWidgetThemeChoice()} onChoose={setWidgetThemeChoice} />
  );
}

function ThemeMenu<T extends string>({ className, labelClassName, label, choices, choice, onChoose, below = false }: {
  className: string;
  labelClassName: string;
  label: string;
  choices: Array<{ value: T; label: string }>;
  choice: T;
  onChoose: (choice: T) => void;
  /** 메뉴를 단추 옆이 아니라 아래에 띄운다. */
  below?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  // 막대는 스크롤되고 작은 화면에서는 움직이는 서랍 안에 있어, 메뉴는 body 에 띄운다.
  useLayoutEffect(() => {
    const menu = menuRef.current;
    const button = buttonRef.current?.getBoundingClientRect();
    if (!open || !menu || !button) return;
    menu.style.left = `${Math.max(8, Math.min(below ? button.left : button.right + 4, window.innerWidth - menu.offsetWidth - 8))}px`;
    menu.style.top = `${Math.max(8, Math.min(below ? button.bottom + 4 : button.top, window.innerHeight - menu.offsetHeight - 8))}px`;
    menu.querySelector<HTMLElement>('[aria-checked="true"]')?.focus();
  }, [open, below]);

  useEffect(() => {
    if (!open) return;
    const close = () => setOpen(false);
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!menuRef.current?.contains(target) && !buttonRef.current?.contains(target)) close();
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("resize", close);
    window.addEventListener("blur", close);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("resize", close);
      window.removeEventListener("blur", close);
    };
  }, [open]);

  const finish = () => {
    setOpen(false);
    buttonRef.current?.focus();
  };

  return (
    <>
      <button ref={buttonRef} type="button" title={label} aria-label={label} aria-haspopup="menu" aria-expanded={open}
        onClick={() => setOpen((value) => !value)} className={className}>
        <IconMoon size={16} /><span className={labelClassName}>{label}</span>
      </button>
      {open ? createPortal(
        <div
          ref={menuRef}
          role="menu"
          aria-label={label}
          className="touch-targets fixed z-50 min-w-[150px] rounded-md border border-ink-900/15 bg-white py-1 text-[13px] text-ink-900 shadow-lg [-webkit-app-region:no-drag] [app-region:no-drag] touch:text-[15px]"
          onKeyDown={(event) => {
            if (event.key === "Escape" || event.key === "Tab") {
              event.preventDefault();
              event.stopPropagation();
              finish();
              return;
            }
            const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
            if (!step) return;
            event.preventDefault();
            const items = [...event.currentTarget.querySelectorAll<HTMLElement>("button")];
            items[(items.indexOf(document.activeElement as HTMLElement) + step + items.length) % items.length]?.focus();
          }}
        >
          {choices.map((item) => (
            <button key={item.value} type="button" role="menuitemradio" aria-checked={choice === item.value}
              className="flex w-full items-center gap-2 px-3 py-1.5 text-left outline-none hover:bg-black/5 focus-visible:bg-black/5"
              onClick={() => {
                onChoose(item.value);
                finish();
              }}>
              <span aria-hidden="true" className="w-3 text-center">{choice === item.value ? "✓" : ""}</span>{item.label}
            </button>
          ))}
        </div>,
        document.body,
      ) : null}
    </>
  );
}
