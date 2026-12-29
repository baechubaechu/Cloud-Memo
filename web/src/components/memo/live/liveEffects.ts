import { StateEffect } from "@codemirror/state";

/** 한글 조합이나 마우스로 끄는 동작이 끝나, 미뤄 둔 모양을 맞춘다. */
export const refreshLive = StateEffect.define<null>();

/** 표를 원문으로 고친다. 커서가 표를 벗어나면 다시 표가 된다. */
export const showTableSource = StateEffect.define<number>({ map: (pos, changes) => changes.mapPos(pos) });
