// 지난 데일리 노트에서 못 끝낸 할 일을 오늘 노트에 이어 넣는다. 고르고 넣는 일은 서버가 한다
// (api/app/services/daily_auto.py) — 서버가 혼자 노트를 만들 때와 결과가 같아야 한다.

import { api, type CarriedTodos } from "@/lib/api";
import type { DayKey } from "./calendarDates";

type Filled = { content: string; cursor: number | null };

export async function carryUnfinished(token: string, today: DayKey, { content, cursor }: Filled): Promise<Filled & { carried: CarriedTodos | null }> {
  const result = await api.carryDailyTodos(token, { date: today, content });
  return { ...result, cursor: moveCursor(content, result.content, cursor) };
}

/** 글을 끼워 넣은 뒤에도 커서가 있던 글을 따라가게 한다. */
export function moveCursor(before: string, after: string, cursor: number | null): number | null {
  if (cursor === null || before === after) return cursor;
  let same = 0;
  while (same < before.length && before[same] === after[same]) same += 1;
  return cursor <= same ? cursor : cursor + after.length - before.length;
}
