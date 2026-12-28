// 직접 그리는 창의 공통 동작: 열리면 포커스를 받고, Esc 로 닫고, 닫히면 있던 곳으로 포커스를 돌려준다.

import { useEffect, useRef, type RefObject } from "react";

/** blocked 인 동안(저장 중이거나 위에 확인 창이 떠 있을 때)은 Esc 를 받지 않는다. */
export function useModalDialog(onClose: () => void, blocked: boolean, focus?: RefObject<HTMLElement | null>) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const state = useRef({ onClose, blocked });
  state.current = { onClose, blocked };

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    (focus?.current ?? dialogRef.current)?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing || state.current.blocked) return;
      event.preventDefault();
      event.stopPropagation();
      state.current.onClose();
    };
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      previous?.focus();
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  return dialogRef;
}
