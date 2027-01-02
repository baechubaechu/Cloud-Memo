// 녹음하는 동안 소리를 기기 보관소에 조금씩 적어 둔다. 긴 강의를 녹음하다 앱이 꺼져도, 다음에 켤 때 새 노트로 되살린다.
// 보관소는 암호화되어 있고 "이 기기에 노트 보관"을 켠 기기에만 있다. 잠근 폴더의 노트는 기기에 남기지 않으므로 적지 않는다.

import { api } from "@/lib/offlineApi";
import { offlineStore } from "@/lib/offlineStore";
import { buildAttachmentMarker } from "./editorInsert";

/** 기기 보관소에 두는 이름: rec:<시작한 때>, 소리는 rec:<시작한 때>:<번호> */
export const RECORDING = "rec:";
/** 녹음하는 창이 쥐고 있다. 다른 창이 하고 있는 녹음을 끊긴 것으로 알지 않게 한다. */
const LOCK = "cloud-memo-recording";

/** rescue: 되살릴 때 만들 노트와 첨부의 번호. 미리 정해 두어, 되살리다 끊겨도 두 번 생기지 않는다. */
type Head = { noteId: string; type: string; name: string; rescue: { note: string; file: string } };

export type RecordingBackup = {
  add: (chunk: Blob) => void;
  /** 녹음이 끝났다. saved: 서버로 보냈거나 보낼 것에 넣었다. 아니면 남겨 두고 다음에 켤 때 되살린다. 남겨 둘 수 있으면 true. */
  done: (saved: boolean) => Promise<boolean>;
};

async function base64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let text = "";
  for (let at = 0; at < bytes.length; at += 0x8000) text += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  return btoa(text);
}

export function backUpRecording(noteId: string | undefined, file: { type: string; name: string }): RecordingBackup {
  const key = `${RECORDING}${Date.now()}`;
  let count = 0;
  let free: () => void = () => undefined;
  const held = new Promise<void>((resolve) => (free = resolve));
  void navigator.locks?.request(LOCK, { mode: "shared" }, () => held);
  let writing: Promise<boolean> = (async () => {
    const note = noteId && navigator.locks ? await offlineStore.getNote(noteId) : undefined;
    if (!note) return false;
    const head: Head = { ...file, noteId: note.id, rescue: { note: crypto.randomUUID(), file: crypto.randomUUID() } };
    return offlineStore.setKv(key, head);
  })().catch(() => false);
  return {
    add: (chunk) => {
      const name = `${key}:${String(count++).padStart(6, "0")}`;
      // 하나라도 못 적으면 그 뒤는 적지 않는다. 가운데가 빠진 소리는 못 쓴다.
      writing = writing.then(async (ok) => ok && offlineStore.setKv(name, await base64(chunk))).catch(() => false);
    },
    done: async (saved) => {
      const kept = await writing;
      if (saved || !kept) await offlineStore.deleteKv(key);
      free();
      return kept;
    },
  };
}

/** 끊긴 녹음을 새 노트로 되살린다. 되살린 노트의 제목들을 돌려준다. */
export async function recoverRecordings(token: string): Promise<string[]> {
  if (!offlineStore.isActive() || !navigator.locks) return [];
  return navigator.locks.request(LOCK, { ifAvailable: true }, async (lock) => {
    const made: string[] = [];
    if (!lock) return made;
    const keys = await offlineStore.kvKeys(RECORDING);
    for (const key of keys.filter((name) => !name.slice(RECORDING.length).includes(":"))) {
      const head = await offlineStore.getKv<Head>(key);
      const chunks: Blob[] = [];
      for (const name of keys.filter((other) => other.startsWith(`${key}:`))) {
        const text = await offlineStore.getKv<string>(name);
        if (text === undefined) break;
        chunks.push(new Blob([Uint8Array.from(atob(text), (c) => c.charCodeAt(0))]));
      }
      if (head && chunks.length) {
        const when = new Date(Number(key.slice(RECORDING.length)));
        const day = when.toLocaleString("ko-KR", { month: "long", day: "numeric", hour: "numeric", minute: "2-digit" });
        const origin = await offlineStore.getNote(head.noteId);
        const title = `녹음 (복구) ${day}`;
        const intro = `앱이 꺼지면서 끊긴 녹음입니다. ${origin ? `'${origin.title || "무제"}' 노트에서 녹음하던 것입니다.` : ""}`.trim();
        const marker = buildAttachmentMarker({ id: head.rescue.file, kind: "audio", original_filename: head.name });
        // 어느 쪽이든 실패하면 남겨 두고 다음에 다시 한다.
        const note = await api.createNote(token, { id: head.rescue.note, title, content: `${intro}\n\n${marker}\n`, folder_id: origin?.folder_id ?? null });
        await api.uploadAttachment(token, note.id, new File(chunks, head.name, { type: head.type }), head.rescue.file);
        made.push(title);
      }
      await offlineStore.deleteKv(key);
    }
    return made;
  });
}
