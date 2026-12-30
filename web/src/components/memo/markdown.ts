import { wikilinkDisplayLabel } from "./wikilinkPaths";
import { findWhen } from "./todoWhen";

export function escapeHtml(s: string): string {
  return s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/**
 * 본문 안에서 사용하는 첨부 마커 포맷.
 *
 *   이미지:  `![${name}](attachment://${id})`
 *   오디오:  `![audio:${name}](attachment://${id})`     (alt 가 audio: 로 시작)
 *   파일:    `[${name}](attachment://${id})`
 *
 * id 는 attachments 테이블의 UUID. 본문에는 텍스트만 저장되고,
 * 렌더 시점에 editor 모듈이 인증 토큰을 사용해 실제 미디어로 교체한다.
 */
export type AttachmentMarkerKind = "image" | "audio" | "file";
export type AttachmentImageAlign = "left" | "center" | "right";
export type AttachmentMarker = {
  kind: AttachmentMarkerKind;
  id: string;
  /** 사용자에게 보여줄 라벨 (alt 또는 link text). */
  label: string;
  /** 이미지 블록 렌더 폭(px). 기존 마커에는 없을 수 있다. */
  width?: number;
  /** 이미지 블록 정렬. 기존 마커에는 없을 수 있다. */
  align?: AttachmentImageAlign;
};

const ATTACHMENT_URL = /attachment:\/\/([0-9a-fA-F-]{8,})/;
const IMAGE_LINE_RE = /^!\[([^\]]*)\]\(attachment:\/\/([0-9a-fA-F-]{8,})\)\s*$/;
const FILE_LINE_RE = /^\[([^\]]*)\]\(attachment:\/\/([0-9a-fA-F-]{8,})\)\s*$/;

function parseImageAlt(alt: string): Pick<AttachmentMarker, "label" | "width" | "align"> {
  const parts = alt.split("|");
  const labelParts = [parts[0] || ""];
  let width: number | undefined;
  let align: AttachmentImageAlign | undefined;
  for (const part of parts.slice(1)) {
    const trimmed = part.trim();
    const widthMatch = trimmed.match(/^w=(\d{2,4})$/);
    if (widthMatch) {
      const next = Number(widthMatch[1]);
      if (Number.isFinite(next)) width = Math.min(1200, Math.max(80, next));
      continue;
    }
    const alignMatch = trimmed.match(/^align=(left|center|right)$/);
    if (alignMatch) {
      align = alignMatch[1] as AttachmentImageAlign;
      continue;
    }
    labelParts.push(part);
  }
  return { label: labelParts.join("|").trim(), width, align };
}

export function serializeAttachmentMarker(m: AttachmentMarker): string {
  const safeLabel = m.label.replaceAll("]", "").replaceAll("[", "").replaceAll("\n", " ");
  if (m.kind === "image") {
    const meta: string[] = [];
    if (m.width) meta.push(`w=${Math.min(1200, Math.max(80, Math.round(m.width)))}`);
    if (m.align) meta.push(`align=${m.align}`);
    const alt = [safeLabel, ...meta].filter(Boolean).join("|");
    return `![${alt}](attachment://${m.id})`;
  }
  if (m.kind === "audio") return `![audio:${safeLabel}](attachment://${m.id})`;
  return `[${safeLabel || "첨부 파일"}](attachment://${m.id})`;
}

export function parseAttachmentLine(line: string): AttachmentMarker | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith("!") && !trimmed.startsWith("[")) return null;
  if (!ATTACHMENT_URL.test(trimmed)) return null;

  const img = trimmed.match(IMAGE_LINE_RE);
  if (img) {
    const alt = img[1] || "";
    const id = img[2];
    if (alt.startsWith("audio:")) {
      return { kind: "audio", id, label: alt.slice("audio:".length).trim() };
    }
    return { kind: "image", id, ...parseImageAlt(alt) };
  }
  const file = trimmed.match(FILE_LINE_RE);
  if (file) {
    return { kind: "file", id: file[2], label: file[1] || "첨부 파일" };
  }
  return null;
}

