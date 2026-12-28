"use client";

// 구글 일정을 만들고 고치는 창. 값 계산은 ./eventDraft, 저장은 서버를 거쳐 구글에 바로 한다.

import { useRef, useState } from "react";
import { api, type CalendarEvent, type GoogleCalendar } from "@/lib/api";
import type { DayKey } from "./calendarDates";
import { FIELD } from "./GoogleAccount";
import { changedFields, draftOf, draftProblem, moveStart, newDraft, type EventDraft } from "./eventDraft";
import { IconX } from "./Icons";
import { useModalDialog } from "./useModalDialog";

const LABEL = "block text-xs font-medium";
const WHEN = "min-w-0 rounded border border-ink-900/20 bg-white px-2 py-2 text-sm outline-none focus:border-emerald-600 disabled:opacity-40";

export function EventEditor({ token, event, day, calendars, onSaved, onClose, confirm, confirmationOpen }: {
  token: string;
  /** null 이면 새 일정. */
  event: CalendarEvent | null;
  day: DayKey;
  /** 일정을 쓸 수 있는 캘린더. */
  calendars: GoogleCalendar[];
  onSaved: (day: DayKey) => void;
  onClose: () => void;
  confirm: (opts: { title: string; message: string; confirmLabel: string }) => Promise<boolean>;
  confirmationOpen: boolean;
}) {
  const [before] = useState<EventDraft>(() => (event ? draftOf(event) : newDraft(day, new Date())));
  const [draft, setDraft] = useState(before);
  const [calendarId, setCalendarId] = useState(calendars[0]?.id ?? "");
  // 창 하나에 id 하나. 응답을 못 받아 다시 저장해도 일정이 두 개 생기지 않는다.
  const [newId] = useState(() => Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join(""));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const titleRef = useRef<HTMLInputElement>(null);
  const set = (part: Partial<EventDraft>) => {
    setDraft((prev) => ({ ...prev, ...part }));
    setError(null);
  };

  async function close() {
    if (JSON.stringify(draft) !== JSON.stringify(before)) {
      const ok = await confirm({ title: "저장하지 않고 닫기", message: "적은 내용이 사라집니다.", confirmLabel: "저장하지 않고 닫기" });
      if (!ok) return;
    }
    onClose();
  }
  const dialogRef = useModalDialog(() => void close(), busy || confirmationOpen, titleRef);

  async function run(work: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await work();
      onSaved(draft.startDay);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  }

  function save() {
    const problem = draftProblem(draft);
    if (problem) {
      setError(problem);
      return;
    }
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || "Asia/Seoul";
    const fields = changedFields(event ? before : null, draft, tz);
    if (!event) void run(() => api.createGoogleEvent(token, { calendar_id: calendarId, event_id: newId, ...fields }));
    else if (Object.keys(fields).length === 0) onClose();
    else void run(() => api.updateGoogleEvent(token, { calendar_id: event.calendar_id ?? "", event_id: event.id, etag: event.etag, ...fields }));
  }

  async function remove(target: CalendarEvent) {
    const ok = await confirm({
      title: "일정 지우기",
      message: `'${target.title}'${target.recurring ? "의 이날 일정만" : " 일정을"} 구글 캘린더에서 지울까요?`,
      confirmLabel: "지우기",
    });
    if (ok) await run(() => api.deleteGoogleEvent(token, { calendar_id: target.calendar_id ?? "", event_id: target.id, etag: target.etag }));
  }

  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/25 p-3">
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="event-editor-title"
        inert={confirmationOpen}
        tabIndex={-1}
        className="flex max-h-[90dvh] w-full max-w-[460px] flex-col overflow-hidden rounded-md border border-ink-900/15 bg-white text-ink-900 shadow-xl outline-none"
      >
        <header className="flex items-center border-b border-ink-900/10 px-4 py-3">
          <h2 id="event-editor-title" className="text-base font-semibold">{event ? "일정 고치기" : "일정 추가"}</h2>
          <button type="button" aria-label="일정 창 닫기" title="닫기" disabled={busy} onClick={() => void close()} className="ml-auto grid h-8 w-8 place-items-center rounded hover:bg-black/5 touch:h-11 touch:w-11">
            <IconX />
          </button>
        </header>
        <form
          noValidate
          className="flex min-h-0 flex-1 flex-col"
          onSubmit={(e) => {
            e.preventDefault();
            save();
          }}
        >
          <fieldset disabled={busy} className="min-h-0 min-w-0 flex-1 space-y-3 overflow-auto p-4">
            {event?.recurring ? <p className="text-[13px] text-ink-900/70">반복 일정입니다. 여기서 고치거나 지우면 이날 일정만 바뀝니다.</p> : null}
            <label className={LABEL}>
              제목
              <input ref={titleRef} value={draft.title} maxLength={1024} onChange={(e) => set({ title: e.target.value })} className={`${FIELD} mt-1`} />
            </label>
            <label className="flex items-center gap-2 text-[13px] touch:min-h-11">
              <input type="checkbox" checked={draft.allDay} onChange={(e) => set({ allDay: e.target.checked, ...(draft.endDay < draft.startDay ? { endDay: draft.startDay } : {}) })} className="h-4 w-4 accent-emerald-600" />
              종일
            </label>
            {(["start", "end"] as const).map((side) => {
              const name = side === "start" ? "시작" : "끝";
              const dayValue = side === "start" ? draft.startDay : draft.endDay;
              const timeValue = side === "start" ? draft.startTime : draft.endTime;
              const change = (nextDay: string, nextTime: string) =>
                set(side === "start" ? moveStart(draft, nextDay, nextTime) : { endDay: nextDay, endTime: nextTime });
              return (
                <div key={side} role="group" aria-label={name} className="flex items-center gap-2">
                  <span className="w-8 shrink-0 text-xs font-medium">{name}</span>
                  <input type="date" aria-label={`${name} 날짜`} value={dayValue} onChange={(e) => change(e.target.value, timeValue)} className={`${WHEN} flex-1`} />
                  {draft.allDay ? null : (
                    <input type="time" aria-label={`${name} 시간`} value={timeValue} onChange={(e) => change(dayValue, e.target.value)} className={WHEN} />
                  )}
                </div>
              );
            })}
            {!event && calendars.length > 1 ? (
              <label className={LABEL}>
                캘린더
                <select value={calendarId} onChange={(e) => setCalendarId(e.target.value)} className={`${FIELD} mt-1`}>
                  {calendars.map((calendar) => <option key={calendar.id} value={calendar.id}>{calendar.name}</option>)}
                </select>
              </label>
            ) : null}
            <label className={LABEL}>
              장소
              <input value={draft.location} maxLength={1024} onChange={(e) => set({ location: e.target.value })} className={`${FIELD} mt-1`} />
            </label>
            <label className={LABEL}>
              설명
              <textarea rows={3} value={draft.description} maxLength={8192} onChange={(e) => set({ description: e.target.value })} className={`${FIELD} mt-1 resize-y`} />
            </label>
            {event?.link ? (
              <a href={event.link} target="_blank" rel="noreferrer" className="inline-block text-[13px] text-emerald-800 underline underline-offset-2 touch:py-3">
                구글 캘린더에서 열기 (반복, 알림, 참석자)
              </a>
            ) : null}
          </fieldset>
          {error ? <p role="alert" className="border-t border-ink-900/10 px-4 py-2 text-sm text-red-700">{error}</p> : null}
          <footer className="flex items-center gap-2 border-t border-ink-900/10 px-4 py-3">
            {event ? (
              <button type="button" disabled={busy} onClick={() => void remove(event)} className="rounded border border-red-200 px-3 py-2 text-sm text-red-700 hover:bg-red-50 disabled:opacity-40">
                지우기
              </button>
            ) : null}
            <button type="submit" disabled={busy} className="ml-auto rounded bg-emerald-700 px-4 py-2 text-sm text-white disabled:opacity-40">
              {busy ? "저장하는 중…" : event ? "저장" : "일정 추가"}
            </button>
          </footer>
        </form>
      </div>
    </div>
  );
}
