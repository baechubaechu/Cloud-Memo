// 본문에서 찾은 문장 고르기와 강조할 자리 찾기 (React·DOM 없음). 서버의 api/app/services/search_query.py 와
// 같은 규칙이고, 두 쪽 모두 scripts/fixtures/search_snippets.json 으로 시험한다.

/** 검색 결과의 한 줄. line_index 는 0부터. */
export type SearchMatch = { line_index: number; text: string };

export const MAX_MATCHES = 20;
const BEFORE = 40;
const LENGTH = 160;

/** 검색어에서 `#태그` 를 뺀 글. */
export function searchText(query: string): string {
  return query.replace(/#[^\s#]+/g, " ").trim();
}

/** text 안에서 needle 이 나오는 자리들 (대소문자 구분 없음). */
export function matchRanges(text: string, needle: string): Array<[number, number]> {
  if (!needle) return [];
  const pattern = new RegExp(needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi");
  return Array.from(text.matchAll(pattern), (m) => [m.index, m.index + m[0].length]);
}

/** needle 이 든 줄들. 첨부의 주소는 화면에 보이지 않는 글자라 빼고 찾는다. */
export function findMatches(content: string, needle: string): { matches: SearchMatch[]; match_count: number } {
  const matches: SearchMatch[] = [];
  let count = 0;
  if (needle) {
    content.split("\n").forEach((raw, line_index) => {
      const line = raw.replace(/\]\(attachment:\/\/[^)\s]*\)/g, "]").trim();
      const at = matchRanges(line, needle)[0]?.[0];
      if (at === undefined) return;
      count += 1;
      if (matches.length >= MAX_MATCHES) return;
      const from = at > BEFORE ? at - BEFORE : 0;
      const to = from + LENGTH;
      matches.push({ line_index, text: `${from ? "…" : ""}${line.slice(from, to)}${to < line.length ? "…" : ""}` });
    });
  }
  return { matches, match_count: count };
}
