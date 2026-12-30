// 본문의 모양. 회색은 모두 글자색에서 옅게 만들어(color-mix) 어두운 화면에서도 따로 정하지 않아도 된다.
// 크기와 여백을 바꾸면 기존 손그림이 글과 어긋난다.
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { tags } from "@lezer/highlight";
import { EditorView } from "@codemirror/view";

const faint = (percent: number) => `color-mix(in srgb, currentColor ${percent}%, transparent)`;

export const liveTheme = EditorView.theme({
  "&.cm-editor .cm-scroller .cm-selectionLayer .cm-selectionBackground": {
    backgroundColor: "var(--memo-selection, #cfd0e8) !important",
    borderRadius: "2px",
  },

  /** 커서가 닿아 드러난 기호. */
  ".memo-symbol": { opacity: "0.45", fontWeight: "400" },
  ".memo-strong": { fontWeight: "bolder" },
  ".memo-em": { fontStyle: "italic" },
  ".memo-strike": { textDecoration: "line-through" },
  ".memo-underline": { textDecoration: "underline", textUnderlineOffset: "2px" },
  ".memo-mark": { backgroundColor: "var(--memo-highlight, rgba(250, 204, 21, 0.4))", borderRadius: "2px" },
  ".memo-sub": { verticalAlign: "sub", fontSize: "0.75em", lineHeight: "0" },
  ".memo-sup": { verticalAlign: "super", fontSize: "0.75em", lineHeight: "0" },
  ".memo-small": { fontSize: "0.85em" },
  ".memo-inline-code": {
    fontFamily: "var(--font-mono), ui-monospace, monospace",
    fontSize: "0.9em",
    padding: "0.125rem 0.25rem",
    borderRadius: "0.25rem",
    backgroundColor: faint(6),
  },
  ".memo-link": {
    color: "var(--memo-link, #0369a1)",
    textDecoration: "underline",
    textUnderlineOffset: "2px",
  },
  ".memo-link.memo-wikilink": { color: "var(--memo-wikilink, #4338ca)" },
  "[data-href], [data-link]": { cursor: "pointer" },

  // 글머리표: 원문의 `-` 는 투명하게 두고 그 위에 점을 그린다.
  ".memo-live-bullet": { position: "relative", color: "transparent" },
  ".memo-live-bullet::after": {
    content: '"•"',
    position: "absolute",
    right: "0.5em",
    top: "0",
    color: "rgb(var(--ink-900, 16 23 39))",
    opacity: "0.6",
  },
  ".cm-line.memo-live-check-line": {
    paddingLeft: "calc(var(--memo-depth) * 1.5em + 24px) !important",
    textIndent: "-24px",
  },
  ".memo-live-check": { display: "inline-block", width: "24px", height: "0", textIndent: "0", verticalAlign: "top" },
  ".memo-live-check button": {
    position: "relative",
    display: "grid",
    placeItems: "center",
    width: "16px",
    height: "16px",
    marginTop: "5px",
    border: "1px solid rgb(var(--ink-900, 16 23 39) / 0.3)",
    borderRadius: "0.25rem",
    fontSize: "11px",
    lineHeight: "1",
    color: "white",
    cursor: "pointer",
  },
  // 손가락으로 누르기 쉽게 네모보다 넓게 받는다.
  ".memo-live-check button::after": { content: '""', position: "absolute", inset: "-6px -8px -6px -10px" },
  ".memo-live-check button[aria-checked=true]": { backgroundColor: "#429479", borderColor: "#429479" },
  ".memo-checklist-text-checked": { color: `${faint(45)} !important` },

  ".cm-line.memo-live-quote": {
    borderLeft: `2px solid ${faint(22)}`,
    paddingLeft: "0.5rem !important",
    color: faint(75),
  },
  ".memo-live-rule": { display: "inline-flex", width: "100%", height: "1lh", alignItems: "center", verticalAlign: "top" },
  ".memo-live-rule::before": { content: '""', width: "100%", borderTop: `1px solid ${faint(16)}` },

  ".cm-line.memo-live-code": { position: "relative", backgroundColor: faint(4) },
  ".cm-line.memo-live-code.is-first": { borderRadius: "6px 6px 0 0" },
  ".cm-line.memo-live-code.is-last": { borderRadius: "0 0 6px 6px" },
  ".memo-live-fence, .memo-live-fence *": { color: "transparent !important" },
  ".cm-line.memo-live-code[data-language]::after": {
    content: "attr(data-language)",
    position: "absolute",
    right: "12px",
    top: "0",
    fontSize: "12px",
    opacity: "0.5",
  },

  ".memo-live-attachment:has(> .memo-image-block)": { display: "inline-block", maxWidth: "100%", verticalAlign: "top" },
  ".memo-live-attachment.is-line": { width: "100%" },
  ".memo-live-after-image .memo-image-block": { marginTop: "0" },

  // 제목 접기
  ".cm-line.memo-foldable": { position: "relative" },
  ".cm-line.memo-foldable::before": {
    content: '"▾"',
    position: "absolute",
    left: "-20px",
    width: "18px",
    textAlign: "center",
    fontSize: "13px",
    fontWeight: "400",
    // 글자는 작아도 제목 한 줄의 높이를 다 써야 화살표가 제목 가운데에 오고 어디를 눌러도 접힌다.
    lineHeight: "calc(1.125rem * 1.4)",
    opacity: "0",
    cursor: "pointer",
  },
  ".cm-line.memo-foldable.cm-heading-l1::before": { lineHeight: "calc(1.875rem * 1.25)" },
  ".cm-line.memo-foldable.cm-heading-l2::before": { lineHeight: "calc(1.5rem * 1.3)" },
  ".cm-line.memo-foldable.cm-heading-l3::before": { lineHeight: "calc(1.25rem * 1.35)" },
  ".cm-line.memo-foldable:hover::before": { opacity: "0.45" },
  ".cm-line.memo-foldable.is-folded::before": { content: '"▸"', opacity: "0.6" },
  "@media (hover: none)": { ".cm-line.memo-foldable:not(.is-folded)::before": { opacity: "0.3" } },
  "@media (hover: none) and (max-width: 767px)": { ".cm-line.memo-foldable::before": { left: "-16px", width: "16px" } },
  "&.cm-editor .cm-foldPlaceholder": {
    margin: "0 0.4em",
    padding: "0 0.5em",
    border: "none",
    borderRadius: "4px",
    color: "inherit",
    fontSize: "14px",
    lineHeight: "1",
    backgroundColor: faint(8),
  },

  // 표 칸 고치기
  ".memo-live-table": { userSelect: "auto" },
  ".memo-live-table th, .memo-live-table td": { minWidth: "3em", height: "34px" },
  ".memo-live-table .is-editing": { boxShadow: "inset 0 0 0 2px var(--memo-focus, #6366f1)" },
  ".memo-live-table .cm-editor": { fontWeight: "inherit", outline: "none !important" },
  ".memo-live-table .cm-editor .cm-scroller": {
    fontSize: "inherit !important",
    lineHeight: "inherit !important",
    userSelect: "text",
  },
  ".memo-live-table .cm-editor .cm-content": { minHeight: "0 !important", minWidth: "1ch", padding: "0 !important" },
  ".memo-table-tools": {
    display: "none",
    position: "absolute",
    right: "0",
    bottom: "100%",
    zIndex: "5",
    gap: "2px",
    padding: "2px",
    borderRadius: "8px",
    fontSize: "12px",
    lineHeight: "24px",
    color: "rgb(var(--ink-900, 16 23 39))",
    backgroundColor: "rgb(var(--surface, 255 255 255))",
    boxShadow: "0 1px 6px rgba(0, 0, 0, 0.18)",
  },
  ".memo-live-table.is-active .memo-table-tools": { display: "flex" },
  ".memo-table-tools button": { padding: "0 8px", borderRadius: "6px", whiteSpace: "nowrap" },
  ".memo-table-tools button:hover": { backgroundColor: faint(8) },
  "@media (pointer: coarse)": { ".memo-table-tools": { lineHeight: "36px", fontSize: "13px" } },
});

/** 코드 블록 안의 색. 어두운 화면의 값은 globals.css 의 `--code-…` 에 있다. 마크다운 서식은 liveLines 가 맡으므로 여기서는 정하지 않는다. */
export const liveCodeColors = syntaxHighlighting(
  HighlightStyle.define([
    { tag: [tags.keyword, tags.operatorKeyword, tags.modifier], color: "var(--code-708, #708)" },
    { tag: [tags.string, tags.special(tags.string), tags.regexp], color: "var(--code-a11, #a11)" },
    { tag: [tags.number, tags.bool, tags.null, tags.atom], color: "var(--code-164, #164)" },
    { tag: [tags.lineComment, tags.blockComment], color: "var(--code-940, #940)" },
    { tag: [tags.typeName, tags.className, tags.tagName, tags.propertyName], color: "var(--code-085, #085)" },
  ]),
);
