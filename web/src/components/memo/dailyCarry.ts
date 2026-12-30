// 지난 데일리 노트에서 못 끝낸 할 일과, 날짜나 반복을 적은 그날의 할 일을 새 노트에 넣는다. 고르고 넣는 일은 서버가 한다
// (api/app/services/daily_auto.py) — 서버가 혼자 노트를 만들 때와 결과가 같아야 한다.

import type { CarriedTodos } from "@/lib/api";
import { api } from "@/lib/offlineApi";
import type { DayKey } from "./calendarDates";

type Filled = { content: string; cursor: number | null };
/** later: 연결이 없어 아직 못 넣었다. createDailyNote 에 넘기면 연결됐을 때 넣는다. */
type Carried = Filled & { carried: CarriedTodos | null; later?: boolean | "dated" };

/** carry 가 false 면 날짜나 반복을 적은 것만. */
export async function carryUnfinished(token: string, day: DayKey, { content, cursor }: Filled, carry: boolean): Promise<Carried> {
  const result = await api.carryDailyTodos(token, { date: day, content, carry });
  return { ...result, cursor: moveCursor(content, result.content, cursor) };
}

/** 글을 끼워 넣은 뒤에도 커서가 있던 글을 따라가게 한다. */
export function moveCursor(before: string, after: string, cursor: number | null): number | null {
  if (cursor === null || before === after) return cursor;
  let same = 0;
  while (same < before.length && before[same] === after[same]) same += 1;
  return cursor <= same ? cursor : cursor + after.length - before.length;
}
