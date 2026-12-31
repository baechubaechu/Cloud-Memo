// 왼쪽 사이드바와 오른쪽 패널을 손가락으로 밀어 여닫는다. 본문 위에 뜨는 화면에서는 손가락을 따라 움직이고,
// 본문 옆에 놓이는 화면(가로로 든 태블릿의 사이드바)에서는 손을 뗄 때 바뀐다. 밀기를 알아보는 규칙은 ./swipe.

import { useEffect, useRef, type RefObject } from "react";
import { flushSync } from "react-dom";
import { useSwipe, type Swipe, type SwipeDirection } from "./swipe";

type Panel = {
  open: boolean;
  setOpen: (open: boolean) => void;
  /** 본문 위에 뜨는 배치인지. */
  over: boolean;
};

const SETTLE_MS = 200;

export function useSwipePanels({ rootRef, enabled, sidebar, right }: {
  rootRef: RefObject<HTMLDivElement | null>;
  enabled: boolean;
  sidebar: Panel;
  /** 노트가 없어 열 수 없으면 null. */
  right: Panel | null;
}): void {
  // 손을 뗀 뒤 제자리로 가는 중이면, 그것을 바로 끝내는 함수.
  const settleRef = useRef<(() => void) | null>(null);
  useEffect(() => () => settleRef.current?.(), []);

  const drag = (panel: Panel, side: SwipeDirection, find: () => HTMLElement | null): Swipe | null => {
    const wasOpen = panel.open;
    // 여는 동안에도 내용이 보여야 하므로 먼저 열어 두고, 화면 밖에서부터 끌어온다.
    if (!wasOpen) flushSync(() => panel.setOpen(true));
    const el = find();
    if (!el) return null;
    const scrim = side === "left" ? rootRef.current?.querySelector<HTMLElement>("[data-drawer-scrim]") : null;
    const width = el.offsetWidth;
    const out = side === "left" ? -1 : 1;
    const base = wasOpen ? 0 : width;
    // hidden: 화면 밖으로 나간 거리.
    const place = (hidden: number, timing: string | null) => {
      el.style.transition = timing ? `transform ${timing}` : "none";
      el.style.transform = `translateX(${out * hidden}px)`;
      if (scrim) {
        scrim.style.transition = timing ? `opacity ${timing}` : "none";
        scrim.style.opacity = String(1 - hidden / width);
      }
    };
    place(base, null);
    return {
      move: (dx) => place(Math.min(width, Math.max(0, base + out * dx)), null),
      end: (to) => {
        const open = to === null ? wasOpen : to !== side;
        const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
        const done = () => {
          window.clearTimeout(timer);
          settleRef.current = null;
          if (!open) flushSync(() => panel.setOpen(false));
          for (const moved of [el, scrim]) if (moved) moved.style.transition = moved.style.transform = moved.style.opacity = "";
        };
        const timer = window.setTimeout(done, still ? 0 : SETTLE_MS);
        settleRef.current = done;
        place(open ? 0 : width, still ? null : `${SETTLE_MS}ms ease-out`);
      },
    };
  };

  /** 옆에 놓인 패널: 손을 뗄 때 바꾼다. */
  const toggle = (panel: Panel, direction: SwipeDirection): Swipe => ({
    move: () => {},
    end: (to) => {
      if (to === direction) panel.setOpen(!panel.open);
    },
  });

  useSwipe(rootRef, (direction, target) => {
    if (settleRef.current) {
      settleRef.current();
      return null;
    }
    if (!enabled) return null;
    const root = rootRef.current;
    const drawer = () => root?.querySelector<HTMLElement>("[data-sidebar]") ?? null;
    const panel = () => root?.querySelector<HTMLElement>("[data-right-panel]") ?? null;
    const act = (which: Panel, side: SwipeDirection, find: () => HTMLElement | null) =>
      which.over ? drag(which, side, find) : toggle(which, direction);

    // 위에 떠 있는 것부터. 떠 있는 동안에는 어디를 밀어도 그것만 움직인다.
    if (sidebar.over && sidebar.open) return direction === "left" ? act(sidebar, "left", drawer) : null;
    if (right?.over && right.open) return direction === "right" ? act(right, "right", panel) : null;

    if (drawer()?.contains(target)) return direction === "left" && sidebar.open ? act(sidebar, "left", drawer) : null;
    if (panel()?.contains(target)) return direction === "right" && right ? act(right, "right", panel) : null;
    if (direction === "right") return sidebar.open ? null : act(sidebar, "left", drawer);
    return right && !right.open ? act(right, "right", panel) : null;
  });
}
