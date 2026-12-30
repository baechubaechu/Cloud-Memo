// 표. 칸을 누르면 그 칸만 작은 에디터가 되고, 친 글은 바로 본문 원문에 들어간다.
//
// 칸을 고치는 동안에는 바깥 에디터가 표를 새로 만들지 않고(updateDOM) 다른 칸만 맞춘다. 고치는 칸의 DOM 을
// 건드리면 한글 조합이 끊긴다. 되돌리기는 바깥 에디터의 기록 하나로 한다.
import { defaultKeymap, redo, undo } from "@codemirror/commands";
import { openSearchPanel } from "@codemirror/search";
import { EditorSelection, EditorState, Facet, Prec, Transaction, type Extension } from "@codemirror/state";
import { drawSelection, EditorView, keymap, WidgetType } from "@codemirror/view";
import { syncCursorFromView } from "../editorGlobals";
import { tableAligns } from "../markdownBlocks";
import { renderInline } from "./inlineSyntax";
import { openLiveLink } from "./liveLinks";
import { cellSource, insertColumn, insertRow, removeColumn, removeRow, rowCells, withCell } from "./tableSource";
import { showTableSource } from "./liveEffects";

/** 칸 에디터에도 넣을 확장 (서식 그리기, 위키링크 자동완성, 노트 이동). */
export const tableCellExtensions = Facet.define<Extension, Extension>({ combine: (values) => values.slice() });

type Cell = { el: HTMLElement; text: string };
type Active = { row: number; col: number; editor: EditorView };
export type CellPlace = "start" | "end" | { x: number; y: number };

const controllers = new WeakMap<HTMLElement, LiveTable>();

export function tableControllerOf(dom: HTMLElement): LiveTable | undefined {
  return controllers.get(dom);
}

/** 두 글의 다른 부분만. */
function difference(before: string, after: string): { from: number; to: number; insert: string } {
  const max = Math.min(before.length, after.length);
  let start = 0;
  while (start < max && before[start] === after[start]) start += 1;
  let end = 0;
  while (end < max - start && before[before.length - 1 - end] === after[after.length - 1 - end]) end += 1;
  return { from: start, to: before.length - end, insert: after.slice(start, after.length - end) };
}

class LiveTable {
  readonly dom: HTMLElement;
  private readonly head = document.createElement("thead");
  private readonly body = document.createElement("tbody");
  private lines: string[] = [];
  /** 0 은 머리글, 그 뒤는 본문 줄. */
  private cells: Cell[][] = [];
  private active: Active | null = null;
  private syncing = false;

  constructor(private readonly view: EditorView, source: string) {
    this.dom = document.createElement("div");
    this.dom.className = "memo-block memo-block-table memo-live-table";
    this.dom.contentEditable = "false";
    const scroll = document.createElement("div");
    scroll.className = "memo-table-scroll";
    const table = document.createElement("table");
    table.append(this.head, this.body);
    scroll.append(table);
    this.dom.append(scroll, this.toolbar());
    this.dom.addEventListener("mousedown", (ev) => this.onMouseDown(ev));
    this.dom.addEventListener("click", (ev) => this.onClick(ev));
    this.dom.addEventListener("auxclick", (ev) => this.onClick(ev));
    controllers.set(this.dom, this);
    this.render(source);
  }

  get columns(): number {
    return this.cells[0]?.length ?? 0;
  }

  /** 원문에서 줄 번호. 1 은 `|---|` 줄이다. */
  private lineOf(row: number): number {
    return row === 0 ? 0 : row + 1;
  }

