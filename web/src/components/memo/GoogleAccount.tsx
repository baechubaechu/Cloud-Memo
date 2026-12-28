"use client";

// 구글 계정 연결: 구글에 등록한 앱의 JSON 파일(또는 ID·비밀번호)로 로그인을 시작하고, 연결을 끊는다.
// 파일은 이 화면에서만 읽고, 비밀번호는 서버로 보낸 뒤 화면에 남기지 않는다.

import { useEffect, useRef, useState } from "react";
import { api, type GoogleStatus } from "@/lib/api";
import { readClientFile } from "./googleClientFile";

const RESULTS: Record<string, string> = {
  denied: "구글 화면에서 연결을 취소했습니다. 다시 시도할 수 있습니다.",
  scope: "캘린더 권한이 빠져 연결하지 않았습니다. 다시 연결하면서 구글 화면의 캘린더 항목을 모두 체크해 주세요.",
  client: "클라이언트 비밀번호가 구글에 등록된 것과 다릅니다. JSON 파일을 다시 골라 주세요.",
  expired: "로그인 시간이 지났습니다. 다시 연결해 주세요.",
  failed: "구글에 연결하지 못했습니다. 잠시 뒤 다시 시도해 주세요.",
};

export const FIELD = "w-full min-w-0 rounded border border-ink-900/20 bg-white px-2.5 py-2 text-sm outline-none focus:border-emerald-600";
const BUTTON = "rounded border border-ink-900/15 px-2.5 py-1.5 text-[13px] hover:bg-black/5 disabled:opacity-40 touch:min-h-11";

