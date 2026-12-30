// 읽기 상태: 옛 에디터의 그린 줄을 그대로 쓰되 커서가 있는 줄도 그리고, 입력을 받지 않는다. 새 에디터를 쓰는 중에도 같다.
// 할 일 체크는 옵시디언의 읽기 화면처럼 된다. 동기화나 버전 되돌리기처럼 앱이 바꾸는 것은 막지 않는다.

import { EditorState, Facet, type Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";

export const readingFacet = Facet.define<boolean, boolean>({ combine: (values) => values.some(Boolean) });

const HIDDEN = { display: "none !important" };

export const readingExtension: Extension = [
  readingFacet.of(true),
  EditorState.readOnly.of(true),
  EditorView.editable.of(false),
  // 고른 글을 복사하고 Ctrl+F 를 쓰려면 포커스를 받아야 한다.
  EditorView.contentAttributes.of({ tabindex: "0", "aria-readonly": "true" }),
  // 고칠 수 없는 본문에서는 브라우저의 복사가 에디터까지 오지 않는다.
  EditorView.domEventHandlers({
    keydown(ev, view) {
      if (ev.code !== "KeyC" || !(ev.ctrlKey || ev.metaKey) || ev.altKey || ev.shiftKey) return false;
      const { from, to } = view.state.selection.main;
      if (from === to) return false;
      ev.preventDefault();
      void navigator.clipboard?.writeText(view.state.sliceDoc(from, to)).catch(() => undefined);
      return true;
    },
  }),
  EditorView.theme({
    ".cm-content": { outline: "none" },
    ".cm-cursorLayer": HIDDEN,
    ".memo-image-toolbar, .memo-image-remove, .memo-image-resize-handle, .memo-block-edit": HIDDEN,
  }),
];
