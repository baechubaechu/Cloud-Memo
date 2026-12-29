"use client";

// 잠금 폴더의 비밀번호 창: 처음 정하기, 열기, 바꾸기, 잊었을 때 다시 정하기.

import { useRef, useState } from "react";
import { ApiError, api } from "@/lib/api";
import { useModalDialog } from "./useModalDialog";

/** set: 처음 정하고 folderId 를 잠근다. unlock: 열고 folderId 를 펼친다. */
export type FolderLockDialogState = { mode: "set" | "unlock" | "change"; folderId: string | null };

type Mode = FolderLockDialogState["mode"] | "reset";

const TEXT: Record<Mode, { title: string; hint: string; submit: string }> = {
  set: {
    title: "잠금 비밀번호 정하기",
    hint: "이 비밀번호 하나로 잠근 폴더를 모두 엽니다. 로그인 비밀번호와 다르게 정하세요. 잊으면 로그인 비밀번호로 다시 정할 수 있습니다.",
    submit: "폴더 잠그기",
  },
  unlock: { title: "잠긴 폴더 열기", hint: "10분 동안 쓰지 않거나 새로고침하면 다시 잠깁니다.", submit: "열기" },
  change: { title: "잠금 비밀번호 바꾸기", hint: "다른 창과 기기에서 열어 둔 폴더는 다시 잠깁니다.", submit: "비밀번호 바꾸기" },
  reset: { title: "잠금 비밀번호 다시 정하기", hint: "로그인 비밀번호를 확인한 뒤 새로 정합니다. 노트는 그대로 있습니다.", submit: "새 비밀번호로 열기" },
};

const MIN_LENGTH = 4;

type Props = {
  token: string;
  mode: FolderLockDialogState["mode"];
  /** 받은 잠금 해제 토큰. */
  onDone: (unlockToken: string) => void;
  onClose: () => void;
};

export function FolderLockDialog({ token, mode: initialMode, onDone, onClose }: Props) {
  const [mode, setMode] = useState<Mode>(initialMode);
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [repeat, setRepeat] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const firstRef = useRef<HTMLInputElement>(null);
  const dialogRef = useModalDialog(onClose, busy, firstRef);
  const { title, hint, submit } = TEXT[mode];
  const asksCurrent = mode !== "set";
  const asksNew = mode !== "unlock";

  async function send() {
    if (busy) return;
    if (asksCurrent && !current) return setError("비밀번호를 입력해 주세요.");
    if (asksNew && next.length < MIN_LENGTH) return setError(`새 비밀번호는 ${MIN_LENGTH}자 이상이어야 합니다.`);
    if (asksNew && next !== repeat) return setError("새 비밀번호 두 칸이 서로 다릅니다.");
    setBusy(true);
    setError(null);
    try {
      const { token: unlockToken } = mode === "unlock"
        ? await api.unlockFolders(token, current)
        : await api.setLockPassword(token, {
            password: next,
            ...(mode === "change" ? { current } : mode === "reset" ? { login_password: current } : {}),
          });
      onDone(unlockToken);
    } catch (e) {
      setBusy(false);
      setError(e instanceof ApiError ? e.message : "서버에 연결할 수 없습니다. 연결된 뒤에 다시 시도해 주세요.");
      firstRef.current?.focus();
      firstRef.current?.select();
    }
  }

  const field = (id: string, label: string, value: string, onChange: (value: string) => void, first = false) => (
    <label htmlFor={id} className="mt-3 block text-[13px] font-medium text-ink-900/80">
      {label}
      <input id={id} ref={first ? firstRef : undefined} type="password" autoComplete="off" value={value} disabled={busy}
        aria-invalid={!!error} aria-describedby={error ? "folder-lock-error" : undefined}
        onChange={(event) => { onChange(event.target.value); setError(null); }}
        className="mt-1 block w-full rounded border border-ink-900/20 bg-white px-2.5 py-2 text-sm font-normal outline-none focus:border-emerald-600 touch:text-base" />
    </label>
  );

  return (
    <div className="fixed inset-0 z-[75] flex items-start justify-center bg-black/30 px-4 pt-[15dvh]">
      <div ref={dialogRef} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby="folder-lock-title"
        onKeyDown={(event) => {
          if (event.key !== "Tab") return;
          const items = event.currentTarget.querySelectorAll<HTMLElement>("input,button:not(:disabled)");
          const edge = event.shiftKey ? items[0] : items[items.length - 1];
          if (document.activeElement === edge) {
            event.preventDefault();
            (event.shiftKey ? items[items.length - 1] : items[0]).focus();
          }
        }}
        className="w-full max-w-sm rounded-md border border-ink-900/15 bg-white p-4 text-ink-900 shadow-xl outline-none">
        <form onSubmit={(event) => { event.preventDefault(); void send(); }}>
          <h2 id="folder-lock-title" className="text-[15px] font-semibold">{title}</h2>
          <p className="mt-1.5 text-[13px] leading-5 text-ink-900/70">{hint}</p>
          {asksCurrent ? field("folder-lock-current", mode === "reset" ? "로그인 비밀번호" : mode === "change" ? "지금 잠금 비밀번호" : "잠금 비밀번호", current, setCurrent, true) : null}
          {asksNew ? field("folder-lock-new", asksCurrent ? "새 잠금 비밀번호" : "잠금 비밀번호", next, setNext, !asksCurrent) : null}
          {asksNew ? field("folder-lock-repeat", "한 번 더 입력", repeat, setRepeat) : null}
          {error ? <p id="folder-lock-error" role="alert" className="mt-2 text-[13px] text-red-700">{error}</p> : null}
          <div className="mt-4 flex flex-wrap items-center justify-end gap-2">
            {mode === "unlock" || mode === "change" ? (
              <button type="button" disabled={busy} className="mr-auto py-1.5 text-[13px] text-ink-900/70 underline underline-offset-2"
                onClick={() => { setMode("reset"); setCurrent(""); setError(null); firstRef.current?.focus(); }}>
                비밀번호를 잊었어요
              </button>
            ) : null}
            <button type="button" disabled={busy} className="rounded-md border border-ink-900/20 px-3 py-1.5 text-[13px] text-ink-900/75 hover:bg-black/5" onClick={onClose}>취소</button>
            <button type="submit" disabled={busy} className="rounded-md bg-emerald-700 px-3 py-1.5 text-[13px] font-semibold text-white hover:bg-emerald-800 disabled:opacity-40">{submit}</button>
          </div>
        </form>
      </div>
    </div>
  );
}
