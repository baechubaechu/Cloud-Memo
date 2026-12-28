"use client";
// 바탕화면 위젯 화면: 오늘 일정, 오늘 노트의 할 일(체크·추가), 작은 달력. 데이터는 캘린더 화면과 같은
// API 에서 온다. 노트는 여기서 열지 않고 새 창으로 넘긴다 — Windows 앱에서는 메모 창이 받는다.

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { ApiError, api, type CalendarDay, type CalendarEvent } from "@/lib/api";
import { TODAY_LINK, noteLink } from "@/lib/appLinks";
import { IconArrowLeft, IconArrowRight, IconCalendar, IconFile, IconPlus } from "../memo/Icons";
import { WEEKDAYS, addMonths, dayToDate, eventTime, monthGrid, monthLabel, toDayKey } from "../memo/calendarDates";
import { useDailyAuto } from "../memo/useDailyAuto";
import { toggledTodoLine } from "../memo/todoLines";
import { addTodo } from "./widgetTodos";

// 늘 켜져 있는 화면이라 서버를 자주 부르지 않는다. 평소에는 변경 번호 한 줄만 묻고, 바뀌었을 때만
// 한 번의 요청으로 한 달 치를 읽는다. 연결이 안 되면 간격을 늘린다.
const POLL_MS = 15_000;
const MAX_POLL_MS = 2 * 60_000;
const EVENTS_MS = 5 * 60_000;

type Todo = CalendarDay["todos"][number];

// 가로로 넓은 창에서는 할 일과 달력을 나란히 둔다. 달력 한 칸의 높이(--cell)는 창을 따라 커지고, 여섯 주짜리
// 달도 할 일을 밀어내지 않게 창 높이로도 막는다. 글자 크기는 칸을 따른다.
const CALENDAR =
  "shrink-0 border-t border-ink-900/10 px-4 pb-3 pt-2 " +
  "[--cell:max(28px,min((100vw-32px)/7,(56dvh-80px)/6))] [--day:clamp(12px,calc(var(--cell)*0.36),26px)] " +
  "wide:w-[60vw] wide:border-l wide:border-t-0 wide:pt-0 wide:[--cell:max(28px,min((60vw-32px)/7,(100dvh-130px)/6))]";

const openInApp = (path: string) => window.open(path, "_blank", "noopener");

