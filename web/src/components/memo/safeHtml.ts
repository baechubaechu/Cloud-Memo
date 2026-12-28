// 노트에 적힌 HTML 을 안전하게 그린다. AI 나 웹에서 온 글도 들어오므로, 원문의 요소를 그대로 쓰지 않고
// 허용한 태그만 새로 만든다. 허용한 속성(링크 주소, 펼침, 칸 합치기, 번호) 말고는 모두 버린다.
import { escapeHtml, renderInlineMarkdown } from "./markdown";

const ALLOWED = new Set(
  (
    "a abbr article b blockquote br caption center cite code dd del details div dl dt em figcaption figure " +
    "h1 h2 h3 h4 h5 h6 hr i ins kbd li mark ol p pre q s section small span strong sub summary sup " +
    "table tbody td tfoot th thead tr u ul"
  ).split(" "),
);
/** 안의 글까지 통째로 버리는 태그. 그 밖의 모르는 태그는 껍데기만 벗긴다. */
const DROPPED = new Set(
  "audio base button canvas embed form iframe input link math meta noscript object script select style svg template textarea title video".split(" "),
);
const MAX_DEPTH = 60;

function safeHref(value: string | null): string | null {
  if (!value) return null;
  try {
    const url = new URL(value.trim());
    return ["http:", "https:", "mailto:"].includes(url.protocol) ? url.href : null;
  } catch {
    return null;
  }
}

function copyNumber(from: Element, to: Element, name: string): void {
  const n = Number(from.getAttribute(name));
  if (Number.isInteger(n) && n >= 1 && n <= 1000) to.setAttribute(name, String(n));
}

function appendText(parent: ParentNode, text: string, inLinkOrCode: boolean): void {
  if (inLinkOrCode || !text.includes("[[")) {
    parent.appendChild(document.createTextNode(text));
    return;
  }
  for (const part of text.split(/(!?\[\[[^\[\]\n]+\]\])/)) {
    if (!part) continue;
    const holder = document.createElement("span");
    holder.innerHTML = /^!?\[\[/.test(part) ? renderInlineMarkdown(part) : escapeHtml(part);
    parent.append(...holder.childNodes);
  }
}

function copyChildren(from: Node, to: ParentNode, depth: number, literal: boolean): void {
  if (depth > MAX_DEPTH) return;
  for (const child of Array.from(from.childNodes)) {
    if (child.nodeType === Node.TEXT_NODE) {
      appendText(to, child.nodeValue ?? "", literal);
      continue;
    }
    if (child.nodeType !== Node.ELEMENT_NODE) continue;
    const source = child as Element;
    const tag = source.localName;
    if (DROPPED.has(tag)) continue;
    if (tag === "img") {
      appendText(to, source.getAttribute("alt") ?? "", literal);
      continue;
    }
    if (!ALLOWED.has(tag)) {
      copyChildren(source, to, depth + 1, literal);
      continue;
    }
    const el = document.createElement(tag);
    if (tag === "a") {
      const href = safeHref(source.getAttribute("href"));
      if (href) {
        el.setAttribute("href", href);
        el.setAttribute("target", "_blank");
        el.setAttribute("rel", "noopener noreferrer");
      }
    }
    if (tag === "details" && source.hasAttribute("open")) el.setAttribute("open", "");
    if (tag === "td" || tag === "th") {
      copyNumber(source, el, "colspan");
      copyNumber(source, el, "rowspan");
    }
    if (tag === "ol") copyNumber(source, el, "start");
    copyChildren(source, el, depth + 1, literal || tag === "a" || tag === "code" || tag === "pre");
    to.appendChild(el);
  }
}

export function safeHtmlFragment(html: string): DocumentFragment {
  // DOMParser 의 문서는 화면에 붙지 않아 스크립트가 돌지 않고 이미지도 불러오지 않는다.
  const parsed = new DOMParser().parseFromString(html, "text/html");
  const out = document.createDocumentFragment();
  copyChildren(parsed.body, out, 0, false);
  return out;
}
