"use client";
// 왼쪽 막대의 "화면 모드" 단추와 메뉴 (기기 설정대로·밝게·어둡게).

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { setThemeChoice, useThemeChoice, type ThemeChoice } from "@/lib/theme";
import { IconMoon } from "./Icons";

const CHOICES: Array<{ value: ThemeChoice; label: string }> = [
  { value: "system", label: "기기 설정대로" },
  { value: "light", label: "밝게" },
  { value: "dark", label: "어둡게" },
];

export function ThemeButton({ className, labelClassName }: { className: string; labelClassName: string }) {
  const choice = useThemeChoice();
  const [open, setOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  // 막대는 스크롤되고 작은 화면에서는 움직이는 서랍 안에 있어, 메뉴는 body 에 띄운다.
  useLayoutEffect(() => {
    const menu = menuRef.current;
    const button = buttonRef.current?.getBoundingClientRect();
    if (!open || !menu || !button) return;
    menu.style.left = `${Math.max(8, Math.min(button.right + 4, window.innerWidth - menu.offsetWidth - 8))}px`;
    menu.style.top = `${Math.max(8, Math.min(button.top, window.innerHeight - menu.offsetHeight - 8))}px`;
    menu.querySelector<HTMLElement>('[aria-checked="true"]')?.focus();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const close = () => setOpen(false);
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!menuRef.current?.contains(target) && !buttonRef.current?.contains(target)) close();
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("resize", close);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("resize", close);
    };
  }, [open]);

  const finish = () => {
    setOpen(false);
    buttonRef.current?.focus();
  };

  return (
    <>
      <button ref={buttonRef} type="button" title="화면 모드" aria-label="화면 모드" aria-haspopup="menu" aria-expanded={open}
        onClick={() => setOpen((value) => !value)} className={className}>
        <IconMoon size={16} /><span className={labelClassName}>화면 모드</span>
      </button>
      {open ? createPortal(
        <div
          ref={menuRef}
          role="menu"
          aria-label="화면 모드"
          className="touch-targets fixed z-50 min-w-[150px] rounded-md border border-ink-900/15 bg-white py-1 text-[13px] text-ink-900 shadow-lg touch:text-[15px]"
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
          {CHOICES.map((item) => (
            <button key={item.value} type="button" role="menuitemradio" aria-checked={choice === item.value}
              className="flex w-full items-center gap-2 px-3 py-1.5 text-left outline-none hover:bg-black/5 focus-visible:bg-black/5"
              onClick={() => {
                setThemeChoice(item.value);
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
