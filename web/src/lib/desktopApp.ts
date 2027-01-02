// 이 브라우저에서 받을 수 있는 설치형 앱: Windows 앱(desktop/)이나 맥 앱(mac/). 둘 다 메모 창, 바탕화면 위젯, 할 일 알림이 있다.

import { canInstallMacApp } from "./macApp";
import { canInstallWindowsApp } from "./windowsApp";

export type DesktopKind = "windows" | "mac";

/** 폰, 태블릿, 이미 앱 안인 화면에서는 null. */
export const desktopAppKind = (): DesktopKind | null => (canInstallWindowsApp() ? "windows" : canInstallMacApp() ? "mac" : null);

/** 앱 안의 화면이 맥 앱인지. 단축키와 안내 글이 조금 다르다. */
export const inMacApp = (): boolean => !!window.chrome?.webview && /Macintosh/.test(navigator.userAgent);