  render(source: string): void {
    this.lines = source.split("\n");
    const aligns = tableAligns(this.lines[1]);
    const rows = this.lines.filter((_, i) => i !== 1);
    if (this.active && (this.active.row >= rows.length || this.active.col >= aligns.length)) this.close();
    rows.forEach((line, r) => {
      const parent = r === 0 ? this.head : this.body;
      const at = r === 0 ? 0 : r - 1;
      let tr = parent.children[at] as HTMLElement | undefined;
      if (!tr) parent.append((tr = document.createElement("tr")));
      const row = (this.cells[r] ??= []);
      rowCells(line, aligns.length).forEach(({ text }, c) => {
        let cell = row[c];
        if (!cell) {
          cell = { el: document.createElement(r === 0 ? "th" : "td"), text: "\0" };
          cell.el.dataset.row = String(r);
          cell.el.dataset.col = String(c);
          tr.append(cell.el);
          row[c] = cell;
        }
        cell.el.style.textAlign = aligns[c] ?? "";
        if (cell.text === text) return;
        cell.text = text;
        if (this.isActive(r, c)) this.pushToEditor(text);
        else this.draw(cell);
      });
      row.splice(aligns.length).forEach((cell) => cell.el.remove());
    });
    this.cells.splice(rows.length).forEach((row) => row[0]?.el.parentElement?.remove());
  }

  private isActive(row: number, col: number): boolean {
    return this.active?.row === row && this.active.col === col;
  }

  private draw(cell: Cell): void {
    cell.el.replaceChildren(renderInline(cell.text, { cell: true }));
  }

  /** 되돌리기나 다른 기기의 수정으로 고치던 칸이 바뀌었을 때. */
  private pushToEditor(text: string): void {
    const editor = this.active?.editor;
    if (!editor || this.syncing || editor.composing) return;
    const now = editor.state.doc.toString();
    if (now.trim() === text) return;
    this.syncing = true;
    editor.dispatch({ changes: difference(now, text), annotations: Transaction.remote.of(true) });
    this.syncing = false;
  }

  private from(): number {
    return this.view.posAtDOM(this.dom);
  }

  /** 칸 에디터의 글과 커서를 본문에 옮긴다. */
  private pullFromEditor(docChanged: boolean, event: string | undefined): void {
    const { active, view } = this;
    if (!active || this.syncing) return;
    const doc = view.state.doc;
    const line = doc.line(doc.lineAt(this.from()).number + this.lineOf(active.row));
    const typed = active.editor.state.doc.toString();
    const text = typed.trim();
    this.syncing = true;
    try {
      const spec: Parameters<EditorView["dispatch"]>[0] = {};
      let next = line.text;
      if (docChanged && this.cells[active.row][active.col].text !== text) {
        next = withCell(line.text, active.col, this.columns, text);
        const change = difference(line.text, next);
        spec.changes = { ...change, from: line.from + change.from, to: line.from + change.to };
        // 조합 중에도 표는 이 자리에서 맞춰지므로 보통 입력으로 기록한다.
        spec.userEvent = event?.startsWith("input.type") ? "input.type" : event ?? "input";
      }
      const cell = rowCells(next, this.columns)[active.col];
      const lead = next.slice(cell.start, cell.end).length - next.slice(cell.start, cell.end).trimStart().length;
      const typedLead = typed.length - typed.trimStart().length;
      const head = Math.max(0, Math.min(text.length, active.editor.state.selection.main.head - typedLead));
      const anchor = line.from + (cell.start < 0 ? next.length : cell.start + (text ? lead : Math.min(1, cell.end - cell.start)) + head);
      if (spec.changes || view.state.selection.main.head !== anchor || !view.state.selection.main.empty) {
        view.dispatch({ ...spec, selection: { anchor } });
      }
    } finally {
      this.syncing = false;
    }
  }

  /** 본문의 위치가 가리키는 칸을 고치기 시작한다. */
  editAt(pos: number): void {
    const doc = this.view.state.doc;
    const line = doc.lineAt(pos);
    const offset = Math.max(0, line.number - doc.lineAt(this.from()).number);
    const row = Math.min(this.cells.length - 1, offset <= 1 ? 0 : offset - 1);
    const cells = rowCells(this.lines[this.lineOf(row)], this.columns);
    let col = cells.findIndex((c) => c.start >= 0 && pos - line.from <= c.end);
    if (col < 0) col = this.columns - 1;
    const cell = cells[col];
    const lead = cell.start < 0 ? 0 : cell.start + (line.text.slice(cell.start, cell.end).length - line.text.slice(cell.start, cell.end).trimStart().length);
    this.edit(row, col, pos === doc.lineAt(this.from()).from ? "start" : { at: Math.max(0, pos - line.from - lead) });
  }

