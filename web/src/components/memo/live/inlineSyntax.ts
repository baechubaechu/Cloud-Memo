// 한 줄 안의 서식 찾기: 굵게, 기울임, 취소선, 형광펜, 코드, 링크, 웹 주소, 위키링크, 첨부.
//
// CodeMirror 의 구문 트리 대신 줄 단위로 직접 찾는다. 구문 트리(CommonMark)는 `**'인용'**은` 처럼 닫는 기호 뒤에
// 한글이 붙으면 굵게로 보지 않고, 글 아래의 `---` 를 제목으로 읽으며, 화면 아래쪽은 나중에 분석해 줄 높이가 바뀐다.
//
// 결과는 원문을 바꾸지 않는 세 가지 범위다. 본문(liveLines)과 표 칸(renderInline)이 같은 결과로 그린다.
import { parseAttachmentLine, type AttachmentMarker } from "../markdown";
import { findWhen } from "../todoWhen";
import { wikilinkDisplayLabel } from "../wikilinkPaths";

export type InlineStyle = "strong" | "em" | "strike" | "mark" | "code" | "link" | "wikilink" | "underline" | "sub" | "sup" | "small" | "when";

/** 커서가 from~to 에 닿으면 hidden 의 기호가 원문으로 보인다. */
export type InlineToken = {
  from: number;
  to: number;
  /** 평소에 숨기는 기호의 범위. */
  hidden: { from: number; to: number }[];
  styles: InlineStyle[];
  /** 바깥 주소. */
  href?: string;
  /** 위키링크의 대상. */
  target?: string;
  /** 보이는 이름이 원문에 그대로 없을 때(주소처럼 적힌 이름) 대신 보여 줄 글. */
  label?: string;
};

export type InlineAttachment = { from: number; to: number; marker: AttachmentMarker };
export type InlineSyntax = { tokens: InlineToken[]; attachments: InlineAttachment[] };