/** editor.ts 가 후처리할 수 있도록 placeholder HTML 을 만든다. */
function renderAttachmentPlaceholderHtml(m: AttachmentMarker): string {
  const safeLabel = escapeHtml(m.label);
  const idAttr = escapeHtml(m.id);
  if (m.kind === "image") {
    const widthAttr = m.width ? ` data-att-width="${m.width}"` : "";
    const alignAttr = m.align ? ` data-att-align="${m.align}"` : "";
    return `<span class="memo-attachment memo-attachment-image" data-att-id="${idAttr}" data-att-kind="image" data-att-label="${safeLabel}"${widthAttr}${alignAttr}><span class="memo-attachment-fallback">\u{1F5BC} ${safeLabel || "이미지"}</span></span>`;
  }
  if (m.kind === "audio") {
    return `<span class="memo-attachment memo-attachment-audio" data-att-id="${idAttr}" data-att-kind="audio" data-att-label="${safeLabel}"><span class="memo-attachment-fallback">\u{1F3A4} ${safeLabel || "음성"}</span></span>`;
  }
  return `<span class="memo-attachment memo-attachment-file" data-att-id="${idAttr}" data-att-kind="file" data-att-label="${safeLabel}"><span class="memo-attachment-fallback">\u{1F4CE} ${safeLabel || "파일"}</span></span>`;
}

/** `*기울임*`. `3*4*5` 나 `*.ts` 같은 글은 건드리지 않는다. 앞 글자를 함께 잡는다. */
const ITALIC = /(^|[^\w*\\])\*((?![\s*])[^*\n]*[^\s*])\*(?![\w*])/g;

