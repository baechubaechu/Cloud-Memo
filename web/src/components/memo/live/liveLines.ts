// 화면에 보이는 줄의 꾸밈. 글자는 진짜 글자로 두고 마크다운 기호만 숨긴다. 커서가 닿은 기호는 원문으로 보인다.
//
// 줄 높이와 여백을 바꾸면 안 된다. 손그림이 픽셀 좌표로 저장되어 있어, 줄이 밀리면 글과 어긋난다
// (scripts/test_editor_browser.cjs 가 기록해 둔 줄 위치와 비교한다).
import { type EditorState, type Range, type Text } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView, ViewPlugin, type ViewUpdate, WidgetType } from "@codemirror/view";
import {
  checklistDepth,
  headingLevelClass,
  listIndent,
  parseAttachmentLine,
  parseChecklistLine,
  parseListLine,
  parseQuoteLine,
} from "../markdown";
import { blocksOf } from "../markdownBlocks";
import { memoEditorContextFacet } from "../editorContext";
import { findCount, findTime, findWhen, hasPlan, todoKey } from "../todoWhen";
import { editingField } from "./editing";
import { parseInline, STYLE_CLASS } from "./inlineSyntax";
import { LiveAttachmentWidget } from "./liveAttachments";
import { liveBlocksField } from "./liveBlocks";
import { refreshLive } from "./liveEffects";
import { canFold, isFolded } from "./liveFold";
import { linkAt, openLiveLink } from "./liveLinks";

type Reveal = { from: number; to: number } | null;

class CheckboxWidget extends WidgetType {
  constructor(readonly checked: boolean) {
    super();
  }
  eq(other: CheckboxWidget): boolean {
    return this.checked === other.checked;
  }
  toDOM(view: EditorView): HTMLElement {
    const wrap = document.createElement("span");
    wrap.className = "memo-live-check";
    const box = document.createElement("button");
    box.type = "button";
    box.tabIndex = -1;
    box.setAttribute("role", "checkbox");
    this.paint(box);
    box.addEventListener("mousedown", (ev) => ev.preventDefault());
    box.addEventListener("click", (ev) => {
      ev.preventDefault();
      const line = view.state.doc.lineAt(view.posAtDOM(wrap));
      const check = parseChecklistLine(line.text);
      if (!check) return;
      const at = line.from + check.stateOffset;
      view.dispatch({ changes: { from: at, to: at + 1, insert: check.checked ? " " : "x" }, userEvent: "input.checklist" });
    });
    wrap.append(box);
    return wrap;
  }
  private paint(box: HTMLElement): void {
    box.setAttribute("aria-checked", String(this.checked));
    box.textContent = this.checked ? "✓" : "";
  }
  updateDOM(dom: HTMLElement): boolean {
    const box = dom.querySelector("button");
    if (box) this.paint(box);
    return !!box;
  }
  /** 글이 아직 없으면 커서를 여기서 잰다. 줄 높이를 지키려고 감싼 자리의 높이가 0이라, 네모에 맞춰 글자 높이(19px)로 준다. */
  coordsAt(dom: HTMLElement, pos: number): { left: number; right: number; top: number; bottom: number } | null {
    const box = dom.querySelector("button")?.getBoundingClientRect();
    if (!box) return null;
    const wrap = dom.getBoundingClientRect();
    const x = pos > 0 ? wrap.right : wrap.left;
    return { left: x, right: x, top: box.top - 2, bottom: box.bottom + 1 };
  }
  ignoreEvent(): boolean {
    return true;
  }
}

class RuleWidget extends WidgetType {
  eq(): boolean {
    return true;
  }
  toDOM(): HTMLElement {
    const el = document.createElement("span");
    el.className = "memo-live-rule";
    return el;
  }
  ignoreEvent(): boolean {
    return false;
  }
}

class LabelWidget extends WidgetType {
  constructor(readonly label: string, readonly target: string) {
    super();
  }
  eq(other: LabelWidget): boolean {
    return this.label === other.label && this.target === other.target;
  }
  toDOM(): HTMLElement {
    const el = document.createElement("span");
    el.className = STYLE_CLASS.wikilink;
    el.dataset.link = this.target;
    el.textContent = this.label;
    return el;
  }
  ignoreEvent(): boolean {
    return false;
  }
}

/** 횟수로 정한 할 일 뒤에 보이는 "주 1/3회". */
class CountWidget extends WidgetType {
  constructor(readonly text: string) {
    super();
  }
  eq(other: CountWidget): boolean {
    return this.text === other.text;
  }
  toDOM(): HTMLElement {
    const el = document.createElement("span");
    el.className = "memo-when memo-count";
    el.textContent = this.text;
    return el;
  }
  ignoreEvent(): boolean {
    return false;
  }
}

