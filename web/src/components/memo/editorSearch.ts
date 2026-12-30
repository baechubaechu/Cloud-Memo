// 노트에서 찾기(Ctrl+F) 막대의 우리말 이름과 모양.

import { EditorState, type Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";

export const editorSearchPanel: Extension = [
  EditorState.phrases.of({
    Find: "찾기",
    Replace: "바꿀 말",
    next: "다음",
    previous: "이전",
    all: "모두 고르기",
    "match case": "대소문자 구분",
    regexp: "정규식",
    "by word": "단어 단위",
    replace: "바꾸기",
    "replace all": "모두 바꾸기",
    close: "닫기",
  }),
  EditorView.theme({
    ".cm-panels": { backgroundColor: "transparent", color: "inherit", zIndex: "20" },
    ".cm-panels-bottom": { borderTop: "none" },
    ".cm-panel.cm-search": {
      margin: "0 0 8px",
      padding: "8px 32px 6px 10px",
      borderRadius: "8px",
      border: "1px solid rgb(var(--ink-900, 16 23 39) / 0.12)",
      backgroundColor: "rgb(var(--surface, 255 255 255))",
      boxShadow: "0 4px 16px rgb(0 0 0 / 0.14)",
      fontSize: "13px",
      lineHeight: "1.5",
    },
    ".cm-panel.cm-search label": { fontSize: "12px", display: "inline-flex", alignItems: "center", gap: "4px", marginRight: "8px" },
    ".cm-panel.cm-search input[type=checkbox]": { margin: "0" },
    ".cm-panel.cm-search .cm-textfield": {
      padding: "3px 8px",
      fontSize: "13px",
      borderRadius: "6px",
      border: "1px solid rgb(var(--ink-900, 16 23 39) / 0.18)",
      backgroundColor: "transparent",
      color: "inherit",
    },
    ".cm-panel.cm-search .cm-button": {
      padding: "3px 10px",
      fontSize: "12px",
      borderRadius: "6px",
      border: "none",
      backgroundImage: "none",
      backgroundColor: "rgb(var(--ink-900, 16 23 39) / 0.08)",
      color: "inherit",
    },
    ".cm-panel.cm-search .cm-button:hover": { backgroundColor: "rgb(var(--ink-900, 16 23 39) / 0.14)" },
    ".cm-panel.cm-search [name=close]": { top: "6px", right: "8px", width: "24px", height: "24px", fontSize: "18px", color: "inherit" },
  }),
];
