"use client";

// 캘린더 화면 (한 달 또는 일주일). 노트처럼 탭 하나를 차지한다. 날짜 칸에는 구글 일정과 그날 데일리 노트의 할 일을,
// 옆(작은 화면에서는 아래)에는 고른 날의 전부를 보인다. 데이터는 ./useCalendar, 일주일 보기는 ./WeekGrid.

import { useEffect, useRef, useState, type KeyboardEvent, type ReactElement } from "react";
import type { CalendarDay, CalendarEvent, DayTodo } from "@/lib/api";
import { CalendarSources } from "./CalendarSources";
import { WEEKDAYS, addDays, addMonths, dayLabel, dayToDate, eventTime, groupByDay, monthLabel, type DayKey } from "./calendarDates";
import { EventEditor } from "./EventEditor";
import { IconArrowLeft, IconArrowRight, IconFile, IconPlus, IconRefresh, IconX } from "./Icons";
import { LinkedText } from "./LinkedText";
import { OWN_SWIPE, useSwipe } from "./swipe";
import { TodoLabel } from "./TodoLabel";
import { byUrgency, todosOf, type ShownTodo } from "./todoWhen";
import type { CalendarControl } from "./useCalendar";
import { ModeToggle, WeekGrid, useCalendarMode } from "./WeekGrid";
import { weekLabel, weekOf } from "./weekLayout";

const CELL_LINES = 3;
const ICON_BUTTON = "grid h-8 w-8 shrink-0 place-items-center rounded-md hover:bg-black/5 hover:text-ink-900 disabled:opacity-40 touch:h-11 touch:w-11 compact:!w-10";
const TEXT_BUTTON = "h-8 shrink-0 rounded-md border border-ink-900/15 px-2.5 text-[13px] hover:bg-black/5 touch:h-11";

type Props = {
  token: string;
  calendar: CalendarControl;
  onClose: () => void;
  onOpenNote: (id: string) => void;
  /** 데일리 노트가 없는 날에 새로 만든다. */
  onCreateNote: (day: DayKey) => void;
  /** 노트에 적힌 `[[target]]` 링크를 연다. */
  onOpenLink: (target: string, newTab: boolean, noteId: string) => void;
  onToggleTodo: (noteId: string, todo: DayTodo) => void;
  confirm: (opts: { title: string; message: string; confirmLabel: string }) => Promise<boolean>;
  /** 구글 로그인에서 막 돌아왔으면 그 결과. 연결 창을 열어 보여 준다. */
  googleResult: string | null;
  onGoogleResultSeen: () => void;
  /** 위에 다른 창이 떠 있으면 Esc 를 받지 않는다. */
  suspended: boolean;
  /** 구글 연결은 구글에 자기 앱을 등록해야 해서, 초대받은 사람에게는 보이지 않는다. */
  googleAllowed: boolean;
};

function dayTone(day: DayKey): string {
  const weekday = dayToDate(day).getDay();
  return weekday === 0 ? "text-red-600" : weekday === 6 ? "text-blue-600" : "";
}

