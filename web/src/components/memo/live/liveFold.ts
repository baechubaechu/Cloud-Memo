// 제목 접기. 제목 왼쪽의 화살표를 누르면 다음 같은 단계의 제목 앞까지 접힌다. 접은 상태는 저장하지 않는다.
//
// 화살표는 줄의 ::before 로 그린다. 제목 앞에 위젯을 끼우면 제목 맨 앞에서 한글을 조합할 때 글자가 끊길 수 있다.
import { codeFolding, foldEffect, foldedRanges, unfoldEffect } from "@codemirror/language";
import type { EditorState, Extension, Text } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { blocksOf } from "../editorDecorations";

const levels = new WeakMap<Text, number[]>();

/** 줄마다 제목 단계(1~6). 제목이 아니면 0. */
function headingLevels(doc: Text): number[] {
  let out = levels.get(doc);
  if (out) return out;
  out = [];
  for (const text of doc.iterLines()) out.push(/^(#{1,6})\s+\S/.exec(text)?.[1].length ?? 0);
  for (const block of blocksOf(doc)) out.fill(0, block.fromLine - 1, block.toLine);
  levels.set(doc, out);
  return out;
}

export function canFold(state: EditorState, line: number): boolean {
  const all = headingLevels(state.doc);
  const own = all[line - 1];
  if (!own || line >= all.length) return false;
  return !(all[line] > 0 && all[line] <= own);
}

function sectionEnd(state: EditorState, line: number): number {
  const all = headingLevels(state.doc);
  let last = line;
  while (last < all.length && !(all[last] > 0 && all[last] <= all[line - 1])) last += 1;
  return state.doc.line(last).to;
}

export function isFolded(state: EditorState, lineEnd: number): boolean {
  let found = false;
  foldedRanges(state).between(lineEnd, lineEnd, (from) => {
    if (from === lineEnd) found = true;
  });
  return found;
}

function toggle(view: EditorView, pos: number): boolean {
  const { state } = view;
  const line = state.doc.lineAt(pos);
  if (!canFold(state, line.number)) return false;
  let open: { from: number; to: number } | null = null;
  foldedRanges(state).between(line.to, line.to, (from, to) => {
    if (from === line.to) open = { from, to };
  });
  if (open) view.dispatch({ effects: unfoldEffect.of(open) });
  else {
    const to = sectionEnd(state, line.number);
    const { head } = state.selection.main;
    view.dispatch({
      effects: foldEffect.of({ from: line.to, to }),
      // 접힌 글 안에 커서가 남으면 바로 다시 펼쳐진다.
      ...(head > line.to && head <= to ? { selection: { anchor: line.to } } : {}),
    });
  }
  return true;
}

export const liveFold: Extension = [
  codeFolding({ placeholderText: "…" }),
  EditorView.domEventHandlers({
    mousedown(ev, view) {
      const line = (ev.target as HTMLElement).closest<HTMLElement>(".memo-foldable");
      if (!line || ev.button !== 0 || ev.clientX >= line.getBoundingClientRect().left) return false;
      ev.preventDefault();
      return toggle(view, view.posAtDOM(line));
    },
  }),
];
