// 여러 줄을 한 덩어리로 바꿔 그리는 블록: 표, 속성, HTML 접는 블록. 줄 높이를 바꾸므로 StateField 여야 한다.
// 코드 블록과 구분선은 진짜 글자 그대로 두고 줄에 꾸밈만 입힌다 (liveLines.ts).
import { StateField, type EditorState, type Range } from "@codemirror/state";
import { Decoration, EditorView, type DecorationSet } from "@codemirror/view";
import { MarkdownBlockWidget } from "../editorBlockWidgets";
import { blocksOf, editingField } from "../editorDecorations";
import type { MarkdownBlock } from "../markdownBlocks";
import { refreshLive, showTableSource } from "./liveEffects";
import { LiveTableWidget } from "./liveTable";

type LiveBlocks = {
  deco: DecorationSet;
  /** 원문으로 보이는 표 안의 위치. */
  source: number | null;
};

export type BlockRange = { from: number; to: number; block: MarkdownBlock };

function rangeOf(state: EditorState, block: MarkdownBlock): BlockRange {
  return { from: state.doc.line(block.fromLine).from, to: state.doc.line(block.toLine).to, block };
}

function build(state: EditorState, source: number | null): LiveBlocks {
  const { main } = state.selection;
  const editing = state.field(editingField);
  const decos: Range<Decoration>[] = [];
  let kept: number | null = null;
  for (const block of blocksOf(state.doc)) {
    if (block.kind === "code" || block.kind === "rule") continue;
    const { from, to } = rangeOf(state, block);
    const inside = main.from >= from && main.to <= to;
    // 찾기로 고른 글처럼 블록 안의 일부만 고른 때는 원문에서 보여 준다.
    const partly = inside && !main.empty && !(main.from === from && main.to === to);
    let raw: boolean;
    if (block.kind === "table") {
      raw = partly || (inside && source !== null && source >= from && source <= to);
      if (raw && source !== null && source >= from && source <= to) kept = from;
    } else {
      raw = partly || (editing && inside && main.empty);
    }
    if (raw) continue;
    const text = state.doc.sliceString(from, to);
    const selected = !main.empty && main.to > from && main.from < to;
    decos.push(
      Decoration.replace({
        block: true,
        widget: block.kind === "table" ? new LiveTableWidget(text, selected) : new MarkdownBlockWidget(block.kind, text, selected),
      }).range(from, to),
    );
  }
  return { deco: Decoration.set(decos), source: kept };
}

export const liveBlocksField = StateField.define<LiveBlocks>({
  create: (state) => build(state, null),
  update(value, tr) {
    let source = value.source === null ? null : tr.changes.mapPos(value.source, 1);
    let asked = false;
    for (const effect of tr.effects) {
      if (effect.is(showTableSource)) {
        source = effect.value;
        asked = true;
      } else if (effect.is(refreshLive)) asked = true;
    }
    if (!asked && !tr.docChanged && !tr.selection && tr.startState.field(editingField) === tr.state.field(editingField)) return value;
    // 한글 조합 중에는 그리는 모양을 바꾸지 않는다. 조합이 끝나면 다음 갱신에서 맞춰진다.
    if (tr.docChanged && tr.isUserEvent("input.type.compose")) return { deco: value.deco.map(tr.changes), source };
    return build(tr.state, source);
  },
  provide: (f) => EditorView.decorations.from(f, (value) => value.deco),
});

/** pos 를 덮고 있는, 위젯으로 그려진 블록. 새 에디터가 꺼져 있으면 늘 null. */
export function drawnBlockAt(state: EditorState, pos: number): BlockRange | null {
  const field = state.field(liveBlocksField, false);
  if (!field) return null;
  let found = false;
  field.deco.between(pos, pos, () => {
    found = true;
    return false;
  });
  if (!found) return null;
  for (const block of blocksOf(state.doc)) {
    const range = rangeOf(state, block);
    if (pos >= range.from && pos <= range.to) return range;
  }
  return null;
}
