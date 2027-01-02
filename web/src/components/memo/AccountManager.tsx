"use client";

// 계정 창: 누구나 자기 비밀번호와 복구 코드를 바꾸고, 서버 주인은 사람을 초대하고 관리한다 (docs/ACCOUNTS.md).

import { useCallback, useEffect, useState } from "react";
import { useAuth } from "@/app/providers";
import { inviteLink, MIN_PASSWORD } from "@/lib/account";
import { ApiError, api, type Account, type Me } from "@/lib/api";
import { offlineStore } from "@/lib/offlineStore";
import { desktopAppKind } from "@/lib/desktopApp";
import { IconX } from "./Icons";
import { RecoveryCode } from "./RecoveryCode";
import { WidgetToggle } from "./WidgetToggle";
import { DesktopApp } from "./DesktopApp";
import { useModalDialog } from "./useModalDialog";
import { formatBytes } from "./utils";

const FIELD = "mt-1 block w-full min-w-0 rounded border border-ink-900/20 bg-white px-2.5 py-2 text-sm font-normal outline-none focus:border-emerald-600 touch:text-base";
const PRIMARY = "shrink-0 rounded-md bg-emerald-700 px-3 py-1.5 text-[13px] font-semibold text-white hover:bg-emerald-800 disabled:opacity-40 touch:min-h-11";
const PLAIN = "shrink-0 rounded-md border border-ink-900/20 px-2.5 py-1 text-[13px] text-ink-900/75 hover:bg-black/5 disabled:opacity-40 touch:min-h-11";

const message = (e: unknown) =>
  e instanceof ApiError ? e.message : e instanceof TypeError ? "서버에 연결할 수 없습니다. 연결된 뒤에 다시 시도해 주세요." : String(e);

function statusOf(account: Account): string {
  const left = account.invite_expires_at ? new Date(account.invite_expires_at).getTime() - Date.now() : 0;
  const link = left > 0 ? `링크 ${Math.ceil(left / 86_400_000)}일 남음` : account.joined ? "" : "링크 끝남";
  const use = account.joined ? `노트 ${account.note_count}개, 첨부 ${formatBytes(account.upload_bytes)}` : "아직 시작 안 함";
  return [use, link].filter(Boolean).join(" · ");
}

type VaultJob = "on" | "off" | "code";
const VAULT_JOBS: Record<VaultJob, { open: string; run: string; about: string }> = {
  on: { open: "암호화 켜기", run: "모든 노트 암호화하기", about: "노트가 많으면 몇 초 걸립니다. 그동안 이 창을 닫지 마세요. 다른 기기에서는 다시 로그인해야 합니다." },
  off: { open: "암호화 끄기", run: "암호화 풀기", about: "모든 노트가 서버에 그대로 읽히는 글로 돌아갑니다. 다른 기기에서는 다시 로그인해야 합니다." },
  code: { open: "복구 코드 새로 만들기", run: "새 코드 만들기", about: "앞서 받은 복구 코드는 못 쓰게 됩니다." },
};

type Editing = { id: string; kind: "rename" | "delete"; text: string };

