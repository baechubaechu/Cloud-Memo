// 손가락으로 옆으로 미는 동작을 알아본다. 화면의 어느 조각을 움직일지는 ./useSwipePanels 와 CalendarView 가 정한다.
// 글을 위아래로 넘기기, 표·코드·탭 줄을 옆으로 넘기기, 글자 고르기, 손그림이 늘 먼저다.

import { useEffect, useRef, type RefObject } from "react";

export type SwipeDirection = "left" | "right";
export type Swipe = {
  /** 밀기로 알아본 자리부터 움직인 거리 (오른쪽이 +). */
  move: (dx: number) => void;
  /** 손을 뗐다. to 는 민 쪽인데, 되돌렸거나 끊겼으면 null 이다. */
  end: (to: SwipeDirection | null) => void;
};

/** 이 표시가 있는 조각은 옆으로 미는 동작을 스스로 처리하므로, 바깥 화면은 받지 않는다. */
export const OWN_SWIPE = { "data-own-swipe": "" };

const START = 8; // px. 이만큼 움직이면 어느 쪽인지 정한다.
const SIDEWAYS = 1.4; // 위아래보다 이만큼 더 옆으로 움직여야 한다.
const HOLD_MS = 500; // 이보다 오래 누르고 있었으면 글자 고르기나 끌어 옮기기다.
const FAR = 70; // px. 천천히 밀어도 이만큼 가면 받아들인다.
const FAST = 0.3; // px/ms
const IOS_EDGE = 24; // px. 아이폰·아이패드는 화면 끝에서 밀면 사파리가 이전 화면으로 간다.

const isIOS = () => /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);

/** 누른 자리에 옆으로 미는 동작을 따로 쓰는 것이 있는지. */
function isTaken(target: Element, root: Element): boolean {
  const selection = document.getSelection();
  if (selection && !selection.isCollapsed && root.contains(selection.anchorNode)) return true;
  for (let el: Element | null = target; el && el !== root; el = el.parentElement) {
    if (el.matches('[data-own-swipe], [role="dialog"], [role="menu"], input[type="range"], audio, video')) return true;
    if (el.matches("input, textarea, select") && el === document.activeElement) return true;
    const style = getComputedStyle(el);
    if (style.touchAction === "none") return true;
    if (/auto|scroll/.test(style.overflowX) && el.scrollWidth > el.clientWidth + 1) return true;
  }
  return false;
}

/** begin 은 밀기 시작할 때 한 번 불린다. 그 자리에서 할 일이 없으면 null 을 돌려준다. */
export function useSwipe(rootRef: RefObject<HTMLElement | null>, begin: (direction: SwipeDirection, target: Element) => Swipe | null): void {
  const beginRef = useRef(begin);
  beginRef.current = begin;
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    let start: { id: number; x: number; y: number; at: number } | null = null;
    let swipe: Swipe | null = null;
    let from = 0;
    let points: Array<{ x: number; at: number }> = [];

    const finish = (to: SwipeDirection | null) => {
      const done = swipe;
      start = swipe = null;
      done?.end(to);
    };
    const onStart = (ev: TouchEvent) => {
      if (ev.touches.length > 1) return finish(null);
      const touch = ev.touches[0];
      const zoomed = (window.visualViewport?.scale ?? 1) > 1.05;
      const edge = isIOS() && (touch.clientX < IOS_EDGE || touch.clientX > window.innerWidth - IOS_EDGE);
      start = zoomed || edge ? null : { id: touch.identifier, x: touch.clientX, y: touch.clientY, at: ev.timeStamp };
    };
    const onMove = (ev: TouchEvent) => {
      const touch = start && Array.from(ev.touches).find((t) => t.identifier === start!.id);
      if (!start || !touch) return;
      if (!swipe) {
        const dx = touch.clientX - start.x;
        const dy = touch.clientY - start.y;
        if (Math.hypot(dx, dy) < START) return;
        const target = ev.target as Element;
        // cancelable 이 아니면 브라우저가 이미 화면을 넘기는 중이다.
        const ours = ev.cancelable && !ev.defaultPrevented && Math.abs(dx) > Math.abs(dy) * SIDEWAYS
          && ev.timeStamp - start.at < HOLD_MS && !isTaken(target, root);
        swipe = ours ? beginRef.current(dx > 0 ? "right" : "left", target) : null;
        if (!swipe) {
          start = null;
          return;
        }
        from = touch.clientX;
        points = [];
      }
      if (ev.cancelable) ev.preventDefault();
      points = [...points.filter((p) => ev.timeStamp - p.at < 100), { x: touch.clientX, at: ev.timeStamp }];
      swipe.move(touch.clientX - from);
    };
    const onEnd = (ev: TouchEvent) => {
      const touch = start && Array.from(ev.changedTouches).find((t) => t.identifier === start!.id);
      if (!start || !touch) return;
      if (!swipe) {
        start = null;
        return;
      }
      const moved = touch.clientX - start.x;
      // 손을 멈췄다가 떼면 빠르게 민 것이 아니다.
      const recent = points.find((p) => ev.timeStamp - p.at < 100);
      const speed = recent ? (touch.clientX - recent.x) / Math.max(16, ev.timeStamp - recent.at) : 0;
      const push = Math.abs(speed) > FAST ? speed : Math.abs(moved) > FAR ? moved : 0;
      finish(push > 0 ? "right" : push < 0 ? "left" : null);
    };
    const onCancel = () => finish(null);

    root.addEventListener("touchstart", onStart, { passive: true });
    root.addEventListener("touchmove", onMove, { passive: false });
    root.addEventListener("touchend", onEnd);
    root.addEventListener("touchcancel", onCancel);
    return () => {
      finish(null);
      root.removeEventListener("touchstart", onStart);
      root.removeEventListener("touchmove", onMove);
      root.removeEventListener("touchend", onEnd);
      root.removeEventListener("touchcancel", onCancel);
    };
  }, [rootRef]);
}
