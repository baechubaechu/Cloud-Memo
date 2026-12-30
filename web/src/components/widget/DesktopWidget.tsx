"use client";
// 바탕화면 위젯 화면: 오늘 일정, 오늘 노트의 할 일(체크·추가), 달력(./WidgetCalendar). 데이터는 캘린더 화면과 같은
// API 에서 온다. 노트는 여기서 열지 않고 새 창으로 넘긴다 — Windows 앱에서는 메모 창이 받는다.

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { ApiError, api, type CalendarDay, type CalendarEvent } from "@/lib/api";
import { TODAY_LINK, noteLink } from "@/lib/appLinks";
import { IconFile, IconPlus } from "../memo/Icons";
import { WidgetThemeButton } from "../memo/ThemeButton";
import { WEEKDAYS, dayToDate, eventTime, monthGrid, toDayKey } from "../memo/calendarDates";
import { useDailyAuto } from "../memo/useDailyAuto";
import { toggledTodoLine } from "../memo/todoLines";
import { WidgetCalendar } from "./WidgetCalendar";
import { addTodo } from "./widgetTodos";

// 늘 켜져 있는 화면이라 서버를 자주 부르지 않는다. 평소에는 변경 번호 한 줄만 묻고, 바뀌었을 때만
// 한 번의 요청으로 한 달 치를 읽는다. 연결이 안 되면 간격을 늘린다.
const POLL_MS = 15_000;
const MAX_POLL_MS = 2 * 60_000;
const EVENTS_MS = 5 * 60_000;

type Todo = CalendarDay["todos"][number];

const openInApp = (path: string) => window.open(path, "_blank", "noopener");

export function DesktopWidget({ token, onUnauthorized }: { token: string; onUnauthorized: () => void }) {
  const [today, setToday] = useState(() => toDayKey(new Date()));
  // 달력은 이 날이 든 달(또는 주)을 보인다. 그 주는 언제나 그달의 칸 안에 있어 더 읽을 것이 없다.
  const [anchor, setAnchor] = useState(today);
  const month = `${anchor.slice(0, 7)}-01`;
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
  const todayEvents = events.filter((event) => event.first_day <= today && today <= event.last_day);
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
        const [first, last] = [cells[0], cells[cells.length - 1]];
        // 다른 달을 보고 있어도 오늘의 일정은 필요하다.
        const [grid, extra] = await Promise.all([
          api.calendarEvents(token, { start: first, end: last, tz }),
          today < first || today > last ? api.calendarEvents(token, { start: today, end: today, tz }) : null,
        ]);
        if (stopped) return;
        // 두 요청에 다 걸친 여러 날 일정은 한 번만 남긴다.
        const all = [...grid.events, ...(extra?.events ?? [])];
        setEvents([...new Map(all.map((event) => [`${event.source_id}:${event.id}:${event.start}`, event])).values()]);
        setEventsFailed(grid.errors.length > 0 || Boolean(extra?.errors.length));
      } catch {
        // 일정을 못 읽어도 할 일은 쓸 수 있어야 한다. 이미 읽은 일정은 그대로 둔다.
        if (!stopped) setEventsFailed(true);
      }
    };
    void load();
    const timer = window.setInterval(() => void load(), EVENTS_MS);
    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
  }, [cells, today, token]);

  // 다음 날이 되면 달력도 그날로 옮긴다.
  useEffect(() => {
    setAnchor(today);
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
        <WidgetThemeButton className={`${iconButton} [-webkit-app-region:no-drag] [app-region:no-drag]`} />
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
          {todayEvents.length > 0 || eventsFailed ? (
            <section aria-label="오늘 일정" className="mb-3 border-b border-ink-900/10 pb-3">
              <ul className="space-y-1">
                {todayEvents.map((event) => (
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

        <WidgetCalendar
          anchor={anchor}
          today={today}
          cells={cells}
          days={days}
          events={events}
          buttonClass={iconButton}
          onMove={setAnchor}
          onOpen={(cell) => {
            const row = days?.get(cell);
            openInApp(row ? noteLink(row.note.id) : TODAY_LINK);
          }}
        />
      </div>
    </main>
  );
}
