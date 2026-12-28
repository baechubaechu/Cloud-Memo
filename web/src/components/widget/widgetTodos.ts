// 위젯에서 데일리 노트의 할 일을 켜고 끄고 더하는 계산 (React·DOM 없음). 본문 문자열을 받아 새 본문을 돌려준다.
//
// 할 일로 보는 줄은 서버의 /api/calendar/days 와 같다: 체크박스 줄은 어디에 있든, 그리고 "Todos"·"할 일"
// 제목 아래에서는 들여쓰지 않은 일반 글머리표도. 일반 글머리표는 한 번 체크하면 체크박스가 된다.

import { parseChecklistLine } from "../memo/markdown";

const TODO_HEADING = /^(to-?dos?|(오늘\s*)?할\s*일)$/i;
const EMPTY_ITEM = /^(\s*[-*](?:\s+\[ \])?)\s*$/;

type Item = { lineIndex: number; text: string };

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

/** 본문에서 할 일 줄을 찾는다 (빈 칸은 뺀다). */
function todoItems(lines: string[]): Item[] {
  const section = todoSection(lines);
  return lines.flatMap((line, lineIndex) => {
    const inSection = !!section && lineIndex >= section[0] && lineIndex < section[1];
    const text = (parseChecklistLine(line)?.text ?? (inSection ? plainBullet(line) : null))?.trim();
    return text ? [{ lineIndex, text }] : [];
  });
}

/**
 * 할 일 하나를 checked 상태로 바꾼다. 화면에 그린 뒤 노트가 바뀌어 줄이 밀렸으면 글이 같은 가장
 * 가까운 줄을 찾고, 그런 줄이 없으면 null (엉뚱한 줄을 건드리지 않는다).
 */
export function setTodoChecked(content: string, item: Item, checked: boolean): string | null {
  const lines = content.split("\n");
  const distance = (candidate: Item) => Math.abs(candidate.lineIndex - item.lineIndex);
  const [found] = todoItems(lines)
    .filter((candidate) => candidate.text === item.text.trim())
    .sort((a, b) => distance(a) - distance(b));
  if (!found) return null;
  const line = lines[found.lineIndex];
  const mark = checked ? "x" : " ";
  const box = parseChecklistLine(line);
  lines[found.lineIndex] = box
    ? line.slice(0, box.stateOffset) + mark + line.slice(box.stateOffset + 1)
    : line.replace(/^([-*]\s+)/, `$1[${mark}] `);
  return lines.join("\n");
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
