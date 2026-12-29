// 그려진 링크를 눌렀을 때. 그냥 누르면 지금 탭, Ctrl·Cmd 를 누르고 누르거나 가운데 버튼으로 누르면 새 탭.
import type { EditorView } from "@codemirror/view";
import { getMemoEditorContext } from "../editorContext";

export function linkAt(ev: MouseEvent): HTMLElement | null {
  return (ev.target as HTMLElement | null)?.closest?.<HTMLElement>("[data-href], [data-link]") ?? null;
}

export function openLiveLink(view: EditorView, ev: MouseEvent): boolean {
  if (ev.button > 1) return false;
  const el = linkAt(ev);
  if (!el) return false;
  ev.preventDefault();
  if (el.dataset.link) {
    getMemoEditorContext(view)?.navigateLink(el.dataset.link, ev.button === 1 || ev.ctrlKey || ev.metaKey);
    return true;
  }
  const a = document.createElement("a");
  a.href = el.dataset.href ?? "";
  a.target = "_blank";
  a.rel = "noreferrer";
  // 편집 영역 안의 링크는 브라우저가 열지 않고, Windows·안드로이드 앱은 새 창 요청을 받아 바깥 브라우저로 넘긴다.
  document.body.append(a);
  a.click();
  a.remove();
  return true;
}
