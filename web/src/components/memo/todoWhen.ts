// 할 일에 적은 날짜·시각·반복(`@~1/10`, `@내일 14:00`, `@매주 월`)을 화면에서 다루는 계산 (React·DOM 없음).
// 무슨 날인지 푸는 일은 서버가 한다 (api/app/services/todo_dates.py). 여기서는 어디까지가 표시인지만 알면 된다:
// 노트에서 색을 입히고, 미룰 때 날짜를 갈아 끼운다. 두 정규식은 같아야 한다 (scripts/fixtures/todo_dates.json).

import type { CalendarDay, DayTodo, DueTodo } from "@/lib/api";

const NAME = "[월화수목금토일](?:요일)?";
const DATE =
  "(?:\\d{4}(?:[-./]|년\\s*)\\d{1,2}(?:[-./]|월\\s*)\\d{1,2}일?|\\d{1,2}(?:/|월\\s*)\\d{1,2}일?" +
  `|오늘|내일|모레|글피|(?:이번|다음)\\s*주\\s*${NAME}|[월화수목금토일]요일)`;
const TIME = "(?:(?:오전|오후)\\s*)?(?:(?:[01]?\\d|2[0-3]):[0-5]\\d|(?:1?\\d|2[0-3])시(?:\\s*(?:[0-5]?\\d분|반))?)";
const REPEAT =
  `(?:매일|평일|주말|매?[주월달]\\s*\\d{1,2}[회번]|매주\\s*${NAME}(?:[,·/]?${NAME})*|매(?:달|월)\\s*(?:말일|\\d{1,2}일(?:[,·/]\\d{1,2}일)*)` +
  "|매년\\s*\\d{1,2}(?:/|월\\s*)\\d{1,2}일?)";
const END = "(?=$|[\\s,.;:!?)\\]])";
const TAG = new RegExp(
  `(?<!\\S)@(?:(?<repeat>${REPEAT})|~(?<until>${DATE})(?:까지)?|(?<start>${DATE})~(?<end>${DATE}|\\d{1,2}일?)?` +
    `|(?<on>${DATE})(?<suffix>까지|부터)?|(?<alone>${TIME}))${END}(?:\\s+(?<time>${TIME})${END})?`,
  "g",
);

type Tag = {
  from: number;
  to: number;
  kind: "repeat" | "until" | "from" | "range" | "on" | "time";
  time: string;
};

const MONTH_DAYS = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

/** 2/30 처럼 없는 날짜는 표시로 보지 않는다. */
function exists(date: string | undefined): boolean {
  const found = date?.match(/(\d{1,2})(?:[-./]|월\s*)(\d{1,2})일?$/);
  return !found || (Number(found[2]) >= 1 && Number(found[2]) <= (MONTH_DAYS[Number(found[1]) - 1] ?? 0));
}

const COUNT = /^@?매?([주월달])\s*(\d+)[회번]/;

/** 일주일에 여덟 번처럼 채울 수 없는 횟수는 표시로 보지 않는다. */
function fillable(repeat: string): boolean {
  const found = repeat.match(COUNT);
  return !found || (Number(found[2]) >= 1 && Number(found[2]) <= (found[1] === "주" ? 7 : 31));
}

/** 줄에서 표시들의 자리. 날짜, 반복, 시각은 처음 것 하나씩만 센다. */
export function findWhen(text: string): Tag[] {
  if (!text.includes("@")) return [];
  const tags: Tag[] = [];
  let dated = false;
  let repeated = false;
  let timed = false;
  for (const match of text.matchAll(TAG)) {
    const { repeat, until, start, end, on, suffix, alone, time } = match.groups!;
    if (repeat ? repeated || (repeat.startsWith("매년") && !exists(repeat)) || !fillable(repeat) : alone ? timed : dated || ![until, start, end, on].every(exists)) continue;
    const kind = repeat ? "repeat" : alone ? "time" : until || suffix === "까지" ? "until" : end ? "range" : start || suffix ? "from" : "on";
    const keepsTime: boolean = !!time && !timed;
    if (repeat) repeated = true;
    else if (!alone) dated = true;
    timed ||= !!alone || keepsTime;
    const whole = match.index + match[0].length;
    tags.push({
      from: match.index,
      to: time && !keepsTime ? whole - time.length : whole,
      kind,
      time: alone ?? (keepsTime ? time : ""),
    });
  }
  return tags;
}

