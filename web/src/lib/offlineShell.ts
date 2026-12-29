// 연결이 없어도 앱이 열리게, 화면 파일(/memo, /login, /)을 서비스 워커의 캐시에 넣어 둔다.
//
// 서비스 워커는 자기가 맡은 뒤에 지나간 요청만 캐시한다. 처음 설치한 날은 화면이 먼저 뜨고 서비스 워커가 나중에
// 맡으므로, 그대로 두면 한 번만 열어 본 기기는 연결이 끊겼을 때 앱을 열지 못한다 (안드로이드 앱 시험에서 찾음).
// 그래서 켤 때마다 한 번씩 화면 파일을 받아 지나가게 한다. 캐시 규칙은 next.config.ts 의 "app-pages".
// 노트 내용은 여기 들어가지 않는다 (/api/* 는 캐시하지 않는다).

const PAGES = ["/memo", "/login", "/"];
let started = false;

export function keepPagesForOffline(): void {
  if (started || typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
  started = true;
  void (async () => {
    await navigator.serviceWorker.ready;
    if (!navigator.serviceWorker.controller) {
      await new Promise<void>((resolve) => {
        navigator.serviceWorker.addEventListener("controllerchange", () => resolve(), { once: true });
      });
    }
    for (const page of PAGES) await fetch(page, { credentials: "same-origin" }).catch(() => undefined);
  })().catch(() => undefined);
}
