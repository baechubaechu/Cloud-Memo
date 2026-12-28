type KeyInfo = Pick<KeyboardEvent, "ctrlKey" | "metaKey" | "altKey" | "shiftKey" | "code" | "isComposing" | "keyCode">;

export function isComposingKey(event: Pick<KeyboardEvent, "isComposing" | "keyCode">): boolean {
  return event.isComposing || event.keyCode === 229;
}

/** Shift·Ctrl·Alt 와 함께 누른 Enter. 한글 조합 중이어도 알아본다 (조합이 끝난 뒤 실행하기 위해). */
export function enterShortcut(event: KeyInfo): string | null {
  if (event.code !== "Enter" && event.code !== "NumpadEnter") return null;
  const modifiers = `${event.ctrlKey || event.metaKey ? "Mod+" : ""}${event.altKey ? "Alt+" : ""}${event.shiftKey ? "Shift+" : ""}`;
  return modifiers ? `${modifiers}Enter` : null;
}

/** 템플릿·명령·노트에 정할 수 있는 단축키: Ctrl/Cmd+Alt(+Shift)+글자·숫자, 또는 Shift·Ctrl·Alt+Enter. */
export function templateShortcut(event: KeyInfo): string | null {
  if (isComposingKey(event)) return null;
  const enter = enterShortcut(event);
  if (enter) return enter;
  if (!(event.ctrlKey || event.metaKey) || !event.altKey) return null;
  if (!/^(Key[A-Z]|Digit[0-9])$/.test(event.code)) return null;
  return `Mod+Alt+${event.shiftKey ? "Shift+" : ""}${event.code}`;
}

export function shortcutLabel(shortcut: string | null): string {
  return shortcut?.replace("Mod", "Ctrl/Cmd").replace(/Key|Digit/g, "") ?? "";
}

/** "오늘 노트 열기" 명령의 id. 오늘 노트 템플릿이 있으면 그 템플릿의 단축키가 이 명령의 단축키다. */
export const TODAY_COMMAND = "today-note";
