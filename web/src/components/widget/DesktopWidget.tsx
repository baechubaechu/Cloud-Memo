"use client";
// 바탕화면 위젯 화면: 오늘 일정, 오늘 노트의 할 일(체크·추가), 달력(./WidgetCalendar). 데이터는 캘린더 화면과 같은
// API 에서 온다. 노트는 여기서 열지 않고 새 창으로 넘긴다 — Windows 앱에서는 메모 창이 받는다.

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { ApiError, api, type CalendarDay, type CalendarEvent, type DayTodo, type DueTodo } from "@/lib/api";
import { TODAY_LINK, noteLink, writtenLink } from "@/lib/appLinks";
import { IconClock, IconFile, IconPlus } from "../memo/Icons";
import { WidgetThemeButton } from "../memo/ThemeButton";
import { WEEKDAYS, addDays, dayToDate, eventTime, monthGrid, toDayKey } from "../memo/calendarDates";
import { useDailyAuto } from "../memo/useDailyAuto";
import { useReminders } from "../memo/useReminders";
import { LinkedText } from "../memo/LinkedText";
import { TodoLabel } from "../memo/TodoLabel";
import { toggledTodoLine } from "../memo/todoLines";
import { byUrgency, canPostpone, hasPlan, todosOf, type ShownTodo } from "../memo/todoWhen";
import { textWithLinkNames } from "../memo/wikilinkPaths";
import { TransparencySlider } from "./TransparencySlider";
import { WidgetCalendar } from "./WidgetCalendar";
import { addTodo } from "./widgetTodos";

// 늘 켜져 있는 화면이라 서버를 자주 부르지 않는다. 평소에는 변경 번호 한 줄만 묻고, 바뀌었을 때만
// 한 번의 요청으로 한 달 치를 읽는다. 연결이 안 되면 간격을 늘린다.
const POLL_MS = 15_000;
const MAX_POLL_MS = 2 * 60_000;
const EVENTS_MS = 5 * 60_000;

// 앞으로 며칠 치를 "다가오는 할 일"에 모으는지.
const AHEAD_DAYS = 7;

const openInApp = (path: string) => window.open(path, "_blank", "noopener");
/** 할 일에 적힌 `[[target]]`. 어느 노트인지는 노트 목록이 있는 메모 창이 찾는다. */
const openLink = (target: string, from: string) => openInApp(writtenLink({ target, from }));

