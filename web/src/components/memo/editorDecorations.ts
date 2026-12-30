import { StateEffect, StateField, type Range, type Text } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView } from "@codemirror/view";
import {
  headingLevelClass,
  isWikilinkEditPosition,
  listIndent,
  parseAttachmentLine,
  parseChecklistLine,
  parseListLine,
  parseQuoteLine,
  parseWikilinks,
} from "./markdown";
import {
  ChecklistPrefixWidget,
  QuotePrefixWidget,
  RenderedMarkdownLineWidget,
  WikilinkInlineWidget,
} from "./editorWidgets";
import { MarkdownBlockWidget } from "./editorBlockWidgets";
import { readingFacet } from "./editorReading";
import { findWhen } from "./todoWhen";
import { findMarkdownBlocks, type MarkdownBlock } from "./markdownBlocks";

const setEditing = StateEffect.define<boolean>();

/**
 * 본문을 쓰는 중인지. 노트를 막 열면 커서가 맨 앞에 있어서, 이것이 없으면 첫머리의 속성이나 표가
 * 늘 원문으로 보인다. 다른 창에 다녀오거나 본문 안의 접는 블록을 누를 때는 그대로 둔다.
 */
export const editingField = StateField.define<boolean>({
  create: () => false,
  update(value, tr) {
    if (tr.state.facet(readingFacet)) return false;
    for (const effect of tr.effects) if (effect.is(setEditing)) return effect.value;
    return value;
  },
});

export const editingFocus = EditorView.focusChangeEffect.of((_state, focusing) =>
  !focusing && document.activeElement?.closest(".cm-content") ? null : setEditing.of(focusing),
);

/** 커서만 움직일 때는 본문이 같으므로 다시 찾지 않는다. */
const blockCache = new WeakMap<Text, MarkdownBlock[]>();

export function blocksOf(doc: Text): MarkdownBlock[] {
  let blocks = blockCache.get(doc);
  if (!blocks) {
    blocks = findMarkdownBlocks(doc.toString().split("\n"));
    blockCache.set(doc, blocks);
  }
  return blocks;
}

/** 할 일의 날짜 표시(`@1/10`)에 색을 입힌다. 글자와 폭은 그대로다. */
export function whenMarks(text: string, from: number): Range<Decoration>[] {
  return findWhen(text).map((tag) => Decoration.mark({ class: "memo-when" }).range(from + tag.from, from + tag.to));
}

