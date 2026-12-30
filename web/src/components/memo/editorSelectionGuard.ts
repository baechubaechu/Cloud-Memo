import { EditorState, type Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";

/**
 * 여러 줄을 고른 선택이 저절로 풀리지 않게 한다. 줄을 통째로 그리는 옛 에디터에서만 쓴다.
 *
 * 그린 줄은 고칠 수 없는 요소라서, 선택이 그런 줄에서 시작하면 브라우저는 자기 선택을 커서 둘레의 원문으로 보이는 줄 안으로 줄인다.
 * CodeMirror 가 화면을 다시 재다가 그 줄어든 선택을 사용자가 고른 것으로 읽어 들이면 선택이 풀린다.
 * 키나 터치 없이, 커서는 그대로인데 반대쪽 끝만 커서 쪽으로 당겨진 변경이 그것이다.
 */
export function editorSelectionGuard(): Extension {
  let inKey = false;
  let lastTouch = 0;
  return [
    EditorView.domEventObservers({
      keydown() {
        inKey = true;
        queueMicrotask(() => (inKey = false));
      },
      touchstart() {
        lastTouch = Date.now();
      },
      touchend() {
        lastTouch = Date.now();
      },
    }),
    EditorState.transactionFilter.of((tr) => {
      if (!tr.selection || tr.docChanged || inKey || !tr.isUserEvent("select") || tr.isUserEvent("select.pointer")) return tr;
      if (Date.now() - lastTouch < 1000) return tr;
      const before = tr.startState.selection.main;
      const after = tr.selection.main;
      const line = tr.startState.doc.lineAt(before.head);
      const severalLines = before.anchor < line.from || before.anchor > line.to;
      const shrunk = after.head === before.head && after.from >= before.from && after.to <= before.to && !after.eq(before);
      return severalLines && shrunk ? [] : tr;
    }),
  ];
}
