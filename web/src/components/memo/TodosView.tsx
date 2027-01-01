"use client";

// 할 일 화면. 날짜나 반복을 정한 할 일을 여기서만 더하고 고치고 지운다. 그날이 되면 데일리 노트에 나온다 (docs/TODOS.md).
// 옆 탭은 모든 노트의 체크박스(./AllTodos). 노트처럼 탭 하나를 차지한다.

import { useCallback, useEffect, useRef, useState, type ReactElement } from "react";
import { ApiError, api, type PlannedTodo, type PlannedTodos } from "@/lib/api";
import { AllTodos, type AllTodosProps } from "./AllTodos";
import { WEEKDAYS, dayToDate, toDayKey, type DayKey } from "./calendarDates";
import { IconPencil, IconPlus, IconRefresh, IconTrash, IconX } from "./Icons";
import { LinkedText } from "./LinkedText";
import { PlanEditor } from "./PlanEditor";
import { emptyForm, formOf, planText, ruleLabel, type PlanForm } from "./planForm";

export type TodosTab = "planned" | "all";

const ICON_BUTTON = "grid h-8 w-8 shrink-0 place-items-center rounded-md text-ink-900/60 hover:bg-black/5 hover:text-ink-900 disabled:opacity-40 touch:h-11 touch:w-11";
const TABS: { id: TodosTab; label: string }[] = [
  { id: "planned", label: "반복·날짜" },
  { id: "all", label: "모든 노트" },
];

type Props = {
  token: string;
  tab: TodosTab;
  onTab: (tab: TodosTab) => void;
  all: AllTodosProps;
  /** 값이 바뀌면 다시 받는다 (노트 목록이 바뀔 때마다 새로 만들어지는 값). */
  signal: unknown;
  /** 고친 뒤. 오늘 노트도 바뀌었을 수 있다. */
  onChanged: () => void;
  onClose: () => void;
  onOpenLink: (target: string, newTab: boolean, noteId: string | null) => void;
  onSetUpToday: () => void;
  confirm: (opts: { title: string; message: string; confirmLabel: string }) => Promise<boolean>;
  handleApiError: (e: unknown) => void;
};

