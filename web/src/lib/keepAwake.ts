// 녹음하거나 글로 바꾸는 동안 화면이 저절로 꺼지지 않게 한다. 폰은 화면이 꺼지면 이 앱의 일을 멈춘다.
// 안드로이드 앱(android/)에서는 앱에 부탁한다. 녹음은 앱이 알림을 띄우고 화면이 꺼진 뒤에도 잇는다.

type Work = "record" | "transcribe";

const going = new Map<Work, number>();
let lock: WakeLockSentinel | null = null;
let asking = false;

async function refresh(): Promise<void> {
  const host = window.cloudMemoAndroid;
  if (host?.keepAwake) return host.keepAwake(going.size > 0, going.has("record"));
  if (asking || !("wakeLock" in navigator)) return;
  asking = true;
  try {
    if (going.size > 0 && (!lock || lock.released) && document.visibilityState === "visible") lock = await navigator.wakeLock.request("screen");
  } catch {
    // 절전 중 등. 일은 그대로 한다.
  }
  asking = false;
  if (going.size === 0) {
    void lock?.release();
    lock = null;
  }
}

// 다른 앱에 다녀오면 풀려 있다.
if (typeof document !== "undefined") document.addEventListener("visibilitychange", () => void (going.size > 0 && refresh()));

/** 돌려주는 함수를 부를 때까지 켜 둔다. */
export function keepAwake(work: Work): () => void {
  going.set(work, (going.get(work) ?? 0) + 1);
  void refresh();
  return () => {
    const left = (going.get(work) ?? 1) - 1;
    if (left > 0) going.set(work, left);
    else going.delete(work);
    void refresh();
  };
}

export const isWorking = (work: Work): boolean => going.has(work);
