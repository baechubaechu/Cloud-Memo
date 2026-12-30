import { EditorView, WidgetType } from "@codemirror/view";
import {
  getRawOffset,
  getRenderedOffset,
  headingLevelClass,
  listIndent,
  parseAttachmentLine,
  parseChecklistLine,
  parseListLine,
  renderMarkdownLineHtml,
} from "./markdown";
import { hydrateAttachmentsIn, hydrateWikilinksIn, onLinkClick } from "./editorHydrate";
import { getMemoEditorContext } from "./editorContext";
import { wikilinkDisplayLabel } from "./wikilinkPaths";

export function applyInlineHighlight(text: HTMLElement, from: number, to: number): void {
  if (to <= from) return;
  const walker = document.createTreeWalker(text, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  while (walker.nextNode()) nodes.push(walker.currentNode as Text);
  let cursor = 0;
  for (const node of nodes) {
    const len = node.data.length;
    const nodeStart = cursor;
    const nodeEnd = cursor + len;
    cursor = nodeEnd;
    const start = Math.max(0, from - nodeStart);
    const end = Math.min(len, to - nodeStart);
    if (start >= end) continue;
    let target: Text = node;
    if (start > 0) target = target.splitText(start);
    if (end - start < target.data.length) target.splitText(end - start);
    const wrap = document.createElement("span");
    wrap.style.backgroundColor = "var(--memo-selection)";
    wrap.style.borderRadius = "2px";
    target.parentNode?.insertBefore(wrap, target);
    wrap.appendChild(target);
  }
}

/** 화면 좌표에서 가장 가까운 글자 경계 (element 안 텍스트 기준). 두 줄로 넘어간 줄은 누른 줄 안에서 찾는다. */
export function textOffsetAtPoint(element: HTMLElement, x: number, y: number): number {
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  let base = 0;
  let best = 0;
  let bestY = Infinity;
  let bestX = Infinity;
  while (walker.nextNode()) {
    const node = walker.currentNode as Text;
    let i = 0;
    for (const ch of node.data) {
      range.setStart(node, i);
      range.setEnd(node, i + ch.length);
      const rects = range.getClientRects();
      const r = rects[rects.length - 1];
      if (r && r.width > 0) {
        const dy = y < r.top ? r.top - y : y > r.bottom ? y - r.bottom : 0;
        const after = x > r.left + r.width / 2;
        const dx = Math.abs(x - (after ? r.right : r.left));
        if (dy < bestY || (dy === bestY && dx < bestX)) {
          bestY = dy;
          bestX = dx;
          best = base + i + (after ? ch.length : 0);
        }
      }
      i += ch.length;
    }
    base += node.data.length;
  }
  return best;
}

/** 렌더된 줄 위의 좌표를 문서 위치로 바꾼다. 렌더된 줄이 아니면 null. */
function renderedPosAtPoint(view: EditorView, x: number, y: number): number | null {
  const el = document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-cm-widget-line]");
  if (!el || !view.contentDOM.contains(el) || el.dataset.cmWidgetAttachment) return null;
  const n = Number(el.dataset.cmWidgetLine);
  if (!(n >= 1 && n <= view.state.doc.lines)) return null;
  const line = view.state.doc.line(n);
  if (!line.text.trim()) return line.to;
  return line.from + getRawOffset(line.text, textOffsetAtPoint(el, x, y));
}

/** 끄는 동안의 좌표를 문서 위치로 바꾼다. 본문 밖으로 나가면 같은 높이의 줄에서 가장 가까운 글자로 본다. */
function dragPosAtPoint(view: EditorView, x: number, y: number): number {
  const content = view.contentDOM.getBoundingClientRect();
  const insideX = Math.max(content.left + 1, Math.min(content.right - 1, x));
  return renderedPosAtPoint(view, insideX, y) ?? view.posAtCoords({ x: insideX, y }, false);
}

