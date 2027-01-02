// 파일을 기기에 내려받는다. 브라우저에서는 보통의 내려받기이고, 안드로이드 앱(android/) 안에서는 앱이 받아
// 「내려받기」 폴더에 적는다. 앱 안의 화면(WebView)은 blob 주소를 내려받지 못한다.

type AndroidHost = {
  saveBegin: (name: string, type: string) => string;
  saveChunk: (id: string, base64: string) => boolean;
  /** ok 가 false 면 쓰던 파일을 버린다. */
  saveEnd: (id: string, ok: boolean) => boolean;
  /** 상태 표시줄을 화면과 같은 밝기로 맞춘다 (./theme.ts). 옛 버전의 앱에는 없다. */
  setTheme?: (theme: "light" | "dark") => void;
  /** 화면을 켜 두고, 녹음 중이면 화면이 꺼져도 잇는다 (./keepAwake.ts). 옛 버전의 앱에는 없다. */
  keepAwake?: (on: boolean, recording: boolean) => void;
};

declare global {
  interface Window {
    cloudMemoAndroid?: AndroidHost;
  }
}

/** 3의 배수라야 조각마다 base64 가 `=` 없이 끝나 그대로 이어 붙는다. */
const CHUNK = 3 * 256 * 1024;

function base64(bytes: Uint8Array): string {
  let text = "";
  for (let at = 0; at < bytes.length; at += 0x8000) text += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  return btoa(text);
}

export async function saveFile(blob: Blob, name: string): Promise<void> {
  const host = window.cloudMemoAndroid;
  if (!host) {
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = name;
    link.rel = "noopener";
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
    return;
  }
  const failed = new Error("이 기기에 파일을 저장하지 못했습니다.");
  const id = host.saveBegin(name, blob.type || "application/octet-stream");
  if (!id) throw failed;
  try {
    for (let at = 0; at < blob.size; at += CHUNK) {
      const part = new Uint8Array(await blob.slice(at, at + CHUNK).arrayBuffer());
      if (!host.saveChunk(id, base64(part))) throw failed;
    }
  } catch (error) {
    host.saveEnd(id, false);
    throw error;
  }
  if (!host.saveEnd(id, true)) throw failed;
}
