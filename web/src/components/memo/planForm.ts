// 할 일 화면에서 날짜와 반복을 고르는 칸의 계산 (React·DOM 없음). 고른 것은 서버가 읽는 글(`월세 @매달 1일 9:00`)로 보낸다.
// 문법은 docs/TODOS.md.

import type { PlannedTodo } from "@/lib/api";
import type { DayKey } from "./calendarDates";

export const RULES = [
  { id: "on", label: "하루" },
  { id: "until", label: "그날까지" },
  { id: "from", label: "그날부터" },
  { id: "range", label: "기간" },
  { id: "daily", label: "매일" },
  { id: "weekly", label: "매주" },
  { id: "monthly", label: "매달" },
  { id: "yearly", label: "매년" },
  { id: "times", label: "횟수" },
] as const;
export type Rule = (typeof RULES)[number]["id"];
export const isDated = (rule: Rule) => rule === "on" || rule === "until" || rule === "from" || rule === "range";

/** 월요일부터. 서버가 적는 순서와 같다. */
export const WEEK = ["월", "화", "수", "목", "금", "토", "일"];
export const DAILY = ["매일", "평일", "주말"] as const;
/** 매달 마지막 날. 다른 날과 같이 고를 수 없다. */
export const LAST_DAY = 0;

export type PlanForm = {
  text: string;
  rule: Rule;
  /** 하루·그날까지·그날부터의 날, 기간의 첫날. 매년은 여기서 월과 일만 쓴다. */
  day: DayKey;
  /** 기간의 끝날. */
  end: DayKey;
  daily: (typeof DAILY)[number];
  weekdays: string[];
  monthDays: number[];
  period: "주" | "월";
  times: number;
  /** "14:00" 또는 "" */
  time: string;
  /** 반복을 이 안에서만. 비우면 계속. */
  since: DayKey | "";
  till: DayKey | "";
};

export function emptyForm(today: DayKey): PlanForm {
  const weekday = WEEK[(new Date(`${today}T12:00:00`).getDay() + 6) % 7];
  return {
    text: "", rule: "on", day: today, end: today, daily: "매일", weekdays: [weekday], monthDays: [Number(today.slice(8))],
    period: "주", times: 3, time: "", since: "", till: "",
  };
}

export function formOf(todo: PlannedTodo, today: DayKey): PlanForm {
  const form: PlanForm = { ...emptyForm(today), text: todo.label, time: todo.time ?? "" };
  const { when, repeat } = todo;
  if (!repeat) {
    if (!when) return form;
    const day = when.start ?? when.end ?? today;
    return { ...form, rule: when.kind, day, end: when.end ?? day };
  }
  form.since = when?.start ?? "";
  form.till = when?.end ?? "";
  // 반복의 이름은 서버가 정한 모양 하나뿐이다: "매주 월·수", "매달 1일·15일", "매달 말일", "매년 3/24", "주 3회".
  const numbers = (repeat.match(/\d+/g) ?? []).map(Number);
  if (repeat.startsWith("매주")) return { ...form, rule: "weekly", weekdays: repeat.slice(3).split("·") };
  if (repeat.startsWith("매달")) return { ...form, rule: "monthly", monthDays: repeat.endsWith("말일") ? [LAST_DAY] : numbers };
  if (repeat.startsWith("매년")) return { ...form, rule: "yearly", day: `${today.slice(0, 4)}-${pad(numbers[0])}-${pad(numbers[1])}` };
  if (repeat.endsWith("회")) return { ...form, rule: "times", period: repeat[0] === "월" ? "월" : "주", times: numbers[0] };
  return { ...form, rule: "daily", daily: DAILY.find((name) => name === repeat) ?? "매일" };
}

const pad = (n: number) => String(n).padStart(2, "0");

/** 아직 고르지 않은 것이 있으면 그 말. */
export function missing(form: PlanForm): string | null {
  if (!form.text.trim()) return "할 일을 적어 주세요.";
  if (isDated(form.rule) && !form.day) return "날짜를 골라 주세요.";
  if (form.rule === "range" && (!form.end || form.end < form.day)) return "끝나는 날이 시작하는 날보다 앞입니다.";
  if (form.rule === "weekly" && form.weekdays.length === 0) return "요일을 골라 주세요.";
  if (form.rule === "monthly" && form.monthDays.length === 0) return "날을 골라 주세요.";
  if (!isDated(form.rule) && form.since && form.till && form.till < form.since) return "끝나는 날이 시작하는 날보다 앞입니다.";
  return null;
}

/** 서버에 보낼 글. */
export function planText(form: PlanForm): string {
  const text = form.text.replace(/\s+/g, " ").trim();
  const tags: string[] = [];
  if (isDated(form.rule)) {
    tags.push({ on: `@${form.day}`, until: `@~${form.day}`, from: `@${form.day}~`, range: `@${form.day}~${form.end}` }[form.rule as "on"]);
  } else {
    if (form.since || form.till) tags.push(`@${form.since}~${form.till}`);
    if (form.rule === "daily") tags.push(`@${form.daily}`);
    if (form.rule === "weekly") tags.push(`@매주 ${WEEK.filter((name) => form.weekdays.includes(name)).join("·")}`);
    if (form.rule === "monthly") {
      tags.push(form.monthDays.includes(LAST_DAY) ? "@매달 말일" : `@매달 ${[...form.monthDays].sort((a, b) => a - b).map((n) => `${n}일`).join("·")}`);
    }
    if (form.rule === "yearly") tags.push(`@매년 ${Number(form.day.slice(5, 7))}/${Number(form.day.slice(8))}`);
    if (form.rule === "times") tags.push(`@${form.period} ${form.times}회`);
  }
  return [text, ...tags, ...(form.time ? [form.time] : [])].join(" ");
}

/** 매달의 날을 켜고 끈다. 말일은 혼자만. */
export function toggleMonthDay(days: number[], day: number): number[] {
  if (days.includes(day)) return days.filter((n) => n !== day);
  return day === LAST_DAY ? [LAST_DAY] : [...days.filter((n) => n !== LAST_DAY), day];
}

const short = (day: DayKey, today: DayKey) => `${day.slice(0, 4) === today.slice(0, 4) ? "" : `${Number(day.slice(0, 4))}년 `}${Number(day.slice(5, 7))}월 ${Number(day.slice(8))}일`;

/** 목록에 보일 규칙: "매달 1일 · 09:00", "1월 10일까지". */
export function ruleLabel(todo: PlannedTodo, today: DayKey): string {
  const { when, repeat, time } = todo;
  let dates = "";
  if (when) {
    const start = when.start ? short(when.start, today) : "";
    const end = when.end ? short(when.end, today) : "";
    dates = when.kind === "on" ? start : when.kind === "until" ? `${end}까지` : when.kind === "from" ? `${start}부터` : `${start}~${end}`;
  }
  return [repeat, dates, time].filter(Boolean).join(" · ");
}
