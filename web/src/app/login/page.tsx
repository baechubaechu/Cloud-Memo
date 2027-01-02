"use client";

import { FormEvent, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { accountOf, inviteOf, lastAccount, lastName, MIN_PASSWORD, rememberName } from "@/lib/account";
import { api, ApiError } from "@/lib/api";
import { afterLoginPath, isWidgetLogin } from "@/lib/appLinks";
import { useAuth } from "@/app/providers";
import { offlineStore } from "@/lib/offlineStore";
import { desktopAppKind } from "@/lib/desktopApp";
import { RecoveryCode } from "@/components/memo/RecoveryCode";
import { DesktopApp } from "@/components/memo/DesktopApp";
import { clearRecent } from "@/components/memo/quickOpenIndex";
import { clearStoredTabs } from "@/components/memo/useNoteTabs";

// 로컬 개발 전용 자동 로그인 플래그.
// next.js는 NEXT_PUBLIC_* 환경변수를 빌드 타임에 인라이닝하므로,
// 프로덕션 빌드(=docker compose build)에서 이 값이 비어 있으면 절대 켜지지 않습니다.
const DEV_AUTOLOGIN = process.env.NEXT_PUBLIC_DEV_AUTOLOGIN === "1";
const DEV_PASSWORD = process.env.NEXT_PUBLIC_DEV_PASSWORD || "";

const FIELD =
  "block w-full rounded-xl border border-ink-900/12 bg-white px-3 py-2 text-[15px] shadow-sm outline-none focus:border-sky-500 touch:text-base";
const BUTTON = "inline-flex h-11 w-full items-center justify-center rounded-xl px-4 text-sm font-semibold disabled:opacity-50";

export default function LoginPage() {
  const auth = useAuth() as { token: string | null; ready?: boolean; setToken: (t: string | null) => void };
  const token = auth.token;
  const ready = auth.ready ?? true;
  const { setToken } = auth;
  const router = useRouter();

  // SSR/CSR 일관성을 위해 dev 전용 값들은 마운트 후에만 적용한다.
  // (이전 도커 빌드에서 등록된 서비스 워커가 옛 JS 번들을 캐시해 살리는
  //  케이스에서도 hydration mismatch가 안 나게 하기 위함)
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  // 초대 링크로 들어왔을 때. name 은 서버가 확인해 준 뒤에 채워진다.
  const [invite, setInvite] = useState<{ token: string; name: string | null; needsCode: boolean } | null>(null);
  const [typedCode, setTypedCode] = useState("");
  // 처음 비밀번호를 정한 뒤 한 번 보여 주는 복구 코드. 적어 두었다고 하면 들어간다.
  const [recovery, setRecovery] = useState<{ code: string; go: () => Promise<void> } | null>(null);
  const [repeat, setRepeat] = useState("");
  // 다른 계정으로 바꾸려는데 앞 계정의 못 보낸 변경이 남아 있을 때.
  const [leftover, setLeftover] = useState<{ count: number; go: () => Promise<void> } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [mounted, setMounted] = useState(false);
  // Windows 의 브라우저로 초대 링크를 열었으면 앱으로 시작할지 먼저 고른다.
  const [inBrowser, setInBrowser] = useState(false);

  const autoTriedRef = useRef(false);
  // 이 기기에 노트를 (암호화해서) 보관할지. 기본은 꺼짐.
  const [keep, setKeep] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  // 보관이 켜져 있는데 기억해 둔 키로 열리지 않은 기기는 비밀번호로 보관소 잠금을 풀어야 한다.
  const needsUnlock = mounted && offlineStore.keepOnDevice() && !offlineStore.isUnlocked();

  useEffect(() => {
    setKeep(offlineStore.keepOnDevice());
    void offlineStore.purgeIfDisabled().catch((error) => setError(String(error)));
  }, []);

  /**
   * 비밀번호 확인 → (켜져 있으면) 기기 보관소 잠금 해제 → 메모 화면으로.
   * 서버에 닿지 않아도, 이 기기에 보관소가 있고 비밀번호가 맞으면 오프라인으로 들어간다.
   */
  const signIn = async (who: string, pw: string, keepHere: boolean): Promise<void> => {
    let newToken: string | null = null;
    try {
      newToken = (await api.login(who, pw)).access_token;
    } catch (e: unknown) {
      if (e instanceof ApiError) {
        setError(
          e.status === 401
            ? "이름이나 비밀번호가 맞지 않습니다."
            : e.status === 429
              ? e.message
              : typeof e.payload === "string"
                ? e.payload
                : JSON.stringify(e.payload),
        );
        return;
      }
      if (!(token && offlineStore.keepOnDevice())) {
        setError("서버에 연결할 수 없습니다.");
        return;
      }
    }
    if (newToken) rememberName(who);
    await enter(newToken, pw, keepHere);
  };

  /** newToken 은 방금 서버가 확인해 준 로그인. null 이면 연결 없이 기기 보관소만 연다. */
  const enter = async (newToken: string | null, pw: string, keepHere: boolean, wipeOthers = false): Promise<void> => {
    const before = lastAccount();
    const switched = newToken !== null && before !== null && before !== accountOf(newToken);
    if (switched) {
      // 두 사람이 같은 비밀번호를 쓰면 앞사람의 보관소가 열린다. 들어가기 전에 지운다.
      if (!wipeOthers) {
        const left = await offlineStore.countUnsentLocked();
        if (left > 0) {
          setLeftover({ count: left, go: () => enter(newToken, pw, keepHere, true) });
          return;
        }
      }
      await offlineStore.wipeAll();
      clearStoredTabs();
      clearRecent();
    }
    if (newToken) await offlineStore.setKeepOnDevice(keepHere);
    if (offlineStore.keepOnDevice()) {
      const result = await offlineStore.unlock(pw, newToken !== null);
      if (result === "wrong") {
        setError("비밀번호가 맞지 않아 이 기기의 보관소를 열 수 없습니다.");
        return;
      }
      if (result === "unsupported") {
        // 암호화를 쓸 수 없는 환경(HTTP 로 접속한 경우 등)에서는 기기에 남기지 않는다.
        await offlineStore.setKeepOnDevice(false);
        setNotice("이 접속 환경에서는 암호화 보관을 쓸 수 없어 기기에 저장하지 않습니다.");
      }
    }
    if (newToken) setToken(newToken);
    const next = afterLoginPath(window.location.search);
    // 앞사람의 노트가 메모리에도 남지 않게 페이지를 새로 연다.
    if (switched) window.location.replace(next);
    else router.replace(next);
  };

  // 마운트 직후: dev 전용 ServiceWorker/캐시 정리 + 자격증명 프리필.
  useEffect(() => {
    setMounted(true);
    setName(lastName());
    const inviteToken = inviteOf(window.location.hash);
    if (inviteToken) {
      setInvite({ token: inviteToken, name: null, needsCode: false });
      void api.readInvite(inviteToken).then(
        (found) => setInvite({ token: inviteToken, name: found.name, needsCode: found.needs_recovery_code }),
        (e) => setError(e instanceof ApiError ? e.message : "서버에 연결할 수 없습니다. 잠시 뒤 링크를 다시 열어 주세요."),
      );
    }
    if (!DEV_AUTOLOGIN) return;

    // 옛 PWA SW가 살아있으면 즉시 해제 (로컬 dev에서는 SW를 안 씀)
    if (typeof navigator !== "undefined" && "serviceWorker" in navigator) {
      navigator.serviceWorker
        .getRegistrations()
        .then((regs) => {
          for (const r of regs) void r.unregister();
        })
        .catch(() => {});
    }
    if (typeof window !== "undefined" && "caches" in window) {
      caches
        .keys()
        .then((keys) => Promise.all(keys.map((k) => caches.delete(k))))
        .catch(() => {});
    }

    if (DEV_PASSWORD) setPassword(DEV_PASSWORD);
  }, []);

  // 자동 로그인은 마운트 + dev 모드 + 토큰 없을 때만 1회 시도.
  useEffect(() => {
    if (!ready) return;
    if (!mounted) return;
    if (!DEV_AUTOLOGIN || invite) return;
    if (token && !needsUnlock) {
      router.replace(afterLoginPath(window.location.search));
      return;
    }
    if (autoTriedRef.current) return;
    if (!DEV_PASSWORD) return;
    // 방금 직접 로그아웃했으면 자동으로 다시 들어가지 않는다 (보관 설정을 고를 수 있게).
    try {
      if (window.sessionStorage.getItem("cloud_memo_skip_autologin") === "1") {
        window.sessionStorage.removeItem("cloud_memo_skip_autologin");
        autoTriedRef.current = true;
        return;
      }
    } catch {
      /* noop */
    }
    autoTriedRef.current = true;
    setBusy(true);
    void signIn("", DEV_PASSWORD, offlineStore.keepOnDevice()).finally(() => setBusy(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [invite, mounted, needsUnlock, ready, router, token]);

  useEffect(() => {
    if (!ready) return;
    if (!mounted) return;
    if (!DEV_AUTOLOGIN && !invite && token && !needsUnlock) {
      router.replace(afterLoginPath(window.location.search));
    }
  }, [invite, mounted, needsUnlock, ready, router, token]);

  const onSubmit = async (ev: FormEvent) => {
    ev.preventDefault();
    if (invite) {
      if (password.length < MIN_PASSWORD) return setError(`비밀번호는 ${MIN_PASSWORD}자 이상으로 정해 주세요.`);
      if (password !== repeat) return setError("두 칸의 비밀번호가 서로 다릅니다.");
      if (invite.needsCode && !typedCode.trim()) return setError("처음 시작할 때 받은 복구 코드를 적어 주세요.");
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      if (invite) {
        const { access_token, recovery_code, welcome_note_id } = await api.acceptInvite(invite.token, password, typedCode);
        rememberName(invite.name ?? "");
        // 링크는 방금 끝났다. 다음에 막혀도 로그인 화면으로 이어지게 한다.
        // 처음이면 빈 화면 대신 안내 노트를 연다.
        window.history.replaceState(null, "", welcome_note_id ? `/login?note=${welcome_note_id}` : "/login");
        const go = () => enter(access_token, password, false);
        if (recovery_code) setRecovery({ code: recovery_code, go });
        else await go();
      } else await signIn(name, password, keep);
    } catch (e: unknown) {
      setError(e instanceof ApiError ? e.message : e instanceof TypeError ? "서버에 연결할 수 없습니다." : String(e));
    } finally {
      setBusy(false);
    }
  };

  // dev 전용 UI 노출 여부 — 마운트 이후에만 true가 될 수 있음 → SSR/CSR 일관성 보장
  const showDevBanner = mounted && DEV_AUTOLOGIN;
  // Windows 나 맥의 브라우저에서는 설치형 앱을 받을 수 있다.
  const desktop = mounted ? desktopAppKind() : null;
  const computer = desktop === "mac" ? "맥" : "PC";
  const choosing = !!desktop && !inBrowser && !!invite?.name && !invite.needsCode;
  // 앱의 위젯은 메모 창과 로그인을 같이 쓴다. 로그인 칸을 두 곳에 띄우지 않는다.
  const inWidget = mounted && !token && !!window.chrome?.webview && isWidgetLogin(window.location.search);

  return (
    <div className="grid min-h-dvh place-items-center px-6">
      <div className="w-full max-w-md rounded-2xl bg-white p-8 shadow-pane ring-1 ring-ink-900/10">
        <header className="space-y-1 pb-8">
          <p className="text-xs uppercase tracking-[0.2em] text-ink-900/45">Cloud Memo</p>
          <h1 className="text-2xl font-semibold tracking-tight">
            {invite ? (invite.name ? `${invite.name} 님, 반갑습니다` : "초대 링크") : needsUnlock ? "잠금 해제" : "로그인"}
          </h1>
          <p className="text-sm text-ink-900/60">
            {invite
              ? recovery ? "시작하기 전에 하나만 보관해 주세요." : choosing ? `이 ${computer}에서 어떻게 쓸지 골라 주세요.` : invite.name ? (invite.needsCode ? "새 비밀번호를 정해 주세요." : "앞으로 쓸 비밀번호를 정하면 바로 시작합니다.") : error ? "" : "링크를 확인하고 있습니다."
              : inWidget ? "메모 창에서 로그인하면 여기에 오늘 할 일이 나옵니다." : needsUnlock ? "이 기기에 보관한 노트를 열려면 비밀번호를 입력하세요." : "이름과 비밀번호를 입력하세요."}
          </p>
          {invite?.name && token && !recovery && !choosing ? (
            <p className="text-xs text-amber-700">이 기기는 이미 로그인되어 있습니다. 계속하면 그 계정에서 나가고 {invite.name} 님의 계정으로 바뀝니다.</p>
          ) : null}
          {showDevBanner ? (
            <p className="text-xs text-amber-700">
              로컬 개발 모드: 자동 로그인 활성화 (단일 비밀번호)
            </p>
          ) : null}
        </header>

        {recovery && !leftover ? (
          <div className="space-y-4 text-sm">
            <p className="leading-6">노트는 비밀번호로 잠가 저장합니다. 서버를 관리하는 사람도 저장된 내용을 읽을 수 없는 대신, 비밀번호를 잊었을 때 대신 열어 줄 수도 없습니다.</p>
            <RecoveryCode code={recovery.code} name={invite?.name ?? ""} />
            {error ? <p role="alert" className="text-red-600">{error}</p> : null}
            <button type="button" disabled={busy} className={`${BUTTON} bg-ink-900 text-white hover:bg-black`}
              onClick={() => { setBusy(true); setError(null); void recovery.go().catch((e) => setError(String(e))).finally(() => setBusy(false)); }}>
              보관했습니다. 메모 열기
            </button>
          </div>
        ) : leftover ? (
          <div className="space-y-4 text-sm">
            <p role="alert" className="leading-6">
              이 기기에 앞서 쓰던 계정의 보내지 못한 변경이 {leftover.count}개 있습니다. 계속하면 지워지고 되살릴 수 없습니다.
              남기려면 그 계정으로 먼저 로그인해 주세요.
            </p>
            <div className="flex gap-2">
              <button type="button" disabled={busy} className={`${BUTTON} border border-ink-900/20 hover:bg-black/5`} onClick={() => window.location.replace("/login")}>그만두기</button>
              <button type="button" disabled={busy} className={`${BUTTON} bg-red-700 text-white hover:bg-red-800`}
                onClick={() => { setBusy(true); void leftover.go().catch((e) => { setLeftover(null); setError(String(e)); }).finally(() => setBusy(false)); }}>
                지우고 계속
              </button>
            </div>
          </div>
        ) : invite && !invite.name ? (
          error ? (
            <div className="space-y-4">
              <p role="alert" className="text-sm text-red-600">{error}</p>
              <button type="button" className={`${BUTTON} border border-ink-900/20 hover:bg-black/5`} onClick={() => window.location.replace("/login")}>로그인 화면으로</button>
            </div>
          ) : null
        ) : inWidget ? (
          // 새 창으로 여는 주소는 앱의 메모 창이 받는다.
          <button type="button" className={`${BUTTON} bg-ink-900 text-white hover:bg-black`} onClick={() => window.open("/memo", "_blank", "noopener")}>메모 창 열기</button>
        ) : choosing && desktop ? (
          <div className="space-y-3">
            <p className="text-sm leading-6 text-ink-900/75">{computer} 앱에는 바탕화면 위젯과 할 일 알림이 있습니다. 비밀번호는 앱을 연 뒤에 정합니다.</p>
            <DesktopApp kind={desktop} invite={invite?.token} className={`${BUTTON} bg-ink-900 text-white hover:bg-black`} />
            <button type="button" className={`${BUTTON} border border-ink-900/20 hover:bg-black/5`} onClick={() => setInBrowser(true)}>브라우저에서 시작하기</button>
          </div>
        ) : (
          <form className="space-y-4" onSubmit={onSubmit}>
            {invite ? (
              // 비밀번호 관리자가 이름과 함께 저장하게 한다.
              <input type="text" autoComplete="username" value={invite.name ?? ""} readOnly hidden />
            ) : (
              <label className="block space-y-1 text-sm">
                <span className="font-medium text-ink-900/80">이름</span>
                <input type="text" className={FIELD} autoComplete="username" autoCapitalize="off" spellCheck={false}
                  aria-describedby="login-name-hint" value={name} onChange={(e) => setName(e.target.value)} />
                <span id="login-name-hint" className="block text-xs text-ink-900/55">초대받은 이름입니다. 서버 주인은 비워 두어도 됩니다.</span>
              </label>
            )}
            <label className="block space-y-1 text-sm">
              <span className="font-medium text-ink-900/80">비밀번호{invite ? ` (${MIN_PASSWORD}자 이상)` : ""}</span>
              <input type="password" className={FIELD} autoComplete={invite ? "new-password" : "current-password"}
                value={password} onChange={(e) => setPassword(e.target.value)} />
            </label>
            {invite ? (
              <label className="block space-y-1 text-sm">
                <span className="font-medium text-ink-900/80">한 번 더 입력</span>
                <input type="password" className={FIELD} autoComplete="new-password" value={repeat} onChange={(e) => setRepeat(e.target.value)} />
              </label>
            ) : null}
            {invite?.needsCode ? (
              <label className="block space-y-1 text-sm">
                <span className="font-medium text-ink-900/80">복구 코드</span>
                <input type="text" className={`${FIELD} font-mono`} autoComplete="off" autoCapitalize="characters" spellCheck={false}
                  aria-describedby="recovery-hint" value={typedCode} onChange={(e) => setTypedCode(e.target.value)} />
                <span id="recovery-hint" className="block text-xs text-ink-900/55">처음 시작할 때 보관한 글자 24개입니다. 노트가 이 코드로 열립니다.</span>
              </label>
            ) : null}
            {invite ? null : (
              <label className="flex items-start gap-2 text-sm">
                <input type="checkbox" className="mt-0.5 h-4 w-4" checked={keep} onChange={(e) => setKeep(e.target.checked)} />
                <span>
                  <span className="font-medium text-ink-900/80">이 기기에 노트 보관 (오프라인 사용)</span>
                  <span className="block text-xs text-ink-900/55">
                    내 기기에서만 켜세요. 노트 사본을 이 기기에 암호화해서 저장합니다. 로그아웃하면 함께
                    지워지고, 꺼 두면 이 기기에는 아무것도 남지 않습니다.
                  </span>
                </span>
              </label>
            )}
            {notice ? <p className="text-xs text-amber-700">{notice}</p> : null}
            {error ? <p role="alert" className="text-sm text-red-600">{invite ? "" : "로그인에 실패했습니다. "}{error}</p> : null}
            <button disabled={busy} type="submit" className={`${BUTTON} bg-ink-900 text-white hover:bg-black`}>
              {busy ? "확인 중…" : invite ? "시작하기" : "계속하기"}
            </button>
          </form>
        )}
        {desktop && !invite ? (
          <div className="mt-6 border-t border-ink-900/10 pt-4">
            <p className="pb-3 text-xs text-ink-900/60">바탕화면 위젯과 할 일 알림은 {computer} 앱에 있습니다.</p>
            <DesktopApp kind={desktop} className={`${BUTTON} border border-ink-900/20 hover:bg-black/5`} />
          </div>
        ) : null}
      </div>
    </div>
  );
}
