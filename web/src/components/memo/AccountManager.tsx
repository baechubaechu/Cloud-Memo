"use client";

// 계정 창: 누구나 자기 비밀번호를 바꾸고, 서버 주인은 사람을 초대하고 관리한다 (docs/ACCOUNTS.md).

import { useCallback, useEffect, useState } from "react";
import { useAuth } from "@/app/providers";
import { inviteLink, MIN_PASSWORD } from "@/lib/account";
import { ApiError, api, type Account, type Me } from "@/lib/api";
import { offlineStore } from "@/lib/offlineStore";
import { IconX } from "./Icons";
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

type Editing = { id: string; kind: "rename" | "delete"; text: string };

export function AccountManager({ token, onMe, onClose }: { token: string; onMe: (me: Me) => void; onClose: () => void }) {
  const { setToken } = useAuth();
  const [me, setMe] = useState<Me | null>(null);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [newName, setNewName] = useState("");
  const [link, setLink] = useState<{ name: string; url: string } | null>(null);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [password, setPassword] = useState({ current: "", next: "", repeat: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const dialogRef = useModalDialog(onClose, busy);

  const load = useCallback(async () => {
    const mine = await api.me(token);
    setMe(mine);
    onMe(mine);
    if (mine.is_owner) setAccounts(await api.listAccounts(token));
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
    setLink({ name: account.name ?? "", url: inviteLink(made.invite) });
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
              <p className="mt-1 text-xs leading-5 text-ink-900/65">이름을 적으면 초대 링크가 나옵니다. 받은 사람은 링크를 열어 비밀번호만 정하면 됩니다. 서로의 노트는 보이지 않습니다.</p>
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
                  <p className="mt-1.5 text-xs leading-5 text-ink-900/65">7일 안에 한 번만 쓸 수 있습니다. 이 창을 닫으면 다시 볼 수 없으니 지금 복사해 주세요.</p>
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