/** 데일리 노트에 적은 날짜나 반복 뒤의 단추. 여기서는 그냥 글이라, 누르면 예정된 할 일로 옮긴다. */
class PlanWidget extends WidgetType {
  constructor(readonly text: string) {
    super();
  }
  eq(other: PlanWidget): boolean {
    return this.text === other.text;
  }
  toDOM(view: EditorView): HTMLElement {
    const button = document.createElement("button");
    button.type = "button";
    button.tabIndex = -1;
    button.className = "memo-plan";
    button.title = "날짜와 반복은 할 일 화면에서 정합니다. 누르면 그리로 옮깁니다.";
    button.textContent = "예정된 할 일로";
    button.addEventListener("mousedown", (ev) => ev.preventDefault());
    button.addEventListener("click", (ev) => {
      ev.preventDefault();
      button.disabled = true;
      window.setTimeout(() => (button.disabled = false), 3000);
      view.state.facet(memoEditorContextFacet)?.planTodo?.(this.text);
    });
    return button;
  }
  ignoreEvent(): boolean {
    return true;
  }
}

const HIDE = Decoration.replace({});
const SYMBOL = Decoration.mark({ class: "memo-symbol" });
const RULE = Decoration.replace({ widget: new RuleWidget() });
const lineClasses = new Map<string, Decoration>();
function lineClass(name: string): Decoration {
  let deco = lineClasses.get(name);
  if (!deco) lineClasses.set(name, (deco = Decoration.line({ class: name })));
  return deco;
}

/** 할 일의 시각(`@14:00`)에 색을 입힌다. 날짜와 반복은 뜻이 있는 예정된 할 일 노트에서만. 글자와 폭은 그대로다. */
function whenMarks(state: EditorState, text: string, from: number): Range<Decoration>[] {
  const planned = state.facet(memoEditorContextFacet)?.todoNote?.()?.kind === "planned";
  return (planned ? findWhen : findTime)(text).map((tag) => Decoration.mark({ class: "memo-when" }).range(from + tag.from, from + tag.to));
}

/** 횟수로 정한 할 일에 "주 1/3회" 를 보인다. 지난 날의 횟수에 이 줄의 체크를 더한다. 예전 노트에 남은 `@주3회` 는 그 자리에. */
function countMark(state: EditorState, text: string, from: number, checked: boolean, reveal: Reveal): Range<Decoration>[] {
  const count = state.facet(memoEditorContextFacet)?.todoNote?.()?.counts.get(todoKey(text));
  if (!count) return [];
  const widget = new CountWidget(`${count.period} ${count.done + (checked ? 1 : 0)}/${count.times}회`);
  const tag = findCount(text);
  if (!tag) return [Decoration.widget({ widget, side: 1 }).range(from + text.length)];
  return touches(reveal, from + tag.from, from + tag.to) ? [] : [Decoration.replace({ widget }).range(from + tag.from, from + tag.to)];
}

function planMark(state: EditorState, text: string, from: number): Range<Decoration>[] {
  const context = state.facet(memoEditorContextFacet);
  if (!context?.planTodo || state.readOnly || context.todoNote?.()?.kind !== "daily" || !hasPlan(text)) return [];
  return [Decoration.widget({ widget: new PlanWidget(text.trim()), side: 2 }).range(from + text.length)];
}

type Built = { all: DecorationSet; atoms: DecorationSet };

/** 고른 범위가 이 안에 있으면 원문을 보인다. 여러 줄을 끌어 고를 때는 기호가 튀어나와 글이 밀리지 않게 그대로 둔다. */
function touches(reveal: Reveal, from: number, to: number): boolean {
  return reveal !== null && reveal.from >= from && reveal.to <= to;
}

function decorateInline(
  text: string,
  base: number,
  cell: boolean,
  reveal: Reveal,
  out: Range<Decoration>[],
  atoms: Range<Decoration>[],
): void {
  const { tokens, attachments } = parseInline(text, cell);
  for (const token of tokens) {
    const open = touches(reveal, base + token.from, base + token.to);
    if (token.label && !open && token.target) {
      out.push(Decoration.replace({ widget: new LabelWidget(token.label, token.target) }).range(base + token.from, base + token.to));
      continue;
    }
    const [first, last] = [token.hidden[0], token.hidden[1]];
    const from = base + (first && !open ? first.to : token.from);
    const to = base + (last && !open ? last.from : token.to);
    const attributes: Record<string, string> = {};
    // 원문이 보이는 링크는 누르면 커서가 간다.
    if (!open && token.href) attributes["data-href"] = attributes.title = token.href;
    if (!open && token.target) attributes["data-link"] = token.target;
    if (to > from) out.push(Decoration.mark({ class: token.styles.map((s) => STYLE_CLASS[s]).join(" "), attributes }).range(from, to));
    for (const h of token.hidden) if (h.to > h.from) out.push((open ? SYMBOL : HIDE).range(base + h.from, base + h.to));
  }
  for (const { from, to } of attachments) {
    const source = text.slice(from, to);
    const deco = Decoration.replace({
      widget: new LiveAttachmentWidget(source, text.trim() === source),
    }).range(base + from, base + to);
    out.push(deco);
    atoms.push(deco);
  }
}

