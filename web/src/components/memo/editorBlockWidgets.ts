// 고치는 중이 아닌 글을 통째로 그린다: 속성과 HTML 접는 블록의 위젯, 그리고 그 안에 든 표, 코드, 목록 같은 줄.
import { EditorView, WidgetType } from "@codemirror/view";
import { checklistDepth, headingLevelClass, listIndent, parseChecklistLine, parseListLine, parseQuoteLine } from "./markdown";
import {
  findMarkdownBlocks,
  parseProperties,
  splitTableRow,
  tableAligns,
  type MarkdownBlockKind,
} from "./markdownBlocks";
import { renderInline, type DrawAttachment } from "./live/inlineSyntax";
import { openLiveLink } from "./live/liveLinks";
import { safeHtmlFragment } from "./safeHtml";

const LINE_HEIGHT = 26;
const MAX_NESTING = 5;

function element(tag: string, className = ""): HTMLElement {
  const el = document.createElement(tag);
  if (className) el.className = className;
  return el;
}

function renderTable(lines: string[]): HTMLElement {
  const aligns = tableAligns(lines[1]);
  const table = element("table");
  const addRow = (parent: HTMLElement, line: string, tag: "th" | "td") => {
    const row = element("tr");
    const cells = splitTableRow(line);
    aligns.forEach((align, column) => {
      const cell = element(tag);
      if (align) cell.style.textAlign = align;
      cell.append(renderInline(cells[column]?.text ?? "", { cell: true }));
      row.append(cell);
    });
    parent.append(row);
  };
  const head = element("thead");
  addRow(head, lines[0], "th");
  const body = element("tbody");
  for (const line of lines.slice(2)) addRow(body, line, "td");
  table.append(head, body);
  const scroll = element("div", "memo-table-scroll");
  scroll.append(table);
  return scroll;
}

function renderCode(lines: string[]): HTMLElement {
  const box = element("div", "memo-code");
  const language = element("div", "memo-code-language");
  language.textContent = lines[0].trim().replace(/^[`~]+/, "").trim();
  box.append(language);
  for (const line of lines.slice(1, -1)) {
    const row = element("div", "memo-code-line");
    row.textContent = line || "\u200b";
    box.append(row);
  }
  return box;
}

/** 한 줄. 본문의 줄(liveLines.ts)과 같은 클래스를 써서 모양이 같다. */
export function renderLine(text: string, attachment?: DrawAttachment): HTMLElement {
  const line = element("div", "cm-line");
  if (!text.trim()) {
    line.append(element("br"));
    return line;
  }
  const heading = headingLevelClass(text);
  const check = parseChecklistLine(text);
  const list = parseListLine(text);
  const quote = parseQuoteLine(text);
  if (heading) {
    line.classList.add(heading);
    line.append(renderInline(text.replace(/^#{1,6}\s+/, ""), { attachment }));
  } else if (check) {
    line.classList.add("memo-live-check-line");
    line.style.setProperty("--memo-depth", String(checklistDepth(text)));
    const wrap = element("span", "memo-live-check");
    const box = element("button");
    box.setAttribute("type", "button");
    box.setAttribute("role", "checkbox");
    box.setAttribute("aria-checked", String(check.checked));
    box.setAttribute("disabled", "");
    box.textContent = check.checked ? "✓" : "";
    wrap.append(box);
    const body = element("span", check.checked ? "memo-checklist-text-checked" : "");
    body.append(renderInline(check.text, { when: !check.checked, attachment }));
    line.append(wrap, body);
  } else if (list) {
    line.classList.add("memo-list-line");
    line.style.setProperty("--memo-list-indent", listIndent(list));
    const prefix = element("span", "memo-list-prefix");
    prefix.textContent = list.marker;
    line.append(prefix, renderInline(list.text, { when: true, attachment }));
  } else {
    if (quote) line.classList.add("memo-live-quote");
    line.append(renderInline(quote ? quote.text : text, { attachment }));
  }
  return line;
}

function renderProperties(lines: string[]): HTMLElement {
  const box = element("div", "memo-properties");
  const title = element("div", "memo-properties-title");
  title.textContent = "속성";
  box.appendChild(title);
  for (const property of parseProperties(lines)) {
    const row = element("div", "memo-property");
    row.dataset.srcLine = String(property.line);
    const key = element("span", "memo-property-key");
    key.textContent = property.key;
    const value = element("span", "memo-property-value");
    for (const text of property.values) {
      const item = element("span", property.list ? "memo-property-chip" : "");
      item.append(renderInline(text));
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
    body.append(renderLine(lines[i]));
  }
  details.append(summary, body);
  return details;
}

export function renderBlock(kind: MarkdownBlockKind, lines: string[], depth = 0): Node {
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
    readonly kind: "properties" | "html",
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
    if (this.kind === "html") return LINE_HEIGHT + 8;
    return lines * LINE_HEIGHT;
  }

  toDOM(view: EditorView): HTMLElement {
    const el = element("div", `memo-block memo-block-${this.kind}`);
    drawnSource.set(el, `${this.kind}:${this.source}`);
    el.classList.toggle("is-selected", this.selected);
    el.contentEditable = "false";
    el.appendChild(renderBlock(this.kind, this.source.split("\n")));
    // 위젯 안의 누름은 에디터가 받지 않으므로 링크를 여기서 연다.
    for (const type of ["click", "auxclick"] as const) {
      el.addEventListener(type, (ev) => {
        if (openLiveLink(view, ev)) ev.stopPropagation();
      });
    }

    // 위쪽 글이 바뀌면 위치도 바뀌므로 누른 순간의 위치를 쓴다.
    const editAt = (line: number, end: boolean) => {
      const first = view.state.doc.lineAt(view.posAtDOM(el));
      const target = view.state.doc.line(Math.min(first.number + line, view.state.doc.lines));
      view.dispatch({ selection: { anchor: end ? target.to : target.from }, scrollIntoView: true });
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
      edit.addEventListener("click", () => editAt(0, false));
      el.appendChild(edit);
      return el;
    }

    el.addEventListener("mousedown", (ev) => {
      if (ev.button !== 0) return;
      const target = ev.target as HTMLElement;
      ev.preventDefault();
      if (target.closest("[data-href], [data-link]")) return;
      const row = target.closest<HTMLElement>("[data-src-line]");
      editAt(Number(row?.dataset.srcLine ?? 0), !!row);
    });
    return el;
  }

  /** 클릭과 글 선택은 위젯이 직접 처리한다. */
  ignoreEvent(): boolean {
    return true;
  }
}
