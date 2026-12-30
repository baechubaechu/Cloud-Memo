// 캘린더 화면의 데이터: 보고 있는 달의 데일리 노트·할 일과 구글 일정. 화면은 ./CalendarView.
// 노트 쪽과 구글 쪽을 따로 받아, 구글이 느리거나 막혀도 노트는 바로 보인다.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ApiError, api, type CalendarDay, type CalendarDays, type CalendarEvents, type CalendarSource, type DueTodo, type GoogleStatus } from "@/lib/api";
import { folderUnlockToken } from "@/lib/folderUnlock";
import { offlineStore } from "@/lib/offlineStore";
import { monthGrid, toDayKey, type DayKey } from "./calendarDates";

const EVENTS_REFRESH_MS = 5 * 60 * 1000;
const NO_DUE: DueTodo[] = [];
const NO_EVENTS: CalendarEvents = { events: [], errors: [] };

type Options = {
  token: string;
  open: boolean;
  /** 값이 바뀌면 노트 쪽을 다시 받는다 (노트 목록이나 템플릿 설정이 바뀔 때마다 새로 만들어지는 값). */
  notesSignal: unknown;
  handleApiError: (e: unknown) => void;
};

export function useCalendar({ token, open, notesSignal, handleApiError }: Options) {
  const [selected, setSelected] = useState<DayKey>(() => toDayKey(new Date()));
  const [today, setToday] = useState<DayKey>(() => toDayKey(new Date()));
  const grid = useMemo(() => monthGrid(selected), [selected]);
  const start = grid[0];
  const end = grid[grid.length - 1];
  // 받은 범위를 같이 둔다. 달을 넘긴 직후 앞 달의 것을 이번 달로 보여 주지 않게.
  const [days, setDays] = useState<{ start: DayKey; rows: CalendarDay[]; due: DueTodo[]; configured: boolean } | null>(null);
  const [events, setEvents] = useState<{ start: DayKey; data: CalendarEvents } | null>(null);
  const [sources, setSources] = useState<CalendarSource[] | null>(null);
  const [google, setGoogle] = useState<GoogleStatus | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const daysSeq = useRef(0);
  const eventsSeq = useRef(0);

  const loadDays = useCallback(async () => {
    const seq = ++daysSeq.current;
    const key = `calendar-days:${start}`;
    try {
      const data = await api.calendarDays(token, start, end);
      if (seq === daysSeq.current) setDays({ start, rows: data.days, due: data.due, configured: data.configured });
      // 잠금을 풀었을 때 받은 것에는 잠긴 노트가 들어 있을 수 있다.
      if (!folderUnlockToken()) void offlineStore.setKv(key, data);
    } catch (e) {
      if (seq !== daysSeq.current) return;
      if (e instanceof ApiError) {
        handleApiError(e);
        return;
      }
      const cached = await offlineStore.getKv<CalendarDays>(key);
      if (seq !== daysSeq.current) return;
      if (cached) setDays({ start, rows: cached.days, due: cached.due ?? [], configured: cached.configured });
      else handleApiError(e);
    }
  }, [end, handleApiError, start, token]);

  const loadEvents = useCallback(
    async (refresh = false) => {
      const seq = ++eventsSeq.current;
      const key = `calendar-events:${start}`;
      setRefreshing(true);
      try {
        const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || "Asia/Seoul";
        const data = await api.calendarEvents(token, { start, end, tz, refresh });
        if (seq === eventsSeq.current) setEvents({ start, data });
        void offlineStore.setKv(key, data);
      } catch (e) {
        if (seq !== eventsSeq.current) return;
        if (e instanceof ApiError) {
          handleApiError(e);
          return;
        }
        // 서버에 닿지 않은 것은 노트 쪽이 알린다. 여기서는 받아 둔 일정만 보인다.
        const cached = await offlineStore.getKv<CalendarEvents>(key);
        if (seq === eventsSeq.current && cached) setEvents({ start, data: cached });
      } finally {
        if (seq === eventsSeq.current) setRefreshing(false);
      }
    },
    [end, handleApiError, start, token],
  );

  useEffect(() => {
    if (open) void loadDays();
  }, [open, loadDays, notesSignal]);

  useEffect(() => {
    if (!open) return;
    void loadEvents();
    const timer = window.setInterval(() => {
      setToday(toDayKey(new Date()));
      if (document.visibilityState === "visible") void loadEvents();
    }, EVENTS_REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [open, loadEvents]);

  const loadGoogle = useCallback(() => api.googleStatus(token).then(setGoogle, () => undefined), [token]);

  useEffect(() => {
    if (!open) return;
    setToday(toDayKey(new Date()));
    api.listCalendarSources(token).then(setSources, () => undefined);
    void loadGoogle();
  }, [open, token, loadGoogle]);

  /** 체크를 누르자마자 화면에 반영한다. 저장이 끝나면 서버 값으로 다시 맞춘다. */
  const markTodo = useCallback((noteId: string, lineIndex: number, checked: boolean) => {
    setDays((prev) =>
      prev && {
        ...prev,
        rows: prev.rows.map((row) =>
          row.note.id !== noteId
            ? row
            : { ...row, todos: row.todos.map((todo) => (todo.line_index === lineIndex ? { ...todo, checked } : todo)) },
        ),
        due: prev.due.map((todo) => (todo.note_id === noteId && todo.line_index === lineIndex && !todo.upcoming ? { ...todo, checked } : todo)),
      },
    );
  }, []);

  return {
    selected,
    setSelected,
    today,
    grid,
    days: days?.start === start ? days.rows : null,
    /** 그날 노트에는 없지만 그날의 할 일들. */
    due: days?.start === start ? days.due : NO_DUE,
    configured: days?.configured ?? true,
    events: events?.start === start ? events.data : NO_EVENTS,
    sources,
    google,
    /** 구글 계정을 연결하거나 끊은 뒤. */
    reloadGoogle: async () => {
      await loadGoogle();
      void loadEvents();
    },
    /** 일정을 만들거나 고친 뒤. */
    reloadEvents: () => void loadEvents(),
    /** 캘린더를 연결하거나 끊은 뒤. */
    applySources: (next: CalendarSource[]) => {
      setSources(next);
      void loadEvents();
    },
    refreshing,
    refresh: () => {
      void loadDays();
      void loadEvents(true);
      void loadGoogle();
    },
    reloadDays: loadDays,
    /** 폴더를 잠글 때: 받아 둔 노트를 치운다. 열려 있으면 다시 받는다. */
    forgetDays: () => setDays(null),
    markTodo,
  };
}

export type CalendarControl = ReturnType<typeof useCalendar>;
