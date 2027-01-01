"use client";

// 할 일 화면에서 할 일과 날짜·반복을 정하는 칸. 더할 때와 고칠 때 같이 쓴다. 계산은 ./planForm.

import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent, type ReactElement } from "react";
import { DAILY, LAST_DAY, RULES, WEEK, isDated, missing, toggleMonthDay, type PlanForm, type Rule } from "./planForm";

const FIELD = "h-9 rounded-md border border-ink-900/20 bg-white px-2 text-[14px] text-ink-900 touch:h-11 touch:text-[16px]";
const PICK = "grid place-items-center rounded-md border text-[13px] tabular-nums";
const picked = (on: boolean) => (on ? "border-emerald-700 bg-emerald-700 font-medium text-white" : "border-ink-900/15 text-ink-900/80 hover:bg-black/5");
const LABEL = "mb-1 block text-[12px] text-ink-900/65";

export function PlanEditor({ initial, submitLabel, busy, error, onSubmit, onCancel }: {
  initial: PlanForm;
  submitLabel: string;
  busy: boolean;
  error: string | null;
  onSubmit: (form: PlanForm) => void;
  onCancel: () => void;
}): ReactElement {
  const [form, setForm] = useState(initial);
  const [problem, setProblem] = useState<string | null>(null);
  const textRef = useRef<HTMLInputElement>(null);
  useEffect(() => textRef.current?.focus(), []);
  const set = (change: Partial<PlanForm>) => {
    setProblem(null);
    setForm((prev) => ({ ...prev, ...change }));
  };

  function submit(event: FormEvent) {
    event.preventDefault();
    const found = missing(form);
    setProblem(found);
    if (!found && !busy) onSubmit(form);
  }

  function onKeyDown(event: KeyboardEvent) {
    if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
    event.preventDefault();
    event.stopPropagation();
    onCancel();
  }

  const date = (label: string, value: string, change: (value: string) => void) => (
    <label className="block">
      <span className={LABEL}>{label}</span>
      <input type="date" value={value} onChange={(event) => change(event.target.value)} className={FIELD} />
    </label>
  );
  const message = problem ?? error;
  return (
    <form onSubmit={submit} onKeyDown={onKeyDown} className="space-y-3 rounded-lg border border-ink-900/15 bg-panel p-3">
      <label className="block">
        <span className={LABEL}>할 일</span>
        <input ref={textRef} value={form.text} maxLength={1000} onChange={(event) => set({ text: event.target.value })} className={`${FIELD} w-full`} />
      </label>
      <div role="group" aria-label="언제" className="flex flex-wrap gap-1.5">
        {RULES.map(({ id, label }) => (
          <button key={id} type="button" aria-pressed={form.rule === id} onClick={() => set({ rule: id as Rule })} className={`${PICK} h-8 px-2.5 touch:h-11 touch:px-3 ${picked(form.rule === id)}`}>
            {label}
          </button>
        ))}
      </div>
      <div className="flex flex-wrap items-end gap-3">
        {isDated(form.rule) ? date(form.rule === "range" ? "시작하는 날" : "날짜", form.day, (day) => set({ day, ...(form.end < day ? { end: day } : {}) })) : null}
        {form.rule === "range" ? date("끝나는 날", form.end, (end) => set({ end })) : null}
        {form.rule === "daily" ? (
          <div role="group" aria-label="어느 날" className="flex gap-1.5">
            {DAILY.map((name) => (
              <button key={name} type="button" aria-pressed={form.daily === name} onClick={() => set({ daily: name })} className={`${PICK} h-9 px-3 touch:h-11 ${picked(form.daily === name)}`}>{name}</button>
            ))}
          </div>
        ) : null}
        {form.rule === "weekly" ? (
          <div role="group" aria-label="요일" className="grid grid-cols-7 gap-1.5">
            {WEEK.map((name) => {
              const on = form.weekdays.includes(name);
              return (
                <button key={name} type="button" aria-label={`${name}요일`} aria-pressed={on} onClick={() => set({ weekdays: on ? form.weekdays.filter((day) => day !== name) : [...form.weekdays, name] })} className={`${PICK} h-9 w-9 touch:h-11 touch:w-10 ${picked(on)}`}>{name}</button>
              );
            })}
          </div>
        ) : null}
        {form.rule === "monthly" ? (
          <div role="group" aria-label="날" className="grid grid-cols-7 gap-1">
            {[...Array.from({ length: 31 }, (_, i) => i + 1), LAST_DAY].map((day) => {
              const on = form.monthDays.includes(day);
              return (
                <button key={day} type="button" aria-label={day === LAST_DAY ? "말일" : `${day}일`} aria-pressed={on} onClick={() => set({ monthDays: toggleMonthDay(form.monthDays, day) })} className={`${PICK} h-8 touch:h-10 ${day === LAST_DAY ? "col-span-2 px-2" : "w-9 touch:w-10"} ${picked(on)}`}>
                  {day === LAST_DAY ? "말일" : day}
                </button>
              );
            })}
          </div>
        ) : null}
        {form.rule === "yearly" ? <MonthDay day={form.day} onChange={(day) => set({ day })} /> : null}
        {form.rule === "times" ? (
          <div className="flex items-center gap-2 text-[14px]">
            <select aria-label="주나 달" value={form.period} onChange={(event) => set({ period: event.target.value as "주" | "월", times: Math.min(form.times, event.target.value === "주" ? 7 : 31) })} className={FIELD}>
              <option value="주">일주일에</option>
              <option value="월">한 달에</option>
            </select>
            <select aria-label="횟수" value={form.times} onChange={(event) => set({ times: Number(event.target.value) })} className={FIELD}>
              {Array.from({ length: form.period === "주" ? 7 : 31 }, (_, i) => <option key={i + 1} value={i + 1}>{i + 1}회</option>)}
            </select>
          </div>
        ) : null}
        <label className="block">
          <span className={LABEL}>시각 (알림, 선택)</span>
          <input type="time" value={form.time} onChange={(event) => set({ time: event.target.value })} className={FIELD} />
        </label>
      </div>
      {isDated(form.rule) ? null : (
        <details open={Boolean(initial.since || initial.till)}>
          <summary className="cursor-pointer text-[13px] text-ink-900/70 touch:py-2">시작하는 날과 끝나는 날 정하기</summary>
          <div className="mt-2 flex flex-wrap gap-3">
            {date("시작하는 날", form.since, (since) => set({ since }))}
            {date("끝나는 날", form.till, (till) => set({ till }))}
          </div>
        </details>
      )}
      {message ? <p role="alert" className="text-[13px] text-red-700">{message}</p> : null}
      <div className="flex justify-end gap-2">
        <button type="button" onClick={onCancel} className="h-9 rounded-md px-3 text-[14px] text-ink-900/75 hover:bg-black/5 touch:h-11">취소</button>
        <button type="submit" disabled={busy} className="h-9 rounded-md bg-emerald-700 px-4 text-[14px] font-medium text-white hover:bg-emerald-800 disabled:opacity-50 touch:h-11">{submitLabel}</button>
      </div>
    </form>
  );
}

/** 해마다 오는 날: 월과 일. */
function MonthDay({ day, onChange }: { day: string; onChange: (day: string) => void }): ReactElement {
  const [year, month, date] = day.split("-").map(Number);
  // 2월은 29일까지. 윤년이 아닌 해에는 28일에 나온다.
  const length = (m: number) => new Date(2000, m, 0).getDate();
  const change = (m: number, d: number) => onChange(`${year}-${String(m).padStart(2, "0")}-${String(Math.min(d, length(m))).padStart(2, "0")}`);
  return (
    <div className="flex items-center gap-2">
      <select aria-label="월" value={month} onChange={(event) => change(Number(event.target.value), date)} className={FIELD}>
        {Array.from({ length: 12 }, (_, i) => <option key={i + 1} value={i + 1}>{i + 1}월</option>)}
      </select>
      <select aria-label="일" value={date} onChange={(event) => change(month, Number(event.target.value))} className={FIELD}>
        {Array.from({ length: length(month) }, (_, i) => <option key={i + 1} value={i + 1}>{i + 1}일</option>)}
      </select>
    </div>
  );
}
