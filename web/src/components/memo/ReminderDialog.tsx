"use client";

// 이 기기에서 할 일 알림을 켜고 끄는 창. 아이폰·아이패드의 사파리에서는 홈 화면에 추가하는 방법을 먼저 알려 준다.

import { useEffect, useState } from "react";
import { ApiError } from "@/lib/api";
import { pushState, testPush, turnPushOff, turnPushOn, type PushState } from "@/lib/push";
import { IconX } from "./Icons";
import { useModalDialog } from "./useModalDialog";

const PRIMARY = "rounded-md bg-emerald-700 px-3 py-1.5 text-[13px] font-semibold text-white hover:bg-emerald-800 disabled:opacity-40 touch:min-h-11";
const PLAIN = "rounded-md border border-ink-900/20 px-3 py-1.5 text-[13px] text-ink-900/75 hover:bg-black/5 disabled:opacity-40 touch:min-h-11";

const message = (e: unknown) =>
  e instanceof ApiError ? e.message : "알림을 바꾸지 못했습니다. 인터넷 연결을 확인하고 다시 시도해 주세요.";

export function ReminderDialog({ token, onClose }: { token: string; onClose: () => void }) {
  const [state, setState] = useState<PushState | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const dialogRef = useModalDialog(onClose, busy);

  useEffect(() => {
    pushState().then(setState, () => setState("unsupported"));
  }, []);

  async function run(job: () => Promise<string>) {
    setBusy(true); setError(""); setNotice("");
    try {
      setNotice(await job());
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  }
  const turnOn = () => run(async () => {
    const next = await turnPushOn(token);
    setState(next);
    return next === "on" ? "이 기기에서 알림을 켰습니다." : "";
  });
  const turnOff = () => run(async () => {
    await turnPushOff(token);
    setState("off");
    return "이 기기에서 알림을 껐습니다.";
  });
  const test = () => run(async () => {
    await testPush(token);
    return "시험 알림을 보냈습니다. 몇 초 안에 나타납니다.";
  });

  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/25 p-3" onMouseDown={(event) => { if (event.target === event.currentTarget && !busy) onClose(); }}>
      <div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="reminder-dialog-title" tabIndex={-1} className="flex max-h-[90dvh] w-full max-w-[440px] flex-col overflow-hidden rounded-md border border-ink-900/15 bg-white text-ink-900 shadow-xl outline-none">
        <header className="flex items-center justify-between border-b border-ink-900/10 px-4 py-3">
          <h2 id="reminder-dialog-title" className="text-base font-semibold">할 일 알림{state === "on" ? " · 켜짐" : ""}</h2>
          <button type="button" aria-label="할 일 알림 창 닫기" title="닫기" disabled={busy} onClick={onClose} className="grid h-8 w-8 place-items-center rounded hover:bg-black/5 touch:h-11 touch:w-11"><IconX /></button>
        </header>
        <div className="min-h-0 flex-1 space-y-3 overflow-auto p-4 text-[13px] leading-6">
          <p><code className="rounded bg-black/5 px-1">@14:00</code>처럼 시각을 적은 할 일과, 할 일 화면에서 시각을 정한 것을 그 시각에 알려 줍니다. 앱을 닫아 두어도 옵니다.</p>
          {state === "install" ? (
            <>
              <p className="font-medium">아이폰과 아이패드에서는 홈 화면에 추가한 앱에서만 알림을 켤 수 있습니다.</p>
              <ol className="list-decimal space-y-1 pl-5">
                <li>사파리의 공유 단추를 누릅니다. 보이지 않으면 <b>⋯</b> 안에 있습니다.</li>
                <li><b>홈 화면에 추가</b>를 고르고 <b>추가</b>를 누릅니다.</li>
                <li>홈 화면에 생긴 Cloud Memo를 열고 로그인합니다.</li>
                <li>메뉴의 <b>알림</b>에서 켭니다.</li>
              </ol>
            </>
          ) : null}
          {state === "unsupported" ? <p>이 브라우저에서는 알림을 받을 수 없습니다. 아이폰은 iOS 16.4 이상이어야 합니다.</p> : null}
          {state === "blocked" ? <p>이 기기에서 Cloud Memo의 알림을 막아 두었습니다. 기기의 <b>설정 → 알림</b>에서 Cloud Memo를 허용한 뒤 앱을 다시 열어 주세요.</p> : null}
          {state === "off" ? <button type="button" disabled={busy} onClick={() => void turnOn()} className={PRIMARY}>{busy ? "켜는 중…" : "이 기기에서 알림 켜기"}</button> : null}
          {state === "on" ? (
            <div className="flex flex-wrap gap-2">
              <button type="button" disabled={busy} onClick={() => void test()} className={PRIMARY}>시험 알림 보내기</button>
              <button type="button" disabled={busy} onClick={() => void turnOff()} className={PLAIN}>알림 끄기</button>
            </div>
          ) : null}
          {error ? <p role="alert" className="text-red-700">{error}</p> : null}
          {notice ? <p role="status" className="text-ink-900/75">{notice}</p> : null}
        </div>
      </div>
    </div>
  );
}