/** 할 일마다 이번 주와 이번 달에 그 노트의 날 앞까지 한 횟수. */
export type DoneCounts = ReadonlyMap<string, { 주: number; 월: number }>;

/** 횟수로 적은 표시(`@주3회`)의 자리와 뜻. 시각은 자리에 넣지 않는다. key 는 서버의 todo_key 와 같다. */
export function findCount(text: string): { from: number; to: number; period: "주" | "월"; times: number; key: string } | null {
  const tags = findWhen(text);
  const tag = tags.find(({ kind }) => kind === "repeat");
  const found = tag && text.slice(tag.from, tag.to).match(COUNT);
  if (!found) return null;
  let label = text;
  for (const { from, to } of [...tags].reverse()) label = `${label.slice(0, from)} ${label.slice(to)}`;
  return {
    from: tag.from,
    to: tag.from + found[0].length,
    period: found[1] === "주" ? "주" : "월",
    times: Number(found[2]),
    key: label.split(/\s+/).filter(Boolean).join(" ").toLowerCase(),
  };
}

/** 미룰 수 있는 할 일인지. 반복과 기간은 옮길 날이 하나로 정해지지 않는다. */
export function canPostpone(todo: DayTodo): boolean {
  return !todo.checked && !todo.repeat && (!todo.when || todo.when.kind === "on" || todo.when.kind === "until");
}

/** 할 일을 그날로 옮긴 글. 날짜가 없으면 뒤에 붙이고, 마감(`@~1/10`)이면 마감을 옮긴다. */
export function postponed(text: string, day: string): string {
  const [, month, date] = day.split("-").map(Number);
  const tags = findWhen(text);
  const old = tags.find((tag) => tag.kind === "on" || tag.kind === "until") ?? tags.find((tag) => tag.kind === "time");
  const tag = `@${old?.kind === "until" ? "~" : ""}${month}/${date}${old?.time ? ` ${old.time}` : ""}`;
  return old ? text.slice(0, old.from) + tag + text.slice(old.to) : `${text.trimEnd()} ${tag}`;
}

/** 본문에서 그 줄의 할 일 글을 바꾼다. 그 사이 다른 줄이 되었으면 null. */
export function replaceTodoText(content: string, todo: Pick<DayTodo, "line_index" | "text">, text: string): string | null {
  const lines = content.split("\n");
  const line = lines[todo.line_index] ?? "";
  const at = line.lastIndexOf(todo.text);
  if (at < 0 || !/^\s*[-*]\s+(?:\[[ xX]\]\s+)?$/.test(line.slice(0, at)) || line.slice(at + todo.text.length).trim()) return null;
  lines[todo.line_index] = line.slice(0, at) + text + line.slice(at + todo.text.length);
  return lines.join("\n");
}

export type ShownTodo = DayTodo & { note_id: string; upcoming: boolean };

/** 이 할 일이 아직 그날이 아닌지 (노트에는 있지만 나중에 할 일). */
export function isLater(todo: DayTodo, day: string): boolean {
  return !todo.checked && !!todo.when?.start && todo.when.start > day;
}

/** 그날의 할 일: 그날 노트에 있는 것 가운데 나중 것을 뺀 것과, 다른 노트에 적힌 그날의 것. */
export function todosOf(day: string, row: CalendarDay | undefined, due: readonly DueTodo[]): ShownTodo[] {
  return [
    ...(row?.todos ?? []).filter((todo) => !isLater(todo, day)).map((todo) => ({ ...todo, note_id: row!.note.id, upcoming: false })),
    ...due.filter((todo) => todo.date === day),
  ];
}

/** 지난 것, 그날까지인 것, 나머지 순서. 같은 무리에서는 적힌 순서를 지킨다. 체크해도 자리가 바뀌지 않는다. */
export function byUrgency<T extends DayTodo>(todos: T[], today: string): T[] {
  const rank = ({ when }: DayTodo) => {
    const day = when?.kind === "on" ? when.start : when?.kind === "until" ? when.end : null;
    return !day || day > today ? 2 : day < today ? 0 : 1;
  };
  return [...todos].sort((a, b) => rank(a) - rank(b));
}