/** when 이면 할 일의 날짜 표시(`@1/10`)에 색을 입힌다. */
export function renderInlineMarkdown(s: string, when = false): string {
  // 위키링크는 자리표시자로 빼 두었다가 마지막에 넣는다. 그대로 두면 아래의 굵게·코드
  // 변환이 링크 태그의 속성 안까지 들어가 HTML 이 깨지고 엉뚱한 노트로 이동한다.
  // 옵시디언의 노트 끼워 넣기(`![[노트]]`)는 아직 펼치지 않고 링크로 보여 준다.
  const links: string[] = [];
  const masked = s.replace(/[\uE000\uE001]/g, "").replace(/!?\[\[([^\[\]\n]+)\]\]/g, (_m, inner: string) => {
    const target = escapeHtml(inner);
    const label = escapeHtml(wikilinkDisplayLabel(inner));
    links.push(
      `<a class="memo-wikilink text-indigo-700 underline underline-offset-2" href="#" data-link="${target}">${label}</a>`,
    );
    return `\uE000${links.length - 1}\uE001`;
  });
  let dated = masked;
  for (const tag of when ? findWhen(masked).reverse() : []) {
    links.push(`<span class="memo-when">${escapeHtml(masked.slice(tag.from, tag.to))}</span>`);
    dated = `${dated.slice(0, tag.from)}\uE000${links.length - 1}\uE001${dated.slice(tag.to)}`;
  }
  let out = escapeHtml(dated);
  // Markdown link: [text](url)
  out = out.replace(
    /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g,
    `<a class="text-sky-700 underline underline-offset-2" href="$2" target="_blank" rel="noreferrer">$1</a>`,
  );
  out = out.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  out = out.replace(ITALIC, "$1<em>$2</em>");
  out = out.replace(/`([^`]+)`/g, '<code class="rounded bg-black/5 px-1 py-0.5 font-mono text-[0.9em]">$1</code>');
  return out.replace(/\uE000(\d+)\uE001/g, (_m, index: string) => links[Number(index)] ?? "");
}

export type WikilinkRange = {
  from: number;
  to: number;
  title: string;
};

export function isWikilinkEditPosition(line: string, link: WikilinkRange, cursor: number): boolean {
  const from = link.from > 0 && /[ \t]/.test(line[link.from - 1]) ? link.from - 1 : link.from;
  const to = link.to < line.length && /[ \t]/.test(line[link.to]) ? link.to + 1 : link.to;
  return cursor >= from && cursor <= to;
}

export function parseWikilinks(line: string): WikilinkRange[] {
  const out: WikilinkRange[] = [];
  const re = /\[\[([^\[\]\n]+)\]\]/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(line)) !== null) {
    out.push({
      from: m.index,
      to: m.index + m[0].length,
      title: m[1],
    });
  }
  return out;
}

export type ChecklistLine = {
  checked: boolean;
  text: string;
  /** `[ ]` / `[x]` 내부 상태 문자의 raw offset. */
  stateOffset: number;
  /** 리스트/체크박스 prefix 이후 본문 시작 raw offset. */
  textOffset: number;
};

export function parseChecklistLine(line: string): ChecklistLine | null {
  const m = line.match(/^(\s*[-*]\s+\[)( |x|X)(\]\s+)(.*)$/);
  if (!m) return null;
  return {
    checked: m[2].toLowerCase() === "x",
    text: m[4],
    stateOffset: m[1].length,
    textOffset: m[1].length + m[2].length + m[3].length,
  };
}

export type QuoteLine = {
  /** 줄 시작의 들여쓰기. */
  indent: string;
  /** `> ` 까지 합친 prefix 길이 (raw line 기준). */
  prefixLen: number;
  /** prefix 다음 본문. */
  text: string;
};

/** `> 본문` 또는 `   > 본문` 형태의 인용 줄을 인식한다. `>` 다음 공백 1개 이상 필수. */
export function parseQuoteLine(line: string): QuoteLine | null {
  const m = line.match(/^(\s*)>(\s+)(.*)$/);
  if (!m) return null;
  const indent = m[1] ?? "";
  const space = m[2] ?? " ";
  return {
    indent,
    prefixLen: indent.length + 1 + space.length,
    text: m[3] ?? "",
  };
}

export type ListLine = {
  /** 화면에 보이는 표시: 글머리표는 `•`, 번호는 그대로 `1.`. */
  marker: string;
  /** 들여쓴 단계. 0 이 맨 바깥. */
  depth: number;
  /** 들여쓰기·표시·공백까지 합친 prefix 길이 (raw line 기준). */
  prefixLen: number;
  text: string;
};

/** `- 본문`, `* 본문`, `1. 본문` 과 들여쓴 하위 목록. 체크리스트는 따로 처리한다. */
export function parseListLine(line: string): ListLine | null {
  if (parseChecklistLine(line)) return null;
  const m = line.match(/^([ \t]*)([-*]|\d{1,9}[.)])([ \t]+)(.*)$/);
  if (!m) return null;
  const columns = [...m[1]].reduce((n, ch) => n + (ch === "\t" ? 4 : 1), 0);
  return {
    marker: m[2] === "-" || m[2] === "*" ? "•" : m[2],
    depth: Math.min(8, Math.ceil(columns / 4)),
    prefixLen: m[1].length + m[2].length + m[3].length,
    text: m[4],
  };
}

/** 목록 본문이 시작하는 위치. 편집 중인 줄과 렌더된 줄이 같은 값을 써야 줄이 흔들리지 않는다. */
export function listIndent(list: ListLine): string {
  return `${(list.depth + 1) * 1.5}em`;
}

export function renderMarkdownLineHtml(line: string): string {
  if (!line.trim()) return "&nbsp;";
  const att = parseAttachmentLine(line);
  if (att) return renderAttachmentPlaceholderHtml(att);
  const checklist = parseChecklistLine(line);
  if (checklist) {
    const checkedAttr = checklist.checked ? ' aria-checked="true" data-checked="true"' : ' aria-checked="false"';
    const mark = checklist.checked ? "✓" : "";
    const textCls = checklist.checked ? "line-through text-ink-900/45" : "text-ink-900";
    return `<span class="memo-checklist-line inline-flex items-start gap-2 align-top"><button type="button" role="checkbox"${checkedAttr} class="memo-checklist-box mt-[5px] grid h-4 w-4 shrink-0 place-items-center rounded border border-ink-900/25 bg-white text-[11px] leading-none text-white data-[checked=true]:border-emerald-500 data-[checked=true]:bg-emerald-500" data-checklist-toggle="1">${mark}</button><span class="${textCls}">${renderInlineMarkdown(checklist.text, !checklist.checked)}</span></span>`;
  }
  const heading = line.match(/^(#{1,6})\s+(.+)$/);
  // 크기와 여백은 줄 전체에 붙는 headingLevelClass 가 정한다 (편집 중인 줄과 같은 규칙).
  if (heading) return renderInlineMarkdown(heading[2]);
  const list = parseListLine(line);
  if (list) {
    return `<span class="memo-list-prefix">${escapeHtml(list.marker)}</span>${renderInlineMarkdown(list.text, true)}`;
  }
  if (line.startsWith("> ")) {
    return `<span class="border-l-2 border-ink-900/20 pl-2 text-ink-900/75">${renderInlineMarkdown(line.slice(2))}</span>`;
  }
  return renderInlineMarkdown(line);
}

export function headingLevelClass(line: string): string | null {
  const m = line.match(/^(#{1,6})\s+/);
  if (!m) return null;
  const level = Math.min(6, m[1].length);
  if (level === 1) return "cm-heading-l1";
  if (level === 2) return "cm-heading-l2";
  if (level === 3) return "cm-heading-l3";
  return "cm-heading-l4";
}

/** 화면에 보이는 글자 하나와, 그 글자가 원문 줄에서 있던 위치. */
type VisibleChar = { ch: string; raw: number };

function inlineVisibleChars(text: string, base: number): VisibleChar[] {
  let out: VisibleChar[] = [];
  const push = (from: number, to: number) => {
    for (let i = from; i < to; i += 1) out.push({ ch: text[i], raw: base + i });
  };
  // renderInlineMarkdown 과 같은 순서로 푼다. 링크 이름은 뒤 단계의 기호로 읽히지 않게 가린다.
  let last = 0;
  for (const m of text.matchAll(/!?\[\[([^\[\]\n]+)\]\]/g)) {
    push(last, m.index);
    const label = wikilinkDisplayLabel(m[1]);
    const innerFrom = m.index + m[0].indexOf("[[") + 2;
    const at = m[1].lastIndexOf(label);
    for (let i = 0; i < label.length; i += 1) {
      out.push({ ch: "\uE000", raw: base + innerFrom + (at < 0 ? 0 : at + i) });
    }
    last = m.index + m[0].length;
  }
  push(last, text.length);
  const unwrap = (re: RegExp, open: number) => {
    const joined = out.map((c) => c.ch).join("");
    const next: VisibleChar[] = [];
    let from = 0;
    for (const m of joined.matchAll(re)) {
      const inner = m[m.length - 1];
      const start = m.index + (m.length > 2 ? m[1].length : 0);
      next.push(...out.slice(from, start), ...out.slice(start + open, start + open + inner.length));
      from = m.index + m[0].length;
    }
    next.push(...out.slice(from));
    out = next;
  };
  unwrap(/\[([^\]]+)\]\((?:https?:\/\/[^\s)]+)\)/g, 1);
  unwrap(/\*\*([^*]+)\*\*/g, 2);
  unwrap(ITALIC, 1);
  unwrap(/`([^`]+)`/g, 1);
  return out;
}

