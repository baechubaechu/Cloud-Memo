"use client";
// 위젯의 달력. 칸은 창을 따라 커지고, 글이 들어갈 만큼 크면 그날의 일정과 남은 할 일을 칸 안에 보여 준다.
// 작을 때는 점으로만 알리고 내용은 칸에 마우스를 올리면 나온다. 일주일 보기는 캘린더 화면과 같은 ../memo/WeekGrid.

import { useLayoutEffect, useMemo, useRef, useState } from "react";
import type { CalendarDay, CalendarEvent, DueTodo } from "@/lib/api";
import { IconArrowLeft, IconArrowRight, IconCalendar } from "../memo/Icons";
import { ModeToggle, WeekGrid, useCalendarMode } from "../memo/WeekGrid";
import { weekLabel, weekOf } from "../memo/weekLayout";
import { WEEKDAYS, addDays, addMonths, eventTime, groupByDay, monthLabel } from "../memo/calendarDates";
import { textWithLinkNames } from "../memo/wikilinkPaths";
import { todosOf, type ShownTodo } from "../memo/todoWhen";

// 가로로 넓은 창에서는 할 일과 달력을 나란히 둔다. 한 칸의 높이(--cell)는 여섯 주짜리 달도 할 일을
// 밀어내지 않게 창 높이로도 막는다. 글자 크기는 칸을 따른다.
const LAYOUT =
  "shrink-0 border-t border-ink-900/10 px-4 pb-3 pt-2 " +
  "[--cell:max(28px,min((100vw-32px)/7,(56dvh-80px)/6))] [--day:clamp(12px,calc(var(--cell)*0.36),26px)] " +
  "wide:w-[66vw] wide:border-l wide:border-t-0 wide:pt-0 wide:[--cell:max(28px,min((66vw-32px)/7*1.25,(100dvh-130px)/6))]";

// 일주일 보기는 시간 칸을 스크롤하므로 높이를 정해 둔다.
const WEEK_LAYOUT =
  "flex h-[58dvh] shrink-0 flex-col border-t border-ink-900/10 px-2 pb-2 pt-2 [--gutter:22px] " +
  "wide:h-auto wide:w-[66vw] wide:border-l wide:border-t-0 wide:pt-0";
const NO_DAYS: ReadonlyMap<string, CalendarDay> = new Map();

// 칸 안에 글을 보이기 시작하는 크기와 그때의 줄 높이.
const TEXT_WIDTH = 60;
const TEXT_HEIGHT = 54;
const NUMBER_HEIGHT = 22;
const LINE_HEIGHT = 16;

export function WidgetCalendar({ anchor, today, cells, days, due, events, buttonClass, onMove, onOpen, onOpenLink }: {
  /** 이 날이 든 달이나 주를 보인다. */
  anchor: string;
  today: string;
  cells: string[];
  days: ReadonlyMap<string, CalendarDay> | null;
  due: DueTodo[];
  events: CalendarEvent[];
  buttonClass: string;
  onMove: (day: string) => void;
  onOpen: (day: string) => void;
  /** 할 일에 적힌 링크를 연다. */
  onOpenLink: (target: string, noteId: string) => void;
}) {
  const gridRef = useRef<HTMLDivElement>(null);
  // 칸 안에 보일 수 있는 줄 수. 0 이면 점만 보인다.
  const [room, setRoom] = useState(0);
  const byDay = useMemo(() => groupByDay(events, cells), [cells, events]);
  const [mode, setMode] = useCalendarMode("cloud_memo_widget_calendar_mode");
  const week = mode === "week";
  const unit = week ? "주" : "달";
  const away = week ? !weekOf(anchor).includes(today) : anchor.slice(0, 7) !== today.slice(0, 7);
  const move = (count: number) => onMove(week ? addDays(anchor, count * 7) : addMonths(anchor, count));

  useLayoutEffect(() => {
    const grid = gridRef.current;
    if (!grid) return;
    const measure = () => {
      const height = grid.querySelector("button")?.offsetHeight ?? 0;
      const fits = grid.clientWidth / 7 >= TEXT_WIDTH && height >= TEXT_HEIGHT;
      setRoom(fits ? Math.floor((height - NUMBER_HEIGHT) / LINE_HEIGHT) : 0);
    };
    const observer = new ResizeObserver(measure);
    observer.observe(grid);
    measure();
    return () => observer.disconnect();
  }, [mode]);

  return (
    <section aria-label="달력" className={week ? WEEK_LAYOUT : LAYOUT}>
      <div className={`mb-1 flex items-center ${week ? "px-2" : ""}`}>
        <h2 className="flex-1 text-[13px] font-semibold tabular-nums">{week ? weekLabel(anchor) : monthLabel(anchor)}</h2>
        <ModeToggle
          mode={mode}
          className="mr-1 h-6 text-xs"
          onChange={(next) => {
            // 이번 달을 보다가 바꾸면 이번 주가 나온다.
            if (!week && !away) onMove(today);
            setMode(next);
          }}
        />
        {away ? (
          <button type="button" title={`이번 ${unit}로`} aria-label={`이번 ${unit}로`} className={buttonClass} onClick={() => onMove(today)}><IconCalendar size={14} /></button>
        ) : null}
        <button type="button" title={`이전 ${unit}`} aria-label={`이전 ${unit}`} className={buttonClass} onClick={() => move(-1)}><IconArrowLeft size={14} /></button>
        <button type="button" title={`다음 ${unit}`} aria-label={`다음 ${unit}`} className={buttonClass} onClick={() => move(1)}><IconArrowRight size={14} /></button>
      </div>
      {week ? (
        <WeekGrid
          days={weekOf(anchor)}
          today={today}
          rows={days ?? NO_DAYS}
          due={due}
          events={byDay}
          hourHeight={36}
          topLines={2}
          surface="bg-paper"
          onDay={onOpen}
          onOpenLink={(target, _newTab, noteId) => onOpenLink(target, noteId)}
          dayDisabled={(day) => !days?.has(day) && day !== today}
          className="flex-1"
        />
      ) : (
        <>
          <div className="grid grid-cols-7 text-center text-[length:clamp(12px,calc(var(--day)*0.8),16px)] text-ink-900/65">
            {WEEKDAYS.map((name) => <span key={name} className="py-1">{name}</span>)}
          </div>
          <div ref={gridRef} className={`grid grid-cols-7 ${room ? "border-l border-t border-ink-900/10" : ""}`}>
            {cells.map((cell) => (
              <DayCell
                key={cell}
                day={cell}
                row={days?.get(cell)}
                todos={todosOf(cell, days?.get(cell), due)}
                events={byDay.get(cell) ?? []}
                inMonth={cell.slice(0, 7) === anchor.slice(0, 7)}
                isToday={cell === today}
                room={room}
                onOpen={() => onOpen(cell)}
              />
            ))}
          </div>
        </>
      )}
    </section>
  );
}

