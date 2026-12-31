// 서비스 워커에 더하는 부분: 서버가 보낸 할 일 알림을 띄우고, 누르면 그 노트를 연다 (docs/TODOS.md).
// 아이폰은 앱이 닫혀 있어도 이 코드를 깨운다. 받은 알림을 띄우지 않으면 아이폰이 등록을 지우므로 언제나 하나는 띄운다.

type Reminder = { title?: string; body?: string; tag?: string; note?: string | null };
type Extendable = Event & { waitUntil: (work: Promise<unknown>) => void };
type PushEvent = Extendable & { data: { json: () => unknown } | null };
type ClickEvent = Extendable & { notification: Notification };
type Page = { url: string; focus: () => Promise<unknown>; postMessage: (message: unknown) => void };
type Scope = {
  registration: ServiceWorkerRegistration;
  clients: { matchAll: (options: object) => Promise<Page[]>; openWindow: (url: string) => Promise<unknown> };
  addEventListener: (type: string, listener: (event: never) => void) => void;
};

const worker = self as unknown as Scope;

worker.addEventListener("push", (event: PushEvent) => {
  let reminder: Reminder = {};
  try {
    reminder = (event.data?.json() ?? {}) as Reminder;
  } catch {
    /* 아래의 기본 글로 띄운다 */
  }
  event.waitUntil(worker.registration.showNotification(reminder.title || "할 일", {
    body: reminder.body ?? "", tag: reminder.tag, icon: "/icons/logo-full-192.png", data: { note: reminder.note ?? null },
  }));
});

worker.addEventListener("notificationclick", (event: ClickEvent) => {
  event.notification.close();
  const note = (event.notification.data as { note?: string | null } | null)?.note;
  const search = note ? `?note=${encodeURIComponent(note)}` : "";
  event.waitUntil((async () => {
    const pages = await worker.clients.matchAll({ type: "window", includeUncontrolled: true });
    // url 은 처음 열린 주소다. 로그인 화면에서 넘어온 메모 화면은 /login 으로 나오므로 위젯만 뺀다.
    const open = pages.find((page) => !new URL(page.url).pathname.startsWith("/widget"));
    if (!open) return worker.clients.openWindow(`/memo${search}`);
    // 떠 있는 화면은 새로 열지 않고 노트만 옮긴다 (쓰던 글과 탭이 그대로 남는다).
    if (search) open.postMessage({ type: "open-note", search });
    return open.focus();
  })());
});
