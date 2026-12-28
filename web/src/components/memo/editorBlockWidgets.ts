// 표, 코드 블록, 구분선, 속성, HTML 블록을 그리는 위젯. 보여 주기만 하고, 고칠 때는 원문이 나온다.
import { EditorView, WidgetType } from "@codemirror/view";
import { getRawOffset, headingLevelClass, listIndent, parseListLine, renderInlineMarkdown, renderMarkdownLineHtml } from "./markdown";
import {
  findMarkdownBlocks,
  parseProperties,
  renderTableCellHtml,
  splitTableRow,
  tableAligns,
  type MarkdownBlockKind,
} from "./markdownBlocks";
import { safeHtmlFragment } from "./safeHtml";
import { hydrateWikilinksIn } from "./editorHydrate";
import { textOffsetAtPoint } from "./editorWidgets";

const LINE_HEIGHT = 26;
const MAX_NESTING = 5;

function element(tag: string, className = ""): HTMLElement {
  const el = document.createElement(tag);
  if (className) el.className = className;
  return el;
}

/** 누르면 원문의 어느 줄(블록 안에서 0부터), 어느 칸으로 갈지 적어 둔다. */
function markSource(el: HTMLElement, line: number, col = 0): void {
  el.dataset.srcLine = String(line);
  el.dataset.srcCol = String(col);
}

function renderTable(lines: string[]): HTMLElement {
  const aligns = tableAligns(lines[1]);
  const table = element("table");
  const addRow = (parent: HTMLElement, line: string, index: number, tag: "th" | "td") => {
    const row = element("tr");
    const cells = splitTableRow(line);
    aligns.forEach((align, column) => {
      const cell = element(tag);
      const source = cells[column];
      if (align) cell.style.textAlign = align;
      if (source) cell.innerHTML = renderTableCellHtml(source.text);
      markSource(cell, index, source?.from ?? line.length);
      cell.dataset.srcText = source?.text ?? "";
      row.appendChild(cell);
    });
    parent.appendChild(row);
  };
  const head = element("thead");
  addRow(head, lines[0], 0, "th");
  const body = element("tbody");
  lines.slice(2).forEach((line, i) => addRow(body, line, i + 2, "td"));
  table.append(head, body);
  const scroll = element("div", "memo-table-scroll");
  scroll.appendChild(table);
  return scroll;
}