export function GoogleAccount({ token, status, result, onChange, confirm }: {
  token: string;
  status: GoogleStatus | null;
  result: string | null;
  onChange: () => Promise<void>;
  confirm: (opts: { title: string; message: string; confirmLabel: string }) => Promise<boolean>;
}) {
  const [clientId, setClientId] = useState<string | null>(null);
  const [secret, setSecret] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(result && result !== "connected" ? RESULTS[result] ?? RESULTS.failed : null);
  const [notice, setNotice] = useState("");
  // Windows 앱에서는 구글 로그인이 기본 브라우저에서 열리고 이 화면은 그대로 남는다. 돌아오면 상태를 다시 읽는다.
  const waitingRef = useRef(false);
  const connected = status?.connected ?? false;
  useEffect(() => {
    if (connected) {
      if (waitingRef.current) setNotice("구글 계정을 연결했습니다.");
      waitingRef.current = false;
    }
    const check = () => {
      if (waitingRef.current) void onChange();
    };
    window.addEventListener("focus", check);
    return () => window.removeEventListener("focus", check);
  }, [connected, onChange]);
  const id = clientId ?? status?.client_id ?? "";
  const savedSecret = Boolean(status?.has_secret && id === status.client_id);

  async function run(work: () => Promise<void>) {
    setBusy(true);
    setError(null);
    setNotice("");
    try {
      await work();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  const pickFile = (file: File) =>
    run(async () => {
      const client = readClientFile(await file.text(), status?.redirect_uri ?? "");
      setClientId(client.id);
      setSecret(client.secret);
      if (client.warning) setError(client.warning);
      else setNotice("파일에서 ID와 비밀번호를 읽었습니다. 이제 구글로 로그인하세요.");
    });

  const connect = () =>
    run(async () => {
      const { url } = await api.connectGoogle(token, { client_id: id, client_secret: secret, return_to: window.location.origin });
      setSecret("");
      waitingRef.current = true;
      window.location.assign(url);
      setNotice("구글 로그인 화면을 엽니다. 브라우저에서 열렸다면 로그인을 마치고 이 창으로 돌아오세요.");
    });

  async function disconnect() {
    const ok = await confirm({
      title: "구글 계정 연결 끊기",
      message: "메모 앱에서 구글 일정을 보거나 고칠 수 없게 됩니다. 구글 캘린더의 일정은 그대로 남습니다.",
      confirmLabel: "끊기",
    });
    if (!ok) return;
    await run(async () => {
      await api.disconnectGoogle(token);
      await onChange();
      setNotice("연결을 끊었습니다.");
    });
  }

  const message = error ? (
    <p role="alert" className="text-red-700">{error}</p>
  ) : notice ? (
    <p role="status" className="text-emerald-800">{notice}</p>
  ) : null;

  return (
    <section aria-labelledby="google-account-title" className="space-y-3">
      <h3 id="google-account-title" className="text-sm font-semibold">구글 계정으로 일정 보고 고치기</h3>
      {!status ? (
        <p className="text-ink-900/60">연결 상태를 확인하는 중…</p>
      ) : status.connected ? (
        <>
          {result === "connected" && !notice ? <p role="status" className="text-emerald-800">구글 계정을 연결했습니다.</p> : null}
          {status.error ? <p role="alert" className="text-red-700">{status.error}</p> : null}
          <ul className="space-y-1">
            {status.calendars.map((calendar) => (
              <li key={calendar.id} className="flex items-center gap-2">
                <span aria-hidden="true" className="h-3 w-3 shrink-0 rounded-sm" style={{ background: calendar.color }} />
                <span className="min-w-0 truncate">{calendar.name}</span>
                {calendar.writable ? null : <span className="shrink-0 text-[12px] text-ink-900/55">보기만</span>}
              </li>
            ))}
          </ul>
          <p className="text-[12px] leading-5 text-ink-900/60">구글 캘린더 화면에서 켜 둔 캘린더가 보입니다. 거기서 켜고 끄면 몇 분 안에 여기에도 반영됩니다.</p>
          {message}
          <button type="button" disabled={busy} onClick={() => void disconnect()} className="rounded border border-red-200 px-2.5 py-1.5 text-[13px] text-red-700 hover:bg-red-50 disabled:opacity-40 touch:min-h-11">
            계정 연결 끊기
          </button>
        </>
      ) : (
        <form
          className="space-y-3"
          onSubmit={(event) => {
            event.preventDefault();
            void connect();
          }}
        >
          {status.error ? <p role="alert" className="text-red-700">{status.error}</p> : null}
          <label className="block text-xs font-medium">
            구글에서 받은 JSON 파일
            <input
              type="file"
              accept=".json,application/json"
              disabled={busy}
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = "";
                if (file) void pickFile(file);
              }}
              className="mt-1 block w-full text-[13px] font-normal file:mr-2 file:rounded file:border file:border-solid file:border-ink-900/15 file:bg-white file:px-2.5 file:py-1.5 file:text-[13px]"
            />
          </label>
          <label className="block text-xs font-medium">
            클라이언트 ID
            <input autoComplete="off" spellCheck={false} required disabled={busy} value={id} onChange={(event) => setClientId(event.target.value)} className={`${FIELD} mt-1`} />
          </label>
          <label className="block text-xs font-medium">
            클라이언트 비밀번호
            <input
              type="password"
              autoComplete="off"
              required={!savedSecret}
              placeholder={savedSecret ? "저장해 둔 비밀번호를 씁니다" : ""}
              disabled={busy}
              value={secret}
              onChange={(event) => setSecret(event.target.value)}
              className={`${FIELD} mt-1`}
            />
          </label>
          {message}
          <button type="submit" disabled={busy} className="rounded bg-emerald-700 px-3 py-2 text-sm text-white disabled:opacity-40">
            {busy ? "확인하는 중…" : "구글로 로그인해 연결"}
          </button>
          <details className="text-[12px] leading-5 text-ink-900/70">
            <summary className="cursor-pointer touch:py-2">구글에 앱을 아직 등록하지 않았다면</summary>
            <ol className="mt-1 list-decimal space-y-1 pl-5">
              <li>
                <a href="https://console.cloud.google.com/auth/overview/personal" target="_blank" rel="noreferrer" className="text-emerald-800 underline underline-offset-2">개인용 앱 만들기</a>
                에서 유형을 &lsquo;웹 애플리케이션&rsquo;으로 고릅니다.
              </li>
              <li>
                &lsquo;승인된 리디렉션 URI&rsquo;에 이 주소를 넣습니다.
                <span className="mt-1 flex items-center gap-2">
                  <code className="min-w-0 flex-1 break-all rounded bg-ink-900/[0.05] px-1.5 py-1">{status.redirect_uri}</code>
                  <button type="button" onClick={() => void navigator.clipboard.writeText(status.redirect_uri).then(() => setNotice("주소를 복사했습니다."), () => setError("복사하지 못했습니다. 주소를 직접 선택해 복사해 주세요."))} className={BUTTON}>
                    복사
                  </button>
                </span>
              </li>
              <li>
                같은 프로젝트에서{" "}
                <a href="https://console.cloud.google.com/apis/library/calendar-json.googleapis.com" target="_blank" rel="noreferrer" className="text-emerald-800 underline underline-offset-2">Google Calendar API</a>
                를 켭니다.
              </li>
            </ol>
          </details>
        </form>
      )}
    </section>
  );
}
