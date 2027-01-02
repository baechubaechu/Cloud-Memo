// 앱을 닫아 두어도 오는 할 일 알림 (docs/TODOS.md). 웹 화면으로 쓰는 기기용이다.
// Windows 앱, 맥 앱, 안드로이드 앱은 스스로 알리므로 쓰지 않는다. 아이폰은 홈 화면에 추가한 앱에서만 켤 수 있다.

import { api } from "./api";

export type PushState =
  | "install" // 아이폰·아이패드의 사파리: 먼저 홈 화면에 추가해야 한다
  | "unsupported"
  | "blocked" // 기기 설정에서 알림을 막았다
  | "off"
  | "on";

// 켠 적이 있는 기기. 브라우저가 등록을 잃어버려도 다시 등록한다.
const WANTED_KEY = "cloud_memo_push";

/** 자기 알림이 있는 앱 안인지. */
export const hasOwnReminders = (): boolean => !!window.chrome?.webview || !!window.cloudMemoAndroid;

function isAppleTouch(): boolean {
  // 아이패드의 사파리는 자기를 맥이라고 한다.
  return /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
}

const isInstalled = (): boolean => window.matchMedia("(display-mode: standalone)").matches || (navigator as { standalone?: boolean }).standalone === true;

const wanted = (): boolean => {
  try {
    return window.localStorage.getItem(WANTED_KEY) === "1";
  } catch {
    return false;
  }
};
const setWanted = (on: boolean): void => {
  try {
    if (on) window.localStorage.setItem(WANTED_KEY, "1");
    else window.localStorage.removeItem(WANTED_KEY);
  } catch {
    /* 비공개 창 등 */
  }
};

async function registration(): Promise<ServiceWorkerRegistration | null> {
  if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) return null;
  // 개발 서버에는 서비스 워커가 없다. ready 는 그때 끝없이 기다린다.
  return (await navigator.serviceWorker.getRegistration()) ? navigator.serviceWorker.ready : null;
}

export async function pushState(): Promise<PushState> {
  if (isAppleTouch() && !isInstalled()) return "install";
  const worker = await registration();
  if (!worker) return "unsupported";
  if (Notification.permission === "denied") return "blocked";
  return Notification.permission === "granted" && (await worker.pushManager.getSubscription()) ? "on" : "off";
}

function bytesOf(key: string): Uint8Array<ArrayBuffer> {
  const text = atob(key.replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(text, (char) => char.charCodeAt(0));
}

const sameBytes = (a: ArrayBuffer | null, b: Uint8Array): boolean => {
  const left = new Uint8Array(a ?? new ArrayBuffer(0));
  return left.length === b.length && left.every((byte, at) => byte === b[at]);
};

async function register(token: string, worker: ServiceWorkerRegistration): Promise<void> {
  const key = bytesOf((await api.pushKey(token)).key);
  let subscription = await worker.pushManager.getSubscription();
  // 서버의 열쇠가 바뀌었으면 옛 등록으로는 받지 못한다.
  if (subscription && !sameBytes(subscription.options.applicationServerKey, key)) {
    await subscription.unsubscribe();
    subscription = null;
  }
  subscription ??= await worker.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
  const { endpoint, keys } = subscription.toJSON();
  await api.pushOn(token, { endpoint: endpoint ?? "", p256dh: keys?.p256dh ?? "", auth: keys?.auth ?? "" });
}

/** 단추를 누른 그 자리에서 불러야 한다. 아이폰은 그때만 허락을 묻는다. */
export async function turnPushOn(token: string): Promise<PushState> {
  if (!("Notification" in window)) return pushState();
  if ((await Notification.requestPermission()) !== "granted") return pushState();
  const worker = await registration();
  if (!worker) return "unsupported";
  await register(token, worker);
  setWanted(true);
  return "on";
}

/** 화면을 열 때마다: 서버가 이 기기를 잊었거나(비밀번호 바꾸기, 다른 계정) 브라우저가 등록을 잃었으면 다시 등록한다. */
export async function keepPushOn(token: string): Promise<void> {
  if (hasOwnReminders() || !wanted()) return;
  const worker = await registration();
  if (worker && Notification.permission === "granted") await register(token, worker);
}

export async function turnPushOff(token: string): Promise<void> {
  setWanted(false);
  const subscription = await (await registration())?.pushManager.getSubscription();
  if (!subscription) return;
  // 연결이 없어 서버에 알리지 못해도, 등록을 지우면 다음에 보낼 때 서버도 알게 된다.
  await api.pushOff(token, subscription.endpoint).catch(() => undefined);
  await subscription.unsubscribe();
}

export async function testPush(token: string): Promise<void> {
  const subscription = await (await registration())?.pushManager.getSubscription();
  if (subscription) await api.pushTest(token, subscription.endpoint);
}
