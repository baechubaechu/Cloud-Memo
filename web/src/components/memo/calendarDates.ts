// 캘린더의 날짜 계산 (React·DOM 없음). 날짜는 기기 시간대의 `YYYY-MM-DD` 문자열로 다룬다 —
// 문자열끼리 바로 비교할 수 있고, 시간대 변환으로 하루가 밀리지 않는다.

export type DayKey = string;

export const WEEKDAYS = ["일", "월", "화", "수", "목", "금", "토"];

export function toDayKey(date: Date): DayKey {
  const pad = (n: number, width: number) => String(n).padStart(width, "0");
  return `${pad(date.getFullYear(), 4)}-${pad(date.getMonth() + 1, 2)}-${pad(date.getDate(), 2)}`;
}

/** 그날 정오. 서머타임으로 시각이 한 시간 움직여도 날짜가 바뀌지 않는다. */
export function dayToDate(day: DayKey): Date {
  const [year, month, date] = day.split("-").map(Number);
  return new Date(year, month - 1, date, 12);
}

export function addDays(day: DayKey, count: number): DayKey {
  const date = dayToDate(day);
  date.setDate(date.getDate() + count);
  return toDayKey(date);
}

/** 달을 옮긴다. 그 달에 없는 날(31일)은 마지막 날로 맞춘다. */
export function addMonths(day: DayKey, count: number): DayKey {
  const [year, month, date] = day.split("-").map(Number);
  const lastDate = new Date(year, month + count, 0, 12).getDate();
  return toDayKey(new Date(year, month - 1 + count, Math.min(date, lastDate), 12));
}

/** 그 달이 들어가는 주들 (일요일 시작, 앞뒤 달의 날 포함). */
export function monthGrid(day: DayKey): DayKey[] {
  const first = `${day.slice(0, 7)}-01`;
  const lead = dayToDate(first).getDay();
  const length = Number(addDays(addMonths(first, 1), -1).slice(8));
  const start = addDays(first, -lead);
  return Array.from({ length: Math.ceil((lead + length) / 7) * 7 }, (_, i) => addDays(start, i));
}

export function monthLabel(day: DayKey): string {
  return `${Number(day.slice(0, 4))}년 ${Number(day.slice(5, 7))}월`;
}

export function dayLabel(day: DayKey): string {
  return `${Number(day.slice(5, 7))}월 ${Number(day.slice(8))}일 ${WEEKDAYS[dayToDate(day).getDay()]}요일`;
}

type Spanning = { first_day: DayKey; last_day: DayKey };

/** 날짜마다 그날 걸쳐 있는 일정. 여러 날 일정은 모든 날에 들어간다. */
export function groupByDay<T extends Spanning>(events: T[], days: DayKey[]): Map<DayKey, T[]> {
  const out = new Map<DayKey, T[]>();
  for (const day of days) {
    const list = events.filter((event) => event.first_day <= day && day <= event.last_day);
    if (list.length > 0) out.set(day, list);
  }
  return out;
}

type Timed = Spanning & { start: string; end: string; all_day: boolean };

/** 그날 기준으로 보이는 시간: "14:00–15:30", "종일", 여러 날이면 "14:00부터"·"15:30까지". */
export function eventTime(event: Timed, day: DayKey): string {
  if (event.all_day) return "종일";
  const start = event.start.slice(11, 16);
  const end = event.end.slice(11, 16);
  if (event.first_day === event.last_day) return start === end ? start : `${start}–${end === "00:00" ? "24:00" : end}`;
  if (day === event.first_day) return `${start}부터`;
  if (day === event.last_day) return `${end === "00:00" ? "24:00" : end}까지`;
  return "종일";
}
