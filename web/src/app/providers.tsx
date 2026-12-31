"use client";

import { usePathname } from "next/navigation";
import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { accountOf, rememberAccount } from "@/lib/account";
import { api } from "@/lib/api";
import { keepPagesForOffline } from "@/lib/offlineShell";
import { offlineStore } from "@/lib/offlineStore";
import { clearLegacyNoteCaches } from "@/lib/privacyCache";
import { watchTheme } from "@/lib/theme";

type AuthCtx = {
  token: string | null;
  ready: boolean;
  setToken: (t: string | null) => void;
};

const AuthContext = createContext<AuthCtx | null>(null);

const STORAGE_KEY = "cloud_memo_token";
// 토큰을 마지막으로 새로 받은 시각. 하루가 지나면 앱을 쓰는 동안 조용히 새로 받아서,
// 자주 쓰는 기기는 다시 로그인할 일이 없게 한다. 오래 안 쓴 기기만 토큰이 만료된다.
const RENEWED_AT_KEY = "cloud_memo_token_renewed_at";
const RENEW_AFTER_MS = 24 * 60 * 60 * 1000;

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [token, setTokenState] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const [privacyError, setPrivacyError] = useState(false);
  // 이 창이 마지막으로 보여 준 계정.
  const shownRef = useRef<string | null>(null);
  if (token) shownRef.current = accountOf(token);

  useEffect(() => keepPagesForOffline(), []);
  // 위젯은 화면 모드를 따로 가지므로, 로그인 화면에서 위젯으로 넘어갈 때처럼 주소가 바뀌면 다시 맞춘다.
  const pathname = usePathname();
  useEffect(() => watchTheme(), [pathname]);

  // 이전 평문 캐시를 먼저 정리한 뒤 인증 상태를 공개한다.
  useLayoutEffect(() => {
    let cancelled = false;
    void clearLegacyNoteCaches().then(async () => {
      // 이 기기에 노트를 보관하는 설정이면, 기억해 둔 키로 보관소를 먼저 연다.
      // 열리면 페이지를 새로 열어도 비밀번호를 다시 묻지 않는다.
      await offlineStore.restore().catch(() => false);
      if (cancelled) return;
      try {
        const saved = window.localStorage.getItem(STORAGE_KEY);
        if (saved) rememberAccount(saved);
        setTokenState(saved);
      } catch {
        /* private mode 등 */
      } finally {
        setReady(true);
      }
    }).catch(() => {
      if (!cancelled) setPrivacyError(true);
    });
    const syncToken = (event: StorageEvent) => {
      if (event.key === STORAGE_KEY || event.key === null) {
        const next = window.localStorage.getItem(STORAGE_KEY);
        // 다른 탭이 다른 계정으로 바꿨으면, 앞 계정의 노트를 들고 있는 이 화면을 통째로 새로 연다.
        if (next && shownRef.current && accountOf(next) !== shownRef.current) {
          window.location.replace("/memo");
          return;
        }
        setTokenState(next);
      }
    };
    window.addEventListener("storage", syncToken);
    return () => {
      cancelled = true;
      window.removeEventListener("storage", syncToken);
    };
  }, []);

  useEffect(() => {
    if (!ready || !token) return;
    let busy = false;
    const renewIfDue = async () => {
      if (busy || document.visibilityState === "hidden") return;
      try {
        const last = Number(window.localStorage.getItem(RENEWED_AT_KEY) || 0);
        if (Date.now() - last < RENEW_AFTER_MS) return;
        busy = true;
        // 여러 탭이 동시에 받지 않도록 먼저 시각을 적는다.
        window.localStorage.setItem(RENEWED_AT_KEY, String(Date.now()));
        const fresh = (await api.renewToken(token)).access_token;
        // 그 사이에 로그아웃했거나 다른 탭이 토큰을 바꿨으면 덮어쓰지 않는다.
        if (window.localStorage.getItem(STORAGE_KEY) !== token) return;
        window.localStorage.setItem(STORAGE_KEY, fresh);
        setTokenState(fresh);
      } catch {
        // 오프라인이거나 토큰이 이미 무효. 다음에 다시 시도하고, 무효라면 앱의 401 처리가 로그인으로 보낸다.
        try {
          window.localStorage.removeItem(RENEWED_AT_KEY);
        } catch {
          /* noop */
        }
      } finally {
        busy = false;
      }
    };
    void renewIfDue();
    const timer = window.setInterval(() => void renewIfDue(), 60 * 60 * 1000);
    const onVisible = () => void renewIfDue();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [ready, token]);

  const value = useMemo<AuthCtx>(
    () => ({
      token,
      ready,
      setToken: (t) => {
        try {
          if (t) {
            window.localStorage.setItem(STORAGE_KEY, t);
            rememberAccount(t);
            // 방금 로그인해서 받은 토큰이다.
            window.localStorage.setItem(RENEWED_AT_KEY, String(Date.now()));
          } else {
            window.localStorage.removeItem(STORAGE_KEY);
            window.localStorage.removeItem(RENEWED_AT_KEY);
          }
        } catch {
          /* noop */
        }
        setTokenState(t);
        setReady(true);
      },
    }),
    [ready, token],
  );

  if (privacyError) {
    return <p role="alert">이전 기기 캐시를 정리하지 못했습니다. 브라우저 저장소 접근을 허용한 뒤 새로고침해 주세요.</p>;
  }
  if (!ready) {
    return <p role="status">인증 상태를 확인하는 중...</p>;
  }
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("AuthProvider 가 루트에 필요합니다.");
  return ctx;
}
