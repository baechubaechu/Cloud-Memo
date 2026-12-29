// 글자 서식과 체크박스: 굵게, 기울임, 체크박스 바꾸기, 날짜·시간 넣기. 본문의 글자만 고치므로 본문을
// 어떻게 그리는지와 상관없이 쓸 수 있다. 단축키는 본문에 커서가 있을 때만 듣는다.

import { EditorSelection, Facet, type ChangeSpec, type EditorState, type SelectionRange, type TransactionSpec } from "@codemirror/state";
import { EditorView, ViewPlugin } from "@codemirror/view";
import { parseAttachmentLine, parseChecklistLine, parseListLine, parseQuoteLine } from "./markdown";
import { isComposingKey } from "./templateShortcuts";

export type FormatCommand = "bold" | "italic" | "checklist" | "date" | "time";

type Segment = { from: number; to: number };
/** `*` 로 감싼 글. stars 는 한쪽의 `*` 개수: 1 기울임, 2 굵게, 3 둘 다. */
type Span = Segment & { stars: number };

const two = (n: number) => String(n).padStart(2, "0");
export const dateText = (now: Date) => `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
export const timeText = (now: Date) => `${two(now.getHours())}:${two(now.getMinutes())}`;

function spansIn(state: EditorState, pos: number): Span[] {
  const line = state.doc.lineAt(pos);
  return Array.from(line.text.matchAll(/(\*{1,3})([^*]+)\1/g), (m) => {
    const from = line.from + m.index + m[1].length;
    return { from, to: from + m[2].length, stars: m[1].length };
  });
}

const hasMark = (stars: number, size: number) => stars === 3 || stars === size;

/** 글머리표, 체크박스, 제목, 인용 표시 다음의 본문이 시작하는 자리. */
function textStart(line: string): number {
  return parseChecklistLine(line)?.textOffset ?? parseListLine(line)?.prefixLen ?? parseQuoteLine(line)?.prefixLen ?? line.match(/^#{1,6}\s+/)?.[0].length ?? 0;
}

/** 고른 범위를 줄마다 나눈다. 마크다운 서식은 줄을 넘지 못한다. */
function segmentsOf(state: EditorState, range: SelectionRange): Segment[] {
  const out: Segment[] = [];
  for (let n = state.doc.lineAt(range.from).number; n <= state.doc.lineAt(range.to).number; n += 1) {
    const line = state.doc.line(n);
    if (parseAttachmentLine(line.text)) continue;
    let from = Math.max(range.from, line.from + textStart(line.text));
    let to = Math.min(range.to, line.to);
    // 표시까지 함께 골랐으면 안쪽 글만 본다.
    while (from < to && /[\s*]/.test(state.sliceDoc(from, from + 1))) from += 1;
    while (to > from && /[\s*]/.test(state.sliceDoc(to - 1, to))) to -= 1;
    if (from < to) out.push({ from, to });
  }
  return out;
}

function toggleMark(state: EditorState, mark: "**" | "*"): TransactionSpec {
  const size = mark.length;
  return {
    ...state.changeByRange((range) => {
      let segments = segmentsOf(state, range);
      if (range.empty) {
        const pos = range.head;
        const around = state.sliceDoc(Math.max(0, pos - size), pos + size);
        const outside = state.sliceDoc(Math.max(0, pos - size - 1), pos + size + 1);
        if (around === mark + mark && !outside.replace(around, "").includes("*")) {
          return { changes: { from: pos - size, to: pos + size }, range: EditorSelection.cursor(pos - size) };
        }
        const span = spansIn(state, pos).find((item) => pos >= item.from && pos <= item.to && hasMark(item.stars, size));
        // 서식을 쓰다가 끝에서 다시 누르면 밖으로 나온다.
        if (span && pos === span.to) return { range: EditorSelection.cursor(pos + span.stars) };
        const word = state.wordAt(pos);
        if (span) segments = [span];
        else if (word && pos > word.from && pos < word.to) segments = [{ from: word.from, to: word.to }];
        else return { changes: { from: pos, insert: mark + mark }, range: EditorSelection.cursor(pos + size) };
      }
      const marked = segments.map((part) =>
        spansIn(state, part.from).find((item) => item.from <= part.from && item.to >= part.to && hasMark(item.stars, size)));
      const remove = marked.length > 0 && marked.every(Boolean);
      const changes: ChangeSpec[] = [];
      if (remove) {
        for (const span of new Map(marked.map((item) => [item!.from, item!])).values()) {
          changes.push({ from: span.from - size, to: span.from }, { from: span.to, to: span.to + size });
        }
      } else {
        segments.forEach((part, i) => {
          if (marked[i]) return;
          changes.push({ from: part.from, insert: mark }, { from: part.to, insert: mark });
          // 일부만 굵은 글을 굵게 하면 안쪽 표시는 뺀다.
          for (const span of spansIn(state, part.from)) {
            const from = span.from - span.stars;
            const to = span.to + span.stars;
            if (!hasMark(span.stars, size) || to <= part.from || from >= part.to) continue;
            changes.push({ from: span.from - size, to: span.from }, { from: span.to, to: span.to + size });
          }
        });
      }
      const set = state.changes(changes);
      const from = set.mapPos(range.from, range.empty ? -1 : 1);
      const to = set.mapPos(range.to, -1);
      if (range.empty) return { changes: set, range: EditorSelection.cursor(set.mapPos(range.head, 1)) };
      return { changes: set, range: range.anchor <= range.head ? EditorSelection.range(from, Math.max(from, to)) : EditorSelection.range(Math.max(from, to), from) };
    }),
    scrollIntoView: true,
    userEvent: "input.format",
  };
}

/** 보통 줄은 체크박스로, 체크박스는 끝냄과 안 끝냄을 오간다. */
function toggleChecklist(state: EditorState): TransactionSpec {
  const numbers = new Set<number>();
  for (const range of state.selection.ranges) {
    for (let n = state.doc.lineAt(range.from).number; n <= state.doc.lineAt(range.to).number; n += 1) numbers.add(n);
  }
  const lines = [...numbers].map((n) => state.doc.line(n))
    .filter((line) => (numbers.size === 1 || line.text.trim()) && !parseAttachmentLine(line.text))
    .map((line) => ({ line, item: parseChecklistLine(line.text) }));
  const plain = lines.filter(({ item }) => !item);
  const next = lines.some(({ item }) => item && !item.checked) ? "x" : " ";
  const changes: ChangeSpec[] = plain.length
    ? plain.map(({ line }) => {
        const list = parseListLine(line.text);
        const indent = line.text.match(/^\s*/)![0].length;
        return { from: line.from + indent, to: line.from + (list?.prefixLen ?? indent), insert: "- [ ] " };
      })
    : lines.map(({ line, item }) => ({ from: line.from + item!.stateOffset, to: line.from + item!.stateOffset + 1, insert: next }));
  const set = state.changes(changes);
  return { changes: set, selection: state.selection.map(set, 1), scrollIntoView: true, userEvent: "input.checklist" };
}

export function formatTransaction(state: EditorState, command: FormatCommand, now = new Date()): TransactionSpec {
  if (command === "bold") return toggleMark(state, "**");
  if (command === "italic") return toggleMark(state, "*");
  if (command === "checklist") return toggleChecklist(state);
  return { ...state.replaceSelection(command === "date" ? dateText(now) : timeText(now)), scrollIntoView: true, userEvent: "input" };
}

/** 커서 자리에 체크박스를 넣을 수 없는지. 새 에디터의 표 칸과 그려진 표가 알려 준다 (줄 앞에 넣으면 표가 깨진다). */
export const noChecklist = Facet.define<(state: EditorState) => boolean>();

export function runFormat(view: EditorView, command: FormatCommand): void {
  if (view.state.readOnly) return;
  if (command === "checklist" && view.state.facet(noChecklist).some((blocked) => blocked(view.state))) return;
  view.dispatch(view.state.update(formatTransaction(view.state, command)));
}

const KEYS: Record<string, FormatCommand> = { KeyB: "bold", KeyI: "italic", KeyL: "checklist", KeyD: "date", KeyT: "time" };

/**
 * Ctrl+B·I·L·D·T. CodeMirror 의 keymap 은 한글을 조합하는 중에 누른 키를 버리므로 직접 듣고, 조합 중이면
 * 글자가 확정된 뒤에 실행한다. 한글 자판에서도 되도록 글자가 아니라 키 자리로 본다.
 */
const formatKeys = ViewPlugin.define((view) => {
  let armed: { command: FormatCommand; timer: number } | null = null;
  const disarm = () => {
    if (armed) window.clearTimeout(armed.timer);
    armed = null;
  };
  const onKeyDown = (event: KeyboardEvent) => {
    const command = KEYS[event.code];
    if (!command || !(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return;
    // 표 칸을 고치는 작은 에디터에서 누른 키는 그 에디터가 받는다.
    if ((event.target as HTMLElement).closest(".cm-content") !== view.contentDOM) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.repeat || armed) return;
    if (isComposingKey(event)) armed = { command, timer: window.setTimeout(disarm, 1000) };
    else runFormat(view, command);
  };
  const onCompositionEnd = () => {
    if (!armed) return;
    const { command } = armed;
    window.clearTimeout(armed.timer);
    armed.timer = window.setTimeout(() => {
      armed = null;
      runFormat(view, command);
    }, 60);
  };
  view.dom.addEventListener("keydown", onKeyDown, true);
  view.dom.addEventListener("compositionend", onCompositionEnd);
  return {
    destroy() {
      disarm();
      view.dom.removeEventListener("keydown", onKeyDown, true);
      view.dom.removeEventListener("compositionend", onCompositionEnd);
    },
  };
});

/** 그 줄이 ``` 로 연 코드 안인지. 아직 닫지 않은 코드도 센다. */
function insideCode(state: EditorState, lineNumber: number): boolean {
  let fence: string | null = null;
  for (let n = 1; n < lineNumber; n += 1) {
    const mark = state.doc.line(n).text.match(/^\s*(`{3,}|~{3,})(.*)$/);
    if (!mark) continue;
    if (!fence) fence = mark[1];
    else if (mark[1][0] === fence[0] && mark[1].length >= fence.length && !mark[2].trim()) fence = null;
  }
  return fence !== null;
}

/** 줄 앞에서 `[]` 다음에 스페이스를 치면 체크박스가 된다 (`- []` 도). 바꿀 것이 없으면 null. */
export function checkboxOnSpace(state: EditorState, pos: number): TransactionSpec | null {
  const line = state.doc.lineAt(pos);
  const before = line.text.slice(0, pos - line.from);
  let to = pos;
  let m = before.match(/^(\s*)(?:(?:[-*+]|\d{1,9}[.)])\s+)?\[\]$/);
  if (!m && line.text[pos - line.from] === "]") {
    // `[` 를 치면 짝이 함께 들어와 커서가 괄호 안에 있다. `- [` 는 `- [ ]` 를 손으로 치는 중일 수 있어 두고 본다.
    m = before.match(/^(\s*)\[$/);
    to = pos + 1;
  }
  if (!m || insideCode(state, line.number)) return null;
  const insert = `${m[1]}- [ ] `;
  return { changes: { from: line.from, to, insert }, selection: { anchor: line.from + insert.length }, scrollIntoView: true, userEvent: "input.checklist.create" };
}

/** 키가 아니라 들어온 글자를 본다. 폰 키보드는 스페이스를 키로 알려 주지 않는다. */
const checkboxInput = EditorView.inputHandler.of((view, from, to, text) => {
  if (text !== " " || from !== to || view.state.readOnly) return false;
  const change = checkboxOnSpace(view.state, from);
  if (change) view.dispatch(change);
  return !!change;
});

export const editorFormatExtension = [formatKeys, checkboxInput];
