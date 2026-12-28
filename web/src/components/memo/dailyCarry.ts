// 지난 데일리 노트에서 못 끝낸 할 일을 오늘 노트에 이어 넣는다. 무엇이 할 일인지는 서버
// (api/app/services/daily_notes.py)가 정하고, 넣는 자리는 위젯에서 할 일을 더할 때와 같다.

import { api, type CarriedTodos } from "@/lib/api";
import { addTodo, todoTexts } from "../widget/widgetTodos";
import { addDays, type DayKey } from "./calendarDates";

/** 이보다 오래된 노트의 할 일은 가져오지 않는다. */
const LOOK_BACK_DAYS = 31;

type Filled = { content: string; cursor: number | null };

const todoKey = (text: string) => text.replace(/\s+/g, " ").trim().toLowerCase();

/** 본문에 없는 할 일만 더한다. added 는 실제로 더한 것. 커서는 있던 글을 따라간다. */
export function addCarried({ content, cursor }: Filled, texts: string[]): Filled & { added: string[] } {
  const seen = new Set(todoTexts(content).map(todoKey));
  const added: string[] = [];
  let next = content;
  for (const text of texts) {
    if (!todoKey(text) || seen.has(todoKey(text))) continue;
    seen.add(todoKey(text));
    added.push(text);
    next = addTodo(next, text);
  }
  if (cursor === null || next === content) return { content: next, cursor, added };
  let same = 0;
  while (same < content.length && content[same] === next[same]) same += 1;
  return { content: next, cursor: cursor <= same ? cursor : cursor + next.length - content.length, added };
}

/** 오늘보다 앞선 가장 가까운 데일리 노트의 못 끝낸 할 일을 넣는다. */
export async function carryUnfinished(token: string, today: DayKey, filled: Filled): Promise<Filled & { carried: CarriedTodos | null }> {
  const { days } = await api.calendarDays(token, addDays(today, -LOOK_BACK_DAYS), addDays(today, -1));
  const last = days[days.length - 1];
  if (!last) return { ...filled, carried: null };
  const { added, ...result } = addCarried(filled, last.todos.filter((todo) => !todo.checked).map((todo) => todo.text));
  return { ...result, carried: added.length ? { note_id: last.note.id, texts: added } : null };
}