export class ChecklistPrefixWidget extends WidgetType {
  constructor(
    readonly checked: boolean,
    readonly stateFromAbs: number,
  ) {
    super();
  }
  eq(other: ChecklistPrefixWidget): boolean {
    return this.checked === other.checked && this.stateFromAbs === other.stateFromAbs;
  }
  toDOM(view: EditorView): HTMLElement {
    const wrap = document.createElement("span");
    wrap.className = "memo-checklist-prefix";
    wrap.contentEditable = "false";
    wrap.setAttribute("aria-hidden", "false");
    const btn = document.createElement("button");
    btn.type = "button";
    btn.setAttribute("role", "checkbox");
    btn.setAttribute("aria-checked", this.checked ? "true" : "false");
    btn.dataset.checked = this.checked ? "true" : "false";
    btn.dataset.checklistInlineToggle = "1";
    btn.className =
      "memo-checklist-box relative mr-2 inline-grid h-4 w-4 touch:h-5 touch:w-5 touch:after:absolute touch:after:-inset-x-3 touch:after:-inset-y-1 touch:after:content-[''] shrink-0 place-items-center rounded border border-ink-900/25 bg-white align-text-top text-[11px] leading-none text-white data-[checked=true]:border-emerald-500 data-[checked=true]:bg-emerald-500";
    btn.textContent = this.checked ? "✓" : "";
    btn.addEventListener("mousedown", (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
    });
    btn.addEventListener("click", (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      const next = this.checked ? " " : "x";
      view.dispatch({
        changes: { from: this.stateFromAbs, to: this.stateFromAbs + 1, insert: next },
        userEvent: "input.checklist",
      });
      requestAnimationFrame(() => view.focus());
    });
    wrap.appendChild(btn);
    return wrap;
  }
  ignoreEvent(): boolean {
    return false;
  }
}

export class QuotePrefixWidget extends WidgetType {
  toDOM(): HTMLElement {
    const span = document.createElement("span");
    span.className = "memo-quote-prefix";
    span.contentEditable = "false";
    span.setAttribute("aria-hidden", "true");
    return span;
  }
  ignoreEvent(): boolean {
    return true;
  }
}

export class WikilinkInlineWidget extends WidgetType {
  constructor(readonly title: string) {
    super();
  }
  eq(other: WikilinkInlineWidget): boolean {
    return this.title === other.title;
  }
  toDOM(view: EditorView): HTMLElement {
    const a = document.createElement("a");
    a.href = "#";
    a.textContent = wikilinkDisplayLabel(this.title);
    a.title = this.title;
    a.className = "memo-wikilink text-indigo-700 underline underline-offset-2";
    a.setAttribute("data-link", this.title);
    a.contentEditable = "false";
    a.addEventListener("mousedown", (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
    });
    onLinkClick(a, (newTab) => getMemoEditorContext(view)?.navigateLink(this.title, newTab));
    return a;
  }
  ignoreEvent(): boolean {
    return false;
  }
}

export class RenderedMarkdownLineWidget extends WidgetType {
  constructor(
    readonly rawLine: string,
    readonly lineFrom: number,
    readonly highlightFrom: number,
    readonly highlightTo: number,
  ) {
    super();
  }

  eq(other: RenderedMarkdownLineWidget): boolean {
    return (
      this.rawLine === other.rawLine &&
      this.lineFrom === other.lineFrom &&
      this.highlightFrom === other.highlightFrom &&
      this.highlightTo === other.highlightTo
    );
  }