  edit(row: number, col: number, place: CellPlace | { at: number } = "end"): void {
    const cell = this.cells[row]?.[col];
    if (!cell || this.view.state.readOnly) return;
    if (!this.isActive(row, col)) {
      this.close();
      cell.el.replaceChildren();
      cell.el.classList.add("is-editing");
      const editor = new EditorView({
        parent: cell.el,
        state: EditorState.create({
          doc: cell.text,
          selection: { anchor: cell.text.length },
          extensions: [this.cellKeys(), keymap.of(defaultKeymap), this.cellRules(), drawSelection(), EditorView.lineWrapping, this.view.state.facet(tableCellExtensions)],
        }),
      });
      this.active = { row, col, editor };
      this.dom.classList.add("is-active");
    }
    const { editor } = this.active!;
    const length = editor.state.doc.length;
    let at = length;
    if (place === "start") at = 0;
    else if (typeof place === "object") at = "at" in place ? Math.min(place.at, length) : editor.posAtCoords(place, false);
    editor.focus();
    editor.dispatch({ selection: { anchor: at } });
    this.pullFromEditor(false, undefined);
    // 툴바로 넣는 그림이나 템플릿이 이 칸을 기준으로 들어가게 한다.
    syncCursorFromView(this.view, true);
    cell.el.scrollIntoView({ block: "nearest", inline: "nearest" });
    this.view.requestMeasure();
  }

  /** 고치던 칸을 다시 그린다. */
  close(): void {
    const { active } = this;
    if (!active) return;
    this.active = null;
    this.dom.classList.remove("is-active");
    const cell = this.cells[active.row]?.[active.col];
    active.editor.destroy();
    if (cell) {
      cell.el.classList.remove("is-editing");
      this.draw(cell);
    }
    this.view.requestMeasure();
  }

  /** 표 바깥으로 커서를 옮긴다. 표가 글의 처음이나 끝이면 빈 줄을 만든다. */
  private leave(forward: boolean): boolean {
    const { view } = this;
    const from = this.from();
    const to = from + this.lines.join("\n").length;
    this.close();
    if (forward) {
      const last = to >= view.state.doc.length;
      view.dispatch({ ...(last ? { changes: { from: to, insert: "\n" } } : {}), selection: { anchor: to + 1 }, scrollIntoView: true });
    } else {
      view.dispatch({ ...(from === 0 ? { changes: { from: 0, insert: "\n" } } : {}), selection: { anchor: Math.max(0, from - 1) }, scrollIntoView: true });
    }
    view.focus();
    return true;
  }

  /** 다음 칸(±1). 마지막 칸 다음은 새 줄을 만든다. */
  private step(by: 1 | -1): boolean {
    if (!this.active) return false;
    const next = this.active.row * this.columns + this.active.col + by;
    if (next < 0) return this.leave(false);
    if (next >= this.cells.length * this.columns) this.addRow(this.cells.length - 1);
    this.edit(Math.floor(next / this.columns), next % this.columns);
    return true;
  }

  private moveRow(by: 1 | -1, place: CellPlace = "end"): boolean {
    if (!this.active) return false;
    const { row, col } = this.active;
    if (row + by < 0 || row + by >= this.cells.length) return this.leave(by > 0);
    this.edit(row + by, col, place);
    return true;
  }

  private replaceLines(lines: string[]): void {
    const from = this.from();
    const before = this.lines.join("\n");
    this.close();
    const change = difference(before, lines.join("\n"));
    this.view.dispatch({
      changes: { ...change, from: from + change.from, to: from + change.to },
      selection: { anchor: from },
      userEvent: "input.table",
    });
  }

