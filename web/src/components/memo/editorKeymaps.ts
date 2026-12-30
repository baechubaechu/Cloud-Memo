import { deleteMarkupBackward, insertNewlineContinueMarkupCommand } from "@codemirror/lang-markdown";
import { redo, undo } from "@codemirror/commands";
import { Prec } from "@codemirror/state";
import { type EditorView, keymap, type KeyBinding } from "@codemirror/view";
import { parseChecklistLine, parseListLine, parseQuoteLine } from "./markdown";
import { isAttachmentLineText, removeWholeAttachmentLine } from "./editorAttachmentLine";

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

export const editorEditKeymap = Prec.high(keymap.of(editKeys));

/**
 * 목록 표시 바로 뒤의 Backspace 는 스페이스를 치기 전으로 되돌린다: 체크박스는 `[]`, 글머리표는 `-` 가 글자로 남고,
 * 다시 스페이스를 치면 원래 모양이 된다 (체크박스는 editorFormat.ts 의 checkboxOnSpace).
 */
function undoListMark(view: EditorView): boolean {
  const { state } = view;
  const sel = state.selection.main;
  if (state.readOnly || !sel.empty) return false;
  const line = state.doc.lineAt(sel.head);
  const at = sel.head - line.from;
  const indent = line.text.match(/^\s*/)![0].length;
  const check = parseChecklistLine(line.text);
  let from: number;
  let to: number;
  let insert = "";
  if (check) {
    if (at <= indent || at > check.textOffset) return false;
    [from, to, insert] = [indent, check.textOffset, "[]"];
  } else {
    const list = parseListLine(line.text);
    if (list?.marker !== "•" || at !== list.prefixLen) return false;
    [from, to] = [indent + 1, list.prefixLen];
  }
  view.dispatch({
    changes: { from: line.from + from, to: line.from + to, insert },
    selection: { anchor: line.from + from + insert.length },
    scrollIntoView: true,
    userEvent: "delete.backward",
  });
  return true;
}

/** 목록 이어 쓰기. 기본 키맵은 두 번째 빈 항목에서 Enter 를 쳐도 목록을 벗어나지 않고 줄만 띄워서 설정을 바꿔 쓴다. */
export const editorListKeymap = Prec.high(
  keymap.of([
    { key: "Enter", run: insertNewlineContinueMarkupCommand({ nonTightLists: false }) },
    { key: "Backspace", run: undoListMark },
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