/** 이미 읽은 글자 자리. 뒤 단계의 기호로 읽히지 않는다. */
const MASK = "\uE000";
const NOTHING: InlineSyntax = { tokens: [], attachments: [] };
const SPECIAL = /[`*_~=[\]<]|https?:/;

const WORD = "[\\p{L}\\p{N}_]";
const PAIRS: { re: RegExp; size: number; styles: InlineStyle[] }[] = [
  { re: /\*\*\*(?![\s*])([^*]*[^\s*])\*\*\*/g, size: 3, styles: ["strong", "em"] },
  { re: /\*\*(?![\s*])((?:[^*]|\*(?!\*))*?[^\s])\*\*/g, size: 2, styles: ["strong"] },
  { re: new RegExp(`(?<!${WORD})__(?![\\s_])((?:[^_]|_(?!_))*?[^\\s])__(?!${WORD})`, "gu"), size: 2, styles: ["strong"] },
  { re: /~~(?![\s~])([^~]*[^\s~])~~/g, size: 2, styles: ["strike"] },
  { re: /==(?![\s=])([^=]*[^\s=])==/g, size: 2, styles: ["mark"] },
  { re: /(?<![\w*])\*(?![\s*])([^*]*[^\s*])\*(?![\w*])/g, size: 1, styles: ["em"] },
  { re: new RegExp(`(?<!${WORD})_(?![\\s_])([^_]*[^\\s_])_(?!${WORD})`, "gu"), size: 1, styles: ["em"] },
];

const TAG_STYLE: Record<string, InlineStyle> = {
  strong: "strong", b: "strong", em: "em", i: "em", u: "underline", s: "strike", del: "strike",
  mark: "mark", sub: "sub", sup: "sup", kbd: "code", small: "small",
};

/** 주소 끝에 붙은 문장 부호를 뗀다. 짝이 맞는 괄호는 주소의 일부다. */
function trimUrl(url: string): string {
  let out = url;
  for (;;) {
    const last = out[out.length - 1];
    if (/[.,;:!?'"*~_=|\\]/.test(last)) out = out.slice(0, -1);
    else if (last === ")" && out.split(")").length > out.split("(").length) out = out.slice(0, -1);
    else return out;
  }
}

export function parseInline(text: string, cell = false): InlineSyntax {
  if (!SPECIAL.test(text)) return NOTHING;
  const tokens: InlineToken[] = [];
  const attachments: InlineAttachment[] = [];
  let rest = text.replace(/\uE000/g, " ");
  const mask = (from: number, to: number) => {
    rest = rest.slice(0, from) + MASK.repeat(to - from) + rest.slice(to);
  };
  const each = (re: RegExp, found: (m: RegExpExecArray) => void) => {
    // 찾은 것을 가리면서 나아가므로 시작할 때의 글을 기준으로 훑는다.
    for (const m of [...rest.matchAll(re)]) found(m as RegExpExecArray);
  };

  each(/(?<!`)(`+)(?!`)(.*?[^`])\1(?!`)/g, (m) => {
    const to = m.index + m[0].length;
    const size = m[1].length;
    tokens.push({
      from: m.index,
      to,
      hidden: [{ from: m.index, to: m.index + size }, { from: to - size, to }],
      styles: ["code"],
    });
    mask(m.index, to);
  });
  each(/\\[!-/:-@[-`{-~]/g, (m) => mask(m.index, m.index + 2));
  each(/!?\[[^\]]*\]\(attachment:\/\/[0-9a-fA-F-]{8,}\)/g, (m) => {
    const marker = parseAttachmentLine(m[0]);
    if (!marker) return;
    attachments.push({ from: m.index, to: m.index + m[0].length, marker });
    mask(m.index, m.index + m[0].length);
  });
  // `\|` 는 앞 단계에서 가려졌으므로 이름은 원문에서 읽는다.
  each(/!?\[\[([^[\]\n]+)\]\]/g, (m) => {
    const to = m.index + m[0].length;
    const nameFrom = m.index + m[0].indexOf("[[") + 2;
    const raw = text.slice(nameFrom, to - 2);
    const target = raw.replace(/\\\|/g, "|");
    const label = wikilinkDisplayLabel(target);
    const at = raw.lastIndexOf(label);
    const labelFrom = label && at >= 0 ? nameFrom + at : nameFrom;
    const labelTo = label && at >= 0 ? labelFrom + label.length : to - 2;
    tokens.push({
      from: m.index,
      to,
      hidden: [{ from: m.index, to: labelFrom }, { from: labelTo, to }],
      styles: ["wikilink"],
      target: target.trim(),
      ...(label && at < 0 ? { label } : {}),
    });
    mask(m.index, to);
  });
  each(/\[([^\]]+)\]\((https?:\/\/(?:[^\s()]|\([^\s()]*\))+)\)/g, (m) => {
    const to = m.index + m[0].length;
    const labelTo = m.index + 1 + m[1].length;
    tokens.push({
      from: m.index,
      to,
      hidden: [{ from: m.index, to: m.index + 1 }, { from: labelTo, to }],
      styles: ["link"],
      href: text.slice(labelTo + 2, to - 1),
    });
    // 링크 글 안의 굵게 같은 서식은 그대로 읽는다.
    mask(m.index, m.index + 1);
    mask(labelTo, to);
  });
  each(/https?:\/\/(?:[!-;=?-~]|(?<=[/=_-])[^\x00-\x7f\uE000\s]+)+/g, (m) => {
    const url = trimUrl(m[0]);
    if (url.length < 10) return;
    tokens.push({ from: m.index, to: m.index + url.length, hidden: [], styles: ["link"], href: url });
    mask(m.index, m.index + url.length);
  });
  if (cell) {
    each(/<(strong|b|em|i|u|s|del|mark|sub|sup|kbd|small)>(.*?)<\/\1>/gi, (m) => {
      const to = m.index + m[0].length;
      const open = m[1].length + 2;
      tokens.push({
        from: m.index,
        to,
        hidden: [{ from: m.index, to: m.index + open }, { from: to - open - 1, to }],
        styles: [TAG_STYLE[m[1].toLowerCase()]],
      });
      mask(m.index, m.index + open);
      mask(to - open - 1, to);
    });
  }
  for (const { re, size, styles } of PAIRS) {
    each(re, (m) => {
      const to = m.index + m[0].length;
      tokens.push({
        from: m.index,
        to,
        hidden: [{ from: m.index, to: m.index + size }, { from: to - size, to }],
        styles,
      });
      mask(m.index, m.index + size);
      mask(to - size, to);
    });
  }
  return { tokens, attachments };
}

export const STYLE_CLASS: Record<InlineStyle, string> = {
  strong: "memo-strong",
  em: "memo-em",
  strike: "memo-strike",
  mark: "memo-mark",
  code: "memo-inline-code",
  link: "memo-link",
  wikilink: "memo-link memo-wikilink",
  underline: "memo-underline",
  sub: "memo-sub",
  sup: "memo-sup",
  small: "memo-small",
  when: "memo-when",
};

/** 첨부 표시를 그리는 함수. 주지 않으면 첨부의 이름만 보인다. */
export type DrawAttachment = (source: string, alone: boolean) => Node;
type InlineOptions = { cell?: boolean; when?: boolean; attachment?: DrawAttachment };

/** 표 칸처럼 편집 중이 아닌 글을 그린다. 글자는 모두 글자 노드로 넣으므로 원문의 HTML 이 실행되지 않는다.
 * cell 이면 표 칸의 규칙(`\|`, `<br>`, `<b>` 같은 태그)도 읽고, when 이면 할 일의 날짜 표시(`@1/10`)에 색을 입힌다. */
export function renderInline(text: string, { cell = false, when = false, attachment }: InlineOptions = {}): DocumentFragment {
  const { tokens: found, attachments } = parseInline(text, cell);
  // 서식이 없는 줄은 같은 목록을 나눠 쓰므로 그대로 두고 베껴서 더한다.
  const tokens = [...found];
  if (when) {
    for (const { from, to } of findWhen(text)) {
      if (!tokens.some((t) => t.from < to && t.to > from && (t.href || t.target || t.styles.includes("code")))) {
        tokens.push({ from, to, hidden: [], styles: ["when"] });
      }
    }
  }
  const out = document.createDocumentFragment();
  const hidden = new Array<boolean>(text.length).fill(false);
  for (const token of tokens) for (const h of token.hidden) hidden.fill(true, h.from, h.to);
  if (cell) for (const m of text.matchAll(/\\\|/g)) hidden[m.index] = true;
  const breaks = new Map((cell ? [...text.matchAll(/<br\s*\/?>/gi)] : []).map((m) => [m.index, m[0].length]));
  const active = (i: number) => tokens.filter((t) => i >= t.from && i < t.to);
  let i = 0;
  while (i < text.length) {
    const file = attachments.find((a) => a.from === i);
    if (file) {
      const source = text.slice(file.from, file.to);
      out.append(attachment ? attachment(source, text.trim() === source) : file.marker.label);
      i = file.to;
      continue;
    }
    const br = breaks.get(i);
    if (br && !active(i).some((t) => t.styles.includes("code"))) {
      out.append(document.createElement("br"));
      i += br;
      continue;
    }
    if (hidden[i]) {
      i += 1;
      continue;
    }
    const now = active(i);
    const named = now.find((t) => t.label);
    let end = i + 1;
    while (
      end < text.length && !hidden[end] && !breaks.has(end) && !attachments.some((a) => a.from === end) &&
      active(end).length === now.length && active(end).every((t, n) => t === now[n])
    ) end += 1;
    const piece = named?.label ?? text.slice(i, end);
    if (now.length === 0) out.append(piece);
    else {
      const href = now.find((t) => t.href)?.href;
      const span = document.createElement(href ? "a" : "span");
      span.className = now.flatMap((t) => t.styles.map((s) => STYLE_CLASS[s])).join(" ");
      if (href) {
        span.dataset.href = href;
        for (const [name, value] of [["href", href], ["target", "_blank"], ["rel", "noreferrer"]]) span.setAttribute(name, value);
      }
      const target = now.find((t) => t.target)?.target;
      if (target) span.dataset.link = target;
      span.textContent = piece;
      out.append(span);
    }
    i = end;
  }
  return out;
}