  private addRow(after: number): void {
    this.replaceLines(insertRow(this.lines, this.lineOf(after) + (after === 0 ? 2 : 1), this.columns));
  }

  private toolbar(): HTMLElement {
    const bar = document.createElement("div");
    bar.className = "memo-table-tools";
    const button = (text: string, title: string, run: (active: Active) => void) => {
      const el = document.createElement("button");
      el.type = "button";
      el.textContent = text;
      el.title = title;
      el.setAttribute("aria-label", title);
      el.addEventListener("click", (ev) => {
        ev.stopPropagation();
        if (this.active) run(this.active);
      });
      bar.append(el);
    };
    button("행 추가", "아래에 행 추가", ({ row, col }) => {
      this.addRow(row);
      this.edit(row + 1, col);
    });
    button("열 추가", "오른쪽에 열 추가", ({ row, col }) => {
      this.replaceLines(insertColumn(this.lines, col + 1, this.columns));
      this.edit(row, col + 1);
    });
    button("행 삭제", "이 행 지우기 (머리글은 지울 수 없음)", ({ row, col }) => {
      if (row === 0) return;
      this.replaceLines(removeRow(this.lines, this.lineOf(row)));
      this.edit(Math.min(row, this.cells.length - 1), col);
    });
    button("열 삭제", "이 열 지우기", ({ row, col }) => {
      if (this.columns <= 1) return;
      this.replaceLines(removeColumn(this.lines, col, this.columns));
      this.edit(row, Math.min(col, this.columns - 1));
    });
    button("</>", "표 원문 고치기", () => {
      const from = this.from();
      this.close();
      this.view.dispatch({ effects: showTableSource.of(from), selection: { anchor: from } });
      this.view.focus();
    });
    bar.addEventListener("mousedown", (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
    });
    return bar;
  }

  private onMouseDown(ev: MouseEvent): void {
    const target = ev.target as HTMLElement;
    if (this.active?.editor.dom.contains(target)) return;
    if (target.closest("[data-href], [data-link]")) {
      ev.preventDefault();
      return;
    }
    const el = target.closest<HTMLElement>("th, td");
    if (!el) {
      // 넓은 표의 가로 스크롤 막대는 그대로 둔다. 표 오른쪽 빈 곳은 표를 벗어나지 않는다.
      if (!target.classList.contains("memo-table-scroll")) ev.preventDefault();
      return;
    }
    if (ev.button !== 0 || this.view.state.readOnly) return;
    ev.preventDefault();
    this.edit(Number(el.dataset.row), Number(el.dataset.col), { x: ev.clientX, y: ev.clientY });
  }

  private onClick(ev: MouseEvent): void {
    if (this.active?.editor.dom.contains(ev.target as Node)) return;
    if (openLiveLink(this.view, ev)) ev.stopPropagation();
  }

