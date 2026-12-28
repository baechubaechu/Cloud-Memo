// 여러 줄이 한 덩어리로 그려지는 블록 찾기: 속성, 코드 블록, 표, 구분선, HTML.
// 닫히지 않은 블록(쓰는 중인 ``` 나 <details>)은 블록으로 보지 않는다. 그래야 첫 줄을 치는 순간
// 아래 본문이 통째로 바뀌지 않는다.
import { renderInlineMarkdown } from "./markdown";

export type MarkdownBlockKind = "properties" | "code" | "table" | "rule" | "html";
/** 줄 번호는 1부터. 두 끝을 모두 포함한다. */
export type MarkdownBlock = { kind: MarkdownBlockKind; fromLine: number; toLine: number };

const FENCE = /^\s*(`{3,}|~{3,})([^`]*)$/;
const RULE = /^ {0,3}([-*_])[ \t]*(?:\1[ \t]*){2,}$/;
const TABLE_DELIMITER = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/;
const HTML_START =
  /^ {0,3}<(details|div|ul|ol|li|dl|table|p|blockquote|section|article|figure|center|pre|h[1-6]|hr|br)(?=[\s/>])/i;

function propertiesEnd(lines: readonly string[]): number {
  if (lines[0]?.trimEnd() !== "---") return -1;
  const end = lines.findIndex((line, i) => i > 0 && line.trimEnd() === "---");
  if (end < 0) return -1;
  const first = lines.slice(1, end).find((line) => line.trim());
  // 구분선 두 개 사이에 글을 쓴 노트를 속성으로 보지 않는다.
  return first === undefined || /^[^\s:#-][^:]*:(\s|$)/.test(first) ? end : -1;
}

function codeEnd(lines: readonly string[], start: number): number {
  const open = lines[start].match(FENCE);
  if (!open) return -1;
  const mark = open[1];
  for (let i = start + 1; i < lines.length; i += 1) {
    const text = lines[i].trim();
    if (text.length >= mark.length && text === mark[0].repeat(text.length)) return i;
  }
  return -1;
}

function tableEnd(lines: readonly string[], start: number): number {
  const delimiter = lines[start + 1];
  if (!lines[start].includes("|") || !delimiter?.includes("|") || !TABLE_DELIMITER.test(delimiter)) return -1;
  if (splitTableRow(lines[start]).length !== splitTableRow(delimiter).length) return -1;
  let end = start + 1;
  while (end + 1 < lines.length && lines[end + 1].includes("|") && !FENCE.test(lines[end + 1])) end += 1;
  return end;
}

function htmlEnd(lines: readonly string[], start: number): number {
  const open = lines[start].match(HTML_START);
  if (!open) return -1;
  if (open[1].toLowerCase() === "details") {
    // 접는 블록은 안에 빈 줄이 있어도 짝이 맞는 </details> 까지가 한 덩어리다.
    let depth = 0;
    for (let i = start; i < lines.length; i += 1) {
      for (const tag of lines[i].matchAll(/<(\/?)details(?=[\s>])[^>]*>/gi)) depth += tag[1] ? -1 : 1;
      if (depth <= 0) return i;
    }
    return -1;
  }
  let end = start;
  while (end + 1 < lines.length && lines[end + 1].trim()) end += 1;
  return end;
}

export function findMarkdownBlocks(lines: readonly string[]): MarkdownBlock[] {
  const out: MarkdownBlock[] = [];
  let i = 0;
  const add = (kind: MarkdownBlockKind, end: number): boolean => {
    if (end < 0) return false;
    out.push({ kind, fromLine: i + 1, toLine: end + 1 });
    i = end + 1;
    return true;
  };
  add("properties", propertiesEnd(lines));
  // 닫는 짝이 없는 기호가 많은 노트에서 같은 범위를 거듭 훑지 않게 한다.
  let openDetails = false;
  while (i < lines.length) {
    if (add("code", codeEnd(lines, i))) continue;
    if (add("rule", RULE.test(lines[i]) ? i : -1)) continue;
    if (add("table", tableEnd(lines, i))) continue;
    const isDetails = /^ {0,3}<details/i.test(lines[i]);
    if (!(isDetails && openDetails)) {
      if (add("html", htmlEnd(lines, i))) continue;
      if (isDetails) openDetails = true;
    }
    i += 1;
  }
  return out;
}

/** 표 한 칸. from 은 원문 줄에서 칸의 글이 시작하는 위치. */
export type TableCell = { text: string; from: number };

export function splitTableRow(line: string): TableCell[] {
  const cells: TableCell[] = [];
  let from = line.length - line.trimStart().length;
  if (line[from] === "|") from += 1;
  const push = (to: number) => {
    const raw = line.slice(from, to);
    cells.push({ text: raw.trim(), from: from + (raw.trim() ? raw.length - raw.trimStart().length : Math.min(1, raw.length)) });
  };
  for (let i = from; i < line.length; i += 1) {
    if (line[i] === "\\") i += 1;
    else if (line[i] === "|") {
      push(i);
      from = i + 1;
    }
  }
  if (line.slice(from).trim()) push(line.length);
  return cells;
}

export type TableAlign = "left" | "center" | "right" | null;

export function tableAligns(delimiter: string): TableAlign[] {
  return splitTableRow(delimiter).map(({ text }) => {
    const left = text.startsWith(":");
    const right = text.endsWith(":");
    return left && right ? "center" : right ? "right" : left ? "left" : null;
  });
}

const CELL_TAG = /&lt;(\/?)(br|strong|b|em|i|u|s|del|mark|sub|sup|kbd|small)\s*\/?&gt;/gi;

/** 표 칸의 HTML. 원문의 태그는 속성이 없는 글자 서식만 살리고 나머지는 글자로 보인다. */
export function renderTableCellHtml(text: string): string {
  return renderInlineMarkdown(text.replace(/\\\|/g, "|"))
    .split(/(<code[^>]*>.*?<\/code>|<a [^>]*>)/)
    .map((part, i) => (i % 2 ? part : part.replace(CELL_TAG, "<$1$2>")))
    .join("");
}

/** 속성 한 줄. line 은 블록 안에서의 줄 번호(0부터). values 가 여럿이면 목록이다. */
export type PropertyRow = { key: string; values: string[]; list: boolean; line: number };

function unquote(text: string): string {
  const m = text.trim().match(/^(["'])(.*)\1$/);
  return m ? m[2] : text.trim();
}

export function parseProperties(lines: readonly string[]): PropertyRow[] {
  const rows: PropertyRow[] = [];
  lines.slice(1, -1).forEach((line, i) => {
    if (!line.trim()) return;
    const last = rows[rows.length - 1];
    const item = line.match(/^\s*-(?:\s+(.*))?$/);
    if (item && last && (last.list || last.values.length === 0)) {
      last.list = true;
      if (item[1]?.trim()) last.values.push(unquote(item[1]));
      return;
    }
    const pair = line.match(/^([^\s:][^:]*):(?:\s+(.*))?$/);
    if (!pair) {
      // 여러 줄 글이나 중첩 값은 풀지 않고 있는 그대로 보여 준다.
      if (last) last.values.push(line.trim());
      else rows.push({ key: "", values: [line.trim()], list: false, line: i + 1 });
      return;
    }
    const value = (pair[2] ?? "").trim();
    const inline = value.match(/^\[(?!\[)(.*)\]$/);
    const values = inline ? inline[1].split(",").map(unquote).filter(Boolean) : value ? [unquote(value)] : [];
    rows.push({ key: unquote(pair[1]), values, list: !!inline, line: i + 1 });
  });
  return rows;
}
