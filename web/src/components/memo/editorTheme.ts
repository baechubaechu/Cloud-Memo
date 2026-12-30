import { HighlightStyle, defaultHighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { EditorView } from "@codemirror/view";

/** 본문의 글자 크기와 줄 간격. 인쇄(notePrint.ts)도 같은 것을 쓴다. */
export const EDITOR_CLASS =
  "[&_.cm-editor]:border-0 [&_.cm-editor]:bg-transparent [&_.cm-editor]:font-inherit [&_.cm-scroller]:text-[16px] [&_.cm-scroller]:leading-[26px] touch:[&_.cm-scroller]:leading-7 [&_.cm-content]:min-h-[58dvh] [&_.cm-content]:px-0 [&_.cm-content]:py-1";

/**
 * 고치는 줄의 마크다운 기호와 코드의 색. CodeMirror 기본값 그대로이고, 어두운 화면에서만
 * globals.css 의 `--code-<기본 색>` 이 덮어쓴다.
 */
export const editorHighlight = syntaxHighlighting(HighlightStyle.define(
  defaultHighlightStyle.specs.map((spec) =>
    typeof spec.color === "string" ? { ...spec, color: `var(--code-${spec.color.slice(1)}, ${spec.color})` } : spec),
));

export const cmEditorVisualTheme = EditorView.theme({
  "&.cm-editor": {
    backgroundColor: "transparent",
    fontFamily: "inherit",
  },
  "&.cm-editor.cm-focused": {
    outline: "none",
  },
  ".cm-scroller": {
    overflow: "visible",
    fontFamily: "inherit",
    lineHeight: "inherit",
  },
  ".cm-content, .cm-line": {
    fontFamily: "inherit",
  },
  ".cm-content": {
    caretColor: "var(--caret, black)",
  },
  ".cm-cursor, .cm-dropCursor": {
    borderLeftColor: "var(--caret, black)",
  },
  ".cm-line": {
    padding: "0 !important",
  },
  ".cm-heading-l1": {
    fontSize: "1.875rem",
    fontWeight: "600",
    lineHeight: "1.25",
  },
  ".cm-heading-l2": {
    fontSize: "1.5rem",
    fontWeight: "600",
    lineHeight: "1.3",
  },
  ".cm-heading-l3": {
    fontSize: "1.25rem",
    fontWeight: "600",
    lineHeight: "1.35",
  },
  ".cm-heading-l4": {
    fontSize: "1.125rem",
    fontWeight: "600",
    lineHeight: "1.4",
  },
  /* margin 은 CodeMirror 의 높이 계산에 잡히지 않아 padding 으로 띄운다. */
  ".cm-line.memo-heading-gap, .memo-heading-gap": {
    paddingTop: "0.6em !important",
  },
  /* 목록: 표시는 왼쪽 여백 안에, 본문은 줄이 넘어가도 같은 위치에서 시작한다. */
  ".cm-line.memo-list-line, .memo-list-line": {
    paddingLeft: "var(--memo-list-indent) !important",
    textIndent: "calc(var(--memo-list-indent) * -1)",
  },
  ".memo-list-prefix": {
    display: "inline-block",
    boxSizing: "border-box",
    width: "var(--memo-list-indent)",
    paddingRight: "0.5em",
    textIndent: "0",
    textAlign: "right",
    whiteSpace: "pre",
    color: "rgb(var(--ink-900, 15 23 42) / 0.6)",
  },
  ".cm-line.memo-quote-line": {
    borderLeft: "3px solid rgb(var(--ink-900, 15 17 28) / 0.2)",
    paddingLeft: "0.6rem !important",
    color: "rgb(var(--ink-900, 15 17 28) / 0.78)",
    fontStyle: "italic",
  },
  ".memo-quote-prefix": {
    display: "inline-block",
    width: "0",
    overflow: "hidden",
  },
  ".cm-header, .cm-formatting-header": {
    textDecoration: "none !important",
    borderBottom: "none !important",
  },
  ".cm-line.cm-heading-l1, .cm-line.cm-heading-l1 *": {
    textDecoration: "none !important",
    borderBottom: "none !important",
    boxShadow: "none !important",
  },
  ".cm-line.cm-heading-l2, .cm-line.cm-heading-l2 *": {
    textDecoration: "none !important",
    borderBottom: "none !important",
    boxShadow: "none !important",
  },
  ".cm-line.cm-heading-l3, .cm-line.cm-heading-l3 *": {
    textDecoration: "none !important",
    borderBottom: "none !important",
    boxShadow: "none !important",
  },
  ".cm-line.cm-heading-l4, .cm-line.cm-heading-l4 *": {
    textDecoration: "none !important",
    borderBottom: "none !important",
    boxShadow: "none !important",
  },
  ".cm-content:focus-visible": {
    outline: "none",
  },
  ".cm-activeLine": {
    backgroundColor: "transparent",
  },
  ".cm-activeLineGutter": {
    backgroundColor: "transparent",
  },
  ".cm-selectionBackground": {
    backgroundColor: "transparent !important",
  },
  ".cm-focused .cm-selectionBackground": {
    backgroundColor: "transparent !important",
  },
  ".memo-selection": {
    backgroundColor: "var(--memo-selection)",
    borderRadius: "2px",
  },
  ".memo-checklist-text-checked": {
    textDecoration: "line-through",
    color: "rgb(var(--ink-900, 15 23 42) / 0.45)",
  },
  ".memo-checklist-prefix": {
    userSelect: "none",
  },
  ".memo-image-toolbar": {
    display: "none",
  },
  ".memo-image-resize-handle": {
    display: "none",
  },
  ".memo-image-remove": {
    display: "none",
  },
  ".memo-image-block.is-selected .memo-image-toolbar": {
    display: "inline-flex",
  },
  ".memo-image-block.is-selected .memo-image-resize-handle": {
    display: "block",
  },
  ".memo-image-block.is-selected .memo-image-remove": {
    display: "grid",
  },
  ".memo-image-block.is-selected": {
    outline: "2px solid #6366f1",
    outlineOffset: "2px",
    borderRadius: "0.5rem",
  },

  /* 위키링크 `[[` 자동완성 — CommandPalette.tsx 와 동일 톤(rounded-2xl, ink, 제목/설명 세로 스택) */
  ".cm-tooltip-autocomplete.memo-wikilink-completion": {
    borderRadius: "1rem",
    border: "1px solid rgb(var(--ink-900, 16 23 39) / 0.12)",
    backgroundColor: "rgb(var(--surface, 255 255 255))",
    boxShadow:
      "0 25px 50px -12px rgba(11, 16, 32, 0.18), 0 12px 24px -8px rgba(11, 16, 32, 0.1)",
    fontFamily:
      '"Pretendard Variable", "Pretendard", var(--font-ui), -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Noto Sans KR", "Apple SD Gothic Neo", sans-serif',
    WebkitFontSmoothing: "antialiased",
    minWidth: "20rem",
    maxWidth: "min(36rem, 94vw)",
    overflow: "hidden",
  },
  ".cm-tooltip-autocomplete.memo-wikilink-completion ul": {
    fontFamily: "inherit",
    margin: "0",
    padding: "0.5rem",
    listStyle: "none",
    maxHeight: "min(50vh, 22rem)",
    overflowY: "auto",
    scrollbarWidth: "thin",
    scrollbarColor: "rgb(var(--ink-900, 15 23 42) / 0.22) transparent",
  },
  ".cm-tooltip-autocomplete.memo-wikilink-completion ul::-webkit-scrollbar": {
    width: "8px",
  },
  ".cm-tooltip-autocomplete.memo-wikilink-completion ul::-webkit-scrollbar-thumb": {
    backgroundColor: "rgb(var(--ink-900, 15 23 42) / 0.22)",
    borderRadius: "9999px",
  },
  /* 팔레트 버튼과 같이: 세로로 제목 → 부가설명(기존 노트 등), 시원한 줄간격 */
  ".cm-tooltip-autocomplete.memo-wikilink-completion li": {
    margin: "0",
    padding: "0.7rem 0.75rem",
    borderRadius: "0.75rem",
    cursor: "pointer",
    display: "flex",
    flexDirection: "column",
    alignItems: "stretch",
    justifyContent: "center",
    gap: "0.45rem",
    color: "rgb(var(--ink-900, 16 23 39))",
    lineHeight: "1.5",
    minHeight: "3.5rem",
  },
  ".cm-tooltip-autocomplete.memo-wikilink-completion li:hover": {
    backgroundColor: "var(--menu-hover, rgb(249 250 251))",
  },
  /* 선택 = 색이 아니라 회색만 진하게 (의미 구분은 명도) */
  ".cm-tooltip-autocomplete.memo-wikilink-completion li[aria-selected]": {
    backgroundColor: "var(--menu-active, rgb(229 231 235))",
    color: "rgb(var(--ink-900, 16 23 39))",
    boxShadow: "inset 0 0 0 1px rgb(var(--ink-900, 16 23 39) / 0.1)",
  },
  ".cm-tooltip-autocomplete.memo-wikilink-completion li.memo-wikilink-completion-new": {
    boxShadow: "inset 3px 0 0 0 rgb(var(--ink-900, 16 23 39) / 0.22)",
    paddingLeft: "0.85rem",
  },
  ".cm-tooltip-autocomplete.memo-wikilink-completion li.memo-wikilink-completion-new[aria-selected]": {
    boxShadow:
      "inset 3px 0 0 0 rgb(var(--ink-900, 16 23 39) / 0.35), inset 0 0 0 1px rgb(var(--ink-900, 16 23 39) / 0.1)",
  },
  /* CommandPalette 명령 제목: text-[14px] font-semibold text-ink-900 */
  ".cm-tooltip-autocomplete.memo-wikilink-completion .cm-completionLabel": {
    display: "block",
    fontSize: "14px",
    fontWeight: "600",
    fontStyle: "normal",
    letterSpacing: "0",
    lineHeight: "1.45",
    color: "rgb(var(--ink-900, 16 23 39))",
    width: "100%",
    fontFamily: "inherit",
    fontSynthesis: "none",
  },
  /* CM 기본 .cm-completionDetail { fontStyle: italic } 를 꼭 덮어써서 본문과 같은 산세리프로 통일 */
  ".cm-tooltip-autocomplete.memo-wikilink-completion .cm-completionDetail": {
    display: "block",
    fontSize: "12px",
    fontWeight: "400",
    fontStyle: "normal",
    lineHeight: "1.5",
    color: "rgb(var(--ink-900, 16 23 39) / 0.45)",
    width: "100%",
    marginLeft: "0",
    whiteSpace: "normal",
    wordBreak: "break-word",
    overflowWrap: "anywhere",
    fontFamily: "inherit",
    fontSynthesis: "none",
  },
  ".cm-tooltip-autocomplete.memo-wikilink-completion li[aria-selected] .cm-completionLabel": {
    color: "rgb(var(--ink-900, 16 23 39))",
  },
  ".cm-tooltip-autocomplete.memo-wikilink-completion li[aria-selected] .cm-completionDetail": {
    color: "rgb(var(--ink-900, 16 23 39) / 0.52)",
  },
  ".cm-tooltip-autocomplete.memo-wikilink-completion .cm-completionMatchedText": {
    color: "rgb(var(--ink-900, 16 23 39) / 0.72)",
    fontWeight: "700",
    textDecoration: "underline",
    textUnderlineOffset: "2px",
  },
  ".cm-tooltip-autocomplete.memo-wikilink-completion li[aria-selected] .cm-completionMatchedText": {
    color: "rgb(var(--ink-900, 16 23 39) / 0.88)",
    textDecoration: "underline",
    textUnderlineOffset: "2px",
  },
  ".cm-tooltip-autocomplete.memo-wikilink-completion .cm-tooltip.cm-completionInfo": {
    borderRadius: "0.75rem",
    border: "1px solid rgb(var(--ink-900, 16 23 39) / 0.12)",
    backgroundColor: "rgb(var(--surface, 255 255 255))",
    padding: "0.65rem 0.85rem",
    fontSize: "12px",
    lineHeight: "1.5",
    color: "rgb(var(--ink-900, 16 23 39) / 0.75)",
    fontFamily: "inherit",
    boxShadow: "0 12px 24px -8px rgba(11, 16, 32, 0.12)",
  },
});
