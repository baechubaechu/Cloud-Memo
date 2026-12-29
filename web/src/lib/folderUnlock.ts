// 잠금 폴더를 푼 표시 (docs/LOCKED_FOLDERS.md). 이 창의 메모리에만 두므로 새로고침하거나 창을 닫으면 다시 잠긴다.
// 서버는 이 토큰이 없는 요청에는 잠긴 폴더의 노트를 주지 않는다.

let unlockToken: string | null = null;

export function setFolderUnlock(token: string | null): void {
  unlockToken = token;
}

export function folderUnlockToken(): string | null {
  return unlockToken;
}

/** 서버로 보내는 모든 요청에 붙인다. */
export function authHeaders(token: string): Record<string, string> {
  return { Authorization: `Bearer ${token}`, ...(unlockToken ? { "X-Folder-Unlock": unlockToken } : {}) };
}
