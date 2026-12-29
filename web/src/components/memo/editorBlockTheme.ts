import { EditorView } from "@codemirror/view";

const LINE = "rgb(var(--ink-900, 15 23 42) / 0.14)";
const MONO = 'ui-monospace, SFMono-Regular, Consolas, "Liberation Mono", "Pretendard Variable", monospace';

/**
 * 표, 코드 블록, 구분선, 속성, HTML 블록의 모양 (editorBlockWidgets.ts).
 * 코드 블록·구분선·속성은 원문과 줄 높이를 맞춰, 고칠 때 아래 글과 그림이 밀리지 않게 한다.
 */
export const editorBlockTheme = EditorView.theme({
  ".memo-block": {
    position: "relative",
    whiteSpace: "normal",
    color: "rgb(var(--ink-900, 16 23 39))",
    cursor: "text",
    userSelect: "none",
  },
  ".memo-block.is-selected": { backgroundColor: "var(--memo-selection)", borderRadius: "2px" },
  ".memo-block a[href]": { color: "rgb(var(--text-sky-700, 3 105 161))", textDecoration: "underline", textUnderlineOffset: "2px", cursor: "pointer" },
  ".memo-block a.memo-wikilink": { color: "rgb(var(--text-indigo-700, 67 56 202))" },

  ".memo-table-scroll": { overflowX: "auto", padding: "4px 0" },
  ".memo-block table": { borderCollapse: "collapse", fontSize: "15px", lineHeight: "1.55" },
  ".memo-block th, .memo-block td": {
    border: `1px solid ${LINE}`,
    padding: "5px 10px",
    textAlign: "left",
    verticalAlign: "top",
    wordBreak: "keep-all",
    overflowWrap: "break-word",
  },
  ".memo-block th": { fontWeight: "600", backgroundColor: "rgb(var(--ink-900, 15 23 42) / 0.035)" },

  ".memo-rule": { height: "1lh", display: "flex", alignItems: "center" },
  ".memo-rule::before": { content: '""', width: "100%", borderTop: `1px solid ${LINE}` },

  ".memo-code": {
    fontFamily: MONO,
    fontSize: "0.875em",
    lineHeight: "inherit",
    backgroundColor: "rgb(var(--ink-900, 15 23 42) / 0.04)",
    borderRadius: "6px",
    padding: "0 12px 1lh",
  },
  ".memo-code-language": {
    height: "1lh",
    textAlign: "right",
    fontSize: "12px",
    color: "rgb(var(--ink-900, 15 23 42) / 0.45)",
    userSelect: "none",
  },
  ".memo-code-line": { whiteSpace: "break-spaces", overflowWrap: "anywhere" },
  ".cm-line.memo-code-source": {
    fontFamily: MONO,
    fontSize: "0.875em",
    padding: "0 12px !important",
    backgroundColor: "rgb(var(--ink-900, 15 23 42) / 0.04)",
  },

  ".memo-properties": { paddingBottom: "1lh", fontSize: "14px" },
  ".memo-properties-title": { height: "1lh", fontSize: "12px", fontWeight: "600", color: "rgb(var(--ink-900, 15 23 42) / 0.45)" },
  ".memo-property": { display: "flex", gap: "12px" },
  ".memo-property-key": {
    flex: "0 0 8em",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    color: "rgb(var(--ink-900, 15 23 42) / 0.55)",
  },
  ".memo-property-value": { flex: "1", minWidth: "0", overflowWrap: "anywhere" },
  ".memo-property-chip": { backgroundColor: "rgb(var(--ink-900, 15 23 42) / 0.06)", borderRadius: "4px", padding: "1px 6px" },

  ".memo-block-html": { cursor: "auto", userSelect: "text", outline: "none" },
  ".memo-block-html summary": { cursor: "pointer", padding: "4px 2.5em 4px 0" },
  ".memo-block-html details > :not(summary)": { paddingLeft: "1.1em" },
  ".memo-block-html ul, .memo-block-html ol": { paddingLeft: "1.5em" },
  ".memo-block-html ul": { listStyle: "disc" },
  ".memo-block-html ol": { listStyle: "decimal" },
  ".memo-block-html strong, .memo-block-html b": { fontWeight: "600" },
  ".memo-block-html h1, .memo-block-html h2, .memo-block-html h3": { fontWeight: "600", fontSize: "1.25em" },
  ".memo-block-html h4, .memo-block-html h5, .memo-block-html h6": { fontWeight: "600" },
  ".memo-block-html blockquote": { borderLeft: `3px solid ${LINE}`, paddingLeft: "0.6rem" },
  ".memo-block-html pre": { fontFamily: MONO, fontSize: "0.875em", whiteSpace: "pre-wrap" },
  ".memo-block-edit": {
    position: "absolute",
    top: "3px",
    right: "0",
    padding: "0 6px",
    height: "26px",
    fontFamily: MONO,
    fontSize: "12px",
    lineHeight: "26px",
    borderRadius: "5px",
    color: "rgb(var(--ink-900, 15 23 42) / 0.5)",
    opacity: "0",
  },
  ".memo-block-edit:hover": { backgroundColor: "rgb(var(--ink-900, 15 23 42) / 0.07)" },
  ".memo-block:hover > .memo-block-edit, .memo-block-edit:focus-visible": { opacity: "1" },
  "@media (hover: none)": { ".memo-block-edit": { opacity: "1", padding: "0 12px" } },
});
