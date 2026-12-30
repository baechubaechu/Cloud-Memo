import { deleteMarkupBackward, insertNewlineContinueMarkupCommand } from "@codemirror/lang-markdown";
import { redo, undo } from "@codemirror/commands";
import { EditorSelection, Prec } from "@codemirror/state";
import { type EditorView, keymap, type KeyBinding } from "@codemirror/view";
import { parseChecklistLine, parseQuoteLine } from "./markdown";
import { isAttachmentLineText, removeWholeAttachmentLine } from "./editorAttachmentLine";

/**
 * Shift+↑↓ 로 선택을 한 줄씩 늘리고 줄인다. CodeMirror 의 기본 동작은 통째로 그린 줄을 글자가 없는 것으로 보고
 * 모두 건너뛰어 글의 처음이나 끝까지 고른다.
 */
function extendVertically(view: EditorView, forward: boolean): boolean {
  const { doc, selection } = view.state;
  const { main } = selection;
  const line = doc.lineAt(main.head);
  const moved = view.moveVertically(main, forward);
  const goal = moved.goalColumn;
  const extend = (head: number) =>
    view.dispatch({ selection: EditorSelection.create([EditorSelection.range(main.anchor, head, goal)]), scrollIntoView: true, userEvent: "select" });

  // 여러 줄로 넘어간 문단 안에서는 화면에 보이는 줄을 따라간다.
  if (moved.head !== main.head && moved.head >= line.from && moved.head <= line.to) {
    extend(moved.head);
    return true;
  }
  const number = line.number + (forward ? 1 : -1);
  if (number < 1 || number > doc.lines) {
    extend(forward ? line.to : line.from);
    return true;
  }
  // 옮겨 간 줄은 원문으로 바뀌므로, 먼저 옮긴 뒤 같은 가로 위치의 글자를 찾는다.
  const next = doc.line(number);
  extend(forward ? next.from : next.to);
  const at = view.coordsAtPos(view.state.selection.main.head);
  if (at && goal !== undefined) {
    const x = view.contentDOM.getBoundingClientRect().left + goal;
    const head = view.posAtCoords({ x, y: (at.top + at.bottom) / 2 }, false);
    extend(Math.max(next.from, Math.min(next.to, head)));
  }
  return true;
}

/** 줄을 통째로 바꿔 그리는 지금 에디터에서만 쓴다. 새 에디터(live/)는 CodeMirror 의 기본 이동을 쓴다. */
const lineMoveKeys: KeyBinding[] = [
  {
    key: "ArrowUp",
    shift: (view) => extendVertically(view, false),
    run(view) {
      const { state } = view;
      const sel = state.selection.main;
      if (!sel.empty) return false;
      const line = state.doc.lineAt(sel.head);
      if (line.number <= 1) {
        if (sel.head !== line.from) {
          view.dispatch({
            selection: { anchor: line.from },
            scrollIntoView: true,
          });
          return true;
        }
        return true;
      }
      const prev = state.doc.line(line.number - 1);
      const col = sel.head - line.from;
      const target = Math.min(prev.from + col, prev.to);
      view.dispatch({
        selection: { anchor: target },
        scrollIntoView: true,
      });
      return true;
    },
  },
  {
    key: "ArrowDown",
    shift: (view) => extendVertically(view, true),
    run(view) {
      const { state } = view;
      const sel = state.selection.main;
      if (!sel.empty) return false;
      const line = state.doc.lineAt(sel.head);
      if (line.number >= state.doc.lines) {
        if (sel.head !== line.to) {
          view.dispatch({
            selection: { anchor: line.to },
            scrollIntoView: true,
          });
          return true;
        }
        return true;
      }
      const next = state.doc.line(line.number + 1);
      const col = sel.head - line.from;
      const target = Math.min(next.from + col, next.to);
      view.dispatch({
        selection: { anchor: target },
        scrollIntoView: true,
      });
      return true;
    },
  },
];

