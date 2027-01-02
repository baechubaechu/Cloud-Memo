"use client";

// Windows 앱을 받는 단추와, 받은 뒤에 할 일. 초대 화면, 로그인 화면, 계정 창이 같이 쓴다 (docs/ACCOUNTS.md).

import { useState } from "react";
import { downloadWindowsApp } from "@/lib/windowsApp";

export function WindowsApp({ invite, className }: { invite?: string; className: string }) {
  const [state, setState] = useState<"idle" | "busy" | "done">("idle");
  const [error, setError] = useState("");

  async function download() {
    setState("busy"); setError("");
    try {
      await downloadWindowsApp(invite);
      setState("done");
    } catch (e) {
      setError(e instanceof TypeError ? "서버에 연결할 수 없습니다. 잠시 뒤 다시 눌러 주세요." : e instanceof Error ? e.message : String(e));
      setState("idle");
    }
  }

  return (
    <div className="space-y-3 text-sm">
      {state === "done" ? (
        <ol role="status" className="list-decimal space-y-1.5 rounded-xl border border-ink-900/12 bg-black/5 py-3 pl-8 pr-3 leading-6">
          <li>받은 <b>CloudMemo.exe</b>를 여세요. 브라우저가 막으면 내려받기 목록에서 &quot;유지&quot;를 누르세요.</li>
          <li>&quot;Windows의 PC 보호&quot; 창이 뜨면 <b>추가 정보</b>를 누르고 <b>실행</b>을 누르세요.</li>
          <li>{invite ? "앱이 열리면 거기에서 비밀번호를 정하세요. 이 창은 닫아도 됩니다." : "앱이 열리면 로그인하세요."}</li>
        </ol>
      ) : null}
      {error ? <p role="alert" className="text-red-600">{error}</p> : null}
      <button type="button" disabled={state === "busy"} className={className} onClick={() => void download()}>
        {state === "busy" ? "받는 중…" : state === "done" ? "다시 받기" : "PC 앱 받기"}
      </button>
    </div>
  );
}