export function DesktopWidget({ token, onUnauthorized }: { token: string; onUnauthorized: () => void }) {
  const [today, setToday] = useState(() => toDayKey(new Date()));
  // 달력에 보이는 달의 1일.
  const [month, setMonth] = useState(() => `${today.slice(0, 7)}-01`);
  const [configured, setConfigured] = useState(true);
  const [days, setDays] = useState<ReadonlyMap<string, CalendarDay> | null>(null);
  const [events, setEvents] = useState<CalendarEvent[]>([]);
  const [eventsFailed, setEventsFailed] = useState(false);
  const [offline, setOffline] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const seqRef = useRef<number | null>(null);
  const loadRef = useRef(0);
  // 저장을 하나씩 차례로 한다. 빠르게 두 번 눌러도 앞의 저장 결과 위에 쓴다.
  const queueRef = useRef<Promise<unknown>>(Promise.resolve());

  const cells = useMemo(() => monthGrid(month), [month]);
  const day = days?.get(today);
  const todos = day?.todos ?? [];
  // 오늘 노트가 없으면 만들어 둔다. 만들면 서버의 변경 번호가 바뀌어 아래 폴링이 다시 읽는다.
  useDailyAuto({ token, ready: !!days && configured && !day, signal: today });
  const left = todos.filter((todo) => !todo.checked).length;

  const fail = useCallback(
    (error: unknown) => {
      if (error instanceof ApiError && error.status === 401) onUnauthorized();
      else if (error instanceof ApiError) setNotice(error.message);
      else setOffline(true);
    },
    [onUnauthorized],
  );

  const loadDays = useCallback(async () => {
    const request = ++loadRef.current;
    // 다른 달을 보고 있어도 오늘의 할 일은 필요하다.
    const [grid, extra] = await Promise.all([
      api.calendarDays(token, cells[0], cells[cells.length - 1]),
      today < cells[0] || today > cells[cells.length - 1] ? api.calendarDays(token, today, today) : null,
    ]);
    if (request !== loadRef.current) return;
    setConfigured(grid.configured);
    setDays(new Map([...grid.days, ...(extra?.days ?? [])].map((row) => [row.date, row])));
    setOffline(false);
  }, [cells, today, token]);

  // 달을 넘기거나 날이 바뀌면 다시 읽고, 그 사이에는 서버의 변경 번호만 물어본다.
  useEffect(() => {
    let stopped = false;
    let timer = 0;
    let wait = POLL_MS;
    const tick = async (force: boolean) => {
      setToday(toDayKey(new Date()));
      try {
        const { seq } = await api.syncChanges(token);
        if (stopped) return;
        if (force || seq !== seqRef.current) {
          await loadDays();
          seqRef.current = seq;
        }
        setOffline(false);
        wait = POLL_MS;
      } catch (error) {
        if (stopped) return;
        fail(error);
        wait = Math.min(wait * 2, MAX_POLL_MS);
      }
      if (!stopped) timer = window.setTimeout(() => void tick(wait > POLL_MS), wait);
    };
    void tick(true);
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [fail, loadDays, token]);

  useEffect(() => {
    let stopped = false;
    const load = async () => {
      try {
        const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
        const result = await api.calendarEvents(token, { start: today, end: today, tz });
        if (stopped) return;
        setEvents(result.events);
        setEventsFailed(result.errors.length > 0);
      } catch {
        // 일정을 못 읽어도 할 일은 쓸 수 있어야 한다. 이미 읽은 일정은 그대로 둔다.
        if (!stopped) setEventsFailed(true);
      }
    };
    setEvents([]);
    void load();
    const timer = window.setInterval(() => void load(), EVENTS_MS);
    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
  }, [today, token]);

  // 다음 날이 되면 달력도 그 달로 옮긴다.
  useEffect(() => {
    setMonth(`${today.slice(0, 7)}-01`);
  }, [today]);

  /** 오늘 노트의 본문을 바꿔 저장한다. 앱에서 같은 노트를 쓰고 있어도 서버가 합친다. */
  const edit = (noteId: string, change: (content: string) => string | null): Promise<boolean> => {
    const work = queueRef.current.then(async () => {
      setNotice(null);
      try {
        const note = await api.getNote(token, noteId);
        const content = change(note.content);
        if (content === null) setNotice("그 사이 노트가 바뀌어 다시 읽었습니다.");
        else if (content !== note.content) {
          await api.patchNote(token, noteId, {
            content,
            base_revision: note.revision,
            base_title: note.title,
            base_content: note.content,
          });
        }
        await loadDays();
        return content !== null;
      } catch (error) {
        fail(error);
        if (!(error instanceof ApiError)) setNotice("연결이 끊겨 저장하지 못했습니다.");
        await loadDays().catch(() => undefined);
        return false;
      }
    });
    queueRef.current = work;
    return work;
  };

  const toggle = (todo: Todo) => {
    if (!day) return;
    const shown = { ...day, todos: day.todos.map((item) => (item === todo ? { ...item, checked: !item.checked } : item)) };
    setDays((previous) => new Map(previous).set(today, shown));
    void edit(day.note.id, (content) => {
      const lines = content.split("\n");
      const line = toggledTodoLine(lines[todo.line_index] ?? "", todo.text);
      if (line === null) return null;
      lines[todo.line_index] = line;
      return lines.join("\n");
    });
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const text = draft.trim();
    if (!text || !day) return;
    setDraft("");
    if (!(await edit(day.note.id, (content) => addTodo(content, text)))) setDraft((current) => current || text);
  };

  const now = dayToDate(today);
  const iconButton =
    "grid h-7 w-7 place-items-center rounded-md text-ink-900/70 hover:bg-ink-900/[0.07] hover:text-ink-900 focus-visible:outline focus-visible:outline-2 focus-visible:outline-emerald-700";

  return (
    <main className="flex h-dvh select-none flex-col overflow-hidden bg-paper text-ink-900">
      {/* Windows 앱에서는 이 줄을 끌어 창을 옮긴다. */}
      <header className="flex shrink-0 items-center gap-2 px-4 pb-2 pt-3 [-webkit-app-region:drag] [app-region:drag]">
        <h1 className="flex-1 text-[17px] font-semibold tracking-tight">
          {now.getMonth() + 1}월 {now.getDate()}일 <span className="font-normal text-ink-900/65">{WEEKDAYS[now.getDay()]}요일</span>
        </h1>
        <button
          type="button"
          title="오늘 노트 열기"
          aria-label="오늘 노트 열기"
          className={`${iconButton} [-webkit-app-region:no-drag] [app-region:no-drag]`}
          onClick={() => openInApp(TODAY_LINK)}
        >
          <IconFile size={16} />
        </button>
      </header>

      {offline || notice ? (
        <p role="status" className="shrink-0 px-4 pb-2 text-xs text-amber-800">
          {notice ?? "메모 서버에 연결하지 못했습니다. 계속 다시 시도합니다."}
        </p>
      ) : null}

      <div className="flex min-h-0 flex-1 flex-col wide:flex-row">
        <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-3">
          {events.length > 0 || eventsFailed ? (
            <section aria-label="오늘 일정" className="mb-3 border-b border-ink-900/10 pb-3">
              <ul className="space-y-1">
                {events.map((event) => (
                  <li key={`${event.id}-${event.start}`} className="flex items-baseline gap-2 text-[13px] leading-5">
                    <span className="shrink-0 tabular-nums text-ink-900/65">{eventTime(event, today)}</span>
                    <span className="min-w-0 break-words" title={event.location ?? undefined}>{event.title}</span>
                  </li>
                ))}
              </ul>
              {eventsFailed ? <p className="mt-1 text-xs text-ink-900/65">구글 일정을 일부 읽지 못했습니다.</p> : null}
            </section>
          ) : null}

          <section aria-label="오늘 할 일">
            <div className="mb-1 flex items-baseline justify-between">
              <h2 className="text-[13px] font-semibold">할 일</h2>
              {todos.length > 0 ? (
                <span className="text-xs tabular-nums text-ink-900/65">{left > 0 ? `${left}개 남음` : "모두 끝"}</span>
              ) : null}
            </div>
            {days && !configured ? (
              <p className="mt-1 text-[13px] leading-5 text-ink-900/75">어떤 노트가 오늘 노트인지 아직 정하지 않았습니다.</p>
            ) : null}
            {days && !day ? (
              <button
                type="button"
                className="mt-1 w-full rounded-md border border-ink-900/20 px-3 py-2 text-[13px] hover:bg-ink-900/[0.05]"
                onClick={() => openInApp(TODAY_LINK)}
              >
                {configured ? "오늘 노트 만들기" : "앱에서 오늘 노트 설정하기"}
              </button>
            ) : null}
            <ul>
              {todos.map((todo) => (
                <li key={todo.line_index}>
                  <label className="-mx-1 flex cursor-pointer items-start gap-2 rounded-md px-1 py-1 text-[14px] leading-5 hover:bg-ink-900/[0.05]">
                    <input
                      type="checkbox"
                      checked={todo.checked}
                      onChange={() => toggle(todo)}
                      className="mt-[3px] h-3.5 w-3.5 shrink-0 accent-emerald-700"
                    />
                    <span className={`min-w-0 break-words ${todo.checked ? "text-ink-900/60 line-through" : ""}`}>{todo.text}</span>
                  </label>
                </li>
              ))}
            </ul>
            {day ? (
              <form onSubmit={submit} className="mt-1 flex items-center gap-2 border-b border-ink-900/15 focus-within:border-emerald-700">
                <IconPlus size={14} />
                <input
                  aria-label="할 일 추가"
                  placeholder="할 일 추가"
                  value={draft}
                  onChange={(event) => setDraft(event.target.value)}
                  className="min-w-0 flex-1 bg-transparent py-1.5 !text-[14px] !outline-none placeholder:text-ink-900/60"
                />
              </form>
            ) : null}
          </section>
        </div>

        <section aria-label="달력" className={CALENDAR}>
          <div className="mb-1 flex items-center">
            <h2 className="flex-1 text-[13px] font-semibold tabular-nums">{monthLabel(month)}</h2>
            {month.slice(0, 7) !== today.slice(0, 7) ? (
              <button
                type="button" title="이번 달로" aria-label="이번 달로" className={iconButton}
                onClick={() => setMonth(`${today.slice(0, 7)}-01`)}
              >
                <IconCalendar size={14} />
              </button>
            ) : null}
            <button type="button" title="이전 달" aria-label="이전 달" className={iconButton} onClick={() => setMonth((current) => addMonths(current, -1))}><IconArrowLeft size={14} /></button>
            <button type="button" title="다음 달" aria-label="다음 달" className={iconButton} onClick={() => setMonth((current) => addMonths(current, 1))}><IconArrowRight size={14} /></button>
          </div>
          <div className="grid grid-cols-7 text-center text-[length:var(--day)] tabular-nums">
            {WEEKDAYS.map((name) => <span key={name} className="py-1 text-[length:clamp(12px,calc(var(--day)*0.8),16px)] text-ink-900/65">{name}</span>)}
            {cells.map((cell) => {
              const entry = days?.get(cell);
              const isToday = cell === today;
              const open = entry?.todos.some((todo) => !todo.checked);
              const tone = isToday ? "bg-emerald-800 font-semibold text-white" : cell.slice(0, 7) === month.slice(0, 7) ? "" : "text-ink-900/45";
              return (
                <button
                  key={cell}
                  type="button"
                  disabled={!entry && !isToday}
                  title={entry ? entry.note.title : undefined}
                  aria-label={`${cell}${entry ? " 노트 열기" : ""}${open ? ", 남은 할 일 있음" : ""}`}
                  onClick={() => openInApp(entry ? noteLink(entry.note.id) : TODAY_LINK)}
                  className={`relative grid h-[var(--cell)] w-full place-items-center rounded-md ${tone} ${entry && !isToday ? "hover:bg-ink-900/[0.07]" : ""}`}
                >
                  {Number(cell.slice(8))}
                  {entry ? (
                    <span
                      aria-hidden
                      className={`absolute bottom-[10%] h-[max(4px,calc(var(--cell)*0.11))] w-[max(4px,calc(var(--cell)*0.11))] rounded-full ${isToday ? "bg-white" : open ? "bg-amber-600" : "bg-ink-900/35"}`}
                    />
                  ) : null}
                </button>
              );
            })}
          </div>
        </section>
      </div>
    </main>
  );
}
