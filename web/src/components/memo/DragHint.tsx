// 사이드바에서 노트나 폴더를 끄는 동안 커서 옆에 "무엇을 어디에 넣는지"를 보여 주는 안내.
// 브라우저가 그리는 끌기 그림은 끄는 중에 바꿀 수 없어서, 그것은 비우고(hideDragImage) 이것을 따로 띄운다.

import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { IconFiles } from "./Icons";

const GAP = 14;

/** 브라우저의 끌기 그림을 투명하게 한다. dragstart 안에서 부른다. */
export function hideDragImage(dataTransfer: DataTransfer): void {
  const blank = document.createElement("div");
  blank.className = "fixed left-0 top-0 h-px w-px opacity-0";
  document.body.appendChild(blank);
  dataTransfer.setDragImage(blank, 0, 0);
  window.setTimeout(() => blank.remove(), 0);
}

/** what 은 끄는 것("노트 30개"), where 는 지금 놓으면 일어날 일. 놓을 수 없는 자리면 null. */
export function DragHint({ what, where }: { what: string; where: string | null }) {
  const boxRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // 커서를 따라가는 동안 사이드바를 다시 그리지 않게 직접 옮긴다. 줄이 dragover 를 멈추므로 먼저 받는다.
    const follow = (ev: globalThis.DragEvent) => {
      const box = boxRef.current;
      if (!box) return;
      const x = Math.min(ev.clientX + GAP, window.innerWidth - box.offsetWidth - 4);
      const below = ev.clientY + GAP;
      const y = below + box.offsetHeight > window.innerHeight ? ev.clientY - GAP - box.offsetHeight : below;
      box.style.transform = `translate(${Math.max(4, x)}px, ${y}px)`;
      box.style.visibility = "visible";
    };
    window.addEventListener("dragover", follow, true);
    return () => window.removeEventListener("dragover", follow, true);
  }, []);
  // 사이드바 안에 두면 본문 아래에 깔린다.
  return createPortal(
    <div
      ref={boxRef}
      data-drag-hint
      style={{ visibility: "hidden" }}
      className="pointer-events-none fixed left-0 top-0 z-50 max-w-[280px] rounded-md bg-ink-900 px-2.5 py-1.5 text-[13px] leading-5 text-white shadow-lg"
    >
      <div className="flex items-center gap-1.5 font-semibold">
        <IconFiles size={14} className="shrink-0" />
        <span className="truncate">{what}</span>
      </div>
      {where ? <div className="truncate opacity-80">{where}</div> : null}
    </div>,
    document.body,
  );
}