function decorateLine(
  state: EditorState,
  number: number,
  reveal: Reveal,
  out: Range<Decoration>[],
  atoms: Range<Decoration>[],
): void {
  const line = state.doc.line(number);
  const { text, from } = line;
  if (!text) return;
  const heading = headingLevelClass(text);
  if (heading) {
    const mark = text.match(/^#{1,6}\s+/)![0].length;
    const fold = canFold(state, number) ? ` memo-foldable${isFolded(state, line.to) ? " is-folded" : ""}` : "";
    out.push(lineClass(`${heading}${number > 1 ? " memo-heading-gap" : ""}${fold}`).range(from));
    const raw = mark >= text.length || touches(reveal, from, line.to);
    out.push((raw ? SYMBOL : HIDE).range(from, from + mark));
  } else {
    const check = parseChecklistLine(text);
    const list = check ? null : parseListLine(text);
    const quote = check || list ? null : parseQuoteLine(text);
    if (check) {
      const depth = checklistDepth(text);
      out.push(Decoration.line({ class: "memo-live-check-line", attributes: { style: `--memo-depth: ${depth}` } }).range(from));
      const start = from + check.textOffset;
      // 맨 앞(기호 안)에 커서가 있을 때만 원문. 글을 쓰는 자리에서는 늘 네모로 보인다.
      if (!(reveal && reveal.from >= from && reveal.to < start)) {
        out.push(Decoration.replace({ widget: new CheckboxWidget(check.checked) }).range(from, start));
      }
      if (check.checked && line.to > start) {
        out.push(Decoration.mark({ class: "memo-checklist-text-checked" }).range(start, line.to));
      }
      if (!check.checked) out.push(...whenMarks(state, check.text, start), ...planMark(state, check.text, start));
      out.push(...countMark(state, check.text, start, check.checked, reveal));
    } else if (list) {
      out.push(
        Decoration.line({ class: "memo-list-line", attributes: { style: `--memo-list-indent: ${listIndent(list)}` } }).range(from),
        // 글머리표도 원문 글자를 그대로 두고 덮어 그린다. 바로 뒤에서 한글을 조합해도 끊기지 않는다.
        Decoration.mark({ class: list.marker === "•" ? "memo-list-prefix memo-live-bullet" : "memo-list-prefix" }).range(
          from,
          from + list.prefixLen,
        ),
        ...whenMarks(state, list.text, from + list.prefixLen),
        ...countMark(state, list.text, from + list.prefixLen, false, reveal),
      );
    } else if (quote) {
      out.push(lineClass("memo-live-quote").range(from));
      const start = from + quote.prefixLen;
      if (!(reveal && reveal.from >= from && reveal.to < start)) out.push(HIDE.range(from, start));
    } else if (number > 1 && parseAttachmentLine(text)?.kind === "image" && parseAttachmentLine(state.doc.line(number - 1).text)?.kind === "image") {
      out.push(lineClass("memo-live-after-image").range(from));
    }
  }
  decorateInline(text, from, false, reveal, out, atoms);
}

function build(view: EditorView, reveal: Reveal, cell: boolean, keep: { from: number; to: number; old: Built } | null): Built {
  const { state } = view;
  const out: Range<Decoration>[] = [];
  const atoms: Range<Decoration>[] = [];
  const kept = (pos: number) => keep !== null && pos >= keep.from && pos <= keep.to;
  if (cell) {
    for (let n = 1; n <= state.doc.lines; n += 1) {
      const line = state.doc.line(n);
      if (!kept(line.from)) decorateInline(line.text, line.from, true, reveal, out, atoms);
    }
  } else {
    const blocks = blocksOf(state.doc);
    let next = 0;
    let done = 0;
    for (const visible of view.visibleRanges) {
      const last = state.doc.lineAt(visible.to).number;
      for (let n = Math.max(done + 1, state.doc.lineAt(visible.from).number); n <= last; n += 1) {
        done = n;
        while (next < blocks.length && blocks[next].toLine < n) next += 1;
        const block = blocks[next];
        if (kept(state.doc.line(n).from)) continue;
        if (!block || n < block.fromLine) {
          decorateLine(state, n, reveal, out, atoms);
          continue;
        }
        const line = state.doc.line(n);
        if (block.kind === "rule") {
          if (!touches(reveal, line.from, line.to)) out.push(RULE.range(line.from, line.to));
        } else if (block.kind === "code") {
          const edge = n === block.fromLine ? " is-first" : n === block.toLine ? " is-last" : "";
          const inside = touches(reveal, state.doc.line(block.fromLine).from, state.doc.line(block.toLine).to);
          const language = n === block.fromLine && !inside ? line.text.trim().replace(/^[`~]+/, "").trim() : "";
          out.push(
            Decoration.line({
              class: `memo-code-source memo-live-code${edge}`,
              attributes: { spellcheck: "false", ...(language ? { "data-language": language } : {}) },
            }).range(line.from),
          );
          if (edge && !inside) out.push(Decoration.mark({ class: "memo-live-fence" }).range(line.from, line.to));
        }
      }
    }
  }
  const all = Decoration.set(out, true);
  const atomSet = Decoration.set(atoms, true);
  if (!keep) return { all, atoms: atomSet };
  const only = (set: DecorationSet) => {
    const ranges: Range<Decoration>[] = [];
    set.between(keep.from, keep.to, (from, to, value) => {
      if (from >= keep.from && to <= keep.to) ranges.push(value.range(from, to));
    });
    return ranges;
  };
  return {
    all: all.update({ add: only(keep.old.all), sort: true }),
    atoms: atomSet.update({ add: only(keep.old.atoms), sort: true }),
  };
}

function lineRange(doc: Text, pos: number): { from: number; to: number } {
  const line = doc.lineAt(pos);
  return { from: line.from, to: line.to };
}

export function liveLines(cell = false) {
  return ViewPlugin.fromClass(
    class {
      built: Built;
      private reveal: Reveal;
      private pressed = false;
      private late = false;

      constructor(readonly view: EditorView) {
        this.reveal = this.selected();
        this.built = build(view, this.reveal, cell, null);
      }

      private selected(): Reveal {
        const { state } = this.view;
        return state.field(editingField) ? { from: state.selection.main.from, to: state.selection.main.to } : null;
      }

      update(update: ViewUpdate): void {
        const refreshed = update.transactions.some((tr) => tr.effects.some((e) => e.is(refreshLive)));
        const changed =
          update.docChanged || update.selectionSet || update.viewportChanged || refreshed || this.late ||
          update.startState.field(editingField) !== update.state.field(editingField) ||
          update.startState.field(liveBlocksField, false) !== update.state.field(liveBlocksField, false) ||
          update.transactions.some((tr) => tr.effects.length > 0);
        if (!changed) return;
        // 마우스를 누르고 있는 동안 기호를 펼치면 글이 밀려 엉뚱한 글자가 골라진다. 뗀 뒤에 펼친다.
        if (!this.pressed) this.reveal = this.selected();
        else if (this.reveal && update.docChanged) {
          this.reveal = { from: update.changes.mapPos(this.reveal.from), to: update.changes.mapPos(this.reveal.to) };
        }
        // 한글을 조합하는 줄은 꾸밈을 바꾸지 않는다. 바꾸면 입력기가 조합을 끊는다.
        this.late = this.view.composing;
        const keep = this.late
          ? {
              ...lineRange(update.state.doc, update.state.selection.main.head),
              old: update.docChanged
                ? { all: this.built.all.map(update.changes), atoms: this.built.atoms.map(update.changes) }
                : this.built,
            }
          : null;
        this.built = build(this.view, this.reveal, cell, keep);
      }

      press(): void {
        if (this.pressed) return;
        this.pressed = true;
        const release = (ev?: MouseEvent) => {
          if (ev?.type === "mousemove" && ev.buttons & 1) return;
          for (const type of ["mouseup", "dragend", "mousemove"] as const) window.removeEventListener(type, release, true);
          this.pressed = false;
          this.refresh();
        };
        for (const type of ["mouseup", "dragend", "mousemove"] as const) window.addEventListener(type, release, true);
      }

      refresh(): void {
        window.setTimeout(() => {
          if (this.view.dom.isConnected && !this.view.composing) this.view.dispatch({ effects: refreshLive.of(null) });
        }, 0);
      }
    },
    {
      decorations: (plugin) => plugin.built.all,
      provide: (plugin) => EditorView.atomicRanges.of((view) => view.plugin(plugin)?.built.atoms ?? Decoration.none),
      eventObservers: {
        compositionend() {
          this.refresh();
        },
      },
      eventHandlers: {
        mousedown(ev, view) {
          if (ev.button <= 1 && linkAt(ev) && !ev.shiftKey) {
            ev.preventDefault();
            return true;
          }
          if (ev.button === 0 && view.contentDOM.contains(ev.target as Node)) this.press();
          return false;
        },
        click: (ev, view) => openLiveLink(view, ev),
        auxclick: (ev, view) => openLiveLink(view, ev),
      },
    },
  );
}
