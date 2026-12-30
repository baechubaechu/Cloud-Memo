// 일주일 보기의 계산 (React·DOM 없음): 그 주의 날짜, 일정이 놓일 시각과 겹칠 때의 자리. 화면은 ./WeekGrid.

import type { DayTodo } from "@/lib/api";
import { addDays, dayToDate, type DayKey } from "./calendarDates";

export const DAY_MINUTES = 24 * 60;
/** 이보다 짧은 일정도 제목이 보이도록 이만큼은 차지한다. */
export const MIN_BLOCK_MINUTES = 30;

type Timed = { first_day: DayKey; last_day: DayKey; start: string; end: string; all_day: boolean };

/** 그날이 들어가는 주 (일요일 시작). 언제나 그달의 `monthGrid` 안에 들어 있다. */
export function weekOf(day: DayKey): DayKey[] {
  const start = addDays(day, -dayToDate(day).getDay());
  return Array.from({ length: 7 }, (_, i) => addDays(start, i));
}

/** "12월 6일 – 12일", 달이 걸치면 "12월 27일 – 1월 2일". */
export function weekLabel(day: DayKey): string {
  const week = weekOf(day);
  const [first, last] = [week[0], week[6]];
  const month = (key: DayKey) => `${Number(key.slice(5, 7))}월 `;
  return `${month(first)}${Number(first.slice(8))}일 – ${first.slice(0, 7) === last.slice(0, 7) ? "" : month(last)}${Number(last.slice(8))}일`;
}

/** 할 일에 적은 시각이 그날의 것이면 그 시각. 마감이나 날짜에 붙은 시각은 그날에만 맞고, 나머지는 날마다 같다. */
export function timeOnDay(todo: Pick<DayTodo, "time" | "when">, day: DayKey): string | null {
  const { when } = todo;
  const fixed = when?.kind === "on" ? when.start : when?.kind === "until" ? when.end : null;
  return fixed && fixed !== day ? null : todo.time;
}

const minutes = (iso: string) => Number(iso.slice(11, 13)) * 60 + Number(iso.slice(14, 16));

/** 시간 칸에 그리는 일정. 종일이거나 하루를 넘게 이어지는 것은 위쪽 줄로 간다. */
export function inHours(event: Timed): boolean {
  if (event.all_day) return false;
  if (event.first_day === event.last_day) return true;
  return addDays(event.first_day, 1) === event.last_day && minutes(event.end) < minutes(event.start);
}

export type Block<T> = {
  event: T;
  /** 자정부터 센 분. */
  start: number;
  end: number;
  /** 겹치는 묶음 안에서 왼쪽부터 몇 번째 자리인지와 자리 수. */
  lane: number;
  lanes: number;
};

/** 그날의 시간 칸에 놓일 일정들. 자정을 넘기는 일정은 날마다 그날 몫만 나온다. */
export function dayBlocks<T extends Timed>(events: T[], day: DayKey): Block<T>[] {
  const blocks = events
    .filter((event) => inHours(event) && event.first_day <= day && day <= event.last_day)
    .map((event) => {
      const from = day === event.first_day ? minutes(event.start) : 0;
      // 그날 자정에 끝나면 끝 시각이 다음 날 00:00 으로 온다.
      const to = day === event.last_day ? minutes(event.end) || (minutes(event.start) === 0 && event.start === event.end ? 0 : DAY_MINUTES) : DAY_MINUTES;
      const start = Math.min(from, DAY_MINUTES - MIN_BLOCK_MINUTES);
      return { event, start, end: Math.max(to, start + MIN_BLOCK_MINUTES), lane: 0, lanes: 1 };
    })
    .sort((a, b) => a.start - b.start || b.end - a.end);

  let cluster: Block<T>[] = [];
  let laneEnds: number[] = [];
  const close = () => {
    for (const block of cluster) block.lanes = laneEnds.length;
    cluster = [];
    laneEnds = [];
  };
  for (const block of blocks) {
    if (laneEnds.every((end) => end <= block.start)) close();
    const free = laneEnds.findIndex((end) => end <= block.start);
    block.lane = free === -1 ? laneEnds.length : free;
    laneEnds[block.lane] = block.end;
    cluster.push(block);
  }
  close();
  return blocks;
}
