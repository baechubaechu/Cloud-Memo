"use client";

// 「구글 캘린더 연결」 창: 비공개 iCal 주소로 캘린더를 연결하고, 이름을 바꾸고, 끊는다.
// 주소는 서버에만 저장되고 다시 돌려받지 않는다.

import { useEffect, useRef, useState } from "react";
import { api, type CalendarSource } from "@/lib/api";
import { IconX } from "./Icons";

const FIELD = "w-full min-w-0 rounded border border-ink-900/20 bg-white px-2.5 py-2 text-sm outline-none focus:border-emerald-600";

export function CalendarSources({ token, sources, onChange, onClose, confirm, confirmationOpen }: {
  token: string;
  sources: CalendarSource[];
  onChange: (next: CalendarSource[]) => void;
  onClose: () => void;
  confirm: (opts: { title: string; message: string; confirmLabel: string }) => Promise<boolean>;
  confirmationOpen: boolean;
}) {
  const [address, setAddress] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const dialogRef = useRef<HTMLDivElement>(null);
  const stateRef = useRef({ busy, confirmationOpen, onClose });
  stateRef.current = { busy, confirmationOpen, onClose };

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    dialogRef.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      const state = stateRef.current;
      if (event.key !== "Escape" || state.busy || state.confirmationOpen) return;
      event.preventDefault();
      event.stopPropagation();
      state.onClose();
    };
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      previous?.focus();
    };
  }, []);

  async function run(work: () => Promise<CalendarSource[]>, done: string) {
    setBusy(true);
    setError(null);
    setNotice("");
    try {
      onChange(await work());
      setNotice(done);
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function add() {
    if (await run(() => api.addCalendarSource(token, address), "연결했습니다. 일정은 약 5분마다 다시 읽습니다.")) setAddress("");
  }

  async function remove(source: CalendarSource) {
    const ok = await confirm({
      title: "캘린더 연결 끊기",
      message: `'${source.name}' 일정을 더 이상 보이지 않게 할까요? 구글 캘린더의 일정은 그대로 남습니다.`,
      confirmLabel: "끊기",
    });
    if (ok) await run(() => api.removeCalendarSource(token, source.id), "연결을 끊었습니다.");
  }

  function rename(source: CalendarSource, value: string) {
    const name = value.trim();
    if (name && name !== source.name) void run(() => api.updateCalendarSource(token, source.id, { name }), "이름을 바꿨습니다.");
  }

  return (
    <div
      className="fixed inset-0 z-40 flex items-center justify-center bg-black/25 p-3"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !busy) onClose();
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="calendar-sources-title"
        inert={confirmationOpen}
        tabIndex={-1}
        className="flex max-h-[90dvh] w-full max-w-[560px] flex-col overflow-hidden rounded-md border border-ink-900/15 bg-white text-ink-900 shadow-xl outline-none"
      >
        <header className="flex items-center border-b border-ink-900/10 px-4 py-3">
          <h2 id="calendar-sources-title" className="text-base font-semibold">구글 캘린더 연결</h2>
          <button type="button" aria-label="구글 캘린더 연결 창 닫기" title="닫기" disabled={busy} onClick={onClose} className="ml-auto grid h-8 w-8 place-items-center rounded hover:bg-black/5">
            <IconX />
          </button>
        </header>
        <div className="min-h-0 flex-1 space-y-5 overflow-auto p-4 text-[13px] leading-6">
          {sources.length > 0 ? (
            <ul className="space-y-2">
              {sources.map((source) => (
                <li key={source.id} className="flex items-center gap-2">
                  <input
                    type="color"
                    aria-label={`${source.name} 색`}
                    defaultValue={source.color}
                    disabled={busy}
                    onBlur={(event) => {
                      const color = event.target.value;
                      if (color !== source.color) void run(() => api.updateCalendarSource(token, source.id, { color }), "색을 바꿨습니다.");
                    }}
                    className="h-8 w-8 shrink-0 cursor-pointer rounded border border-ink-900/15 bg-white p-0.5 touch:h-11 touch:w-11"
                  />
                  <input
                    aria-label="캘린더 이름"
                    defaultValue={source.name}
                    maxLength={128}
                    disabled={busy}
                    onBlur={(event) => rename(source, event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" && !event.nativeEvent.isComposing) event.currentTarget.blur();
                    }}
                    className={FIELD}
                  />
                  <button type="button" disabled={busy} onClick={() => void remove(source)} className="shrink-0 rounded border border-red-200 px-2 py-1 text-[12px] text-red-700 hover:bg-red-50 disabled:opacity-40">
                    끊기
                  </button>
                </li>
              ))}
            </ul>
          ) : null}

          <form
            className="space-y-3"
            onSubmit={(event) => {
              event.preventDefault();
              void add();
            }}
          >
            <ol className="list-decimal space-y-1 pl-5 text-ink-900/75">
              <li>
                컴퓨터에서{" "}
                <a href="https://calendar.google.com/calendar/r/settings" target="_blank" rel="noreferrer" className="text-emerald-800 underline underline-offset-2">
                  구글 캘린더 설정
                </a>
                을 엽니다.
              </li>
              <li>왼쪽 &lsquo;내 캘린더의 설정&rsquo;에서 보고 싶은 캘린더를 누르고 &lsquo;캘린더 통합&rsquo;을 누릅니다.</li>
              <li>&lsquo;iCal 형식의 비공개 주소&rsquo;를 복사해 아래에 붙여 넣습니다. 캘린더가 여러 개면 하나씩 반복합니다.</li>
            </ol>
            <label className="block text-xs font-medium">
              iCal 형식의 비공개 주소
              <input
                type="password"
                autoComplete="off"
                spellCheck={false}
                required
                disabled={busy}
                value={address}
                onChange={(event) => {
                  setAddress(event.target.value);
                  setError(null);
                }}
                className={`${FIELD} mt-1`}
              />
            </label>
            <p className="text-[12px] leading-5 text-ink-900/60">
              이 주소를 아는 사람은 일정을 모두 볼 수 있으니 다른 곳에 올리지 마세요. 메모 서버에만 저장하며, 읽기만 합니다. 일정을
              추가하거나 고치는 것은 구글 캘린더에서 합니다.
            </p>
            <button type="submit" disabled={busy} className="rounded bg-emerald-700 px-3 py-2 text-sm text-white disabled:opacity-40">
              {busy ? "확인하는 중…" : "캘린더 연결"}
            </button>
          </form>
        </div>
        {error || notice ? (
          <div role={error ? "alert" : "status"} className={`border-t px-4 py-2 text-sm ${error ? "text-red-700" : "text-emerald-800"}`}>
            {error || notice}
          </div>
        ) : null}
      </div>
    </div>
  );
}
