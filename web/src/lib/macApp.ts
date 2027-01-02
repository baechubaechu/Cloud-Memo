// 맥 앱(mac/)을 화면에서 내려받는다. 서버에 둔 파일에는 메모 앱 주소가 없으므로, 받을 때 앱 안에 쪽지를 하나 넣는다:
// 이 주소와, 초대 링크에서 받았으면 그 초대. 앱이 처음 켜질 때 읽는다 (mac/Sources/StartNote.swift). 쪽지는 이 브라우저 안에서
// 넣으므로 초대가 서버 기록에 남지 않는다.

import { saveFile } from "./saveFile";

/** 맥의 보통 브라우저. 앱 안의 화면이나 아이패드(자기를 맥이라고 한다)에서는 아니다. */
export const canInstallMacApp = (): boolean =>
  /Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints <= 1 && !window.chrome?.webview;

/**
 * 쪽지의 자리. 맥은 앱의 파일이 하나라도 바뀌면 "손상되었다"며 열지 않는데, 이 이름의 파일만은 서명이 보지 않는다
 * (Apple 이 번역 도구용으로 비워 둔 자리). 다른 이름으로 바꾸면 받은 앱이 열리지 않는다.
 */
export const START_NOTE_PATH = "Cloud Memo.app/Contents/Resources/ko.lproj/locversion.plist";

export function startNote(address: string, invite?: string): string {
  const safe = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const entry = (key: string, value: string) => `<key>${key}</key><string>${safe(value)}</string>`;
  return `<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict>${entry("CloudMemoAddress", address)}${invite ? entry("CloudMemoInvite", invite) : ""}</dict></plist>\n`;
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const byte of bytes) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** zip 에 파일 하나를 더한다 (압축하지 않고). 있던 내용은 한 글자도 바꾸지 않는다. */
export function addToZip(zip: Uint8Array, name: string, data: Uint8Array) {
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  // 파일 목록은 맨 뒤에 있고, 그 끝에 목록의 자리가 적혀 있다.
  let end = zip.length - 22;
  while (end >= 0 && view.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) throw new Error("앱 파일이 올바르지 않습니다.");
  const count = view.getUint16(end + 10, true);
  const listSize = view.getUint32(end + 12, true);
  const listAt = view.getUint32(end + 16, true);
  if (count === 0xffff || listAt === 0xffffffff || listAt + listSize > end) throw new Error("앱 파일이 올바르지 않습니다.");

  const nameBytes = new TextEncoder().encode(name);
  const now = new Date();
  const time = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
  const date = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  const crc = crc32(data);
  const fileAt = listAt; // 새 파일은 목록이 있던 자리에 놓고, 목록은 그 뒤로 민다.

  const out = new Uint8Array(end + 30 + nameBytes.length + data.length + 46 + nameBytes.length + 22);
  const put = new DataView(out.buffer);
  let at = 0;
  const bytes = (part: Uint8Array) => { out.set(part, at); at += part.length; };
  const u16 = (value: number) => { put.setUint16(at, value, true); at += 2; };
  const u32 = (value: number) => { put.setUint32(at, value >>> 0, true); at += 4; };
  const fields = () => { u16(0); u16(0); u16(time); u16(date); u32(crc); u32(data.length); u32(data.length); u16(nameBytes.length); u16(0); };

  bytes(zip.subarray(0, listAt));
  u32(0x04034b50); u16(20); fields(); bytes(nameBytes); bytes(data);
  const newListAt = at;
  bytes(zip.subarray(listAt, listAt + listSize));
  // 0x031e: 유닉스에서 만든 파일. 0o100644: 보통 파일, 읽기 권한.
  u32(0x02014b50); u16(0x031e); u16(20); fields(); u16(0); u16(0); u16(0); u32(0o100644 * 0x10000); u32(fileAt); bytes(nameBytes);
  const newListSize = at - newListAt;
  u32(0x06054b50); u16(0); u16(0); u16(count + 1); u16(count + 1); u32(newListSize); u32(newListAt); u16(0);
  return out.subarray(0, at);
}

export async function downloadMacApp(invite?: string): Promise<void> {
  const response = await fetch("/apps/CloudMemo-mac.zip", { cache: "no-cache" });
  if (!response.ok) throw new Error(`앱 파일을 받지 못했습니다 (${response.status}).`);
  const note = new TextEncoder().encode(startNote(window.location.origin, invite));
  const zip = addToZip(new Uint8Array(await response.arrayBuffer()), START_NOTE_PATH, note);
  await saveFile(new Blob([zip], { type: "application/zip" }), "Cloud Memo.zip");
}