export function AccountManager({ token, onMe, onClose }: { token: string; onMe: (me: Me) => void; onClose: () => void }) {
  const { setToken } = useAuth();
  const [me, setMe] = useState<Me | null>(null);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [newName, setNewName] = useState("");
  const [link, setLink] = useState<{ name: string; url: string; needsCode?: boolean } | null>(null);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [password, setPassword] = useState({ current: "", next: "", repeat: "" });
  // 암호화 칸: 무엇을 하려는지와 확인용 비밀번호.
  const [vaultJob, setVaultJob] = useState<{ kind: VaultJob; password: string } | null>(null);
  const [mustReconnect, setMustReconnect] = useState<string[]>([]);
  const [recoveryCode, setRecoveryCode] = useState("");
  const [busy, setBusy] = useState(false);
  const desktop = typeof window === "undefined" ? null : desktopAppKind();
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const dialogRef = useModalDialog(onClose, busy);

  const load = useCallback(async () => {
    const mine = await api.me(token);
    setMe(mine);
    onMe(mine);
    if (mine.is_owner) setAccounts(await api.listAccounts(token));
    if (!mine.encrypted) setMustReconnect((await api.encryptionStatus(token)).must_reconnect);
  }, [onMe, token]);
  useEffect(() => { load().catch((e) => setError(message(e))); }, [load]);

  async function run(job: () => Promise<string>) {
    if (busy) return;
    setBusy(true); setError(null); setNotice("");
    try {
      setNotice(await job());
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  }

  const invite = () => run(async () => {
    const made = await api.createAccount(token, newName);
    setLink({ name: made.account.name ?? "", url: inviteLink(made.invite) });
    setNewName("");
    await load();
    return "";
  });
  const renew = (account: Account) => run(async () => {
    const made = await api.renewInvite(token, account.id);
    setLink({ name: account.name ?? "", url: inviteLink(made.invite), needsCode: account.joined });
    await load();
    return "";
  });
  const copy = () => run(async () => {
    try {
      await navigator.clipboard.writeText(link?.url ?? "");
    } catch {
      throw new ApiError("복사하지 못했습니다. 주소를 직접 선택해 복사해 주세요.", 0, null);
    }
    return "링크를 복사했습니다.";
  });
  const saveEdit = (edit: Editing) => run(async () => {
    if (edit.kind === "rename") await api.renameAccount(token, edit.id, edit.text);
    else {
      await api.deleteAccount(token, edit.id, edit.text);
      setLink(null);
    }
    setEditing(null);
    await load();
    return edit.kind === "rename" ? "이름을 바꿨습니다. 다음 로그인부터 새 이름을 씁니다." : "계정과 노트를 지웠습니다.";
  });
  const changePassword = () => run(async () => {
    if (password.next.length < MIN_PASSWORD) throw new ApiError(`새 비밀번호는 ${MIN_PASSWORD}자 이상이어야 합니다.`, 0, null);
    if (password.next !== password.repeat) throw new ApiError("새 비밀번호 두 칸이 서로 다릅니다.", 0, null);
    // 기기 보관소의 열쇠도 비밀번호에서 만들므로 새로 만든다. 못 보낸 것이 있으면 그때 사라진다.
    if (await offlineStore.countUnsent()) throw new ApiError("아직 서버에 보내지 못한 변경이 있습니다. 모두 저장된 뒤에 바꿔 주세요.", 0, null);
    const { access_token } = await api.changePassword(token, password.current, password.next);
    setPassword({ current: "", next: "", repeat: "" });
    setToken(access_token);
    if (offlineStore.keepOnDevice()) {
      await offlineStore.unlock(password.next, true);
      window.location.reload();
    }
    return "비밀번호를 바꿨습니다. 다른 기기에서는 다시 로그인해야 합니다.";
  });

  const runVaultJob = (job: { kind: VaultJob; password: string }) => run(async () => {
    if (job.kind === "code") {
      setRecoveryCode((await api.renewRecoveryCode(token, job.password)).recovery_code);
      setVaultJob(null);
      return "";
    }
    // 이 순간에 보내던 편집은 거절될 수 있다. 모두 보낸 뒤에 한다.
    if (await offlineStore.countUnsent()) throw new ApiError("아직 서버에 보내지 못한 변경이 있습니다. 모두 저장된 뒤에 다시 눌러 주세요.", 0, null);
    if (job.kind === "on") {
      const made = await api.turnEncryptionOn(token, job.password);
      setRecoveryCode(made.recovery_code);
      setToken(made.access_token);
    } else {
      setRecoveryCode("");
      setToken((await api.turnEncryptionOff(token, job.password)).access_token);
    }
    setVaultJob(null);
    return job.kind === "on" ? "모든 노트를 암호화했습니다. 복구 코드를 보관해 주세요." : "암호화를 껐습니다.";
  });

  const passwordField = (key: keyof typeof password, label: string, autoComplete: string) => (
    <label className="block text-[13px] font-medium text-ink-900/80">
      {label}
      <input type="password" autoComplete={autoComplete} value={password[key]} className={FIELD}
        onChange={(event) => { setPassword({ ...password, [key]: event.target.value }); setError(null); }} />
    </label>
  );

  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/25 p-3" onMouseDown={(event) => { if (event.target === event.currentTarget && !busy) onClose(); }}>
      <div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="account-dialog-title" tabIndex={-1} className="flex max-h-[90dvh] w-full max-w-[560px] flex-col overflow-hidden rounded-md border border-ink-900/15 bg-white text-ink-900 shadow-xl outline-none">
        <header className="flex items-center justify-between border-b border-ink-900/10 px-4 py-3">
          <h2 id="account-dialog-title" className="text-base font-semibold">계정{me?.name ? ` · ${me.name}` : ""}</h2>
          <button type="button" aria-label="계정 창 닫기" title="닫기" disabled={busy} onClick={onClose} className="grid h-8 w-8 place-items-center rounded hover:bg-black/5 touch:h-11 touch:w-11"><IconX /></button>
        </header>
        <div className="min-h-0 flex-1 space-y-6 overflow-auto p-4">
          {me?.is_owner ? (
            <section aria-labelledby="account-people">
              <h3 id="account-people" className="text-sm font-semibold">함께 쓰는 사람</h3>
              <p className="mt-1 text-xs leading-5 text-ink-900/65">이름을 적으면 초대 링크가 나옵니다. 받은 사람은 링크를 열어 비밀번호만 정하면 됩니다. Windows PC에서 열면 위젯이 있는 앱도 받을 수 있습니다. 서로의 노트는 보이지 않고, 저장된 글은 암호화되어 서버를 관리하는 나도 읽을 수 없습니다.</p>
              <form className="mt-2 flex items-end gap-2" onSubmit={(event) => { event.preventDefault(); void invite(); }}>
                <label className="min-w-0 flex-1 text-[13px] font-medium text-ink-900/80">
                  초대할 사람의 이름
                  <input value={newName} maxLength={30} autoComplete="off" onChange={(event) => { setNewName(event.target.value); setError(null); }} className={FIELD} />
                </label>
                <button type="submit" disabled={busy || !newName.trim()} className={`${PRIMARY} mb-0.5 h-9`}>초대 링크 만들기</button>
              </form>
              {link ? (
                <div role="status" className="mt-3 rounded-md border border-emerald-700/40 bg-emerald-50 p-3">
                  <p className="text-[13px] font-medium">{link.name} 님에게 보낼 링크</p>
                  <div className="mt-1 flex items-center gap-2">
                    <input readOnly aria-label="초대 링크" value={link.url} onFocus={(event) => event.target.select()} className={`${FIELD} mt-0 flex-1`} />
                    <button type="button" disabled={busy} className={PRIMARY} onClick={() => void copy()}>복사</button>
                  </div>
                  <p className="mt-1.5 text-xs leading-5 text-ink-900/65">7일 안에 한 번만 쓸 수 있습니다. 이 창을 닫으면 다시 볼 수 없으니 지금 복사해 주세요.{link.needsCode ? " 새 비밀번호를 정하려면 그 사람이 받은 복구 코드가 있어야 합니다." : ""}</p>
                </div>
              ) : null}
              <ul className="mt-3 divide-y divide-ink-900/10 border-t border-ink-900/10">
                {accounts.map((account) => (
                  <li key={account.id} className="py-2.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="min-w-[8rem] flex-1">
                        <span className="block break-words text-sm">{account.name ?? "이름 없음"}{account.is_owner ? " (나)" : ""}</span>
                        <span className="block text-xs text-ink-900/65">{statusOf(account)}</span>
                      </span>
                      <button type="button" disabled={busy} className={PLAIN} onClick={() => setEditing({ id: account.id, kind: "rename", text: account.name ?? "" })}>이름</button>
                      {account.is_owner ? null : (
                        <>
                          <button type="button" disabled={busy} className={PLAIN} onClick={() => void renew(account)}>{account.joined ? "비밀번호 다시 정하기" : "새 링크"}</button>
                          <button type="button" disabled={busy} className={`${PLAIN} text-red-700`} onClick={() => setEditing({ id: account.id, kind: "delete", text: "" })}>지우기</button>
                        </>
                      )}
                    </div>
                    {editing?.id === account.id ? (
                      <form className="mt-2 rounded-md bg-black/5 p-3" onSubmit={(event) => { event.preventDefault(); void saveEdit(editing); }}>
                        <label className="block text-[13px] font-medium text-ink-900/80">
                          {editing.kind === "rename" ? "새 이름" : `노트 ${account.note_count}개와 첨부가 모두 지워지고 되돌릴 수 없습니다. 지우려면 "${account.name}"을(를) 적어 주세요.`}
                          <input autoFocus autoComplete="off" value={editing.text} onChange={(event) => { setEditing({ ...editing, text: event.target.value }); setError(null); }} className={FIELD} />
                        </label>
                        <div className="mt-2 flex justify-end gap-2">
                          <button type="button" className={PLAIN} onClick={() => setEditing(null)}>취소</button>
                          {editing.kind === "rename"
                            ? <button type="submit" disabled={busy || !editing.text.trim()} className={PRIMARY}>이름 바꾸기</button>
                            : <button type="submit" disabled={busy || editing.text.trim() !== account.name} className={`${PRIMARY} bg-red-700 hover:bg-red-800`}>계정 지우기</button>}
                        </div>
                      </form>
                    ) : null}
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
          {me ? (
            <section aria-labelledby="account-encryption">
              <h3 id="account-encryption" className="text-sm font-semibold">노트 암호화 · {me.encrypted ? "켜짐" : "꺼짐"}</h3>
              <p className="mt-1 text-xs leading-5 text-ink-900/65">
                {me.encrypted
                  ? "노트와 첨부를 내 비밀번호로 잠가 저장합니다. 서버를 관리하는 사람도 저장된 내용을 읽을 수 없습니다. 비밀번호를 잊으면 복구 코드가 있어야 합니다."
                  : "켜면 노트와 첨부를 비밀번호로 잠가 저장합니다. 검색, 오늘 노트, 알림, AI 연결은 그대로 됩니다. 비밀번호와 복구 코드를 모두 잃으면 노트를 되살릴 수 없습니다."}
              </p>
              {!me.encrypted && mustReconnect.length ? (
                <p className="mt-1 text-xs leading-5 text-amber-800">
                  켜고 나면 AI 앱에서 다시 연결해야 하는 것: {mustReconnect.join(", ")}. 켜기 전에 그 AI로 노트를 한 번 읽게 하면 다시 연결하지 않아도 됩니다.
                </p>
              ) : null}
              {recoveryCode ? <div className="mt-2"><RecoveryCode code={recoveryCode} name={me.name ?? ""} /></div> : null}
              {vaultJob ? (
                <form className="mt-2 rounded-md bg-black/5 p-3" onSubmit={(event) => { event.preventDefault(); void runVaultJob(vaultJob); }}>
                  <p className="text-xs leading-5 text-ink-900/75">{VAULT_JOBS[vaultJob.kind].about}</p>
                  <input type="text" autoComplete="username" value={me.name ?? ""} readOnly hidden />
                  <label className="mt-2 block text-[13px] font-medium text-ink-900/80">
                    확인을 위한 비밀번호
                    <input autoFocus type="password" autoComplete="current-password" value={vaultJob.password} className={FIELD}
                      onChange={(event) => { setVaultJob({ ...vaultJob, password: event.target.value }); setError(null); }} />
                  </label>
                  <div className="mt-2 flex justify-end gap-2">
                    <button type="button" disabled={busy} className={PLAIN} onClick={() => setVaultJob(null)}>취소</button>
                    <button type="submit" disabled={busy || !vaultJob.password} className={PRIMARY}>{busy ? "하는 중…" : VAULT_JOBS[vaultJob.kind].run}</button>
                  </div>
                </form>
              ) : (
                <div className="mt-2 flex flex-wrap gap-2">
                  {(me.encrypted ? (me.is_owner ? ["code", "off"] as const : ["code"] as const) : ["on"] as const).map((kind) => (
                    <button key={kind} type="button" disabled={busy} className={PLAIN}
                      onClick={() => { setVaultJob({ kind, password: "" }); setError(null); setNotice(""); }}>
                      {VAULT_JOBS[kind].open}
                    </button>
                  ))}
                </div>
              )}
            </section>
          ) : null}
          <WidgetToggle />
          {desktop ? (
            <section aria-labelledby="account-desktop-app">
              <h3 id="account-desktop-app" className="text-sm font-semibold">{desktop === "mac" ? "맥 앱" : "PC 앱"}</h3>
              <p className="mb-2 mt-1 text-xs leading-5 text-ink-900/65">바탕화면 위젯과 할 일 알림이 있는 {desktop === "mac" ? "맥" : "Windows"} 앱입니다. 새 버전은 앱이 스스로 받습니다.</p>
              <DesktopApp kind={desktop} className={PLAIN} />
            </section>
          ) : null}
          <section aria-labelledby="account-password">
            <h3 id="account-password" className="text-sm font-semibold">비밀번호 바꾸기</h3>
            <form className="mt-2 space-y-3" onSubmit={(event) => { event.preventDefault(); void changePassword(); }}>
              <input type="text" autoComplete="username" value={me?.name ?? ""} readOnly hidden />
              {passwordField("current", "지금 비밀번호", "current-password")}
              {passwordField("next", `새 비밀번호 (${MIN_PASSWORD}자 이상)`, "new-password")}
              {passwordField("repeat", "새 비밀번호 한 번 더", "new-password")}
              <button type="submit" disabled={busy || !password.current || !password.next} className={PRIMARY}>비밀번호 바꾸기</button>
            </form>
          </section>
        </div>
        {error || notice ? (
          <footer className="border-t border-ink-900/10 px-4 py-2.5 text-[13px]">
            {error ? <p role="alert" className="text-red-700">{error}</p> : <p role="status" className="text-ink-900/75">{notice}</p>}
          </footer>
        ) : null}
      </div>
    </div>
  );
}
