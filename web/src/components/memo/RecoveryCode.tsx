"use client";

// 복구 코드를 한 번 보여 주는 칸. 처음 시작할 때(로그인 화면)와 계정 창이 같이 쓴다 (docs/ENCRYPTION.md).

import { useState } from "react";
import { saveFile } from "@/lib/saveFile";

const BUTTON = "rounded-md border border-ink-900/20 bg-white px-3 py-1.5 text-[13px] font-medium hover:bg-black/5 touch:min-h-11";

export function RecoveryCode({ code, name }: { code: string; name: string }) {
  const [notice, setNotice] = useState("");

  async function copy() {
    try {
      await navigator.clipboard.writeText(code);
      setNotice("복사했습니다. 메모 앱이 아닌 곳에 붙여 넣어 두세요.");
    } catch {
      setNotice("복사하지 못했습니다. 코드를 직접 적어 주세요.");
    }
  }
  function save() {
    const text = `Cloud Memo 복구 코드${name ? ` (${name})` : ""}\n\n${code}\n\n비밀번호를 잊었을 때 노트를 여는 데 필요합니다. 다른 사람에게 보여 주지 마세요.\n`;
    saveFile(new Blob([text], { type: "text/plain" }), "cloud-memo-recovery-code.txt").catch(() => setNotice("저장하지 못했습니다. 코드를 직접 적어 주세요."));
  }

  return (
    <div className="rounded-md border border-emerald-700/40 bg-emerald-50 p-3">
      <p className="text-[13px] font-medium">복구 코드</p>
      <p data-testid="recovery-code" className="my-2 select-all break-words font-mono text-lg font-semibold leading-7 tracking-wide">{code}</p>
      <div className="flex flex-wrap gap-2">
        <button type="button" className={BUTTON} onClick={() => void copy()}>복사</button>
        <button type="button" className={BUTTON} onClick={save}>파일로 저장</button>
      </div>
      <p className="mt-2 text-xs leading-5 text-ink-900/65">비밀번호를 잊으면 이 코드로만 노트를 다시 열 수 있습니다. 지금 한 번만 보여 드리니 꼭 따로 보관해 주세요.</p>
      {notice ? <p role="status" className="mt-1 text-xs text-ink-900/75">{notice}</p> : null}
    </div>
  );
}