const editKeys: KeyBinding[] = [
  {
    key: "Backspace",
    run(view) {
      const { state } = view;
      const sel = state.selection.main;
      if (!sel.empty) return false;
      const line = state.doc.lineAt(sel.head);
      if (isAttachmentLineText(line.text)) {
        return removeWholeAttachmentLine(view, line);
      }
      if (sel.head === line.from && line.number > 1) {
        const prev = state.doc.line(line.number - 1);
        if (isAttachmentLineText(prev.text)) {
          return removeWholeAttachmentLine(view, prev);
        }
      }
      const checklist = parseChecklistLine(line.text);
      if (checklist) {
        const prefixEnd = line.from + checklist.textOffset;
        if (sel.head > line.from && sel.head <= prefixEnd) {
          view.dispatch({
            changes: { from: line.from, to: prefixEnd, insert: "" },
            selection: { anchor: line.from },
            userEvent: "delete.checklist.prefix",
          });
          return true;
        }
      }
      const quote = parseQuoteLine(line.text);
      if (quote) {
        const prefixEnd = line.from + quote.prefixLen;
        if (sel.head > line.from && sel.head <= prefixEnd) {
          view.dispatch({
            changes: { from: line.from, to: prefixEnd, insert: "" },
            selection: { anchor: line.from },
            userEvent: "delete.quote.prefix",
          });
          return true;
        }
      }
      return false;
    },
  },
  {
    key: "Delete",
    run(view) {
      const { state } = view;
      const sel = state.selection.main;
      if (!sel.empty) return false;
      const line = state.doc.lineAt(sel.head);
      if (isAttachmentLineText(line.text)) {
        return removeWholeAttachmentLine(view, line);
      }
      if (sel.head === line.to && line.number < state.doc.lines) {
        const next = state.doc.line(line.number + 1);
        if (isAttachmentLineText(next.text)) {
          return removeWholeAttachmentLine(view, next);
        }
      }
      const quote = parseQuoteLine(line.text);
      if (quote && sel.head === line.from) {
        const prefixEnd = line.from + quote.prefixLen;
        view.dispatch({
          changes: { from: line.from, to: prefixEnd, insert: "" },
          selection: { anchor: line.from },
          userEvent: "delete.quote.prefix",
        });
        return true;
      }
      return false;
    },
  },
  {
    key: "Enter",
    run(view) {
      const { state } = view;
      const sel = state.selection.main;
      if (!sel.empty) return false;
      const line = state.doc.lineAt(sel.head);

      const quote = parseQuoteLine(line.text);
      if (quote) {
        if (!quote.text.trim()) {
          view.dispatch({
            changes: { from: line.from, to: line.to, insert: "" },
            selection: { anchor: line.from },
            scrollIntoView: true,
            userEvent: "input.quote",
          });
          return true;
        }
        view.dispatch({
          changes: { from: sel.head, to: sel.head, insert: "\n" },
          selection: { anchor: sel.head + 1 },
          scrollIntoView: true,
          userEvent: "input.quote",
        });
        return true;
      }

      const checklist = parseChecklistLine(line.text);
      if (!checklist) return false;
      if (!checklist.text.trim()) {
        view.dispatch({
          changes: { from: line.from, to: line.to, insert: "" },
          selection: { anchor: line.from },
          scrollIntoView: true,
          userEvent: "input.checklist",
        });
        return true;
      }
      const indent = (line.text.match(/^\s*/) ?? [""])[0];
      const insert = `\n${indent}- [ ] `;
      view.dispatch({
        changes: { from: sel.head, to: sel.head, insert },
        selection: { anchor: sel.head + insert.length },
        scrollIntoView: true,
        userEvent: "input.checklist",
      });
      return true;
    },
  },
];

export const editorNavAndDeleteKeymap = Prec.high(keymap.of([...lineMoveKeys, ...editKeys]));
export const editorEditKeymap = Prec.high(keymap.of(editKeys));

/** 목록 이어 쓰기. 기본 키맵은 두 번째 빈 항목에서 Enter 를 쳐도 목록을 벗어나지 않고 줄만 띄워서 설정을 바꿔 쓴다. */
export const editorListKeymap = Prec.high(
  keymap.of([
    { key: "Enter", run: insertNewlineContinueMarkupCommand({ nonTightLists: false }) },
    { key: "Backspace", run: deleteMarkupBackward },
  ]),
);

export const editorQuoteEnterKeymap = Prec.highest(
  keymap.of([
    {
      key: "Enter",
      run(view) {
        const { state } = view;
        const sel = state.selection.main;
        if (!sel.empty) return false;
        const line = state.doc.lineAt(sel.head);
        const quote = parseQuoteLine(line.text);
        if (!quote) return false;

        if (!quote.text.trim()) {
          view.dispatch({
            changes: { from: line.from, to: line.to, insert: "" },
            selection: { anchor: line.from },
            scrollIntoView: true,
            userEvent: "input.quote",
          });
          return true;
        }

        view.dispatch({
          changes: { from: sel.head, to: sel.head, insert: "\n" },
          selection: { anchor: sel.head + 1 },
          scrollIntoView: true,
          userEvent: "input.quote",
        });
        return true;
      },
    },
  ]),
);

export const editorUndoRedoKeymap = Prec.highest(
  keymap.of([
    { key: "Mod-z", run: undo },
    { key: "Mod-y", run: redo },
    { key: "Mod-Shift-z", run: redo },
  ]),
);
