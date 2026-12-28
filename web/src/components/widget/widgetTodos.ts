// 위젯에서 데일리 노트에 할 일을 더하는 계산 (React·DOM 없음). 체크를 바꾸는 것은 ../memo/todoLines.ts.
// 어떤 줄이 할 일인지는 서버의 api/app/services/daily_notes.py 와 같은 규칙이다.

import { parseChecklistLine } from "../memo/markdown";

const TODO_HEADING = /^(to[-\s]?dos?|(오늘\s*)?할\s*일)$/i;
const EMPTY_ITEM = /^(\s*[-*](?:\s+\[ \])?)\s*$/;

function headingOf(line: string): { level: number; text: string } | null {
  const match = line.match(/^(#{1,6})\s+(.*?)\s*#*\s*$/);
  return match ? { level: match[1].length, text: match[2].replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "") } : null;
}

/** "Todos"·"할 일" 제목 아래의 줄 범위 [제목 다음 줄, 끝). 없으면 null. */
function todoSection(lines: string[]): [number, number] | null {
  const start = lines.findIndex((line) => TODO_HEADING.test(headingOf(line)?.text ?? ""));
  if (start < 0) return null;
  const { level } = headingOf(lines[start])!;
  const length = lines.slice(start + 1).findIndex((line) => (headingOf(line)?.level ?? 7) <= level);
  return [start + 1, length < 0 ? lines.length : start + 1 + length];
}

function plainBullet(line: string): string | null {
  return parseChecklistLine(line) ? null : (line.match(/^[-*]\s+(\S.*)$/)?.[1] ?? null);
}

/** 본문에 이미 있는 할 일의 글. */
export function todoTexts(content: string): string[] {
  const lines = content.split("\n");
  const [start, end] = todoSection(lines) ?? [0, 0];
  return lines.flatMap((line, index) =>
    parseChecklistLine(line)?.text.trim() || (index >= start && index < end && plainBullet(line)?.trim()) || []);
}

/**
 * 할 일을 더한다. "Todos"·"할 일" 제목이 있으면 그 아래, 없으면 첫 체크리스트에 넣는다. 빈 칸이 있으면
 * 그 칸을 채우고, 없으면 마지막 할 일(과 그 아래 들여쓴 줄) 다음에 붙인다. 둘 다 없으면 본문 끝에 만든다.
 */
export function addTodo(content: string, rawText: string): string {
  const text = rawText.replace(/\s+/g, " ").trim();
  if (!text) return content;
  const lines = content.split("\n");
  let range = todoSection(lines);
  if (!range) {
    const isBox = (line: string) => !!parseChecklistLine(line) || /^\s*[-*]\s+\[ \]\s*$/.test(line);
    const start = lines.findIndex(isBox);
    if (start < 0) {
      const body = content.trimEnd();
      return `${body}${body ? "\n\n" : ""}- [ ] ${text}\n`;
    }
    const length = lines.slice(start).findIndex((line) => !isBox(line));
    range = [start, length < 0 ? lines.length : start + length];
  }
  const [start, end] = range;
  let last = -1;
  for (let index = start; index < end; index += 1) {
    const empty = lines[index].match(EMPTY_ITEM);
    if (empty) {
      lines[index] = `${empty[1]} ${text}`;
      return lines.join("\n");
    }
    if (parseChecklistLine(lines[index]) || plainBullet(lines[index])) last = index;
  }
  if (last < 0) {
    lines.splice(start, 0, `- [ ] ${text}`);
    return lines.join("\n");
  }
  // 쓰던 모양을 따른다: 일반 글머리표로 적어 온 목록에는 일반 글머리표로.
  const first = lines.slice(start, end).find((line) => parseChecklistLine(line) || plainBullet(line))!;
  const marker = first.match(/^\s*[-*]/)![0];
  while (last + 1 < end && /^\s+\S/.test(lines[last + 1])) last += 1;
  lines.splice(last + 1, 0, plainBullet(first) ? `${marker} ${text}` : `${marker} [ ] ${text}`);
  return lines.join("\n");
}