function DayCell({ day, row, todos, events, inMonth, isToday, room, onOpen }: {
  day: string;
  row: CalendarDay | undefined;
  todos: ShownTodo[];
  events: CalendarEvent[];
  inMonth: boolean;
  isToday: boolean;
  room: number;
  onOpen: () => void;
}) {
  const open = todos.filter((todo) => !todo.checked);
  const textOf = (todo: ShownTodo) => `${todo.time ? `${todo.time} ` : ""}${textWithLinkNames(todo.label)}`;
  const lines = [
    ...events.map((event) => ({ key: `${event.source_id}:${event.id}:${event.start}`, color: event.color, text: event.title })),
    ...open.map((todo) => ({ key: `todo:${todo.note_id}:${todo.line_index}`, color: null, text: textOf(todo) })),
  ];
  const shown = lines.length <= room ? lines : lines.slice(0, room - 1);
  const details = [...events.map((event) => `${eventTime(event, day)} ${event.title}`), ...open.map((todo) => `□ ${textOf(todo)}`)];
  const label = [
    `${day}${row ? " 노트 열기" : ""}`,
    events.length ? `일정 ${events.length}개` : "",
    open.length ? `남은 할 일 ${open.length}개` : "",
  ].filter(Boolean).join(", ");
  const canOpen = Boolean(row) || isToday;
  const common = {
    type: "button" as const,
    // disabled 로 두면 마우스를 올려도 내용이 나오지 않을 수 있다.
    "aria-disabled": !canOpen,
    "aria-label": label,
    title: details.join("\n") || row?.note.title,
    onClick: canOpen ? onOpen : undefined,
  };
  const hover = canOpen ? "hover:bg-ink-900/[0.07]" : "cursor-default";

  if (room) {
    return (
      <button {...common} className={`h-[var(--cell)] min-w-0 overflow-hidden border-b border-r border-ink-900/10 px-[3px] text-left align-top ${hover}`}>
        <span className={`flex h-full flex-col ${inMonth ? "" : "opacity-50"}`}>
          <span className="flex h-[22px] shrink-0 items-center gap-1">
            <span className={`grid h-[18px] min-w-[18px] place-items-center rounded-full px-1 text-xs tabular-nums ${isToday ? "bg-emerald-800 font-semibold text-white" : ""}`}>
              {Number(day.slice(8))}
            </span>
            {row ? <span aria-hidden className="h-1 w-1 rounded-full bg-ink-900/40" /> : null}
          </span>
          {shown.map((line) => (
            <span
              key={line.key}
              className={`block h-[15px] shrink-0 truncate text-[11px] leading-[15px] ${line.color ? "mb-px rounded-sm border-l-[3px] bg-ink-900/[0.05] pl-[3px]" : "mb-px text-ink-900/75"}`}
              style={line.color ? { borderColor: line.color } : undefined}
            >
              {line.color ? null : <span className="mr-[3px] inline-block h-2 w-2 rounded-[2px] border border-ink-900/45" />}
              {line.text}
            </span>
          ))}
          {lines.length > shown.length ? <span className="text-[11px] leading-[15px] text-ink-900/65">+{lines.length - shown.length}</span> : null}
        </span>
      </button>
    );
  }

  const dots = [
    ...(row || open.length ? [open.length ? "#d97706" : "rgb(var(--ink-900, 16 23 39) / 0.35)"] : []),
    ...events.slice(0, 2).map((event) => event.color),
  ];
  return (
    <button
      {...common}
      className={`relative grid h-[var(--cell)] w-full place-items-center rounded-md text-[length:var(--day)] tabular-nums ${
        isToday ? "bg-emerald-800 font-semibold text-white" : `${inMonth ? "" : "text-ink-900/45"} ${hover}`
      }`}
    >
      {Number(day.slice(8))}
      <span aria-hidden className="absolute bottom-[10%] flex gap-0.5">
        {dots.map((color, index) => (
          <span key={index} className="h-[max(4px,calc(var(--cell)*0.11))] w-[max(4px,calc(var(--cell)*0.11))] rounded-full" style={{ background: isToday ? "#fff" : color }} />
        ))}
      </span>
    </button>
  );
}
