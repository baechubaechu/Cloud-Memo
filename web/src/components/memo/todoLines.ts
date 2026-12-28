// 할 일 줄의 체크를 바꾼다 (React·DOM 없음). 캘린더와 바탕화면 위젯이 같이 쓴다.
// 어떤 줄이 할 일인지는 서버의 api/app/services/daily_notes.py 가 정한다: 체크박스 줄과,
// "Todos"·"할 일" 제목 아래의 들여쓰지 않은 글머리표.

import { parseChecklistLine } from "./markdown";

/**
 * 체크를 뒤집은 줄. 일반 글머리표는 체크된 체크박스로 바꾼다.
 * 그 사이 노트가 바뀌어 다른 줄이 되었으면 null — 엉뚱한 줄을 건드리지 않는다.
 */
export function toggledTodoLine(line: string, text: string): string | null {
  const box = parseChecklistLine(line);
  if (box) {
    if (box.text.trim() !== text) return null;
    return line.slice(0, box.stateOffset) + (box.checked ? " " : "x") + line.slice(box.stateOffset + 1);
  }
  const bullet = line.match(/^([-*]\s+)(.*)$/);
  if (!bullet || !text || bullet[2].trim() !== text) return null;
  return `${bullet[1]}[x] ${bullet[2]}`;
}
