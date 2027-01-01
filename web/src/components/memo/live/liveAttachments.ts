// 본문의 첨부. 표시(`![이름](attachment://id)`)를 그 자리에서 이미지·오디오·파일로 바꿔 그린다.
// 표시가 같으면 다른 줄에 글을 쳐도 DOM 이 그대로 남아, 이미지가 깜빡이거나 오디오가 끊기지 않는다.
import { type EditorView, ViewPlugin, type ViewUpdate, WidgetType } from "@codemirror/view";
import { parseAttachmentLine, serializeAttachmentMarker, type AttachmentMarker } from "../markdown";
import { placeImage, renderAttachment, setSelectedAttachment, type ImagePatch } from "../editorHydrate";
import { removeWholeAttachmentLine } from "../editorAttachmentLine";

const drawn = new WeakMap<HTMLElement, string>();

/** 가운데나 오른쪽에 둔 이미지는 줄 전체를 차지한다. 왼쪽에 둔 것은 커서가 바로 옆에 서도록 제 폭만 쓴다. */
function isLine(marker: AttachmentMarker | null, alone: boolean): boolean {
  return alone && (marker?.align === "center" || marker?.align === "right");
}

export class LiveAttachmentWidget extends WidgetType {
  constructor(
    /** 원문의 표시 그대로. */
    readonly source: string,
    /** 한 줄에 첨부만 있는지. */
    readonly alone: boolean,
  ) {
    super();
  }

  eq(other: LiveAttachmentWidget): boolean {
    return this.source === other.source && this.alone === other.alone;
  }

  toDOM(view: EditorView): HTMLElement {
    const wrap = document.createElement("span");
    const marker = parseAttachmentLine(this.source);
    wrap.className = "memo-live-attachment";
    wrap.classList.toggle("is-line", isLine(marker, this.alone));
    wrap.contentEditable = "false";
    if (!marker) return wrap;
    drawn.set(wrap, this.source);
    /** 지금 원문에서의 자리. 위의 글이 바뀌면 달라진다. */
    const range = () => {
      const from = view.posAtDOM(wrap);
      return { from, to: from + (drawn.get(wrap) ?? this.source).length };
    };
    wrap.append(
      renderAttachment(view, marker, {
        change: (patch: ImagePatch) => {
          const { from, to } = range();
          const now = parseAttachmentLine(view.state.doc.sliceString(from, to));
          if (!now) return;
          const insert = serializeAttachmentMarker({ ...now, ...patch });
          view.dispatch({ changes: { from, to, insert }, selection: { anchor: from + insert.length } });
        },
        remove: () => {
          const { from, to } = range();
          const line = view.state.doc.lineAt(from);
          if (line.text.trim().length === to - from) removeWholeAttachmentLine(view, line);
          else view.dispatch({ changes: { from, to }, userEvent: "delete.attachment" });
        },
      }),
    );
    wrap.addEventListener("mousedown", (ev) => {
      if (ev.button !== 0 || view.state.readOnly || (ev.target as HTMLElement).closest("audio, a, button")) return;
      ev.preventDefault();
      view.dispatch({ selection: { anchor: range().to } });
      view.focus();
      // 커서가 옮겨 오며 줄이 다시 그려지면 click 이 오지 않을 수 있어 여기서 고른다.
      const image = (ev.target as HTMLElement).closest<HTMLElement>(".memo-image-block");
      if (image) setSelectedAttachment(marker.id, image);
    });
    return wrap;
  }

  /** 크기나 정렬만 바뀌면 이미지를 다시 읽지 않는다. */
  updateDOM(dom: HTMLElement): boolean {
    const before = parseAttachmentLine(drawn.get(dom) ?? "");
    const after = parseAttachmentLine(this.source);
    if (!before || !after || before.kind !== "image" || after.kind !== "image") return false;
    if (before.id !== after.id || before.label !== after.label) return false;
    const image = dom.querySelector<HTMLElement>(".memo-image-block");
    if (!image) return false;
    drawn.set(dom, this.source);
    dom.classList.toggle("is-line", isLine(after, this.alone));
    placeImage(image, after.width, after.align);
    return true;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

/**
 * 첨부 바로 앞뒤에 글을 치면 그 글을 다음(이전) 줄로 내린다. 첨부는 한 줄을 혼자 쓰는 형식이라, 글이 붙으면
 * 한 줄짜리 첨부로 읽는 곳에서 원문으로 보인다. 한글은 조합이 끝난 뒤에 내려야 글자가 끊기지 않는다.
 */
export const attachmentLineGuard = ViewPlugin.fromClass(
  class {
    private pending: number | null = null;

    constructor(private readonly view: EditorView) {}

    update(update: ViewUpdate): void {
      if (!update.docChanged) return;
      if (this.pending !== null) this.pending = update.changes.mapPos(this.pending, -1);
      if (update.transactions.some((tr) => tr.isUserEvent("input"))) {
        update.changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => {
          const line = update.startState.doc.lineAt(fromA);
          if (fromA !== toA || inserted.lines > 1 || !parseAttachmentLine(line.text)) return;
          this.pending = update.changes.mapPos(line.from, -1);
        });
      }
      if (this.pending !== null) queueMicrotask(() => this.split());
    }

    split(): void {
      const { view, pending } = this;
      if (pending === null || view.composing) return;
      this.pending = null;
      if (pending > view.state.doc.length) return;
      const line = view.state.doc.lineAt(pending);
      const m = line.text.match(/^(.*?)(!?\[[^\]]*\]\(attachment:\/\/[0-9a-fA-F-]{8,}\))(.*)$/);
      if (!m) return;
      const at = m[1].trim() ? line.from + m[1].length : m[3].trim() ? line.from + m[1].length + m[2].length : null;
      if (at === null) return;
      // 앞에 친 글의 커서는 그 글 끝에, 뒤에 친 글의 커서는 내려간 글 끝에 남긴다.
      const head = view.state.selection.main.head;
      const after = !m[1].trim();
      view.dispatch({
        changes: { from: at, insert: "\n" },
        selection: { anchor: after && head >= at ? head + 1 : head },
        userEvent: "input.type",
        scrollIntoView: true,
      });
    }
  },
  {
    eventObservers: {
      compositionend() {
        window.setTimeout(() => this.split(), 0);
      },
    },
  },
);
