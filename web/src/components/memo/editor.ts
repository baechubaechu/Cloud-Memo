/**
 * CodeMirror 하이브리드 마크다운 에디터 — 공개 API 진입점.
 * 구현은 `editor*.ts` 모듈로 분리되어 있다.
 */

export {
  getLastDocCursor,
  isLastDocCursorExplicit,
  resetLastDocCursor,
} from "./editorGlobals";

export type { MemoEditorContext } from "./editorContext";
export {
  memoEditorContextExtension,
  getMemoEditorContext,
  createMemoEditorExtensions,
} from "./editorContext";

export { editorCursorTracker, editorCursorBackupSync } from "./editorCursor";

export { hybridMarkdownField } from "./editorDecorations";

export {
  applyInlineHighlight,
  ChecklistPrefixWidget,
  QuotePrefixWidget,
  WikilinkInlineWidget,
  RenderedMarkdownLineWidget,
} from "./editorWidgets";

export { editorMediaInputHandlers } from "./editorMediaInput";
export { editorMouseHandlers } from "./editorMouseHandlers";

export {
  editorEditKeymap,
  editorNavAndDeleteKeymap,
  editorListKeymap,
  editorQuoteEnterKeymap,
  editorUndoRedoKeymap,
} from "./editorKeymaps";

export { editorFormatExtension } from "./editorFormat";
export { editorRevealExtension } from "./editorReveal";
export { cmEditorVisualTheme, editorHighlight } from "./editorTheme";
export { editorBlockTheme } from "./editorBlockTheme";

export { isAttachmentLineText, removeWholeAttachmentLine } from "./editorAttachmentLine";
export { editorSearchPanel } from "./editorSearch";
export { readingExtension } from "./editorReading";
export { editorSelectionGuard } from "./editorSelectionGuard";
