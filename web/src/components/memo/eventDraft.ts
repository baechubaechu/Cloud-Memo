// 일정 창에서 고치는 값 (React·DOM 없음). 날짜와 시각은 기기 시간대로 다룬다.

import type { CalendarEvent, EventFields } from "@/lib/api";
import { addDays, type DayKey } from "./calendarDates";

export type EventDraft = {
  title: string;
  allDay: boolean;
  startDay: DayKey;
  startTime: string;
  endDay: DayKey;
  endTime: string;
  location: string;
  description: string;
};

const MINUTE = 60_000;

/** 새 일정: 고른 날, 다음 정시부터 한 시간. */
export function newDraft(day: DayKey, now: Date): EventDraft {
  const hour = Math.min(now.getHours() + 1, 23);
  const pad = (n: number) => String(n).padStart(2, "0");
  return {
    title: "",
    allDay: false,
    startDay: day,
    startTime: `${pad(hour)}:00`,
    endDay: hour === 23 ? addDays(day, 1) : day,
    endTime: `${pad((hour + 1) % 24)}:00`,
    location: "",
    description: "",
  };
}

export function draftOf(event: CalendarEvent): EventDraft {
  return {
    title: event.title,
    allDay: event.all_day,
    startDay: event.start.slice(0, 10),
    startTime: event.all_day ? "09:00" : event.start.slice(11, 16),
    endDay: event.end.slice(0, 10),
    endTime: event.all_day ? "10:00" : event.end.slice(11, 16),
    location: event.location,
    description: event.description,
  };
}

const stamp = (day: DayKey, time: string) => Date.parse(`${day}T${time}:00Z`);

/** 시작을 옮기면 길이를 지키며 끝도 같이 옮긴다. */
export function moveStart(draft: EventDraft, startDay: DayKey, startTime: string): EventDraft {
  if (!startDay || !startTime) return { ...draft, startDay, startTime };
  const shift = stamp(startDay, startTime) - stamp(draft.startDay, draft.startTime);
  const end = stamp(draft.endDay, draft.endTime);
  if (Number.isNaN(shift) || Number.isNaN(end)) return { ...draft, startDay, startTime };
  const moved = new Date(end + shift).toISOString();
  return { ...draft, startDay, startTime, endDay: moved.slice(0, 10), endTime: moved.slice(11, 16) };
}

export function draftProblem(draft: EventDraft): string | null {
  if (!draft.title.trim()) return "제목을 적어 주세요.";
  if (!draft.startDay || !draft.endDay || (!draft.allDay && (!draft.startTime || !draft.endTime))) return "날짜와 시간을 모두 넣어 주세요.";
  const [start, end] = draft.allDay
    ? [stamp(draft.startDay, "00:00"), stamp(draft.endDay, "00:00")]
    : [stamp(draft.startDay, draft.startTime), stamp(draft.endDay, draft.endTime)];
  return end < start ? "끝나는 때가 시작보다 빠릅니다." : null;
}

/** 처음 값에서 바뀐 것만 (구글에 있는 나머지는 건드리지 않게). */
export function changedFields(before: EventDraft | null, after: EventDraft, tz: string): EventFields {
  const fields: EventFields = {};
  if (after.title.trim() !== before?.title) fields.title = after.title.trim();
  if (after.location !== (before?.location ?? "")) fields.location = after.location;
  if (after.description !== (before?.description ?? "")) fields.description = after.description;
  const when = (d: EventDraft) =>
    d.allDay
      ? { all_day: true, start: d.startDay, end: d.endDay, tz }
      : { all_day: false, start: `${d.startDay}T${d.startTime}`, end: `${d.endDay}T${d.endTime}`, tz };
  if (!before || JSON.stringify(when(before)) !== JSON.stringify(when(after))) fields.when = when(after);
  return fields;
}