function renderCode(lines: string[]): HTMLElement {
  const box = element("div", "memo-code");
  const language = element("div", "memo-code-language");
  language.textContent = lines[0].trim().replace(/^[`~]+/, "").trim();
  markSource(language, 0, lines[0].length);
  box.appendChild(language);
  lines.slice(1, -1).forEach((line, i) => {
    const row = element("div", "memo-code-line");
    row.textContent = line || "\u200b";
    markSource(row, i + 1);
    row.dataset.srcText = line;
    box.appendChild(row);
  });
  return box;
}

function renderProperties(lines: string[]): HTMLElement {
  const box = element("div", "memo-properties");
  const title = element("div", "memo-properties-title");
  title.textContent = "속성";
  box.appendChild(title);
  for (const property of parseProperties(lines)) {
    const row = element("div", "memo-property");
    markSource(row, property.line, lines[property.line].length);
    const key = element("span", "memo-property-key");
    key.textContent = property.key;
    const value = element("span", "memo-property-value");
    for (const text of property.values) {
      const item = element("span", property.list ? "memo-property-chip" : "");
      item.innerHTML = renderInlineMarkdown(text);
      value.append(item, " ");
    }
    row.append(key, value);
    box.appendChild(row);
  }
  return box;
}

/** `<details>` 안에 빈 줄을 두고 마크다운을 쓴 글. 이때만 안쪽을 마크다운으로 그린다. */
const MARKDOWN_DETAILS = /^\s*<details([^>]*)>\s*<summary[^>]*>([\s\S]*?)<\/summary>[^\S\n]*\n[^\S\n]*\n([\s\S]*)<\/details>\s*$/i;

function renderHtml(source: string, depth: number): Node {
  const md = depth < MAX_NESTING ? source.match(MARKDOWN_DETAILS) : null;
  if (!md) return safeHtmlFragment(source);
  const details = element("details");
  if (/\bopen\b/i.test(md[1])) details.setAttribute("open", "");
  const summary = element("summary");
  summary.appendChild(safeHtmlFragment(md[2]));
  const body = element("div");
  const lines = md[3].trim().split("\n");
  const blocks = findMarkdownBlocks(lines).filter((block) => block.kind !== "properties");
  for (let i = 0; i < lines.length; i += 1) {
    const block = blocks.find((b) => b.fromLine === i + 1);
    if (block) {
      body.appendChild(renderBlock(block.kind, lines.slice(i, block.toLine), depth + 1));
      i = block.toLine - 1;
      continue;
    }
    const line = element("div", headingLevelClass(lines[i]) ?? "");
    const list = parseListLine(lines[i]);
    if (list) {
      line.classList.add("memo-list-line");
      line.style.setProperty("--memo-list-indent", listIndent(list));
    }
    line.innerHTML = renderMarkdownLineHtml(lines[i]);
    line.querySelectorAll("[data-checklist-toggle]").forEach((box) => box.setAttribute("disabled", ""));
    body.appendChild(line);
  }
  details.append(summary, body);
  return details;
}

function renderBlock(kind: MarkdownBlockKind, lines: string[], depth = 0): Node {
  if (kind === "table") return renderTable(lines);
  if (kind === "code") return renderCode(lines);
  if (kind === "properties") return renderProperties(lines);
  if (kind === "html") return renderHtml(lines.join("\n"), depth);
  return element("div", "memo-rule");
}

/** 펼친 접는 블록. 화면 밖으로 나간 위젯은 지워졌다가 다시 만들어지므로 따로 기억한다. */
const openDetails = new WeakMap<EditorView, Map<string, boolean>>();

function rememberDetails(root: HTMLElement, view: EditorView, source: string): void {
  let states = openDetails.get(view);
  if (!states) openDetails.set(view, (states = new Map()));
  const known = states;
  root.querySelectorAll("details").forEach((details, i) => {
    const key = `${i}:${source}`;
    const saved = known.get(key);
    if (saved !== undefined) details.open = saved;
    details.addEventListener("toggle", () => {
      known.set(key, details.open);
      view.requestMeasure();
    });
  });
}

const drawnSource = new WeakMap<HTMLElement, string>();

export class MarkdownBlockWidget extends WidgetType {
  constructor(
    readonly kind: MarkdownBlockKind,
    readonly source: string,
    readonly selected: boolean,
  ) {
    super();
  }

  eq(other: MarkdownBlockWidget): boolean {
    return this.kind === other.kind && this.source === other.source && this.selected === other.selected;
  }

  /** 선택 표시만 바뀌면 다시 그리지 않는다. */
  updateDOM(dom: HTMLElement): boolean {
    if (drawnSource.get(dom) !== `${this.kind}:${this.source}`) return false;
    dom.classList.toggle("is-selected", this.selected);
    return true;
  }

  get estimatedHeight(): number {
    const lines = this.source.split("\n").length;
    if (this.kind === "table") return (lines - 1) * 40;
    if (this.kind === "html") return LINE_HEIGHT + 8;
    return lines * LINE_HEIGHT;
  }

  toDOM(view: EditorView): HTMLElement {
    const el = element("div", `memo-block memo-block-${this.kind}`);
    drawnSource.set(el, `${this.kind}:${this.source}`);
    el.classList.toggle("is-selected", this.selected);
    el.contentEditable = "false";
    el.appendChild(renderBlock(this.kind, this.source.split("\n")));
    hydrateWikilinksIn(el, view);

    // 위쪽 글이 바뀌면 위치도 바뀌므로 누른 순간의 위치를 쓴다.
    const editAt = (line: number, col: number) => {
      const first = view.state.doc.lineAt(view.posAtDOM(el));
      const target = view.state.doc.line(Math.min(first.number + line, view.state.doc.lines));
      view.dispatch({ selection: { anchor: Math.min(target.from + col, target.to) }, scrollIntoView: true });
      view.focus();
    };

    if (this.kind === "html") {
      rememberDetails(el, view, this.source);
      // 포커스를 직접 받아, 글을 긁어 복사하거나 펼칠 때 본문 커서가 움직이지 않게 한다.
      el.tabIndex = -1;
      const edit = element("button", "memo-block-edit");
      edit.setAttribute("type", "button");
      edit.title = "원문 고치기";
      edit.setAttribute("aria-label", "원문 고치기");
      edit.textContent = "</>";
      edit.addEventListener("mousedown", (ev) => ev.preventDefault());
      edit.addEventListener("click", () => editAt(0, 0));
      el.appendChild(edit);
      return el;
    }

    el.addEventListener("mousedown", (ev) => {
      if (ev.button !== 0) return;
      const target = ev.target as HTMLElement;
      if (target.closest("a")) return;
      // 넓은 표의 가로 스크롤 막대
      const scroll = target.closest(".memo-table-scroll");
      if (scroll && target === scroll) return;
      ev.preventDefault();
      const source = target.closest<HTMLElement>("[data-src-line]");
      if (!source) {
        editAt(0, 0);
        return;
      }
      let col = Number(source.dataset.srcCol);
      const text = source.dataset.srcText;
      if (text) {
        const offset = textOffsetAtPoint(source, ev.clientX, ev.clientY);
        col += Math.min(text.length, this.kind === "code" ? offset : getRawOffset(text, offset));
      }
      editAt(Number(source.dataset.srcLine), col);
    });
    return el;
  }

  /** 클릭과 글 선택은 위젯이 직접 처리한다. */
  ignoreEvent(): boolean {
    return true;
  }
}
