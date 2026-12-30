// 본문을 쓰는 중인지. 노트를 막 열면 커서가 맨 앞에 있어서, 이것이 없으면 첫머리의 속성이나 제목 기호가 늘 원문으로
// 보인다. 다른 창에 다녀오거나 본문 안의 접는 블록을 누를 때는 그대로 둔다.
import { StateEffect, StateField, type Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { readingFacet } from "../editorReading";

const setEditing = StateEffect.define<boolean>();

export const editingField = StateField.define<boolean>({
  create: () => false,
  update(value, tr) {
    if (tr.state.facet(readingFacet)) return false;
    for (const effect of tr.effects) if (effect.is(setEditing)) return effect.value;
    return value;
  },
});

export const editingState: Extension = [
  editingField,
  EditorView.focusChangeEffect.of((_state, focusing) =>
    !focusing && document.activeElement?.closest(".cm-content") ? null : setEditing.of(focusing),
  ),
];
