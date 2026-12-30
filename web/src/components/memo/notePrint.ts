// PDF로 내보내기: 노트를 화면과 같은 모양으로 한 번에 그려 인쇄 창을 연다. 인쇄 창에서 "PDF로 저장"을 고른다.
// 에디터는 보이는 부분만 그리므로 그대로 인쇄하지 않고, 같은 모양으로 #memo-print 에 전부 그린다 (globals.css 의 @media print).

import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import type { OverlayStroke } from "@/lib/api";
import { loadFile } from "@/lib/offlineApi";
import { cmEditorVisualTheme, editorBlockTheme, memoEditorContextExtension } from "./editor";
import { renderBlock, renderLine } from "./editorBlockWidgets";
import { EDITOR_CLASS } from "./editorTheme";
import { LiveAttachmentWidget } from "./live/liveAttachments";
import { liveTheme } from "./live/liveTheme";
import { headingLevelClass, parseAttachmentLine } from "./markdown";
import { blocksOf } from "./markdownBlocks";
import { HIGHLIGHT_BLEND, pathFromStroke, penColor } from "./OverlayDrawingLayer";

const ROOT_ID = "memo-print";
/** 본문 글줄의 폭 (max-w-3xl). */
const COLUMN = 768;
/** A4 에서 여백을 뺀 폭 (globals.css 의 @page). */
const PAGE = 688;
const IMAGE_TIMEOUT_MS = 20_000;

/** 안드로이드 앱의 화면(WebView)에는 인쇄 창이 없다. */
export function canPrintNote(): boolean {
  return typeof window !== "undefined" && !window.cloudMemoAndroid;
}

type PrintNote = {
  id: string;
  title: string;
  tags: string[];
  content: string;
  strokes: OverlayStroke[];
  token: string;
  /** 화면의 글줄과 그림 칸. 손그림을 글 위의 같은 자리에 놓는 데 쓴다. */
  column: DOMRect | undefined;
  layer: DOMRect | undefined;
  body: DOMRect | undefined;
};

function div(className: string, ...children: Node[]): HTMLDivElement {
  const el = document.createElement("div");
  el.className = className;
  el.append(...children);
  return el;
}

function drawBody(view: EditorView): HTMLElement {
  const { doc } = view.state;
  const content = div("cm-content cm-lineWrapping");
  content.style.minHeight = "0";
  const isImage = (n: number) => n > 0 && parseAttachmentLine(doc.line(n).text)?.kind === "image";
  const blocks = blocksOf(doc);
  let next = 0;
  for (let n = 1; n <= doc.lines; n += 1) {
    const line = doc.line(n);
    const block = blocks[next];
    if (block?.fromLine === n) {
      next += 1;
      const lines = doc.sliceString(line.from, doc.line(block.toLine).to).split("\n");
      content.append(div(`memo-block memo-block-${block.kind}`, renderBlock(block.kind, lines)));
      n = block.toLine;
    } else {
      const el = renderLine(line.text, (source, alone) => new LiveAttachmentWidget(source, alone).toDOM(view));
      if (n > 1 && headingLevelClass(line.text)) el.classList.add("memo-heading-gap");
      if (isImage(n) && isImage(n - 1)) el.classList.add("memo-live-after-image");
      content.append(el);
    }
  }
  return div(EDITOR_CLASS, div(`cm-editor ${view.themeClasses}`, div("cm-scroller", content)));
}

function drawStroke(stroke: OverlayStroke, width: number): SVGSVGElement {
  const NS = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("width", String(width));
  svg.setAttribute("height", "1");
  svg.style.cssText = "position:absolute;overflow:visible;pointer-events:none";
  const path = document.createElementNS(NS, "path");
  path.setAttribute("d", pathFromStroke(stroke, width));
  path.setAttribute("fill", "none");
  path.setAttribute("stroke-width", String(stroke.width));
  path.setAttribute("stroke-linecap", "round");
  path.setAttribute("stroke-linejoin", "round");
  path.setAttribute("opacity", String(stroke.opacity ?? 1));
  path.style.stroke = penColor(stroke.color);
  if (stroke.tool === "highlighter") path.style.mixBlendMode = String(HIGHLIGHT_BLEND);
  svg.append(path);
  return svg;
}

