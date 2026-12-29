// 본문의 한 자리로 가기: 검색에서 찾은 곳, 목차의 제목, 백링크·할 일의 줄. 찾은 단어는 잠깐 색을 입힌다.
// 본문을 어떻게 그리는지와 상관없이 문서 위치만 쓴다.

import { StateEffect, StateField, type Text } from "@codemirror/state";
import { Decoration, EditorView, type DecorationSet } from "@codemirror/view";
import { matchRanges } from "./searchText";

const FLASH_MS = 2500;
const setFound = StateEffect.define<{ from: number; to: number } | null>();

const foundField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, tr) {
    for (const effect of tr.effects) {
      if (!effect.is(setFound)) continue;
      return effect.value ? Decoration.set(Decoration.mark({ class: "memo-found" }).range(effect.value.from, effect.value.to)) : Decoration.none;
    }
    return tr.docChanged ? value.map(tr.changes) : value;
  },
  provide: (field) => EditorView.decorations.from(field),
});

export const editorRevealExtension = [
  foundField,
  EditorView.baseTheme({
    ".memo-found": { backgroundColor: "var(--memo-found, rgba(250, 204, 21, 0.5))", borderRadius: "2px" },
  }),
];

/** 그 줄에서 needle 을 찾는다. 그 사이 글이 바뀌었으면 가장 가까운 줄에서. 없으면 null. */
export function findNear(doc: Text, lineNumber: number, needle: string): { from: number; to: number } | null {
  if (!needle) return null;
  for (let away = 0; away < doc.lines; away += 1) {
    for (const n of away ? [lineNumber - away, lineNumber + away] : [lineNumber]) {
      if (n < 1 || n > doc.lines) continue;
      const line = doc.line(n);
      const hit = matchRanges(line.text, needle)[0];
      if (hit) return { from: line.from + hit[0], to: line.from + hit[1] };
    }
  }
  return null;
}

/** lineIndex(0부터) 줄로 가서 캐럿을 둔다. needle 을 주면 그 단어 뒤에 두고 잠깐 강조한다. */
export function revealLine(view: EditorView, lineIndex: number, { needle = "", top = false }: { needle?: string; top?: boolean } = {}): void {
  const { doc } = view.state;
  const lineNumber = Math.min(Math.max(1, lineIndex + 1), doc.lines);
  const found = findNear(doc, lineNumber, needle);
  const anchor = found?.to ?? doc.line(lineNumber).to;
  // 포커스를 먼저 준다. 그려진 표 같은 블록은 쓰는 중일 때만 원문으로 바뀌어 찾은 단어를 보일 수 있다.
  view.focus();
  view.dispatch({
    selection: { anchor },
    effects: [setFound.of(found), EditorView.scrollIntoView(found?.from ?? doc.line(lineNumber).from, { y: top ? "start" : "center", yMargin: 24 })],
  });
  if (!found) return;
  const { dom } = view;
  window.setTimeout(() => {
    if (dom.isConnected) view.dispatch({ effects: setFound.of(null) });
  }, FLASH_MS);
}