/** 렌더된 줄의 글자들. prefix 는 글머리표처럼 원문 본문에 없는 앞쪽 글자 수. */
function visibleLine(rawLine: string): { chars: VisibleChar[]; prefix: number; textFrom: number } {
  const build = (prefix: string, textFrom: number) => ({
    chars: [
      ...prefix.split("").map((ch) => ({ ch, raw: textFrom - 1 })),
      ...inlineVisibleChars(rawLine.slice(textFrom), textFrom),
    ],
    prefix: prefix.length,
    textFrom,
  });
  const checklist = parseChecklistLine(rawLine);
  if (checklist) return build(checklist.checked ? "✓" : "", checklist.textOffset);
  const heading = rawLine.match(/^(#{1,6})\s+(?=.)/);
  if (heading) return build("", heading[0].length);
  const list = parseListLine(rawLine);
  if (list) return build(list.marker, list.prefixLen);
  if (rawLine.startsWith("> ")) return build("", 2);
  return build("", 0);
}

/** 원문 줄의 위치 → 렌더된 글자 위치 (선택 표시용). */
export function getRenderedOffset(rawLine: string, rawOffset: number): number {
  return visibleLine(rawLine).chars.filter((c) => c.raw < rawOffset).length;
}

/** 렌더된 글자 위치 → 원문 줄의 위치 (클릭한 자리에 커서를 놓을 때). */
export function getRawOffset(rawLine: string, renderedOffset: number): number {
  const { chars, prefix, textFrom } = visibleLine(rawLine);
  if (renderedOffset < prefix) return textFrom;
  return chars[renderedOffset]?.raw ?? rawLine.length;
}
