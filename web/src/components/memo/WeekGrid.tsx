"use client";

// 일주일 보기: 날짜 일곱 칸, 위쪽에 종일 일정과 시각 없는 할 일, 아래에 시간 칸. 캘린더 화면과 바탕화면 위젯이
// 같이 쓴다. 자리 계산은 ./weekLayout.

import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactElement } from "react";
import type { CalendarDay, CalendarEvent, DueTodo } from "@/lib/api";
import { WEEKDAYS, dayLabel, dayToDate, eventTime, type DayKey } from "./calendarDates";
import { IconFile } from "./Icons";
import { LinkedText } from "./LinkedText";
import { todosOf, type ShownTodo } from "./todoWhen";
import { textWithLinkNames } from "./wikilinkPaths";
import { DAY_MINUTES, dayBlocks, inHours, timeOnDay } from "./weekLayout";

export type CalendarMode = "month" | "week";

/** 한 달과 일주일 중 마지막에 고른 것을 기기에 기억한다. */
export function useCalendarMode(storageKey: string): [CalendarMode, (mode: CalendarMode) => void] {
  const [mode, setMode] = useState<CalendarMode>(() => {
    try {
      return window.localStorage.getItem(storageKey) === "week" ? "week" : "month";
    } catch {
      return "month";
    }
  });
  return [mode, (next) => {
    setMode(next);
    try {
      window.localStorage.setItem(storageKey, next);
    } catch {
      // 저장이 막혀 있어도 이번에는 바뀐다.
    }
  }];
}

const MODES: { id: CalendarMode; label: string; name: string }[] = [
  { id: "month", label: "월", name: "한 달 보기" },
  { id: "week", label: "주", name: "일주일 보기" },
];

