// Windows 앱(desktop/)을 화면에서 내려받는다. 서버에 둔 파일에는 메모 앱 주소가 없으므로, 받을 때 파일 끝에 쪽지를 붙인다:
// 이 주소와, 초대 링크에서 받았으면 그 초대. 앱이 처음 켜질 때 읽는다 (desktop/StartNote.cs). 쪽지는 이 브라우저 안에서
// 붙이므로 초대가 서버 기록에 남지 않는다.

import { saveFile } from "./saveFile";

/** Windows 의 보통 브라우저. 앱 안의 화면이나 폰에서는 아니다. */
export const canInstallWindowsApp = (): boolean => /Windows NT/.test(navigator.userAgent) && !window.chrome?.webview;

export const startNote = (address: string, invite?: string): string =>
  ["", "CloudMemoStart", `address=${address}`, ...(invite ? [`invite=${invite}`] : []), ""].join("\r\n");

export async function downloadWindowsApp(invite?: string): Promise<void> {
  const response = await fetch("/apps/CloudMemo.exe", { cache: "no-cache" });
  if (!response.ok) throw new Error(`앱 파일을 받지 못했습니다 (${response.status}).`);
  await saveFile(
    new Blob([await response.arrayBuffer(), startNote(window.location.origin, invite)], { type: "application/vnd.microsoft.portable-executable" }),
    "CloudMemo.exe",
  );
}
