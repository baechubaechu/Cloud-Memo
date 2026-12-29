// 본문 캐럿 위치에 텍스트·첨부 마커를 넣는 함수들. Workbench 에서 분리.
//
// 캐럿 위치 결정 규칙(아래 우선순위):
//   1) 호출부가 위치를 정해 준 경우(끌어다 놓기) 그대로 따른다.
//   2) 본문에 포커스가 살아 있으면 view.state.selection 을 그대로 쓴다.
//      (=화면에서 깜빡이는 캐럿)
//   3) 본문에서 한 번이라도 사용자가 명시적으로 캐럿을 둔 적이 있으면
//      그 마지막 위치(__lastDocCursor) 를 쓴다.
//   4) 위 조건 다 아니면(예: 새 노트 열자마자 툴바 버튼만 누른 경우)
//      문서 끝에 append. 예전엔 이 경우에도 0(=최상단) 으로 박혀버려서
//      "이미지 위치가 항상 최상단" 처럼 보였음.

import type { EditorView } from "@codemirror/view";
import { drawnBlockAt } from "./live/liveBlocks";
import { getLastDocCursor, isLastDocCursorExplicit } from "./editorGlobals";

function chooseInsertPos(view: EditorView, at?: number): number {
  const doc = view.state.doc;
  let chosen: number;
  if (at !== undefined) chosen = at;
  else if (view.hasFocus) chosen = view.state.selection.main.from;
  else if (isLastDocCursorExplicit()) chosen = getLastDocCursor();
  else chosen = doc.length;
  return Math.min(Math.max(0, chosen), doc.length);
}

/** 그려진 표나 접는 블록 한가운데면 그 블록 끝. 줄을 나누는 글을 안에 넣으면 블록이 깨진다. */
function outsideBlock(view: EditorView, pos: number): number {
  return drawnBlockAt(view.state, pos)?.to ?? pos;
}

function insertAt(view: EditorView, pos: number, insertText: string): void {
  view.dispatch({
    changes: { from: pos, to: pos, insert: insertText },
    selection: { anchor: pos + insertText.length },
    scrollIntoView: true,
  });
  view.focus();
}

/** 캐럿 위치에 첨부 마커를 한 줄로 넣는다 (줄 중간이면 앞에서 줄을 바꾼다). */
export function insertMarkerAtCursor(view: EditorView | null, marker: string, at?: number): boolean {
  if (!view) return false;
  const pos = outsideBlock(view, chooseInsertPos(view, at));
  const atLineStart = pos === view.state.doc.lineAt(pos).from;
  insertAt(view, pos, `${atLineStart ? "" : "\n"}${marker}\n`);
  return true;
}

/** 캐럿 위치에 텍스트를 그대로 넣는다. */
export function insertTextAtCursor(view: EditorView | null, insertText: string): boolean {
  if (!view) return false;
  const pos = chooseInsertPos(view);
  const end = insertText.includes("\n") ? outsideBlock(view, pos) : pos;
  insertAt(view, end, end === pos ? insertText : `\n${insertText}`);
  return true;
}

/** 템플릿을 넣을 자리. 고른 글이 있으면 그 범위. */
export function templateInsertRange(view: EditorView): { from: number; to: number } {
  const { from, to } = view.state.selection.main;
  if (from !== to) return { from, to };
  const pos = chooseInsertPos(view);
  return { from: pos, to: pos };
}

/** from~to 를 템플릿 결과로 바꾸고, 템플릿이 정한 자리(없으면 끝)에 캐럿을 둔다. */
export function insertTemplateText(view: EditorView, from: number, to: number, text: string, cursor: number | null): void {
  const length = view.state.doc.length;
  const asked = Math.min(from, length);
  const start = text.includes("\n") && from === to ? outsideBlock(view, asked) : asked;
  const lead = start === asked ? "" : "\n";
  view.dispatch({
    changes: { from: start, to: Math.min(Math.max(to, start), length), insert: lead + text },
    selection: { anchor: start + lead.length + (cursor ?? text.length) },
    scrollIntoView: true,
  });
}

/** 업로드한 첨부를 본문에 넣을 마커. 이미지·오디오는 미리보기로 그려진다. */
export function buildAttachmentMarker(att: { id: string; original_filename: string; kind?: string }): string {
  const safeName = att.original_filename.replaceAll("]", "").replaceAll("[", "");
  if (att.kind === "image") return `![${safeName}](attachment://${att.id})`;
  if (att.kind === "audio") return `![audio:${safeName}](attachment://${att.id})`;
  return `[${safeName}](attachment://${att.id})`;
}
