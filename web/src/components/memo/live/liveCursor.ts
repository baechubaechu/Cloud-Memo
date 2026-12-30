// 커서가 블록과 만나는 자리: 표 안으로 들어가면 칸을 고치고, 글 끝의 블록 아래를 누르면 새 줄을 만든다.
import { foldedRanges } from "@codemirror/language";
import { type EditorState, EditorSelection, type Extension, Prec } from "@codemirror/state";
import { EditorView, keymap, ViewPlugin, type ViewUpdate } from "@codemirror/view";
import { parseChecklistLine, parseListLine, parseQuoteLine } from "../markdown";
import { drawnBlockAt, liveBlocksField } from "./liveBlocks";
import { tableControllerOf } from "./liveTable";

function drawnTableAt(state: EditorState, pos: number) {
  const block = drawnBlockAt(state, pos);
  return block?.block.kind === "table" ? block : null;
}

/** 본문 커서가 그려진 표 안에 놓이면(방향키, 줄 이동, 텍스트 넣기) 그 칸으로 들어간다. */
const enterTable = ViewPlugin.fromClass(
  class {
    constructor(private readonly view: EditorView) {}

    update(update: ViewUpdate): void {
      if (!update.selectionSet && !update.focusChanged && !update.docChanged) return;
      if (this.wanted()) window.requestAnimationFrame(() => this.enter());
    }

    private wanted(): boolean {
      const { state } = this.view;
      return this.view.hasFocus && state.selection.main.empty && !!drawnTableAt(state, state.selection.main.head);
    }

    private enter(): void {
      const { view } = this;
      if (!view.dom.isConnected || !this.wanted()) return;
      const { head } = view.state.selection.main;
      const table = drawnTableAt(view.state, head);
      if (!table) return;
      for (const dom of view.contentDOM.querySelectorAll<HTMLElement>(".memo-live-table")) {
        if (view.posAtDOM(dom) === table.from) {
          tableControllerOf(dom)?.editAt(head);
          return;
        }
      }
    }
  },
);

/** ↑↓ 는 그려진 블록을 건너뛰지 않는다. 표는 가까운 줄의 칸으로 들어가고, 속성과 접는 블록은 원문이 펼쳐진다. */
function vertical(view: EditorView, forward: boolean): boolean {
  const { state } = view;
  const { main } = state.selection;
  if (!main.empty) return false;
  const moved = view.moveVertically(main, forward).head;
  const [low, high] = forward ? [main.head, moved] : [moved, main.head];
  let near: { from: number; to: number } | null = null;
  state.field(liveBlocksField).deco.between(low, high, (from, to) => {
    if (from <= main.head && to >= main.head) return;
    let folded = false;
    foldedRanges(state).between(from, to, (a, b) => {
      if (a <= from && b >= to) folded = true;
    });
    if (!folded && !(forward && near)) near = { from, to };
  });
  if (!near) return false;
  const { from, to } = near as { from: number; to: number };
  view.dispatch({ selection: { anchor: forward ? from : state.doc.lineAt(to).from }, scrollIntoView: true });
  return true;
}

const below = EditorView.domEventHandlers({
  mousedown(ev, view) {
    if (ev.button !== 0 || ev.target !== view.contentDOM || view.state.readOnly) return false;
    const { state } = view;
    if (!drawnBlockAt(state, state.doc.length)) return false;
    const last = view.contentDOM.lastElementChild;
    if (!last || ev.clientY <= last.getBoundingClientRect().bottom) return false;
    ev.preventDefault();
    view.dispatch({ changes: { from: state.doc.length, insert: "\n" }, selection: { anchor: state.doc.length + 1 }, scrollIntoView: true });
    view.focus();
    return true;
  },
});

/** Home 은 목록·체크박스 기호 뒤, 글이 시작하는 자리로 간다. 거기서 한 번 더 누르면 줄 맨 앞으로 간다. */
function home(view: EditorView, extend: boolean): boolean {
  const { main } = view.state.selection;
  const line = view.state.doc.lineAt(main.head);
  const check = parseChecklistLine(line.text);
  const start = line.from + (check?.textOffset ?? parseListLine(line.text)?.prefixLen ?? parseQuoteLine(line.text)?.prefixLen ?? 0);
  if (start === line.from || main.head === start) return false;
  const moved = view.moveToLineBoundary(main, false).head;
  if (moved > start) return false;
  view.dispatch({ selection: extend ? EditorSelection.range(main.anchor, start) : EditorSelection.cursor(start), scrollIntoView: true });
  return true;
}

export const liveCursor: Extension = [
  enterTable,
  below,
  // 기본 방향키보다 먼저 봐야 한다. 자동완성 목록의 방향키는 이보다 더 먼저다.
  Prec.high(keymap.of([
    { key: "ArrowDown", run: (view) => vertical(view, true) },
    { key: "ArrowUp", run: (view) => vertical(view, false) },
    { key: "Home", run: (view) => home(view, false), shift: (view) => home(view, true) },
  ])),
];
