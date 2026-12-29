// 새 에디터(라이브 프리뷰). 글자는 진짜 글자로 두고 마크다운 기호만 숨기므로, 커서와 선택과 방향키는
// CodeMirror 의 기본 동작이다. 켜고 끄는 스위치는 useLiveEditor.ts, 자세한 구조는 docs/EDITOR.md.
import type { Extension } from "@codemirror/state";
import { editingField, editingFocus } from "../editorDecorations";
import { noChecklist } from "../editorFormat";
import { attachmentLineGuard } from "./liveAttachments";
import { drawnBlockAt, liveBlocksField } from "./liveBlocks";
import { liveCursor } from "./liveCursor";
import { liveFold } from "./liveFold";
import { liveLines } from "./liveLines";
import { tableCellExtensions } from "./liveTable";
import { liveCodeColors, liveTheme } from "./liveTheme";

const lines = liveLines();
const cellLines = liveLines(true);

/** cell: 표 칸을 고칠 때도 필요한 확장 (노트 이동, 위키링크 자동완성). */
export function liveEditor(cell: Extension): Extension {
  return [
    editingField,
    editingFocus,
    liveBlocksField,
    // 접기 화살표와 표로 들어가는 처리가 줄의 마우스 처리보다 먼저다.
    liveFold,
    liveCursor,
    lines,
    attachmentLineGuard,
    tableCellExtensions.of([editingField, editingFocus, cellLines, noChecklist.of(() => true), cell]),
    noChecklist.of((state) => !!drawnBlockAt(state, state.selection.main.head)),
    liveTheme,
    liveCodeColors,
  ];
}
