/**
 * CodeMirror Facet 으로 에디터 인스턴스별 컨텍스트를 주입한다.
 * (토큰·첨부 읽기·파일 삽입·위키링크 이동) — 전역 슬롯 대신 view.state 에만 존재.
 */

import { Facet } from "@codemirror/state";
import type { Extension } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import type { TodoNote } from "./useTodoCounts";

/** 단일 메모 에디터에 필요한 주입 의존성. */
export type MemoEditorContext = {
  token: string;
  /** 첨부 원본. 기기에 둔 것이 있으면 그것을 쓴다. 불러오지 못하면 null. */
  loadFile: (attachmentId: string) => Promise<Blob | null>;
  insertFile: (file: File) => void;
  noteId?: () => string | undefined;
  /** 첨부의 크기(바이트). 모르면 undefined. */
  fileSize?: (attachmentId: string) => number | undefined;
  navigateLink: (title: string, newTab: boolean) => void;
  /** 열린 노트가 데일리 노트인지와, 횟수로 정한 할 일을 앞서 한 횟수 (useTodoCounts). 아직 모르면 null. */
  todoNote?: () => TodoNote | null;
  /** 데일리 노트에 날짜나 반복을 적은 할 일을 예정된 할 일로 옮긴다. */
  planTodo?: (text: string) => void;
};

export const memoEditorContextFacet = Facet.define<MemoEditorContext | null, MemoEditorContext | null>({
  combine: (values) => {
    for (let i = values.length - 1; i >= 0; i--) {
      const v = values[i];
      if (v != null) return v;
    }
    return null;
  },
});

export function memoEditorContextExtension(ctx: MemoEditorContext): Extension {
  return memoEditorContextFacet.of(ctx);
}

export function getMemoEditorContext(view: EditorView): MemoEditorContext | null {
  return view.state.facet(memoEditorContextFacet);
}
