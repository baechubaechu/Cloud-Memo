import { EditorView } from "@codemirror/view";
import { getMemoEditorContext } from "./editorContext";

function collectFilesFromTransfer(dt: DataTransfer | null): File[] {
  if (!dt) return [];
  const out: File[] = [];
  if (dt.items && dt.items.length > 0) {
    for (let i = 0; i < dt.items.length; i += 1) {
      const it = dt.items[i];
      if (it.kind === "file") {
        const f = it.getAsFile();
        if (f) out.push(f);
      }
    }
  }
  if (out.length === 0 && dt.files && dt.files.length > 0) {
    for (let i = 0; i < dt.files.length; i += 1) out.push(dt.files[i]);
  }
  return out;
}

/** 붙여넣은 파일은 캐럿 자리에 넣는다. 본문과 표 칸이 함께 쓴다. */
export const editorMediaInputHandlers = EditorView.domEventHandlers({
  paste(ev, view) {
    const files = collectFilesFromTransfer(ev.clipboardData);
    if (files.length === 0) return false;
    ev.preventDefault();
    ev.stopPropagation();
    const ctx = getMemoEditorContext(view);
    for (const f of files) ctx?.insertFile(f);
    return true;
  },
  // 끌어다 놓은 파일은 본문을 감싼 칸(WorkbenchEditor)이 놓은 자리에 넣는다. CodeMirror 가 파일을 글로 읽어 넣는 것만 막는다.
  drop: (ev) => collectFilesFromTransfer(ev.dataTransfer).length > 0,
});