export function DesktopWidget({ token, onUnauthorized }: { token: string; onUnauthorized: () => void }) {
  const [today, setToday] = useState(() => toDayKey(new Date()));
  // 달력은 이 날이 든 달(또는 주)을 보인다. 그 주는 언제나 그달의 칸 안에 있어 더 읽을 것이 없다.
  const [anchor, setAnchor] = useState(today);
  const month = `${anchor.slice(0, 7)}-01`;
  const [configured, setConfigured] = useState(true);
  const [days, setDays] = useState<ReadonlyMap<string, CalendarDay> | null>(null);
  const [due, setDue] = useState<DueTodo[]>([]);
  /** 미룰 날을 고르는 중인 할 일. */
  const [moving, setMoving] = useState<string | null>(null);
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
  const todos = byUrgency(todosOf(today, day, due), today);
  const ahead = addDays(today, AHEAD_DAYS);
  const coming = due
    // 기간으로 정한 것은 시작하는 날에 한 번만.
    .filter((todo) => todo.date > today && todo.date <= ahead && !todo.checked && (todo.when?.kind !== "range" || todo.when.start === todo.date))
    .sort((a, b) => a.date.localeCompare(b.date));
  const todayEvents = events.filter((event) => event.first_day <= today && today <= event.last_day);
  // 오늘 노트가 없으면 만들어 둔다. 만들면 서버의 변경 번호가 바뀌어 아래 폴링이 다시 읽는다.
  useDailyAuto({ token, ready: !!days && configured && !day, signal: today });
  // 노트가 바뀔 때마다 days 를 다시 읽는다.
  useReminders({ token, ready: !!days && !offline, signal: days });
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
    const [first, last] = [cells[0], cells[cells.length - 1]];
    const until = addDays(today, AHEAD_DAYS);
    // 다른 달을 보고 있어도 오늘과 다가오는 할 일은 필요하다.
    const [grid, extra] = await Promise.all([
      api.calendarDays(token, first, last),
      today < first || until > last ? api.calendarDays(token, today, until) : null,
    ]);
    if (request !== loadRef.current) return;
    setConfigured(grid.configured);
    setDays(new Map([...grid.days, ...(extra?.days ?? [])].map((row) => [row.date, row])));
    const all = [...grid.due, ...(extra?.due ?? [])];
    setDue([...new Map(all.map((todo) => [`${todo.date}:${todo.note_id}:${todo.line_index}`, todo])).values()]);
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

  /** 차례로 저장하고 다시 읽는다. save 가 false 면 그 사이 노트가 바뀌어 못 고친 것이다. */
  const enqueue = (save: () => Promise<boolean>): Promise<boolean> => {
    const work = queueRef.current.then(async () => {
      setNotice(null);
      try {
        const saved = await save();
        if (!saved) setNotice("그 사이 노트가 바뀌어 다시 읽었습니다.");
        await loadDays();
        return saved;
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

  /** 노트의 본문을 바꿔 저장한다. 앱에서 같은 노트를 쓰고 있어도 서버가 합친다. */
  const edit = (noteId: string, change: (content: string) => string | null) =>
    enqueue(async () => {
      const note = await api.getNote(token, noteId);
      const content = change(note.content);
      if (content === null) return false;
      if (content !== note.content) {
        await api.patchNote(token, noteId, {
          content,
          base_revision: note.revision,
          base_title: note.title,
          base_content: note.content,
        });
      }
      return true;
    });

  const toggle = (todo: ShownTodo) => {
    const flip = <T extends DayTodo>(item: T, noteId: string): T =>
      noteId === todo.note_id && item.line_index === todo.line_index ? { ...item, checked: !todo.checked } : item;
    if (day) setDays((previous) => new Map(previous).set(today, { ...day, todos: day.todos.map((item) => flip(item, day.note.id)) }));
    setDue((previous) => previous.map((item) => (item.upcoming ? item : flip(item, item.note_id))));
    void edit(todo.note_id, (content) => {
      const lines = content.split("\n");
      const line = toggledTodoLine(lines[todo.line_index] ?? "", todo.text);
      if (line === null) return null;
      lines[todo.line_index] = line;
      return lines.join("\n");
    });
  };

  const postpone = (todo: ShownTodo, to: string) => {
    setMoving(null);
    void enqueue(async () => {
      await api.postponeTodo(token, { text: todo.text, to });
      return true;
    });
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const text = draft.trim();
    if (!text || !day) return;
    setDraft("");
    // 날짜나 반복을 적으면 오늘 노트가 아니라 예정된 할 일에 넣는다.
    const saved = hasPlan(text)
      ? enqueue(async () => {
          await api.addPlannedTodo(token, { text });
          return true;
        })
      : edit(day.note.id, (content) => addTodo(content, text));
    if (!(await saved)) setDraft((current) => current || text);
  };

  const now = dayToDate(today);
  const nextMonday = addDays(today, ((8 - now.getDay()) % 7) || 7);
  const shortDay = (key: string) => `${Number(key.slice(5, 7))}/${Number(key.slice(8))} ${WEEKDAYS[dayToDate(key).getDay()]}`;
  const iconButton =
    "grid h-7 w-7 place-items-center rounded-md text-ink-900/70 hover:bg-ink-900/[0.07] hover:text-ink-900 focus-visible:outline focus-visible:outline-2 focus-visible:outline-emerald-700";

  return (
    <main className="flex h-dvh select-none flex-col overflow-hidden bg-paper text-ink-900">
      {/* 앱에서는 이 줄을 끌어 창을 옮긴다. Windows 앱은 app-region 을, 맥 앱은 data-window-drag 를 본다. */}
      <header data-window-drag className="flex shrink-0 items-center gap-2 px-4 pb-2 pt-3 [-webkit-app-region:drag] [app-region:drag]">
        <h1 className="flex-1 whitespace-nowrap text-[17px] font-semibold tracking-tight">
          {now.getMonth() + 1}월 {now.getDate()}일 <span className="font-normal text-ink-900/65">{WEEKDAYS[now.getDay()]}요일</span>
        </h1>
        {/* 좁은 위젯에서는 날짜에 자리를 내준다. 투명도는 앱 메뉴에서도 바꿀 수 있다. */}
        <TransparencySlider className="h-7 w-32 min-w-0 cursor-pointer accent-check [@media(max-width:280px)]:hidden [-webkit-app-region:no-drag] [app-region:no-drag]" />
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
              {todos.map((todo) => {
                const key = `${todo.note_id}:${todo.line_index}`;
                const open = moving === key;
                return (
                  <li key={key} className="group -mx-1 rounded-md hover:bg-ink-900/[0.05]">
                    <div className="flex items-start">
                      <label className="flex min-w-0 flex-1 cursor-pointer items-start gap-2 px-1 py-1 text-[14px] leading-5">
                        <input
                          type="checkbox"
                          checked={todo.checked}
                          disabled={todo.upcoming}
                          onChange={() => toggle(todo)}
                          className="mt-[3px] h-3.5 w-3.5 shrink-0 accent-check"
                        />
                        <TodoLabel todo={todo} doneClass="text-ink-900/60" onOpenLink={(target) => openLink(target, todo.note_id)} />
                      </label>
                      {canPostpone(todo) ? (
                        <button
                          type="button"
                          title="미루기"
                          aria-label={`${textWithLinkNames(todo.label)} 미루기`}
                          aria-expanded={open}
                          onClick={() => setMoving(open ? null : key)}
                          className={`${iconButton} shrink-0 ${open ? "" : "opacity-0 group-hover:opacity-100 focus-visible:opacity-100"}`}
                        >
                          <IconClock size={14} />
                        </button>
                      ) : null}
                    </div>
                    {open ? (
                      <div className="flex flex-wrap gap-1.5 pb-2 pl-[26px] pr-1">
                        {([["내일로", addDays(today, 1)], ["다음 주로", nextMonday]] as const).map(([name, to]) => (
                          <button
                            key={name}
                            type="button"
                            onClick={() => postpone(todo, to)}
                            className="rounded-md border border-ink-900/20 px-2 py-1 text-[13px] hover:bg-ink-900/[0.05]"
                          >
                            {todo.when?.kind === "until" ? "마감을 " : ""}{name} <span className="tabular-nums text-ink-900/65">{shortDay(to)}</span>
                          </button>
                        ))}
                      </div>
                    ) : null}
                  </li>
                );
              })}
            </ul>
            {day ? (
              <form onSubmit={submit} className="mt-1 flex items-center gap-2 border-b border-ink-900/15 focus-within:border-emerald-700">
                <IconPlus size={14} />
                <input
                  aria-label="할 일 추가"
                  placeholder="할 일 추가 (예: 치과 @1/10)"
                  value={draft}
                  onChange={(event) => setDraft(event.target.value)}
                  className="min-w-0 flex-1 bg-transparent py-1.5 !text-[14px] !outline-none placeholder:text-ink-900/60"
                />
              </form>
            ) : null}
          </section>

          {coming.length > 0 ? (
            <section aria-label="다가오는 할 일" className="mt-4">
              <h2 className="mb-1 text-[13px] font-semibold">다가오는 할 일</h2>
              <ul>
                {coming.map((todo) => (
                  <li key={`${todo.date}:${todo.note_id}:${todo.line_index}`} className="flex items-baseline gap-2 py-0.5 text-[13px] leading-5">
                    <span className="w-[52px] shrink-0 tabular-nums text-ink-900/65">{shortDay(todo.date)}</span>
                    <span className="min-w-0 flex-1 break-words"><LinkedText text={todo.label} onOpen={(target) => openLink(target, todo.note_id)} /></span>
                    {todo.badge ? <span className="shrink-0 text-[12px] tabular-nums text-ink-900/60">{todo.badge.text}</span> : null}
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
        </div>

        <WidgetCalendar
          anchor={anchor}
          today={today}
          cells={cells}
          days={days}
          due={due}
          events={events}
          buttonClass={iconButton}
          onMove={setAnchor}
          onOpenLink={openLink}
          onOpen={(cell) => {
            const row = days?.get(cell);
            openInApp(row ? noteLink(row.note.id) : TODAY_LINK);
          }}
        />
      </div>
    </main>
  );
}
