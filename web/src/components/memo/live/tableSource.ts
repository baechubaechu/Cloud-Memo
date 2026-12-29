// 표 원문의 칸을 읽고 고친다. 고친 칸 말고는 원문의 띄어쓰기를 건드리지 않는다.

/** 칸의 글(text)과, 원문 줄에서 `|` 와 `|` 사이(start~end). 줄에 없는 칸은 start 가 -1. */
export type SourceCell = { text: string; start: number; end: number };

export function rowCells(line: string, columns: number): SourceCell[] {
  const cells: SourceCell[] = [];
  let start = line.length - line.trimStart().length;
  if (line[start] === "|") start += 1;
  const push = (end: number) => cells.push({ text: line.slice(start, end).trim(), start, end });
  for (let i = start; i < line.length; i += 1) {
    if (line[i] === "\\") i += 1;
    else if (line[i] === "|") {
      push(i);
      start = i + 1;
    }
  }
  if (line.slice(start).trim()) push(line.length);
  while (cells.length < columns) cells.push({ text: "", start: -1, end: -1 });
  return cells.slice(0, columns);
}

/** 칸에 넣을 수 있는 글: 칸을 나누는 `|` 는 막고, 줄바꿈은 `<br>` 로 바꾼다. */
export function cellSource(text: string): string {
  return text
    .replace(/\r\n?|\n/g, "<br>")
    .replace(/\\?\|/g, "\\|");
}

/** 한 칸을 바꾼 줄. */
export function withCell(line: string, column: number, columns: number, text: string): string {
  const cells = rowCells(line, columns);
  const cell = cells[column];
  if (!cell) return line;
  if (cell.start >= 0) {
    const closed = cell.end < line.length ? " " : "";
    return `${line.slice(0, cell.start)} ${text}${text ? closed : ""}${line.slice(cell.end)}`;
  }
  return formatRow(cells.map((c, i) => (i === column ? text : c.text)));
}

export function formatRow(cells: readonly string[]): string {
  return `|${cells.map((c) => ` ${c} `).join("|")}|`;
}

export function insertRow(lines: readonly string[], at: number, columns: number): string[] {
  return [...lines.slice(0, at), formatRow(new Array<string>(columns).fill("")), ...lines.slice(at)];
}

export function removeRow(lines: readonly string[], at: number): string[] {
  return lines.filter((_, i) => i !== at);
}

function mapColumns(lines: readonly string[], columns: number, change: (cells: string[], fill: string) => string[]): string[] {
  return lines.map((line, i) => formatRow(change(rowCells(line, columns).map((c) => c.text), i === 1 ? "---" : "")));
}

export function insertColumn(lines: readonly string[], at: number, columns: number): string[] {
  return mapColumns(lines, columns, (cells, fill) => [...cells.slice(0, at), fill, ...cells.slice(at)]);
}

export function removeColumn(lines: readonly string[], at: number, columns: number): string[] {
  return mapColumns(lines, columns, (cells) => cells.filter((_, i) => i !== at));
}