export function ModeToggle({ mode, onChange, className }: { mode: CalendarMode; onChange: (mode: CalendarMode) => void; className: string }): ReactElement {
  return (
    <div role="group" aria-label="보기" className={`flex shrink-0 overflow-hidden rounded-md border border-ink-900/15 ${className}`}>
      {MODES.map(({ id, label, name }) => (
        <button
          key={id}
          type="button"
          title={name}
          aria-label={name}
          aria-pressed={mode === id}
          onClick={() => onChange(id)}
          className={`px-2.5 focus-visible:-outline-offset-2 ${mode === id ? "bg-ink-900/10 font-medium text-ink-900" : "text-ink-900/70 hover:bg-black/5"}`}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

/** 처음 열 때 맨 위에 오는 시각. */
const FIRST_HOUR = 7;
const HOURS = Array.from({ length: 24 }, (_, hour) => hour);
const COLUMNS = "grid grid-cols-[var(--gutter)_repeat(7,minmax(0,1fr))]";

const minuteNow = () => {
  const now = new Date();
  return now.getHours() * 60 + now.getMinutes();
};

type Props = {
  days: DayKey[];
  today: DayKey;
  rows: ReadonlyMap<DayKey, CalendarDay>;
  due: readonly DueTodo[];
  events: ReadonlyMap<DayKey, CalendarEvent[]>;
  /** 한 시간의 높이(px). */
  hourHeight: number;
  /** 위쪽 줄에 날마다 보일 최대 줄 수. */
  topLines: number;
  /** 스크롤해도 남는 머리줄의 바탕색. 놓이는 화면과 같아야 한다. */
  surface: "bg-white" | "bg-paper";
  selected?: DayKey;
  onDay: (day: DayKey) => void;
  /** 눌러도 할 일이 없는 날. */
  dayDisabled?: (day: DayKey) => boolean;
  onOpenNote?: (id: string) => void;
  /** 할 일에 적힌 `[[target]]` 링크를 연다. */
  onOpenLink: (target: string, newTab: boolean, noteId: string) => void;
  /** 빈 시간 칸을 누를 때. */
  onColumn?: (day: DayKey) => void;
  onEvent?: (event: CalendarEvent, day: DayKey) => void;
  onKeyDown?: (event: KeyboardEvent) => void;
  className?: string;
};

export function WeekGrid(props: Props): ReactElement {
  const { days, today, rows, due, events, hourHeight, topLines, surface, selected, onDay, dayDisabled, onOpenNote, onOpenLink, onColumn, onEvent, onKeyDown, className = "" } = props;
  const scrollRef = useRef<HTMLDivElement>(null);
  const headRef = useRef<HTMLDivElement>(null);
  const [now, setNow] = useState(minuteNow);
  const hasToday = days.includes(today);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(minuteNow()), 60_000);
    return () => window.clearInterval(timer);
  }, []);

  // 아침부터 보이게 연다. 지금 시각이 그 아래로 가려지면 지금이 가운데 오게 한다.
  useLayoutEffect(() => {
    const box = scrollRef.current;
    if (!box) return;
    const room = box.clientHeight - (headRef.current?.offsetHeight ?? 0);
    const line = (minuteNow() / 60) * hourHeight;
    // 그 시각의 숫자가 머리줄에 잘리지 않을 만큼 위에서 시작한다.
    const morning = FIRST_HOUR * hourHeight - 10;
    box.scrollTop = hasToday && line > morning + room - hourHeight ? line - room / 2 : morning;
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const openTodos = new Map(days.map((day) => [day, todosOf(day, rows.get(day), due).filter((todo) => !todo.checked)]));
  const tone = (i: number) => (i === 0 ? "text-red-600" : i === 6 ? "text-blue-600" : "");
  const columnTone = (day: DayKey) => (day === selected ? "bg-emerald-50" : "");

  return (
    <div
      ref={scrollRef}
      role="group"
      aria-label="일주일"
      onKeyDown={onKeyDown}
      className={`min-h-0 overflow-y-auto overscroll-contain [--gutter:44px] compact:[--gutter:30px] ${className}`}
    >
      <div ref={headRef} className={`sticky top-0 z-20 border-b border-ink-900/15 ${surface}`}>
        <div className={COLUMNS}>
          <span />
          {days.map((day) => {
            const weekday = dayToDate(day).getDay();
            const row = rows.get(day);
            const disabled = dayDisabled?.(day) ?? false;
            return (
              <div key={day} className={`flex min-w-0 items-center justify-center gap-0.5 border-l border-ink-900/10 py-1 ${columnTone(day)}`}>
                <button
                  type="button"
                  data-day={day}
                  aria-label={[dayLabel(day), day === today ? "오늘" : "", row ? "노트 있음" : ""].filter(Boolean).join(", ")}
                  aria-pressed={selected === undefined ? undefined : day === selected}
                  aria-disabled={disabled || undefined}
                  title={row?.note.title}
                  tabIndex={selected === undefined || day === selected ? 0 : -1}
                  onClick={disabled ? undefined : () => onDay(day)}
                  onDoubleClick={row && onOpenNote ? () => onOpenNote(row.note.id) : undefined}
                  className={`flex min-w-0 items-center gap-1 rounded-full px-1 text-[12px] leading-6 compact:flex-col compact:gap-0 compact:leading-4 ${disabled ? "cursor-default" : "hover:bg-black/5"}`}
                >
                  <span className={tone(weekday) || "text-ink-900/65"}>{WEEKDAYS[weekday]}</span>
                  <span className={`grid h-6 min-w-6 place-items-center rounded-full px-1 tabular-nums ${day === today ? "bg-emerald-700 font-semibold text-white" : tone(weekday)}`}>
                    {Number(day.slice(8))}
                  </span>
                </button>
                {row && onOpenNote ? (
                  <button
                    type="button"
                    tabIndex={-1}
                    title={`${row.note.title} 열기`}
                    aria-label={`${row.note.title} 열기`}
                    onClick={() => onOpenNote(row.note.id)}
                    className="grid h-6 w-5 shrink-0 place-items-center rounded text-ink-900/45 hover:bg-black/10 compact:hidden"
                  >
                    <IconFile size={12} />
                  </button>
                ) : null}
              </div>
            );
          })}
        </div>
        <div className={COLUMNS}>
          <span className="pr-1.5 pt-0.5 text-right text-[11px] leading-[17px] text-ink-900/55">종일</span>
          {days.map((day) => (
            <TopCell key={day} day={day} todos={openTodos.get(day)!.filter((todo) => !timeOnDay(todo, day))} events={events.get(day) ?? []} limit={topLines} tone={columnTone(day)} onColumn={onColumn} onEvent={onEvent} onOpenLink={onOpenLink} />
          ))}
        </div>
      </div>

      <div className={`${COLUMNS} relative`} style={{ height: 24 * hourHeight }}>
        <div aria-hidden="true" className="relative">
          {HOURS.slice(1).map((hour) => (
            <span key={hour} className="absolute right-1.5 -translate-y-1/2 text-[11px] tabular-nums text-ink-900/55" style={{ top: hour * hourHeight }}>
              {hour}<span className="compact:hidden">시</span>
            </span>
          ))}
        </div>
        {days.map((day) => (
          <div key={day} className={`relative min-w-0 border-l border-ink-900/10 ${columnTone(day)}`} onClick={onColumn ? () => onColumn(day) : undefined}>
            {HOURS.slice(1).map((hour) => (
              <span key={hour} aria-hidden="true" className="absolute inset-x-0 border-t border-ink-900/[0.07]" style={{ top: hour * hourHeight }} />
            ))}
            {dayBlocks([...(events.get(day) ?? []), ...timedTodos(openTodos.get(day)!, day)], day).map(({ event, start, end, lane, lanes }) => {
              const height = ((end - start) / 60) * hourHeight - 2;
              const style = {
                top: (start / 60) * hourHeight + 1,
                height,
                left: `calc(${(lane / lanes) * 100}% + 1px)`,
                width: `calc(${100 / lanes}% - 2px)`,
              };
              if ("todo" in event) {
                const { todo } = event;
                return (
                  <p
                    key={`${todo.note_id}:${todo.line_index}`}
                    title={`${todo.time} ${textWithLinkNames(todo.label)}`}
                    className="absolute flex items-center gap-1 overflow-hidden rounded-sm border border-ink-900/20 bg-panel px-1 text-[11px] leading-[14px]"
                    style={style}
                  >
                    <TodoText todo={todo} onOpenLink={onOpenLink} />
                  </p>
                );
              }
              return (
              <EventBox
                key={`${event.source_id}:${event.id}:${event.start}`}
                event={event}
                day={day}
                onEvent={onEvent}
                className="absolute flex flex-col justify-start overflow-hidden px-1 text-[11px] leading-[14px]"
                style={style}
              >
                {/* 낮은 칸에는 제목 한 줄만 들어간다. 끝나는 시각은 놓인 자리와 설명으로 알 수 있다. */}
                <span className={`block shrink-0 ${height < 30 ? "truncate" : "break-all"}`}>{event.title}</span>
                {height >= 30 && day === event.first_day ? <span className="block truncate tabular-nums text-ink-900/65 compact:hidden">{event.start.slice(11, 16)}</span> : null}
              </EventBox>
              );
            })}
            {day === today ? (
              <span aria-hidden="true" className="pointer-events-none absolute inset-x-0 z-10 border-t-2 border-red-500" style={{ top: (Math.min(now, DAY_MINUTES - 1) / 60) * hourHeight - 1 }}>
                <span className="absolute -left-1 -top-[5px] h-2 w-2 rounded-full bg-red-500" />
              </span>
            ) : null}
          </div>
        ))}
      </div>
    </div>
  );
}

/** 시각이 적힌 할 일을 시간 칸에 놓을 모양으로. 끝나는 시각은 없다. */
function timedTodos(todos: ShownTodo[], day: DayKey) {
  return todos.flatMap((todo) => {
    const time = timeOnDay(todo, day);
    const at = `${day}T${time}:00`;
    return time ? [{ todo, first_day: day, last_day: day, start: at, end: at, all_day: false }] : [];
  });
}

function TodoText({ todo, onOpenLink }: { todo: ShownTodo; onOpenLink: Props["onOpenLink"] }): ReactElement {
  return (
    <>
      <span className="h-2.5 w-2.5 shrink-0 rounded-[2px] border border-ink-900/35 compact:hidden" />
      <span className="truncate"><LinkedText text={todo.label} onOpen={(target, newTab) => onOpenLink(target, newTab, todo.note_id)} /></span>
    </>
  );
}

function TopCell({ day, todos: open, events, limit, tone, onColumn, onEvent, onOpenLink }: {
  day: DayKey;
  todos: ShownTodo[];
  events: CalendarEvent[];
  limit: number;
  tone: string;
  onColumn: Props["onColumn"];
  onEvent: Props["onEvent"];
  onOpenLink: Props["onOpenLink"];
}): ReactElement {
  const whole = events.filter((event) => !inHours(event));
  const total = whole.length + open.length;
  // 한 줄만 넘치면 "+1" 대신 그 줄을 보인다.
  const room = total <= limit + 1 ? total : limit;
  const hidden = [...whole.slice(room).map((event) => event.title), ...open.slice(Math.max(0, room - whole.length)).map((todo) => `□ ${textWithLinkNames(todo.label)}`)];
  return (
    <div className={`min-w-0 space-y-0.5 border-l border-ink-900/10 px-px pb-1 ${tone}`} onClick={onColumn ? () => onColumn(day) : undefined}>
      {whole.slice(0, room).map((event) => (
        <EventBox key={`${event.source_id}:${event.id}:${event.start}`} event={event} day={day} onEvent={onEvent} className="block w-full truncate px-1 text-[11px] leading-[17px]">
          {event.title}
        </EventBox>
      ))}
      {open.slice(0, Math.max(0, room - whole.length)).map((todo) => (
        <p key={`${todo.note_id}:${todo.line_index}`} title={textWithLinkNames(todo.label)} className="flex items-center gap-1 pl-0.5 text-[11px] leading-[17px] text-ink-900/70">
          <TodoText todo={todo} onOpenLink={onOpenLink} />
        </p>
      ))}
      {hidden.length > 0 ? <p title={hidden.join("\n")} className="truncate pl-0.5 text-[11px] leading-[17px] text-ink-900/65">+{hidden.length}<span className="compact:hidden">개 더</span></p> : null}
    </div>
  );
}

function EventBox({ event, day, onEvent, className, style, children }: {
  event: CalendarEvent;
  day: DayKey;
  onEvent: Props["onEvent"];
  className: string;
  style?: React.CSSProperties;
  children: React.ReactNode;
}): ReactElement {
  const title = [`${eventTime(event, day)} ${event.title}`, event.location].filter(Boolean).join("\n");
  const common = {
    title,
    className: `rounded-sm border-l-[3px] bg-inset text-left text-ink-900 ${className}`,
    // 색을 섞지 못하는 옛 브라우저에서는 이 줄이 무시되고 위의 회색이 남는다.
    style: { ...style, borderColor: event.color, backgroundColor: `color-mix(in srgb, ${event.color} 18%, rgb(var(--surface, 255 255 255)))` },
  };
  if (!onEvent) return <div {...common}>{children}</div>;
  return (
    <button
      type="button"
      {...common}
      aria-label={`${dayLabel(day)}, ${title.replace("\n", ", ")}`}
      onClick={(e) => {
        e.stopPropagation();
        onEvent(event, day);
      }}
    >
      {children}
    </button>
  );
}