/**
 * 손그림은 화면의 픽셀 자리로 저장되어 있다. 화면과 같은 폭으로 펼쳐 획마다 그 자리의 줄을 찾아 줄에 붙인다.
 * 그래야 쪽이 나뉘거나 접은 글을 펼쳐 줄이 밀려도 그림이 따라간다.
 */
function placeStrokes(page: HTMLElement, strokes: OverlayStroke[], width: number, left: number, bodyTop: number): void {
  const origin = page.getBoundingClientRect();
  // 태그 줄의 높이가 화면과 달라 본문이 시작하는 자리가 조금 어긋난다.
  const shift = (page.querySelector(".cm-content")?.getBoundingClientRect().top ?? 0) - origin.top - bodyTop;
  const lines = Array.from(page.querySelectorAll<HTMLElement>(".cm-content > *")).map((el) => ({ el, box: el.getBoundingClientRect() }));
  const placed = strokes.map((stroke) => {
    const top = Math.min(...stroke.points.map(([, y]) => y)) + shift;
    const line = lines.find(({ box }) => top < box.bottom - origin.top) ?? lines[lines.length - 1];
    const above = !line || top < lines[0].box.top - origin.top;
    return above ? { stroke, el: page, x: 0, y: 0 } : { stroke, el: line.el, x: line.box.left - origin.left, y: line.box.top - origin.top - shift };
  });
  for (const { stroke, el, x, y } of placed) {
    const svg = drawStroke(stroke, width);
    svg.style.left = `${left - x}px`;
    svg.style.top = `${-y}px`;
    el.style.position = "relative";
    el.append(svg);
  }
}

/** 첨부 이미지는 따로 받아 온다. 다 받거나 못 받은 것이 정해질 때까지 기다린다. */
async function imagesReady(root: HTMLElement): Promise<void> {
  const until = Date.now() + IMAGE_TIMEOUT_MS;
  const waiting = () =>
    Array.from(root.querySelectorAll("img")).some((img) => {
      const block = img.closest(".memo-image-block");
      if (block?.querySelector(".memo-missing")) return false;
      return !img.getAttribute("src") || !img.complete;
    });
  while (waiting() && Date.now() < until) await new Promise((done) => window.setTimeout(done, 100));
}

export async function printNote(note: PrintNote): Promise<void> {
  document.getElementById(ROOT_ID)?.remove();
  // 위젯이 첨부를 읽을 때 쓰는 에디터. 화면에는 붙이지 않는다.
  const view = new EditorView({
    state: EditorState.create({
      doc: note.content.trimEnd(),
      extensions: [
        cmEditorVisualTheme,
        editorBlockTheme,
        liveTheme,
        memoEditorContextExtension({
          token: note.token,
          loadFile: (id) => loadFile(note.token, note.id, id),
          insertFile: () => {},
          navigateLink: () => {},
        }),
      ],
    }),
  });
  try {
    const heading = document.createElement("h1");
    heading.className = "py-2 text-3xl font-semibold tracking-tight text-ink-900";
    heading.textContent = note.title;
    const tags = div("flex min-h-[46px] flex-wrap items-center gap-1.5 pb-4 pt-1 text-[12px] text-ink-900/65");
    tags.append(note.tags.map((tag) => `#${tag}`).join("  "));
    const hasStrokes = note.strokes.length > 0 && !!note.column && !!note.layer && !!note.body;
    const width = hasStrokes ? note.column!.width : COLUMN;
    const page = div("relative", heading, tags, div("py-2", drawBody(view)));
    page.style.width = `${width}px`;
    const root = div("text-ink-900", page);
    root.id = ROOT_ID;
    document.body.append(root);
    await imagesReady(root);
    if (hasStrokes) {
      root.style.cssText = "display:block;position:absolute;top:0;left:0;visibility:hidden";
      placeStrokes(page, note.strokes, note.layer!.width, note.layer!.left - note.column!.left, note.body!.top - note.layer!.top);
      root.style.cssText = "";
    }
    root.querySelectorAll("details").forEach((details) => (details.open = true));
    page.style.setProperty("zoom", String(PAGE / width));

    // 저장할 때 파일 이름으로 쓰인다.
    const appTitle = document.title;
    document.title = note.title.trim() || "제목 없는 노트";
    window.addEventListener(
      "afterprint",
      () => {
        document.title = appTitle;
        root.remove();
      },
      { once: true },
    );
    window.print();
  } finally {
    view.destroy();
  }
}