  private cellRules(): Extension {
    return [
      EditorState.transactionFilter.of((tr) => {
        if (!tr.docChanged || tr.annotation(Transaction.remote)) return tr;
        let bad = false;
        tr.changes.iterChanges((_fromA, _toA, fromB, _toB, inserted) => {
          const text = inserted.toString();
          const escaped = fromB > 0 && tr.newDoc.sliceString(fromB - 1, fromB) === "\\";
          if (text !== cellSource(text) && !(escaped && text === "|")) bad = true;
        });
        if (!bad) return tr;
        const changes: { from: number; to: number; insert: string }[] = [];
        tr.changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => {
          changes.push({ from: fromA, to: toA, insert: cellSource(inserted.toString()) });
        });
        const last = changes[changes.length - 1];
        const shift = changes.slice(0, -1).reduce((n, c) => n + c.insert.length - (c.to - c.from), 0);
        return {
          changes,
          selection: EditorSelection.cursor(last.from + shift + last.insert.length),
          userEvent: tr.annotation(Transaction.userEvent),
        };
      }),
      EditorView.updateListener.of((update) => {
        if (update.docChanged || update.selectionSet) {
          const tr = update.transactions.find((t) => t.docChanged);
          if (!tr?.annotation(Transaction.remote)) this.pullFromEditor(update.docChanged, tr?.annotation(Transaction.userEvent));
        }
        if (update.geometryChanged) this.view.requestMeasure();
      }),
      EditorView.domEventHandlers({
        blur: () => {
          const editor = this.active?.editor;
          // 다른 창에 다녀오는 것은 칸을 떠난 것이 아니다.
          window.setTimeout(() => {
            if (this.active?.editor === editor && editor && !editor.dom.contains(document.activeElement)) this.close();
          }, 0);
          return false;
        },
      }),
    ];
  }

  private cellKeys(): Extension {
    /** 글의 끝에서만 옆 칸으로 넘어간다. */
    const atEdge = (editor: EditorView, forward: boolean) => {
      const { main } = editor.state.selection;
      return main.empty && main.head === (forward ? editor.state.doc.length : 0);
    };
    /** 두 줄이 넘는 칸에서는 먼저 칸 안에서 움직인다. */
    const vertical = (editor: EditorView, forward: boolean) => {
      const { main } = editor.state.selection;
      const moved = editor.moveVertically(main, forward);
      const here = editor.coordsAtPos(main.head);
      const there = editor.coordsAtPos(moved.head);
      if (here && there && Math.abs(there.top - here.top) > 4) return false;
      return this.moveRow(forward ? 1 : -1);
    };
    const outer = (run: (view: EditorView) => boolean) => () => {
      run(this.view);
      return true;
    };
    return Prec.high(
      keymap.of([
        { key: "Tab", run: () => this.step(1), shift: () => this.step(-1) },
        {
          key: "Enter",
          run: () => {
            const { active } = this;
            if (!active) return false;
            if (active.row === this.cells.length - 1) this.addRow(active.row);
            this.edit(active.row + 1, active.col);
            return true;
          },
          shift: (editor) => {
            editor.dispatch(editor.state.replaceSelection("<br>"), { userEvent: "input" });
            return true;
          },
        },
        { key: "Escape", run: () => this.leave(true) },
        { key: "ArrowDown", run: (editor) => vertical(editor, true) },
        { key: "ArrowUp", run: (editor) => vertical(editor, false) },
        { key: "ArrowRight", run: (editor) => atEdge(editor, true) && this.nextOrLeave(1) },
        { key: "ArrowLeft", run: (editor) => atEdge(editor, false) && this.nextOrLeave(-1) },
        { key: "Mod-z", run: outer(undo) },
        { key: "Mod-y", run: outer(redo) },
        { key: "Mod-Shift-z", run: outer(redo) },
        { key: "Mod-f", run: outer(openSearchPanel) },
      ]),
    );
  }

  private nextOrLeave(by: 1 | -1): boolean {
    if (!this.active) return false;
    const next = this.active.row * this.columns + this.active.col + by;
    if (next < 0 || next >= this.cells.length * this.columns) return this.leave(by > 0);
    this.edit(Math.floor(next / this.columns), next % this.columns, by > 0 ? "start" : "end");
    return true;
  }

  destroy(): void {
    this.active?.editor.destroy();
    this.active = null;
  }
}

export class LiveTableWidget extends WidgetType {
  constructor(readonly source: string, readonly selected: boolean) {
    super();
  }

  eq(other: LiveTableWidget): boolean {
    return this.source === other.source && this.selected === other.selected;
  }

  get estimatedHeight(): number {
    return (this.source.split("\n").length - 1) * 34 + 8;
  }

  toDOM(view: EditorView): HTMLElement {
    const table = new LiveTable(view, this.source);
    table.dom.classList.toggle("is-selected", this.selected);
    return table.dom;
  }

  updateDOM(dom: HTMLElement): boolean {
    const table = controllers.get(dom);
    if (!table) return false;
    table.render(this.source);
    dom.classList.toggle("is-selected", this.selected);
    return true;
  }

  destroy(dom: HTMLElement): void {
    controllers.get(dom)?.destroy();
  }

  ignoreEvent(): boolean {
    return true;
  }
}
