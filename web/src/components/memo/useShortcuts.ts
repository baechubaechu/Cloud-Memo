// 사용자가 정한 단축키(앱 명령, 노트 열기, 템플릿)를 듣고 실행한다. 정하는 창은 ./ShortcutManager.

import { useEffect, useRef } from "react";
import { enterShortcut, isComposingKey, templateShortcut } from "./templateShortcuts";

export type ShortcutAction = { shortcut: string | null | undefined; disabled?: boolean; run: () => void };

/** suspended: 다른 창이 떠 있어 단축키를 받지 않는 동안. */
export function useShortcuts(actions: ShortcutAction[], suspended: boolean) {
  const actionsRef = useRef(actions);
  actionsRef.current = actions;

  useEffect(() => {
    // 한글을 조합하는 중에 Shift+Enter 등을 누르면 그 키는 입력기가 글자를 확정하는 데 쓴다. 확정이
    // 끝난 뒤에 실행하고, 함께 들어오는 줄바꿈은 막는다.
    let armed: { shortcut: string; timer: number } | null = null;
    const find = (shortcut: string | null) =>
      shortcut ? actionsRef.current.find((action) => action.shortcut === shortcut) : undefined;
    const run = (shortcut: string) => {
      const action = find(shortcut);
      if (action && !action.disabled) action.run();
    };
    const disarm = () => { if (armed) window.clearTimeout(armed.timer); armed = null; };
    const fire = () => {
      const shortcut = armed?.shortcut;
      disarm();
      if (shortcut) run(shortcut);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (suspended || event.repeat || event.getModifierState("AltGraph")) return;
      if (isComposingKey(event)) {
        const shortcut = enterShortcut(event);
        if (!shortcut || !find(shortcut)) return;
        disarm();
        armed = { shortcut, timer: window.setTimeout(disarm, 1000) };
        return;
      }
      const shortcut = templateShortcut(event);
      if (!shortcut || !find(shortcut)) return;
      // 같은 키를 듣는 슬래시 메뉴·에디터가 줄을 바꾸거나 항목을 고르지 않게 여기서 끝낸다.
      event.preventDefault();
      event.stopImmediatePropagation();
      if (!armed) run(shortcut);
    };
    const onCompositionEnd = () => {
      if (!armed) return;
      window.clearTimeout(armed.timer);
      armed.timer = window.setTimeout(fire, 60);
    };
    const onBeforeInput = (event: InputEvent) => {
      if (armed && (event.inputType === "insertParagraph" || event.inputType === "insertLineBreak")) event.preventDefault();
    };
    document.addEventListener("keydown", onKeyDown, true);
    document.addEventListener("compositionend", onCompositionEnd, true);
    document.addEventListener("beforeinput", onBeforeInput, true);
    return () => {
      disarm();
      document.removeEventListener("keydown", onKeyDown, true);
      document.removeEventListener("compositionend", onCompositionEnd, true);
      document.removeEventListener("beforeinput", onBeforeInput, true);
    };
  }, [suspended]);
}
