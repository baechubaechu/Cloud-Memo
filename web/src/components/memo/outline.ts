// 노트의 목차: 본문의 제목 줄들. 코드 블록이나 속성 안의 `#` 은 제목이 아니다.

import { findMarkdownBlocks } from "./markdownBlocks";
import { wikilinkDisplayLabel } from "./wikilinkPaths";

/** depth 는 이 노트에서 가장 큰 제목을 0 으로 본 단계. */
export type OutlineItem = { lineIndex: number; depth: number; text: string };

/** 제목에서 마크다운 기호를 뺀 글. */
function plainText(source: string): string {
  return source
    .replace(/!?\[\[([^\[\]\n]+)\]\]/g, (_m, inner: string) => wikilinkDisplayLabel(inner))
    .replace(/!?\[([^\]]*)\]\([^)\s]*\)/g, "$1")
    .replace(/(\*{1,3}|~~|==|`)(.+?)\1/g, "$2")
    .trim();
}

export function noteOutline(content: string): OutlineItem[] {
  const lines = content.split("\n");
  const inBlock = new Set<number>();
  for (const block of findMarkdownBlocks(lines)) {
    for (let n = block.fromLine; n <= block.toLine; n += 1) inBlock.add(n - 1);
  }
  const found = lines.flatMap((line, lineIndex) => {
    const m = inBlock.has(lineIndex) ? null : line.match(/^(#{1,6})\s+(.*?)(?:\s+#+)?\s*$/);
    const text = m ? plainText(m[2]) : "";
    return m && text ? [{ lineIndex, level: m[1].length, text }] : [];
  });
  const top = Math.min(...found.map((item) => item.level));
  return found.map(({ lineIndex, level, text }) => ({ lineIndex, depth: level - top, text }));
}

/** 링크에는 못 쓰는 기호를 옵시디언이 빈칸으로 바꾸므로, 기호와 띄어쓰기를 빼고 견준다. */
const headingKey = (text: string) => text.replace(/[#|^:%[\]\\\s]+/g, " ").trim().toLowerCase();

/** 그 이름의 소제목이 있는 줄 번호 (1부터). */
export function headingLine(content: string, heading: string): number | null {
  const found = noteOutline(content).find((item) => headingKey(item.text) === headingKey(heading));
  return found ? found.lineIndex + 1 : null;
}