export function CalendarView(props: Props): ReactElement {
  const { token, calendar, onClose, onOpenNote, onCreateNote, onOpenLink, onToggleTodo, confirm, googleResult, onGoogleResultSeen, suspended, googleAllowed } = props;
  const { selected, setSelected, today, grid, days, due, configured, events, sources, google, refreshing, refresh } = calendar;
  const [mode, setMode] = useCalendarMode("cloud_memo_calendar_mode");
  const week = mode === "week";
  const move = (count: number) => setSelected(week ? addDays(selected, count * 7) : addMonths(selected, count));
  const [sourcesOpen, setSourcesOpen] = useState(googleResult !== null);
  const [editing, setEditing] = useState<{ event: CalendarEvent | null } | null>(null);
  const writable = google?.connected ? google.calendars.filter((c) => c.writable) : [];
  const linked = google?.connected || Boolean(sources?.length);
  const gridRef = useRef<HTMLDivElement>(null);
  const byDate = new Map((days ?? []).map((row) => [row.date, row]));
  const eventsByDay = groupByDay(events.events, grid);
  const month = selected.slice(0, 7);

  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    if (suspended || sourcesOpen || editing) return;
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
      // 사이드바의 이름 바꾸기·검색칸에서 누른 Esc 는 그쪽 것이다.
      if (event.target instanceof HTMLElement && event.target.closest("input, textarea, [contenteditable]")) return;
      closeRef.current();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [suspended, sourcesOpen, editing]);

  const focusDay = (day: DayKey) => gridRef.current?.querySelector<HTMLElement>(`[data-day="${day}"]`)?.focus();
  // 열자마자 방향키로 움직일 수 있게.
  useEffect(() => focusDay(selected), []); // eslint-disable-line react-hooks/exhaustive-deps

  /** 방향키로 날짜를 옮긴다. 달이 바뀌면 새 달을 그린 뒤 포커스를 맞춘다. 일주일 보기의 위아래는 시간 칸을 움직인다. */
  function onGridKey(event: KeyboardEvent) {
    const steps: Record<string, () => DayKey> = {
      ArrowLeft: () => addDays(selected, -1),
      ArrowRight: () => addDays(selected, 1),
      ...(week ? {} : { ArrowUp: () => addDays(selected, -7), ArrowDown: () => addDays(selected, 7) }),
      PageUp: () => (week ? addDays(selected, -7) : addMonths(selected, -1)),
      PageDown: () => (week ? addDays(selected, 7) : addMonths(selected, 1)),
    };
    if (event.ctrlKey || event.altKey || event.metaKey || !steps[event.key]) return;
    event.preventDefault();
    const next = steps[event.key]();
    setSelected(next);
    window.requestAnimationFrame(() => focusDay(next));
  }

  // 달력을 옆으로 밀면 이전·다음 달(주)로 간다. 달력 아래 목록을 밀면 바깥 화면이 사이드바를 연다.
  const swipeRef = useRef<HTMLDivElement>(null);
  useSwipe(swipeRef, () => {
    const el = swipeRef.current;
    if (!el || suspended) return null;
    return {
      move: (dx) => {
        el.style.transform = `translateX(${dx / 3}px)`;
      },
      end: (to) => {
        el.style.transform = "";
        if (to) move(to === "left" ? 1 : -1);
      },
    };
  });

  const row = byDate.get(selected);
  const dayTodos = byUrgency(todosOf(selected, row, due), today);
  const dayEvents = eventsByDay.get(selected) ?? [];
  const [year, monthNumber, date] = selected.split("-").map(Number);

  return (
    <section aria-label="캘린더" className="flex h-full min-h-0 flex-col bg-white text-ink-900">
      <header className="flex shrink-0 flex-wrap items-center gap-1 border-b border-ink-900/10 px-3 py-2 text-ink-900/70 compact:gap-0 compact:px-1 compact:py-1">
        <button type="button" title={week ? "이전 주" : "이전 달"} aria-label={week ? "이전 주" : "이전 달"} className={ICON_BUTTON} onClick={() => move(-1)}>
          <IconArrowLeft />
        </button>
        <h2 aria-live="polite" className="min-w-[104px] text-center text-base compact:min-w-[88px] compact:text-[15px] font-semibold text-ink-900">
          {week ? weekLabel(selected) : monthLabel(selected)}
        </h2>
        <button type="button" title={week ? "다음 주" : "다음 달"} aria-label={week ? "다음 주" : "다음 달"} className={ICON_BUTTON} onClick={() => move(1)}>
          <IconArrowRight />
        </button>
        <button type="button" className={TEXT_BUTTON} onClick={() => setSelected(today)}>
          오늘
        </button>
        <ModeToggle mode={mode} onChange={setMode} className="ml-1 h-8 text-[13px] touch:h-11" />
        {/* 폰에서는 한 줄에 다 들어가지 않아 이 묶음이 통째로 다음 줄로 간다. */}
        <div className="ml-auto flex items-center gap-1 compact:gap-0">
          {googleAllowed ? <button type="button" aria-label="구글 캘린더 연결" className={TEXT_BUTTON} onClick={() => setSourcesOpen(true)}>
            구글<span className="compact:hidden"> 캘린더</span>
          </button> : null}
          <button type="button" title="새로 고침" aria-label="새로 고침" disabled={refreshing} className={ICON_BUTTON} onClick={refresh}>
            <IconRefresh />
          </button>
          <button type="button" title="캘린더 닫기 (Esc)" aria-label="캘린더 닫기" className={ICON_BUTTON} onClick={onClose}>
            <IconX />
          </button>
        </div>
      </header>

      {events.errors.length > 0 ? (
        <p role="status" className="shrink-0 border-b border-amber-200 bg-amber-50 px-3 py-1.5 text-[13px] text-amber-900">
          {events.errors.map((error) => `${error.name}: ${error.message}`).join(" ")}
        </p>
      ) : null}

      <div className="flex min-h-0 flex-1 compact:flex-col compact:overflow-y-auto">
        <div ref={swipeRef} {...OWN_SWIPE} className="flex min-h-0 min-w-0 flex-1 flex-col compact:flex-none">
        {week ? (
          <div ref={gridRef} className="flex min-h-0 min-w-0 flex-1 flex-col compact:h-[60dvh] compact:flex-none">
            <WeekGrid
              days={weekOf(selected)}
              today={today}
              rows={byDate}
              due={due}
              events={eventsByDay}
              hourHeight={46}
              topLines={3}
              surface="bg-white"
              selected={selected}
              onDay={setSelected}
              onColumn={setSelected}
              onOpenNote={onOpenNote}
              onOpenLink={onOpenLink}
              onEvent={(event, day) => {
                setSelected(day);
                if (event.editable) setEditing({ event });
              }}
              onKeyDown={onGridKey}
              className="flex-1"
            />
          </div>
        ) : (
          <div className="flex min-h-0 min-w-0 flex-1 flex-col compact:flex-none">
            <div aria-hidden="true" className="grid shrink-0 grid-cols-7 border-b border-ink-900/10 text-center text-[12px] leading-7 text-ink-900/55">
              {WEEKDAYS.map((name, i) => (
                <span key={name} className={i === 0 ? "text-red-600" : i === 6 ? "text-blue-600" : ""}>{name}</span>
              ))}
            </div>
            <div
              ref={gridRef}
              role="group"
              aria-label={`${monthLabel(selected)} 날짜`}
              onKeyDown={onGridKey}
              className="grid min-h-0 flex-1 auto-rows-fr grid-cols-7 overflow-y-auto compact:flex-none compact:auto-rows-[52px]"
            >
              {grid.map((day) => (
                <DayCell
                  key={day}
                  day={day}
                  row={byDate.get(day)}
                  todos={todosOf(day, byDate.get(day), due)}
                  events={eventsByDay.get(day) ?? []}
                  inMonth={day.startsWith(month)}
                  isToday={day === today}
                  isSelected={day === selected}
                  onSelect={() => setSelected(day)}
                  onOpenNote={onOpenNote}
                  onOpenLink={onOpenLink}
                />
              ))}
            </div>
          </div>
        )}
        </div>

        <aside
          aria-label={dayLabel(selected)}
          className="flex w-[300px] shrink-0 flex-col gap-4 overflow-y-auto border-l border-ink-900/10 p-4 compact:w-auto compact:overflow-visible compact:border-l-0 compact:border-t"
        >
          <div>
            <h3 className="text-[15px] font-semibold">{dayLabel(selected)}</h3>
            {row ? (
              <button type="button" onClick={() => onOpenNote(row.note.id)} className="mt-2 flex w-full items-center gap-2 rounded-md border border-ink-900/15 px-2.5 py-2 text-left text-[13px] hover:bg-black/5 touch:min-h-11">
                <IconFile size={15} />
                <span className="min-w-0 flex-1 truncate">{row.note.title}</span>
                <span className="shrink-0 text-ink-900/55">노트 열기</span>
              </button>
            ) : days && !configured ? (
              <div className="mt-2 text-[13px] leading-5 text-ink-900/70">
                <p>데일리 노트가 있는 폴더를 정하면 날짜마다 노트와 할 일이 보입니다.</p>
                <button type="button" onClick={() => onCreateNote(selected)} className={`${TEXT_BUTTON} mt-2`}>
                  오늘 노트 설정하기
                </button>
              </div>
            ) : days ? (
              <button type="button" onClick={() => onCreateNote(selected)} className="mt-2 flex w-full items-center gap-2 rounded-md border border-dashed border-ink-900/25 px-2.5 py-2 text-left text-[13px] text-ink-900/70 hover:bg-black/5 touch:min-h-11">
                <IconPlus size={15} />이 날 노트 만들기
              </button>
            ) : null}
          </div>

          <section>
            <h4 className="mb-1.5 flex items-center text-[12px] font-medium text-ink-900/55">
              일정
              {linked ? (
                <a
                  href={`https://calendar.google.com/calendar/r/day/${year}/${monthNumber}/${date}`}
                  target="_blank"
                  rel="noreferrer"
                  className="ml-auto rounded px-1 font-normal underline-offset-2 hover:underline touch:py-3"
                >
                  구글 캘린더에서 열기
                </a>
              ) : null}
            </h4>
            {dayEvents.length > 0 ? (
              <ul className="space-y-2">
                {dayEvents.map((event) => (
                  <li key={`${event.source_id}:${event.id}`} className="text-[13px] leading-5">
                    <EventRow event={event} day={selected} onEdit={() => setEditing({ event })} />
                  </li>
                ))}
              </ul>
            ) : googleAllowed && sources && google && !linked ? (
              <button type="button" onClick={() => setSourcesOpen(true)} className="text-left text-[13px] text-emerald-800 underline underline-offset-2 touch:min-h-11">
                구글 캘린더 연결하기
              </button>
            ) : (
              <p className="text-[13px] text-ink-900/45">일정이 없습니다.</p>
            )}
            {writable.length > 0 ? (
              <button type="button" onClick={() => setEditing({ event: null })} className="mt-2 flex w-full items-center gap-2 rounded-md border border-dashed border-ink-900/25 px-2.5 py-2 text-left text-[13px] text-ink-900/70 hover:bg-black/5 touch:min-h-11">
                <IconPlus size={15} />일정 추가
              </button>
            ) : null}
          </section>

          {days && configured ? <section>
            <h4 className="mb-1.5 text-[12px] font-medium text-ink-900/55">할 일</h4>
            {dayTodos.length > 0 ? (
              <ul className="space-y-1">
                {dayTodos.map((todo) => (
                  <li key={`${todo.note_id}:${todo.line_index}`}>
                    <label className="flex cursor-pointer items-start gap-2 rounded py-0.5 text-[13px] leading-5 hover:bg-black/5 touch:min-h-11 touch:items-center">
                      <input
                        type="checkbox"
                        checked={todo.checked}
                        disabled={todo.upcoming}
                        title={todo.upcoming ? "그날 노트가 생기면 체크할 수 있습니다." : undefined}
                        onChange={() => onToggleTodo(todo.note_id, todo)}
                        className="mt-[3px] h-3.5 w-3.5 shrink-0 accent-check touch:mt-0 touch:h-5 touch:w-5"
                      />
                      <TodoLabel todo={todo} doneClass="text-ink-900/45" onOpenLink={(target, newTab) => onOpenLink(target, newTab, todo.note_id)} />
                    </label>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-[13px] text-ink-900/45">{row ? "이 날 노트에 할 일이 없습니다." : "이 날 노트가 없습니다."}</p>
            )}
          </section> : null}
        </aside>
      </div>

      {sourcesOpen ? (
        <CalendarSources
          token={token}
          sources={sources ?? []}
          google={google}
          googleResult={googleResult}
          onChange={calendar.applySources}
          onGoogleChange={calendar.reloadGoogle}
          onClose={() => {
            setSourcesOpen(false);
            onGoogleResultSeen();
          }}
          confirm={confirm}
          confirmationOpen={suspended}
        />
      ) : null}
      {editing ? (
        <EventEditor
          token={token}
          event={editing.event}
          day={selected}
          calendars={writable}
          onSaved={(day) => {
            setEditing(null);
            setSelected(day);
            calendar.reloadEvents();
          }}
          onClose={() => setEditing(null)}
          confirm={confirm}
          confirmationOpen={suspended}
        />
      ) : null}
    </section>
  );
}

/** 고칠 수 있는 일정은 창을 열고, 나머지는 구글 캘린더로 보낸다 (비공개 주소의 일정은 링크가 없다). */
function EventRow({ event, day, onEdit }: { event: CalendarEvent; day: DayKey; onEdit: () => void }): ReactElement {
  const body = (
    <>
      <span aria-hidden="true" className="mt-1 h-3 w-[3px] shrink-0 rounded-full" style={{ background: event.color }} />
      <span className="min-w-0 break-words">
        {event.title}
        <span className="block text-[12px] text-ink-900/55">
          {eventTime(event, day)}{event.location ? ` · ${event.location}` : ""}
        </span>
      </span>
    </>
  );
  const row = "-mx-1.5 flex w-[calc(100%+12px)] gap-2 rounded px-1.5 py-0.5 text-left";
  if (event.editable) return <button type="button" title="일정 고치기" onClick={onEdit} className={`${row} hover:bg-black/5`}>{body}</button>;
  if (event.link) return <a href={event.link} target="_blank" rel="noreferrer" title="구글 캘린더에서 열기" className={`${row} hover:bg-black/5`}>{body}</a>;
  return <div className={row}>{body}</div>;
}

function DayCell({ day, row, todos, events, inMonth, isToday, isSelected, onSelect, onOpenNote, onOpenLink }: {
  day: DayKey;
  row: CalendarDay | undefined;
  todos: ShownTodo[];
  events: CalendarEvent[];
  inMonth: boolean;
  isToday: boolean;
  isSelected: boolean;
  onSelect: () => void;
  onOpenNote: (id: string) => void;
  onOpenLink: Props["onOpenLink"];
}): ReactElement {
  const open = todos.filter((todo) => !todo.checked);
  const lines = [
    ...events.map((event) => ({ key: `${event.source_id}:${event.id}`, event, noteId: "", text: event.title })),
    ...open.map((todo) => ({ key: `todo:${todo.note_id}:${todo.line_index}`, event: null, noteId: todo.note_id, text: todo.time ? `${todo.time} ${todo.label}` : todo.label })),
  ];
  // 한 줄만 넘치면 "+1" 대신 그 줄을 보인다.
  const shown = lines.length <= CELL_LINES + 1 ? lines : lines.slice(0, CELL_LINES);
  const summary = [
    dayLabel(day),
    isToday ? "오늘" : "",
    row ? "노트 있음" : "",
    events.length ? `일정 ${events.length}개` : "",
    open.length ? `남은 할 일 ${open.length}개` : "",
  ].filter(Boolean).join(", ");
  const number = (
    <span className={`grid h-6 min-w-6 place-items-center rounded-full px-1 text-[12px] tabular-nums ${isToday ? "bg-emerald-700 font-semibold text-white" : dayTone(day)}`}>
      {Number(day.slice(8))}
    </span>
  );
  return (
    <div className={`relative min-h-[84px] min-w-0 overflow-hidden border-b border-r border-ink-900/10 compact:min-h-0 ${isSelected ? "bg-emerald-50" : inMonth ? "" : "bg-panel"}`}>
      <button
        type="button"
        data-day={day}
        aria-label={summary}
        aria-pressed={isSelected}
        tabIndex={isSelected ? 0 : -1}
        onClick={onSelect}
        onDoubleClick={() => row && onOpenNote(row.note.id)}
        className={`absolute inset-0 focus-visible:-outline-offset-2 ${isSelected ? "" : "hover:bg-black/[0.03]"}`}
      />
      <div className={`pointer-events-none relative flex h-full flex-col gap-0.5 p-1 compact:items-center ${inMonth ? "" : "opacity-45"}`}>
        <div className="flex items-center gap-1">
          {row ? (
            <button
              type="button"
              tabIndex={-1}
              title={`${row.note.title} 열기`}
              aria-label={`${row.note.title} 열기`}
              onClick={() => onOpenNote(row.note.id)}
              className="pointer-events-auto flex items-center gap-1 rounded-full pr-1.5 hover:bg-black/10 compact:pointer-events-none compact:pr-0"
            >
              {number}<IconFile size={12} className="text-ink-900/45 compact:hidden" />
            </button>
          ) : number}
        </div>
        <div className="space-y-0.5 compact:hidden">
          {shown.map((line) =>
            line.event ? (
              <p key={line.key} className="truncate rounded-sm border-l-[3px] bg-ink-900/[0.05] pl-1 text-[11px] leading-[17px]" style={{ borderColor: line.event.color }}>
                {line.event.all_day || line.event.first_day !== day ? "" : <span className="mr-1 tabular-nums text-ink-900/55">{line.event.start.slice(11, 16)}</span>}
                {line.text}
              </p>
            ) : (
              <p key={line.key} className="flex items-center gap-1 pl-0.5 text-[11px] leading-[17px] text-ink-900/70">
                <span className="h-2.5 w-2.5 shrink-0 rounded-[2px] border border-ink-900/35" /><span className="truncate"><LinkedText text={line.text} onOpen={(target, newTab) => onOpenLink(target, newTab, line.noteId)} /></span>
              </p>
            ),
          )}
          {lines.length > shown.length ? <p className="pl-0.5 text-[11px] leading-[17px] text-ink-900/55">+{lines.length - shown.length}개 더</p> : null}
        </div>
        {/* 폰에서는 칸이 좁아 점으로만 보이고, 내용은 아래 목록에서 본다. */}
        <div className="hidden h-1.5 items-center gap-0.5 compact:flex">
          {row || open.length ? <span className="h-1.5 w-1.5 rounded-[1px] bg-ink-900/40" /> : null}
          {events.slice(0, 3).map((event) => (
            <span key={`${event.source_id}:${event.id}`} className="h-1.5 w-1.5 rounded-full" style={{ background: event.color }} />
          ))}
        </div>
      </div>
    </div>
  );
}