function buildHybridDecorations(state: EditorView["state"]): DecorationSet {
  const reading = state.facet(readingFacet);
  const activeLineNo = reading ? -1 : state.doc.lineAt(state.selection.main.head).number;
  const selMain = state.selection.main;
  const selFrom = Math.min(selMain.from, selMain.to);
  const selTo = Math.max(selMain.from, selMain.to);
  const hasRangeSelection = selFrom !== selTo;
  const lineDecos: Range<Decoration>[] = [];
  const markDecos: Range<Decoration>[] = [];
  const blockDecos: Range<Decoration>[] = [];
  const editing = !reading && state.field(editingField);
  const blocks = blocksOf(state.doc);
  let nextBlock = 0;
  for (let i = 1; i <= state.doc.lines; i += 1) {
    const line = state.doc.line(i);
    const block = blocks[nextBlock];
    if (block?.fromLine === i) {
      nextBlock += 1;
      const from = line.from;
      const to = state.doc.line(block.toLine).to;
      const inside = (pos: number) => pos >= from && pos <= to;
      // 전체 선택처럼 블록을 통째로 덮은 선택은 그린 채로 색만 입힌다.
      const covered = hasRangeSelection && selFrom <= from && selTo >= to;
      const showSource = editing && (inside(selMain.head) || (inside(selMain.anchor) && !covered));
      if (!showSource) {
        const selected = hasRangeSelection && selTo > from && selFrom < to;
        blockDecos.push(
          Decoration.replace({
            block: true,
            widget: new MarkdownBlockWidget(block.kind, state.doc.sliceString(from, to), selected),
          }).range(from, to),
        );
      } else {
        for (let n = i; n <= block.toLine; n += 1) {
          const source = state.doc.line(n);
          if (block.kind === "code") lineDecos.push(Decoration.line({ class: "memo-code-source" }).range(source.from));
          const markFrom = Math.max(source.from, selFrom);
          const markTo = Math.min(source.to, selTo);
          if (markTo > markFrom) markDecos.push(Decoration.mark({ class: "memo-selection" }).range(markFrom, markTo));
        }
      }
      i = block.toLine;
      continue;
    }
    const isAttachment = parseAttachmentLine(line.text) !== null;
    if (i === activeLineNo && !isAttachment) {
      const activeChecklist = parseChecklistLine(line.text);
      if (activeChecklist) {
        const prefixEnd = line.from + activeChecklist.textOffset;
        markDecos.push(
          Decoration.replace({
            widget: new ChecklistPrefixWidget(
              activeChecklist.checked,
              line.from + activeChecklist.stateOffset,
            ),
          }).range(line.from, prefixEnd),
        );
        if (activeChecklist.checked && line.to > prefixEnd) {
          markDecos.push(
            Decoration.mark({ class: "memo-checklist-text-checked" }).range(prefixEnd, line.to),
          );
        }
        else if (!activeChecklist.checked) markDecos.push(...whenMarks(activeChecklist.text, prefixEnd));
        if (hasRangeSelection) {
          const overlapFrom = Math.max(prefixEnd, selFrom);
          const overlapTo = Math.min(line.to, selTo);
          if (overlapTo > overlapFrom) {
            markDecos.push(
              Decoration.mark({ class: "memo-selection" }).range(overlapFrom, overlapTo),
            );
          }
        }
        continue;
      }
      const headingCls = headingLevelClass(line.text);
      if (headingCls) {
        lineDecos.push(Decoration.line({ class: i > 1 ? `${headingCls} memo-heading-gap` : headingCls }).range(line.from));
      }
      const activeQuote = parseQuoteLine(line.text);
      if (activeQuote) {
        lineDecos.push(Decoration.line({ class: "memo-quote-line" }).range(line.from));
        const prefixEnd = line.from + activeQuote.prefixLen;
        markDecos.push(
          Decoration.replace({ widget: new QuotePrefixWidget() }).range(line.from, prefixEnd),
        );
      }
      const activeList = parseListLine(line.text);
      if (activeList) {
        lineDecos.push(
          Decoration.line({
            class: "memo-list-line",
            attributes: { style: `--memo-list-indent: ${listIndent(activeList)}` },
          }).range(line.from),
        );
        const prefixEnd = line.from + activeList.prefixLen;
        // 선택 표시를 겹쳐 두면 폭이 고정된 prefix 가 둘로 쪼개지므로 한 표시로 합친다.
        const prefixSelected = hasRangeSelection && selTo > line.from && selFrom < prefixEnd;
        markDecos.push(
          Decoration.mark({
            class: `memo-list-prefix${prefixSelected ? " memo-selection" : ""}`,
          }).range(line.from, prefixEnd),
        );
        markDecos.push(...whenMarks(activeList.text, prefixEnd));
      }
      for (const link of parseWikilinks(line.text)) {
        const linkFrom = line.from + link.from;
        const linkTo = line.from + link.to;
        const cursorInside = selMain.empty && isWikilinkEditPosition(line.text, link, selMain.head - line.from);
        const selectionOverlaps = hasRangeSelection && selTo > linkFrom && selFrom < linkTo;
        if (cursorInside || selectionOverlaps) continue;
        markDecos.push(
          Decoration.replace({ widget: new WikilinkInlineWidget(link.title) }).range(linkFrom, linkTo),
        );
      }
      if (hasRangeSelection) {
        const activePrefixEnd = line.from + (activeQuote?.prefixLen ?? activeList?.prefixLen ?? 0);
        const overlapFrom = Math.max(activePrefixEnd, selFrom);
        const overlapTo = Math.min(line.to, selTo);
        if (overlapTo > overlapFrom) {
          markDecos.push(
            Decoration.mark({ class: "memo-selection" }).range(overlapFrom, overlapTo),
          );
        }
      }
      continue;
    }
    let highlightFrom = 0;
    let highlightTo = 0;
    if (hasRangeSelection) {
      const overlapFrom = Math.max(line.from, selFrom);
      const overlapTo = Math.min(line.to, selTo);
      if (overlapTo > overlapFrom) {
        highlightFrom = overlapFrom - line.from;
        highlightTo = overlapTo - line.from;
      }
    }
    blockDecos.push(
      Decoration.replace({
        block: true,
        widget: new RenderedMarkdownLineWidget(line.text, line.from, highlightFrom, highlightTo),
      }).range(line.from, line.to),
    );
  }
  return Decoration.set([...lineDecos, ...markDecos, ...blockDecos], true);
}

export const hybridMarkdownField = StateField.define<DecorationSet>({
  create(state) {
    return buildHybridDecorations(state);
  },
  update(deco, tr) {
    if (
      tr.docChanged ||
      tr.selection ||
      tr.startState.field(editingField) !== tr.state.field(editingField) ||
      tr.startState.facet(readingFacet) !== tr.state.facet(readingFacet)
    )
      return buildHybridDecorations(tr.state);
    return deco;
  },
  provide: (f) => [editingField, editingFocus, EditorView.decorations.from(f)],
});