export function TodosView(props: Props): ReactElement {
  const { token, tab, onTab, all, signal, onChanged, onClose, onOpenLink, onSetUpToday, confirm, handleApiError } = props;
  const [data, setData] = useState<PlannedTodos | null>(null);
  const [offline, setOffline] = useState(false);
  /** 고치는 중인 할 일의 글. 새로 더하는 중이면 "". */
  const [editing, setEditing] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const seq = useRef(0);
  const today = toDayKey(new Date());

  const load = useCallback(async () => {
    const request = ++seq.current;
    try {
      const next = await api.plannedTodos(token);
      if (request !== seq.current) return;
      setData(next);
      setOffline(false);
    } catch (e) {
      if (request !== seq.current) return;
      if (e instanceof ApiError) handleApiError(e);
      else setOffline(true);
    }
  }, [handleApiError, token]);

  useEffect(() => {
    void load();
  }, [load, signal]);

  async function save(work: () => Promise<PlannedTodos>): Promise<boolean> {
    setBusy(true);
    setError(null);
    try {
      const next = await work();
      seq.current += 1;
      setData(next);
      setOffline(false);
      onChanged();
      return true;
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) handleApiError(e);
      setError(e instanceof ApiError ? e.message : "연결이 끊겨 저장하지 못했습니다.");
      // 그 사이 다른 기기에서 바뀐 것일 수 있다.
      if (e instanceof ApiError) void load();
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function submit(form: PlanForm) {
    const text = planText(form);
    const saved = await save(() => (editing ? api.editPlannedTodo(token, { text: editing, new_text: text }) : api.addPlannedTodo(token, { text })));
    if (saved) setEditing(null);
  }

  async function remove(todo: PlannedTodo) {
    const ok = await confirm({
      title: "할 일 지우기",
      message: `'${todo.plain}'을(를) 지울까요? 더는 나오지 않고, 오늘 노트에 있는 아직 안 끝낸 줄도 지워집니다. 지난 노트는 그대로 둡니다.`,
      confirmLabel: "지우기",
    });
    if (ok) await save(() => api.removePlannedTodo(token, { text: todo.text }));
  }

  const edit = (key: string | null) => {
    setError(null);
    setEditing(key);
  };
  const editor = (form: PlanForm, label: string) => (
    <PlanEditor initial={form} submitLabel={label} busy={busy} error={error} onSubmit={(next) => void submit(next)} onCancel={() => edit(null)} />
  );
  const row = (todo: PlannedTodo) =>
    editing === todo.text ? (
      <li key={todo.text} className="py-2">{editor(formOf(todo, today), "저장")}</li>
    ) : (
      <li key={todo.text} className="flex items-center gap-2 py-2 pl-1">
        <div className="min-w-0 flex-1">
          <p className="break-words text-[14px] leading-5"><LinkedText text={todo.label} onOpen={(target, newTab) => onOpenLink(target, newTab, data?.note_id ?? null)} /></p>
          <p className="mt-0.5 text-[12px] leading-4 text-ink-900/60">{ruleLabel(todo, today)}</p>
        </div>
        <p className="shrink-0 text-right text-[13px] leading-5 tabular-nums">
          {nextLabel(todo.next, today)}
          <Progress todo={todo} />
        </p>
        <div className="flex shrink-0">
          <button type="button" title="고치기" aria-label={`${todo.plain} 고치기`} disabled={busy} onClick={() => edit(todo.text)} className={ICON_BUTTON}><IconPencil size={15} /></button>
          <button type="button" title="지우기" aria-label={`${todo.plain} 지우기`} disabled={busy} onClick={() => void remove(todo)} className={ICON_BUTTON}><IconTrash size={15} /></button>
        </div>
      </li>
    );

  const repeats = data?.todos.filter((todo) => todo.repeat) ?? [];
  const dated = data?.todos.filter((todo) => !todo.repeat) ?? [];
  return (
    <section aria-label="할 일" className="flex h-full min-h-0 flex-col bg-white text-ink-900">
      <header className="flex shrink-0 items-center gap-1 border-b border-ink-900/10 px-3 py-2 compact:px-2 compact:py-1">
        <div role="group" aria-label="보기" className="flex h-8 shrink-0 overflow-hidden rounded-md border border-ink-900/15 text-[13px] touch:h-11">
          {TABS.map(({ id, label }) => (
            <button
              key={id}
              type="button"
              aria-pressed={tab === id}
              onClick={() => onTab(id)}
              className={`px-3 focus-visible:-outline-offset-2 ${tab === id ? "bg-ink-900/10 font-medium text-ink-900" : "text-ink-900/70 hover:bg-black/5"}`}
            >
              {label}
            </button>
          ))}
        </div>
        <button type="button" title="새로 고침" aria-label="새로 고침" className={`${ICON_BUTTON} ml-auto`} onClick={() => void (tab === "all" ? all.refreshTodoItems() : load())}>
          <IconRefresh />
        </button>
        <button type="button" title="할 일 닫기" aria-label="할 일 닫기" className={ICON_BUTTON} onClick={onClose}>
          <IconX />
        </button>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-[680px] px-4 py-5 compact:py-3">
          {tab === "all" ? (
            // 예정된 할 일은 옆 탭에서만 다룬다.
            <AllTodos {...all} todoItems={all.todoItems.filter((item) => item.noteId !== data?.note_id)} />
          ) : (
            <>
              {offline ? <p role="status" className="mb-3 text-[13px] text-amber-800">연결이 있어야 보고 고칠 수 있습니다.</p> : null}
              {data && !data.configured ? (
                <div className="text-[13px] leading-5 text-ink-900/70">
                  <p>그날이 되면 오늘 노트에 나옵니다. 오늘 노트를 먼저 정해 주세요.</p>
                  <button type="button" onClick={onSetUpToday} className="mt-2 h-8 rounded-md border border-ink-900/15 px-2.5 hover:bg-black/5 touch:h-11">오늘 노트 설정하기</button>
                </div>
              ) : data ? (
                <>
                  {editing === "" ? (
                    editor(emptyForm(today), "추가")
                  ) : (
                    <button type="button" onClick={() => edit("")} className="flex w-full items-center gap-2 rounded-md border border-dashed border-ink-900/25 px-3 py-2 text-left text-[14px] text-ink-900/75 hover:bg-black/5 touch:min-h-11">
                      <IconPlus size={15} />할 일 추가
                    </button>
                  )}
                  {/* 지우기가 실패했을 때. 고치는 칸이 열려 있으면 그 안에 나온다. */}
                  {error && editing === null ? <p role="alert" className="mt-2 text-[13px] text-red-700">{error}</p> : null}
                  {data.todos.length === 0 && editing === null ? (
                    <p className="mt-4 text-[13px] leading-5 text-ink-900/60">매달 1일이나 매년 3월 24일처럼 날짜나 반복을 정해 두면, 그날 오늘 노트에 나옵니다.</p>
                  ) : null}
                  {[{ title: "반복", rows: repeats }, { title: "날짜", rows: dated }].map(({ title, rows }) =>
                    rows.length > 0 ? (
                      <section key={title} className="mt-6">
                        <h2 className="border-b border-ink-900/10 pb-1.5 text-[13px] font-semibold">{title} <span className="font-normal tabular-nums text-ink-900/55">{rows.length}</span></h2>
                        <ul className="divide-y divide-ink-900/[0.07]">{rows.map(row)}</ul>
                      </section>
                    ) : null,
                  )}
                </>
              ) : null}
            </>
          )}
        </div>
      </div>
    </section>
  );
}

/** 횟수, 남은 날, 지난 날. 반복의 이름과 시각은 이미 왼쪽에 있다. */
function Progress({ todo }: { todo: PlannedTodo }): ReactElement | null {
  const text = todo.repeat && !todo.repeat.endsWith("회") ? "" : (todo.badge?.text ?? "").replace(todo.time ?? "", "").trim();
  if (!text || text === "오늘") return null;
  return <span className={`block text-[12px] leading-4 ${todo.badge?.tone === "late" ? "text-red-700" : "text-ink-900/60"}`}>{text}</span>;
}

function nextLabel(day: DayKey, today: DayKey): string {
  if (day === today) return "오늘";
  const year = day.slice(0, 4) === today.slice(0, 4) ? "" : `${day.slice(0, 4)}. `;
  return `${year}${Number(day.slice(5, 7))}/${Number(day.slice(8))} ${WEEKDAYS[dayToDate(day).getDay()]}`;
}