  toDOM(view: EditorView): HTMLElement {
    const el = document.createElement("div");
    // 글자 크기와 줄 간격은 에디터에서 물려받는다. 편집 중인 줄과 항상 같아야 한다.
    el.className = "cursor-text px-0 py-0 text-ink-900";
    const headingCls = headingLevelClass(this.rawLine);
    if (headingCls) {
      el.classList.add(headingCls);
      if (this.lineFrom > 0) el.classList.add("memo-heading-gap");
    }
    const list = parseListLine(this.rawLine);
    if (list) {
      el.classList.add("memo-list-line");
      el.style.setProperty("--memo-list-indent", listIndent(list));
    }
    el.style.width = "100%";
    el.style.userSelect = "none";
    const lineNum = view.state.doc.lineAt(this.lineFrom).number;
    el.setAttribute("data-cm-widget-line", String(lineNum));
    const attachmentMarker = parseAttachmentLine(this.rawLine);
    const isAttachment = attachmentMarker !== null;
    if (isAttachment) el.setAttribute("data-cm-widget-attachment", "1");
    const text = document.createElement("span");
    text.className = "inline";
    text.innerHTML = renderMarkdownLineHtml(this.rawLine);
    el.appendChild(text);
    hydrateAttachmentsIn(text, view, this.rawLine, this.lineFrom);
    hydrateWikilinksIn(text, view);
    const checklist = parseChecklistLine(this.rawLine);
    if (checklist) {
      const toggle = text.querySelector<HTMLElement>("[data-checklist-toggle]");
      toggle?.addEventListener("mousedown", (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
      });
      toggle?.addEventListener("click", (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        const stateFrom = this.lineFrom + checklist.stateOffset;
        const next = checklist.checked ? " " : "x";
        const lineDoc = view.state.doc.lineAt(stateFrom);
        view.dispatch({
          changes: { from: stateFrom, to: stateFrom + 1, insert: next },
          selection: { anchor: lineDoc.to },
          scrollIntoView: true,
          userEvent: "input.checklist",
        });
        requestAnimationFrame(() => view.focus());
      });
    }
    if (this.highlightTo > this.highlightFrom) {
      const renderedFrom = getRenderedOffset(this.rawLine, this.highlightFrom);
      const renderedTo = getRenderedOffset(this.rawLine, this.highlightTo);
      applyInlineHighlight(text, renderedFrom, renderedTo);
    }
    const lineFrom = this.lineFrom;
    const lineTo = this.lineFrom + this.rawLine.length;
    const resolveDocPos = (clientX: number, clientY: number, fallback: number): number => {
      const rendered = renderedPosAtPoint(view, clientX, clientY);
      if (rendered !== null) return rendered;
      const posAt = view.posAtCoords({ x: clientX, y: clientY });
      if (typeof posAt === "number") return posAt;
      return fallback;
    };
    el.addEventListener("mousedown", (ev) => {
      if (ev.button !== 0) {
        // 골라 둔 글 위에서 오른쪽 단추를 눌러도 선택을 그대로 둔다.
        const { from, to } = view.state.selection.main;
        const pos = resolveDocPos(ev.clientX, ev.clientY, lineFrom);
        if (from < to && pos >= from && pos <= to) {
          ev.preventDefault();
          return;
        }
      }
      ev.preventDefault();
      if (ev.detail >= 2) {
        view.dispatch({
          selection: { anchor: lineFrom, head: lineTo },
          scrollIntoView: true,
        });
        view.focus();
        return;
      }
      if (isAttachment && attachmentMarker) {
        if (attachmentMarker.kind === "image") {
          const imageBlock = el.querySelector<HTMLElement>(".memo-image-block");
          const imageRect = imageBlock?.getBoundingClientRect();
          const lineRect = el.getBoundingClientRect();
          const clickedRightOfImage =
            !!imageRect &&
            ev.clientX > imageRect.right + 1 &&
            ev.clientX <= lineRect.right &&
            ev.clientY >= imageRect.top &&
            ev.clientY <= imageRect.bottom;

          if (clickedRightOfImage) {
            view.dispatch({
              selection: { anchor: lineTo },
              scrollIntoView: true,
            });
            view.focus();
            return;
          }
        }
        const docLen = view.state.doc.length;
        if (lineTo < docLen) {
          view.dispatch({
            selection: { anchor: lineTo + 1 },
            scrollIntoView: true,
          });
        } else {
          view.dispatch({
            changes: { from: docLen, to: docLen, insert: "\n" },
            selection: { anchor: docLen + 1 },
            scrollIntoView: true,
          });
        }
        view.focus();
        return;
      }
      const anchor = resolveDocPos(ev.clientX, ev.clientY, lineFrom);
      view.dispatch({
        selection: { anchor },
        scrollIntoView: true,
      });
      view.focus();

      const startX = ev.clientX;
      const startY = ev.clientY;
      let dragStarted = false;
      const DRAG_THRESHOLD_PX = 3;

      const onMove = (moveEv: MouseEvent) => {
        if ((moveEv.buttons & 1) === 0) return;
        const dx = Math.abs(moveEv.clientX - startX);
        const dy = Math.abs(moveEv.clientY - startY);
        if (!dragStarted) {
          if (dx < DRAG_THRESHOLD_PX && dy < DRAG_THRESHOLD_PX) return;
          dragStarted = true;
        }
        const head = dragPosAtPoint(view, moveEv.clientX, moveEv.clientY);
        view.dispatch({
          selection: { anchor, head },
          scrollIntoView: true,
        });
      };
      const onUp = () => {
        window.removeEventListener("mousemove", onMove);
        window.removeEventListener("mouseup", onUp);
      };
      window.addEventListener("mousemove", onMove);
      window.addEventListener("mouseup", onUp);
    });
    return el;
  }
}
