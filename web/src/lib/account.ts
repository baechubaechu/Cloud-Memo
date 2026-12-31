// 이 기기에서 마지막으로 로그인한 계정. 다른 계정으로 바뀌면 앞사람의 사본과 열어 둔 탭을 지워야 한다 (docs/ACCOUNTS.md).

const ACCOUNT_KEY = "cloud_memo_account";
const NAME_KEY = "cloud_memo_login_name";

/** 토큰에 적힌 사용자 id. 서명은 서버가 확인하고, 여기서는 같은 사람인지만 비교한다. */
export function accountOf(token: string | null): string | null {
  try {
    const part = token?.split(".")[1];
    if (!part) return null;
    const claims = JSON.parse(atob(part.replace(/-/g, "+").replace(/_/g, "/"))) as { sub?: unknown };
    return typeof claims.sub === "string" ? claims.sub : null;
  } catch {
    return null;
  }
}

function read(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    /* 비공개 창 등. 다음에 이름을 다시 적으면 된다. */
  }
}

/** 로그아웃해도 남긴다. 다음에 들어오는 사람이 같은 사람인지 알아야 한다. */
export const rememberAccount = (token: string): void => {
  const id = accountOf(token);
  if (id) write(ACCOUNT_KEY, id);
};
export const lastAccount = (): string | null => read(ACCOUNT_KEY);
export const rememberName = (name: string): void => write(NAME_KEY, name.trim());
export const lastName = (): string => read(NAME_KEY) ?? "";

/** 초대 링크. 토큰은 # 뒤에 두어 서버 기록이나 다른 사이트에 남지 않게 한다. */
export const inviteLink = (invite: string): string => `${window.location.origin}/login#invite=${encodeURIComponent(invite)}`;
export const inviteOf = (hash: string): string | null => new URLSearchParams(hash.replace(/^#/, "")).get("invite");

export const MIN_PASSWORD = 8;
