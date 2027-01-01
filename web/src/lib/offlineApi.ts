/**
 * 연결이 없어도 노트 앱으로 쓸 수 있게 `api` 를 감싼 것. 화면 코드는 `@/lib/api` 대신 여기의 `api` 를 쓴다.
 *
 * 기기 보관을 켠 기기에서만 다르게 동작한다 (꺼져 있으면 `@/lib/api` 그대로).
 *  - 노트·폴더·태그를 만들고, 지우고, 옮기고, 이름을 바꾸는 요청이 서버에 닿지 못하면 기기 사본에 먼저
 *    반영하고 순서대로 쌓아 둔다 (outbox). 다시 닿으면 한 순서대로 보낸다.
 *  - 쌓인 것이 남아 있는 동안에는 서버 목록을 읽지 않는다 (읽으면 방금 한 일이 화면에서 사라진다).
 *    그래서 모든 읽기는 쌓인 것을 먼저 보내고, 못 보내면 "닿지 않음"으로 실패한다. 부르는 쪽은 전과
 *    같이 기기 사본을 쓴다.
 *  - 제목·본문 편집은 쌓지 않는다. 노트마다 하나인 초안(offlineStore 의 drafts)이 맡고, 서버가 병합한다.
 *
 *  - 잠근 폴더 안의 것은 기기에 두지 않으므로, 연결 없이 그 안을 바꾸는 일은 쌓지 않고 실패한다.
 *
 *  - 첨부는 따로 올린다 (sendFiles). 큰 파일을 올리는 동안 다른 동기화가 멈추지 않게 하고, 쌓인 것을 다 보낸
 *    뒤에 시작한다. 본 첨부와 최근 노트의 첨부는 FILE_LIMIT 까지 기기에 둔다.
 *
 * 서버에 닿았는데 응답만 잃은 요청도 다시 보낸다. 그래서 새로 만드는 것은 id 를 기기가 정한다.
 */

import { ApiError, StaleUnlockError, api as serverApi, type CarriedTodos, type Folder, type MoveResult, type NoteDetail, type NoteListItem, type Tag } from "@/lib/api";
import { folderUnlockToken } from "@/lib/folderUnlock";
import { offlineStore, type FileInfo, type PendingDraft } from "@/lib/offlineStore";

type ServerApi = typeof serverApi;
type Store = typeof offlineStore;
type NotePatch = Parameters<ServerApi["patchNote"]>[2];
type FolderPatch = Parameters<ServerApi["patchFolder"]>[2];
type DailyPayload = Parameters<ServerApi["createDailyNote"]>[1];
/** 보낼 때 넣을 할 일: 못 끝낸 것까지(true), 날짜나 반복을 적은 것만("dated"), 없음(false). */
type CarryLater = boolean | "dated";

type Op =
  | { kind: "note"; id: string; title: string; autoTitle: boolean; content: string; folder_id: string | null; tag_ids: string[] }
  | { kind: "daily"; id: string; payload: DailyPayload; carryLater: CarryLater }
  | { kind: "patch"; id: string; title: string; body: NotePatch }
  | { kind: "tags"; id: string; title: string; tag_ids: string[] }
  | { kind: "text"; draft: PendingDraft }
  /** revision 은 지울 때 보던 버전. 그 뒤 다른 기기가 고쳤으면 지우지 않는다. null 이면 확인하지 않는다. */
  | { kind: "delete"; id: string; title: string; revision: number | null }
  | { kind: "folder"; id: string; name: string; parent_id: string | null }
  | { kind: "folder-patch"; id: string; name: string; body: FolderPatch }
  | { kind: "folder-delete"; id: string; name: string }
  | { kind: "tag"; id: string; name: string };
type Queued = Op & { failures?: number };

export type OfflineEvents = {
  /** 기기에서 만든 오늘 노트가 서버의 오늘 노트와 합쳐졌다. sent 는 거기까지 보낸 본문. */
  replaced?: (localId: string, note: NoteDetail, sent: string) => void;
  /** 서버가 받지 않아 버린 변경. */
  rejected?: (message: string) => void;
  /** 합치지 못한 본문을 따로 남긴 노트의 제목. */
  conflictCopy?: (title: string) => void;
};

const UNTITLED = "무제 노트";
/** 한 번 닿지 못하면 이 동안은 기다리지 않고 바로 기기 사본을 쓴다 (동기화 폴링이 닿으면 그 전에 풀린다). */
const DOWN_MS = 10_000;
/** 서버가 이만큼 거절하면 그 변경은 줄에서 뺀다. 글이 든 것은 버리지 않고 초안으로 옮긴다. */
const MAX_FAILURES = 20;
/** 이 기기에서만 바뀐 사본. 서버의 어떤 change_seq 와도 달라서 다음에 다시 받는다. */
const LOCAL_SEQ = -1;

/** 기기에 두는 첨부의 전체 크기. 넘으면 오래 안 본 것부터 지운다. */
const FILE_LIMIT = 300 * 1024 * 1024;
/** 이보다 큰 첨부는 미리 받지 않는다 (열어 보면 둔다). */
const PREFETCH_MAX = 10 * 1024 * 1024;
const UPLOAD_RETRY_MS = 30_000;

const nameKey = (name: string) => name.trim().toLowerCase();

/** `이름`, `이름 2`, `이름 3` … 중 비어 있는 것. */
function freeName(wanted: string, taken: Set<string>): string {
  let name = wanted;
  for (let number = 2; taken.has(nameKey(name)); number += 1) name = `${wanted} ${number}`;
  return name;
}

export class Unreachable extends Error {
  constructor() {
    super("서버에 닿지 않음");
  }
}

/** 연결도 없고 기기에도 적지 못했다. */
export class OfflineStorageError extends Error {
  constructor() {
    super("서버에 연결할 수 없고 이 기기에도 저장하지 못했습니다. 기기의 저장 공간을 확인해 주세요.");
  }
}

export function createOfflineApi(server: ServerApi, store: Store) {
  let downUntil = 0;
  let sending: Promise<unknown> = Promise.resolve();
  const listeners = new Set<OfflineEvents>();
  // 같은 브라우저의 다른 탭이 보냈을 때도 화면을 맞춘다.
  const channel = typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel("cloud-memo-outbox");
  if (channel) channel.onmessage = (event: MessageEvent<[string, NoteDetail, string]>) => {
    for (const listener of listeners) listener.replaced?.(...event.data);
  };

  function subscribe(listener: OfflineEvents): () => void {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  }

  /** 닿지 못한 실패면 기억해 둔다. 서버가 답한 실패는 그대로 둔다. */
  function noteFailure(error: unknown): void {
    if (!(error instanceof ApiError)) downUntil = Date.now() + DOWN_MS;
  }

  // ---------- 기기 사본 ----------

  /** 못 보낸 편집까지 반영한 사본. */
  async function localNotes(): Promise<NoteDetail[]> {
    const drafts = new Map((await store.listDrafts()).map((draft) => [draft.noteId, draft]));
    return (await store.listNotes()).map((note) => {
      const draft = drafts.get(note.id);
      return draft
        ? { ...note, title: draft.title, content: draft.content, updated_at: new Date(draft.updatedAt).toISOString() }
        : note;
    });
  }

  async function localFolders(): Promise<Folder[]> {
    return (await store.getKv<Folder[]>("folders")) ?? [];
  }

  async function localTags(): Promise<Tag[]> {
    return (await store.getKv<Tag[]>("tags")) ?? [];
  }

  /** 잠근 폴더와 그 안인지. 안쪽 폴더는 기기의 폴더 목록에 없다 (docs/LOCKED_FOLDERS.md). */
  async function inLocked(folderId: string | null | undefined): Promise<boolean> {
    if (!folderId) return false;
    const folder = (await localFolders()).find((item) => item.id === folderId);
    return !folder || folder.in_locked;
  }

  async function saveLocal(note: NoteDetail): Promise<NoteDetail> {
    const changed = { ...note, change_seq: LOCAL_SEQ, updated_at: new Date().toISOString() };
    await store.putNote(changed);
    return changed;
  }

  async function newLocalNote(id: string, title: string, content: string, folderId: string | null, tagIds: string[]): Promise<NoteDetail> {
    const now = new Date().toISOString();
    return saveLocal({
      id, title, content, folder_id: folderId, note_type: "note", is_favorite: false, is_archived: false,
      created_at: now, updated_at: now, deleted_at: null,
      tags: (await localTags()).filter((tag) => tagIds.includes(tag.id)),
      attachments: [], overlay_strokes: [],
      // 서버의 버전 번호는 1부터다. 0 이면 첫 저장 때 서버가 늘 병합하므로, 서버가 정한 제목이 남는다.
      revision: 0,
      change_seq: LOCAL_SEQ,
      in_locked: false,
    });
  }

  // ---------- 쌓인 것 보내기 ----------

  const isDrawing = (op: Op) => op.kind === "patch" && Object.keys(op.body).join() === "overlay_strokes";

  async function aliases(): Promise<Record<string, string>> {
    return (await store.getKv<Record<string, string>>("aliases")) ?? {};
  }

  /** 기기에서 정한 id 가 서버의 다른 것과 합쳐졌다. 뒤에 쌓인 변경은 보낼 때 이 id 로 바꾼다. */
  async function alias(localId: string, serverId: string): Promise<void> {
    await store.setKv("aliases", { ...(await aliases()), [localId]: serverId });
  }

  /** 기기에서 만든 노트가 서버의 다른 노트와 합쳐졌으면 그 id. */
  async function replacedBy(id: string): Promise<string | undefined> {
    return (await aliases())[id];
  }

  /** 화면이 아직 기기에서 정한 폴더·태그 id 를 들고 있을 수 있다. */
  async function current<T extends string | null | undefined>(id: T): Promise<T> {
    return id ? (((await aliases())[id] as T | undefined) ?? id) : id;
  }

  async function createNumbered(token: string, op: Extract<Op, { kind: "note" }>): Promise<void> {
    const wanted = op.autoTitle ? "" : op.title;
    const input = { id: op.id, content: op.content, folder_id: op.folder_id, tag_ids: op.tag_ids };
    for (let number = 1; ; number += 1) {
      try {
        await server.createNote(token, { ...input, title: number === 1 ? wanted : `${wanted} ${number}` });
        return;
      } catch (error) {
        if (!(error instanceof ApiError)) throw error;
        if (error.status === 409 && wanted && number < 50) continue;
        // 그 사이 폴더가 지워졌다. 글을 버리지 않고 최상위에 만든다.
        if (error.status === 404 && input.folder_id) {
          input.folder_id = null;
          number = 0;
          continue;
        }
        throw error;
      }
    }
  }

  async function patchNumbered(token: string, id: string, body: NotePatch): Promise<void> {
    const wanted = body.title;
    for (let number = 1; ; number += 1) {
      try {
        await server.patchNote(token, id, number === 1 ? body : { ...body, title: `${wanted} ${number}` });
        return;
      } catch (error) {
        if (!(error instanceof ApiError) || error.status !== 409 || !wanted || body.folder_id !== undefined || number >= 50) throw error;
      }
    }
  }

  /**
   * 오늘 노트는 하루에 하나다. 서버가 (없으면 만들어) 정한 노트에, 기기에서 템플릿 뒤로 고친 것만 얹는다.
   * 응답을 잃어 다시 보내도 같은 결과가 된다.
   */
  async function sendDaily(token: string, op: Extract<Op, { kind: "daily" }>, folderId: string | null): Promise<void> {
    const { payload } = op;
    let filled: { content: string; carried: CarriedTodos | null } = payload;
    let serverId: string | null = null;
    try {
      if (op.carryLater) filled = await server.carryDailyTodos(token, { date: payload.date, content: payload.content, carry: op.carryLater !== "dated" });
      serverId = (await server.createDailyNote(token, { ...payload, ...filled, folder_id: folderId })).note_id;
    } catch (error) {
      if (!(error instanceof ApiError) || error.status === 401 || error.status >= 500) throw error;
    }
    if (!serverId) {
      // 그 사이 템플릿이나 폴더가 바뀌어 오늘 노트로는 만들 수 없다. 보통 노트로 남긴다.
      return createNumbered(token, {
        kind: "note", id: op.id, title: payload.title, autoTitle: false, content: payload.content, folder_id: folderId, tag_ids: [],
      });
    }
    const draft = await store.getDraft(op.id);
    const mine = draft?.content ?? payload.content;
    if (mine !== payload.content) {
      const merged = await server.patchNote(token, serverId, {
        content: mine, base_revision: 0, base_title: "", base_content: payload.content,
      });
      if (merged.conflict_copy_title) for (const listener of listeners) listener.conflictCopy?.(merged.conflict_copy_title);
    }
    await alias(op.id, serverId);
    const note = await server.getNote(token, serverId);
    await store.putNote(note);
    await store.deleteNote(op.id);
    await store.deleteDraft(op.id);
    for (const listener of listeners) listener.replaced?.(op.id, note, mine);
    channel?.postMessage([op.id, note, mine]);
  }

  /** 하나를 보낸다. 문장을 돌려주면 보내지 않기로 한 것이다. */
  async function send(token: string, op: Op): Promise<string | void> {
    const known = await aliases();
    const real = <T extends string | null | undefined>(id: T): T => (id && known[id] ? (known[id] as T) : id);
    switch (op.kind) {
      case "note":
        return createNumbered(token, { ...op, folder_id: real(op.folder_id), tag_ids: op.tag_ids.map(real) });
      case "daily":
        return sendDaily(token, op, real(op.payload.folder_id));
      case "patch":
        return patchNumbered(token, real(op.id), "folder_id" in op.body ? { ...op.body, folder_id: real(op.body.folder_id) } : op.body);
      case "tags":
        await server.setNoteTags(token, real(op.id), op.tag_ids.map(real));
        return;
      case "text":
        return patchNumbered(token, real(op.draft.noteId), {
          title: op.draft.title, content: op.draft.content,
          base_revision: op.draft.baseRevision, base_title: op.draft.baseTitle, base_content: op.draft.baseContent,
        });
      case "delete": {
        const id = real(op.id);
        if (op.revision !== null && (await server.getNote(token, id)).revision !== op.revision) {
          return `'${op.title}' 노트는 그 사이 다른 기기에서 고쳐서 지우지 않았습니다.`;
        }
        // 휴지통에서 되살렸을 때 빠진 첨부가 없게, 못 올린 것을 먼저 올린다.
        for (const file of await store.listFiles()) {
          if (file.queued && !file.refused && (await current(file.noteId)) === id && !(await sendFile(token, file))) throw new Unreachable();
        }
        await server.deleteNote(token, id);
        return;
      }
      case "folder": {
        const folders = (await server.listFolders(token)).filter((folder) => !folder.deleted_at);
        const wantedParent = real(op.parent_id);
        const parentId = folders.some((folder) => folder.id === wantedParent) ? wantedParent : null;
        const same = folders.find((folder) => (folder.parent_id ?? null) === parentId && nameKey(folder.name) === nameKey(op.name));
        if (same && same.id !== op.id) return alias(op.id, same.id);
        await server.createFolder(token, op.name, parentId, op.id);
        return;
      }
      case "folder-patch":
        await server.patchFolder(token, real(op.id), "parent_id" in op.body ? { ...op.body, parent_id: real(op.body.parent_id) } : op.body);
        return;
      case "folder-delete":
        await server.deleteFolder(token, real(op.id));
        return;
      case "tag": {
        const same = (await server.listTags(token)).find((tag) => !tag.deleted_at && nameKey(tag.name) === nameKey(op.name));
        if (same && same.id !== op.id) return alias(op.id, same.id);
        await server.createTag(token, op.name, op.id);
      }
    }
  }

  function rejection(op: Op, reason: string): string {
    switch (op.kind) {
      case "patch":
        return `오프라인에서 바꾼 '${op.title}' 노트의 위치나 이름을 서버에 반영하지 못했습니다. ${reason}`;
      case "tags":
        return `오프라인에서 바꾼 '${op.title}' 노트의 태그를 서버에 반영하지 못했습니다. ${reason}`;
      case "delete":
        return `오프라인에서 지운 '${op.title}' 노트를 서버에서 지우지 못했습니다. ${reason}`;
      case "folder":
      case "folder-patch":
      case "folder-delete":
        return `오프라인에서 바꾼 '${op.name}' 폴더를 서버에 반영하지 못했습니다. ${reason}`;
      case "tag":
        return `오프라인에서 만든 '${op.name}' 태그를 서버에 반영하지 못했습니다. ${reason}`;
      default:
        return `오프라인에서 쓴 글을 서버에 반영하지 못했습니다. ${reason}`;
    }
  }

  const holdsText = (op: Op) => op.kind === "note" || op.kind === "daily" || op.kind === "text";

  /** 계속 거절되는 글. 초안은 연결될 때마다 따로 다시 보낸다 (서버에 없는 노트면 새 노트로 살린다). */
  async function keepAsDraft(op: Op): Promise<boolean> {
    if (op.kind === "text") return store.putDraft(op.draft);
    if (op.kind !== "note" && op.kind !== "daily") return true;
    if (await store.getDraft(op.id)) return true;
    const { title, content } = op.kind === "note" ? op : op.payload;
    return store.putDraft({ noteId: op.id, title, content, baseRevision: 0, baseTitle: title, baseContent: "", updatedAt: Date.now() });
  }

  /** 쌓인 것을 순서대로 보낸다. 남은 것이 없으면 true, 닿지 못해 남았으면 false. 401 은 던진다. */
  async function sendAll(token: string): Promise<boolean> {
    for (;;) {
      const first = await store.firstOutbox<Queued>();
      if (!first) return true;
      const { key, value: op } = first;
      if (!op) {
        // 풀 수 없는 것 (깨진 기록). 두면 뒤의 것이 영영 못 간다.
        await store.deleteOutbox(key);
        continue;
      }
      let problem: string | void = undefined;
      try {
        problem = await send(token, op);
      } catch (error) {
        if (!(error instanceof ApiError)) {
          noteFailure(error);
          return false;
        }
        if (error.status === 401) throw error;
        // 보내는 사이 폴더를 다시 잠갔다. 처리됐는지 모르니 다음에 다시 보낸다.
        if (error instanceof StaleUnlockError) return false;
        const failures = (op.failures ?? 0) + 1;
        const gone = error.status === 404;
        // 잠긴 폴더의 글은 다시 보내도 안 된다. 바로 초안으로 옮겨 두면 폴더를 열 때 올라간다.
        const locked = error.status === 423;
        if ((error.status === 429 || error.status >= 500 || (holdsText(op) && !gone && !locked)) && failures < MAX_FAILURES) {
          await store.putOutbox({ ...op, failures }, key);
          downUntil = Date.now() + DOWN_MS;
          return false;
        }
        // 이미 지워진 노트를 또 지우거나 고치려 한 것은 알릴 일이 아니다. 글이 있었으면 살린다.
        if (gone && op.kind === "text") {
          const { title, content } = op.draft;
          await store.putOutbox({ kind: "note", id: crypto.randomUUID(), title: `${title || UNTITLED} (복구)`, autoTitle: false, content, folder_id: null, tag_ids: [] } satisfies Op);
        } else if (!(gone && (op.kind === "delete" || op.kind === "folder-delete"))) {
          // 뒤에 쌓인 것까지 막지 않게 줄에서 빼되, 초안으로 옮기지 못했으면 그대로 둔다.
          if (holdsText(op) && !(await keepAsDraft(op))) return false;
          problem = rejection(op, error.message);
        }
      }
      if (problem) {
        // 기기 사본은 이미 바꿔 두었으니, 사본을 서버와 처음부터 다시 견준다.
        await store.setKv("cacheSeq", null);
        for (const listener of listeners) listener.rejected?.(problem);
      }
      await store.deleteOutbox(key);
    }
  }

  /** 한 번에 하나만 보낸다 (다른 탭과도). */
  function flush(token: string): Promise<boolean> {
    const work = () => sendAll(token);
    const next: Promise<boolean> = sending.then(
      async () => (typeof navigator !== "undefined" && navigator.locks ? await navigator.locks.request("cloud-memo-outbox", work) : await work()),
    );
    sending = next.catch(() => undefined);
    return next;
  }

  /** 서버에 물어봐도 되는 상태로 만든다. 안 되면 던진다. */
  async function ready(token: string): Promise<void> {
    if (Date.now() < downUntil) throw new Unreachable();
    if ((await store.countOutbox()) > 0 && !(await flush(token))) throw new Unreachable();
  }

  // ---------- 첨부 ----------

  let fileRetryAt = 0;
  let sendingFiles = false;
  /** 잠긴 폴더라 못 올린 파일과 그때의 잠금 상태. 폴더를 열기 전에는 다시 보내지 않는다. */
  const heldFiles = new Map<string, string | null>();

  /** 자리를 만든다. 아직 올리지 못한 것은 지우지 않는다. */
  async function makeRoom(size: number): Promise<boolean> {
    const files = await store.listFiles();
    let total = files.reduce((sum, file) => sum + file.size, 0);
    for (const file of files.filter((item) => !item.queued).sort((a, b) => a.used - b.used)) {
      if (total + size <= FILE_LIMIT) break;
      await store.deleteFile(file.id);
      total -= file.size;
    }
    return total + size <= FILE_LIMIT;
  }

  /** 받은 첨부를 기기에 둔다. 기기에 사본이 있는 노트의 것만 (잠근 폴더의 노트는 사본이 없다). */
  async function keepFile(noteId: string, id: string, blob: Blob): Promise<void> {
    if (blob.size > FILE_LIMIT / 4) return;
    const bytes = await blob.arrayBuffer();
    const note = await store.getNote(noteId);
    const attachment = note?.attachments.find((item) => item.id === id);
    if (!attachment || !(await makeRoom(blob.size))) return;
    await store.putFile(
      { id, noteId, size: blob.size, used: Date.now(), queued: false },
      { name: attachment.original_filename, type: blob.type, bytes },
    );
  }

  /** 첨부 원본. 기기에 있으면 그것을, 없으면 받아서 둔다. 어디에도 없으면 null. */
  async function loadFile(token: string, noteId: string | undefined, id: string): Promise<Blob | null> {
    if (store.isActive()) {
      const kept = await store.getFile(id);
      if (kept) {
        const info = await store.getFileInfo(id);
        if (info) await store.putFileInfo({ ...info, used: Date.now() });
        return kept.blob;
      }
    }
    try {
      const blob = await server.downloadAttachment(token, id);
      if (noteId && store.isActive()) void keepFile(noteId, id, blob).catch(() => undefined);
      return blob;
    } catch {
      return null;
    }
  }

  async function uploadAttachment(token: string, noteId: string, file: File): ReturnType<ServerApi["uploadAttachment"]> {
    const id = newId();
    return orQueue(token, async () => server.uploadAttachment(token, await current(noteId), file, id), async () => {
      const note = await store.getNote(noteId);
      if (!note) return null;
      const type = file.type || "application/octet-stream";
      const kind = type.startsWith("image/") ? "image" : type.startsWith("audio/") ? "audio" : "attachment";
      await makeRoom(file.size);
      const info: FileInfo = { id: id!, noteId, size: file.size, used: Date.now(), queued: true };
      if (!(await store.putFile(info, { name: file.name, type, bytes: await file.arrayBuffer() }))) throw new OfflineStorageError();
      await saveLocal({
        ...note,
        attachments: [
          { id: id!, original_filename: file.name, mime_type: type, size_bytes: file.size, kind, has_thumbnail: false, created_at: new Date().toISOString() },
          ...note.attachments,
        ],
      });
      return { op: null, result: { id: id!, original_filename: file.name, kind, has_thumbnail: false } };
    });
  }

  async function deleteAttachment(token: string, id: string): Promise<{ ok: boolean }> {
    const info = store.isActive() ? await store.getFileInfo(id) : undefined;
    if (!info?.queued) {
      const done = await guarded(server.deleteAttachment)(token, id);
      if (info) await store.deleteFile(id);
      return done;
    }
    // 아직 안 올렸다. 올렸는데 답만 못 받았을 수도 있으니 서버에도 말해 본다.
    await store.deleteFile(id);
    const note = await store.getNote(info.noteId);
    if (note) await saveLocal({ ...note, attachments: note.attachments.filter((item) => item.id !== id) });
    void server.deleteAttachment(token, id).catch(() => undefined);
    return { ok: true };
  }

  /** 하나를 올린다. 이번에 더 해 볼 수 있으면 true. */
  async function sendFile(token: string, info: FileInfo): Promise<boolean> {
    const file = await store.getFile(info.id);
    if (!file) {
      await store.deleteFile(info.id);
      return true;
    }
    const noteId = await current(info.noteId);
    try {
      await server.uploadAttachment(token, noteId, new File([file.blob], file.name, { type: file.blob.type }), info.id);
    } catch (error) {
      if (!(error instanceof ApiError) || error instanceof StaleUnlockError) return false;
      if (error.status === 401 || error.status === 429 || error.status >= 500) return false;
      if (error.status === 423) {
        heldFiles.set(info.id, folderUnlockToken());
        return true;
      }
      if (error.status === 404) {
        // 그 사이 노트가 지워졌다. 파일을 버리지 않고 새 노트로 살린다.
        const rescued = crypto.randomUUID();
        const label = file.name.replace(/[[\]]/g, "");
        const mark = file.blob.type.startsWith("image/") ? `![${label}]` : file.blob.type.startsWith("audio/") ? `![audio:${label}]` : `[${label}]`;
        const op: Op = {
          kind: "note", id: rescued, title: `${file.name} (복구)`, autoTitle: false,
          content: `${mark}(attachment://${info.id})\n`, folder_id: null, tag_ids: [],
        };
        if (!(await store.putOutbox(op))) return false;
        await store.putFileInfo({ ...info, noteId: rescued });
        return false;
      }
      await store.putFileInfo({ ...info, refused: true });
      const reason = error.status === 413 ? "서버가 받는 크기보다 큽니다." : error.message;
      for (const listener of listeners) listener.rejected?.(`'${file.name}' 파일을 서버에 올리지 못했습니다. ${reason} 이 기기에서는 계속 볼 수 있습니다.`);
      return true;
    }
    if (await store.getNote(noteId)) await store.putFileInfo({ ...info, noteId, queued: false });
    else await store.deleteFile(info.id);
    return true;
  }

  /** 못 올린 첨부를 하나씩 올린다. 다른 탭이 올리는 중이면 맡겨 둔다. */
  async function sendFiles(token: string): Promise<void> {
    if (!store.isActive() || sendingFiles || Date.now() < fileRetryAt) return;
    sendingFiles = true;
    const work = async () => {
      // 이 첨부가 붙은 노트가 아직 서버에 없을 수 있다.
      if ((await store.countOutbox()) > 0) return;
      const waiting = (await store.listFiles())
        .filter((file) => file.queued && !file.refused && !(heldFiles.has(file.id) && heldFiles.get(file.id) === folderUnlockToken()))
        .sort((a, b) => a.used - b.used);
      for (const file of waiting) {
        if (await sendFile(token, file)) continue;
        fileRetryAt = Date.now() + UPLOAD_RETRY_MS;
        return;
      }
    };
    try {
      if (typeof navigator !== "undefined" && navigator.locks) {
        await navigator.locks.request("cloud-memo-files", { ifAvailable: true }, async (lock) => { if (lock) await work(); });
      } else await work();
    } catch {
      fileRetryAt = Date.now() + UPLOAD_RETRY_MS;
    } finally {
      sendingFiles = false;
    }
  }

  let prefetching = false;
  /** 서버에 없는 파일. 켜져 있는 동안 다시 묻지 않는다. */
  const missingFiles = new Set<string>();

  /** 최근 노트의 첨부부터 한도까지 미리 받는다. 필요 없어진 것은 지운다. 노트 사본을 다 맞춘 뒤에 부른다. */
  async function prefetchFiles(token: string): Promise<void> {
    if (!store.isActive() || prefetching) return;
    prefetching = true;
    try {
      const notes = (await store.listNotes()).sort((a, b) => b.updated_at.localeCompare(a.updated_at));
      const wanted = notes.flatMap((note) => note.attachments.filter((item) => !item.deleted_at).map((item) => ({ noteId: note.id, ...item })));
      const ids = new Set(wanted.map((item) => item.id));
      let total = 0;
      const have = new Set<string>();
      for (const file of await store.listFiles()) {
        if (!file.queued && !ids.has(file.id)) await store.deleteFile(file.id);
        else {
          have.add(file.id);
          total += file.size;
        }
      }
      const connection = typeof navigator === "undefined" ? undefined : (navigator as { connection?: { saveData?: boolean; type?: string } }).connection;
      if (connection?.saveData || connection?.type === "cellular") return;
      for (const item of wanted) {
        if (have.has(item.id) || missingFiles.has(item.id) || item.size_bytes > PREFETCH_MAX || total + item.size_bytes > FILE_LIMIT) continue;
        try {
          await keepFile(item.noteId, item.id, await server.downloadAttachment(token, item.id));
          total += item.size_bytes;
        } catch (error) {
          if (!(error instanceof ApiError) || error.status === 401) return;
          missingFiles.add(item.id);
        }
      }
    } finally {
      prefetching = false;
    }
  }

  // ---------- 감싸기 ----------

  /** 쌓인 것을 보낸 뒤에만 서버에 묻는다. */
  function guarded<A extends unknown[], R>(call: (token: string, ...args: A) => Promise<R>) {
    return async (token: string, ...args: A): Promise<R> => {
      if (!store.isActive()) return call(token, ...args);
      await ready(token);
      try {
        return await call(token, ...args);
      } catch (error) {
        noteFailure(error);
        throw error;
      }
    };
  }

  /** 서버에 닿지 못하면 local 로 기기에 반영하고 쌓는다. local 이 null 이면 기기에서도 할 수 없는 일이다. */
  async function orQueue<R>(token: string, online: () => Promise<R>, local: () => Promise<{ op: Op | null; result: R } | null>): Promise<R> {
    if (!store.isActive()) return online();
    try {
      await ready(token);
      return await online();
    } catch (error) {
      noteFailure(error);
      if (error instanceof ApiError || !store.isActive()) throw error;
      const done = await local();
      if (!done) throw error;
      if (done.op && !(await store.putOutbox(done.op))) throw new OfflineStorageError();
      return done.result;
    }
  }

  const newId = () => (typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : undefined);

  async function createNote(token: string, payload: Parameters<ServerApi["createNote"]>[1]): Promise<NoteDetail> {
    const id = payload.id ?? newId();
    const input = { ...payload, id };
    const online = async () => server.createNote(token, { ...input, folder_id: await current(input.folder_id), tag_ids: await Promise.all((input.tag_ids ?? []).map(current)) });
    return orQueue(token, online, async () => {
      const folderId = payload.folder_id ?? null;
      if (await inLocked(folderId)) return null;
      const wanted = payload.title?.trim() ?? "";
      const taken = new Set((await localNotes()).filter((note) => (note.folder_id ?? null) === folderId).map((note) => nameKey(note.title)));
      const title = freeName(wanted || UNTITLED, taken);
      const content = payload.content ?? "";
      const tagIds = payload.tag_ids ?? [];
      return {
        op: { kind: "note", id: id!, title, autoTitle: !wanted, content, folder_id: folderId, tag_ids: tagIds },
        result: await newLocalNote(id!, title, content, folderId, tagIds),
      };
    });
  }

  /** later 가 있으면 할 일을 아직 넣지 못한 것이다. createDailyNote 에 그대로 넘기면 보낼 때 넣는다. */
  async function carryDailyTodos(
    token: string, payload: Parameters<ServerApi["carryDailyTodos"]>[1],
  ): Promise<{ content: string; carried: CarriedTodos | null; later?: CarryLater }> {
    return orQueue<{ content: string; carried: CarriedTodos | null; later?: CarryLater }>(
      token,
      () => server.carryDailyTodos(token, payload),
      async () => ({ op: null, result: { content: payload.content, carried: null, later: payload.carry === false ? "dated" : true } }),
    );
  }

  async function createDailyNote(token: string, payload: DailyPayload, carryLater: CarryLater = false): Promise<{ created: boolean; note_id: string | null }> {
    const id = newId();
    return orQueue(
      token,
      async () => {
        if (!carryLater) return server.createDailyNote(token, payload);
        const filled = await server.carryDailyTodos(token, { date: payload.date, content: payload.content, carry: carryLater !== "dated" });
        return server.createDailyNote(token, { ...payload, ...filled });
      },
      async () => {
        if (await inLocked(payload.folder_id)) return null;
        await newLocalNote(id!, payload.title, payload.content, payload.folder_id, []);
        return { op: { kind: "daily", id: id!, payload, carryLater }, result: { created: true, note_id: id! } };
      },
    );
  }

  async function patchNote(token: string, id: string, body: NotePatch): Promise<NoteDetail> {
    const online = async () => {
      // 오늘 노트와 합쳐진 노트. 글은 이미 옮겼으므로 여기로 온 저장은 늦은 것이다. 화면이 새 id 로 다시 보낸다.
      if (await replacedBy(id)) throw new Unreachable();
      return server.patchNote(token, id, body.folder_id ? { ...body, folder_id: await current(body.folder_id) } : body);
    };
    return orQueue(token, online, async () => {
      // 본문이 든 저장은 초안이 맡는다.
      if (body.content !== undefined) return null;
      const note = await store.getNote(id);
      if (!note || (await inLocked(body.folder_id))) return null;
      const { title } = body;
      // 병합 기준점과 이름 확정 여부는 본문 저장에만 쓴다.
      const fields: Pick<NotePatch, "folder_id" | "is_favorite" | "is_archived" | "overlay_strokes" | "tag_ids"> = {};
      if (body.folder_id !== undefined) fields.folder_id = body.folder_id;
      if (body.is_favorite !== undefined) fields.is_favorite = body.is_favorite;
      if (body.is_archived !== undefined) fields.is_archived = body.is_archived;
      if (body.overlay_strokes !== undefined) fields.overlay_strokes = body.overlay_strokes;
      if (body.tag_ids !== undefined) fields.tag_ids = body.tag_ids;
      if (await replacedBy(id)) return null;
      const send: NotePatch = { ...fields };
      if (title !== undefined) {
        const draft = await store.getDraft(id);
        // 못 보낸 초안이 있으면 제목도 거기에 실려 간다. 따로 보내면 초안의 옛 제목이 나중에 덮는다.
        if (draft) await store.putDraft({ ...draft, title });
        else send.title = title;
      }
      const { tag_ids: tagIds, ...shown } = fields;
      const updated = await saveLocal({
        ...note, ...shown, ...(title === undefined ? {} : { title }),
        ...(fields.is_archived && !note.is_archived ? { archived_at: new Date().toISOString() } : {}),
        ...(tagIds ? { tags: (await localTags()).filter((tag) => tagIds.includes(tag.id)) } : {}),
      });
      if (Object.keys(send).length === 0) return { op: null, result: updated };
      const op: Op = { kind: "patch", id, title: updated.title, body: send };
      if (isDrawing(op)) {
        // 획을 그을 때마다 그림 전체가 온다. 앞의 것은 필요 없다.
        for (const { key, value } of await store.listOutbox<Op>()) if (value.kind === "patch" && value.id === id && isDrawing(value)) await store.deleteOutbox(key);
      }
      return { op, result: updated };
    });
  }

  /** 닿지 못하면 노트마다 하나씩 쌓는다. 서버는 이미 옮긴 노트를 또 옮겨도 그대로 둔다. */
  async function moveNotes(token: string, ids: string[], folderId: string | null): Promise<MoveResult> {
    if (!store.isActive()) return server.moveNotes(token, ids, folderId);
    try {
      await ready(token);
      // 서버는 바뀐 id 로 답한다. 화면이 아는 id 로 되돌려 준다.
      const shown = new Map(await Promise.all(ids.map(async (id) => [await current(id), id] as const)));
      const result = await server.moveNotes(token, [...shown.keys()], await current(folderId));
      const back = (id: string) => shown.get(id) ?? id;
      return { ...result, moved: result.moved.map(back), failed: result.failed.map((item) => ({ ...item, id: back(item.id) })) };
    } catch (error) {
      noteFailure(error);
      if (error instanceof ApiError || !store.isActive()) throw error;
      const result: MoveResult = { moved: [], failed: [] };
      for (const id of ids) {
        try {
          await patchNote(token, id, { folder_id: folderId });
          result.moved.push(id);
        } catch (reason) {
          // 하나도 못 했으면 까닭(연결 없음, 저장 공간 부족)을 그대로 알린다.
          if (result.moved.length === 0 && id === ids[ids.length - 1]) throw reason;
          result.failed.push({ id, title: (await store.getNote(id))?.title ?? "", detail: "연결된 뒤에 옮길 수 있습니다." });
        }
      }
      return result;
    }
  }

  async function setNoteTags(token: string, id: string, tagIds: string[]): Promise<NoteDetail> {
    return orQueue(token, async () => server.setNoteTags(token, id, await Promise.all(tagIds.map(current))), async () => {
      const note = await store.getNote(id);
      if (!note) return null;
      const updated = await saveLocal({ ...note, tags: (await localTags()).filter((tag) => tagIds.includes(tag.id)) });
      return { op: { kind: "tags", id, title: note.title, tag_ids: tagIds }, result: updated };
    });
  }

  async function deleteNote(token: string, id: string, opts: { permanent?: boolean } = {}): Promise<NoteDetail> {
    return orQueue(token, () => server.deleteNote(token, id, opts), async () => {
      const note = await store.getNote(id);
      if (!note || opts.permanent) return null;
      const draft = await store.getDraft(id);
      // 휴지통에서 되살렸을 때 마지막에 쓴 글이 있게, 못 보낸 편집을 먼저 보낸다.
      if (draft) {
        if (!(await store.putOutbox({ kind: "text", draft } satisfies Op))) return null;
        await store.deleteDraft(id);
      }
      const touched = (await store.listOutbox<Op>()).some(({ value: op }) => ("id" in op ? op.id : op.draft.noteId) === id);
      await store.deleteNote(id);
      return {
        op: { kind: "delete", id, title: draft?.title ?? note.title, revision: touched ? null : note.revision },
        result: { ...note, deleted_at: new Date().toISOString() },
      };
    });
  }

  async function createFolder(token: string, name: string, parentId?: string | null): Promise<Folder> {
    const id = newId();
    return orQueue(token, async () => server.createFolder(token, name, await current(parentId), id), async () => {
      if (await inLocked(parentId)) return null;
      const now = new Date().toISOString();
      const folder: Folder = { id: id!, parent_id: parentId ?? null, name: name.trim(), sort_order: 0, created_at: now, updated_at: now, locked: false, in_locked: false };
      await store.setKv("folders", [...(await localFolders()), folder]);
      return { op: { kind: "folder", id: id!, name: folder.name, parent_id: folder.parent_id }, result: folder };
    });
  }

  async function patchFolder(token: string, id: string, body: FolderPatch): Promise<Folder> {
    return orQueue(token, () => server.patchFolder(token, id, body), async () => {
      const folders = await localFolders();
      const folder = folders.find((item) => item.id === id);
      if (!folder || (await inLocked(body.parent_id))) return null;
      const updated = { ...folder, ...body };
      await store.setKv("folders", folders.map((item) => (item.id === id ? updated : item)));
      return { op: { kind: "folder-patch", id, name: folder.name, body }, result: updated };
    });
  }

  async function deleteFolder(token: string, id: string): Promise<Folder> {
    return orQueue(token, () => server.deleteFolder(token, id), async () => {
      const folders = await localFolders();
      const folder = folders.find((item) => item.id === id);
      if (!folder || folder.in_locked) return null;
      // 서버와 같게: 안에 있던 것은 지우지 않고 최상위로 나온다.
      await store.setKv("folders", folders.filter((item) => item.id !== id).map((item) => (item.parent_id === id ? { ...item, parent_id: null } : item)));
      for (const note of await store.listNotes()) if (note.folder_id === id) await saveLocal({ ...note, folder_id: null });
      return { op: { kind: "folder-delete", id, name: folder.name }, result: folder };
    });
  }

  /** 오프라인에서 만든 폴더일 수 있으니 쌓인 것을 보낸 뒤, 서버가 아는 id 로 잠근다. */
  const setFolderLock = guarded(async (token: string, id: string, locked: boolean) => server.setFolderLock(token, await current(id), locked));

  /** 연결됐을 때만 된다. 쌓인 변경을 먼저 보내야 오프라인에서 옮긴 노트도 빠지지 않는다. */
  const setFolderArchive = guarded(async (token: string, id: string, archived: boolean) => server.setFolderArchive(token, await current(id), archived));

  async function createTag(token: string, name: string): Promise<Tag> {
    const id = newId();
    return orQueue(token, () => server.createTag(token, name, id), async () => {
      const tag: Tag = { id: id!, name: name.trim(), created_at: new Date().toISOString() };
      await store.setKv("tags", [...(await localTags()), tag]);
      return { op: { kind: "tag", id: id!, name: tag.name }, result: tag };
    });
  }

  /** 폴링. 닿지 않는다고 알고 있어도 늘 물어보고, 닿으면 쌓인 것부터 보낸다. */
  async function syncChanges(token: string, since?: number) {
    if (store.isActive()) downUntil = 0;
    const changes = await guarded(server.syncChanges)(token, since);
    void sendFiles(token);
    return changes;
  }

  const getNote = guarded(server.getNote);
  const listNotes = guarded(server.listNotes);
  const listFolders = guarded(server.listFolders);

  /** 서버에 닿지 못하면 기기 사본(못 보낸 편집 포함)을 준다. 사본도 없으면 던진다. */
  async function orCopy<R>(work: () => Promise<R>, copy: () => Promise<R | undefined>): Promise<R> {
    try {
      return await work();
    } catch (error) {
      const found = error instanceof ApiError || !store.isActive() ? undefined : await copy();
      if (found === undefined) throw error;
      return found;
    }
  }

  const getNoteOrCopy = (token: string, id: string): Promise<NoteDetail> =>
    orCopy(() => getNote(token, id), async () => {
      const note = await store.getNote(id);
      const draft = note && (await store.getDraft(id));
      return draft ? { ...note, title: draft.title, content: draft.content } : note;
    });

  const listAllNotesOrCopies = (token: string): Promise<NoteListItem[]> =>
    orCopy(
      async () => (await Promise.all([listNotes(token, { archived: false }), listNotes(token, { archived: true })])).flat(),
      async () => {
        const notes = await localNotes();
        return notes.length > 0 ? notes : undefined;
      },
    );

  /** 열려 있지 않은 노트의 본문을 고친 것을 초안으로 남긴다. 이미 초안이 있으면 그 기준점을 잇는다. */
  async function keepEdit(note: NoteDetail, content: string): Promise<boolean> {
    if (!store.isActive()) return false;
    const draft = await store.getDraft(note.id);
    return store.putDraft({
      ...(draft ?? { noteId: note.id, title: note.title, baseRevision: note.revision, baseTitle: note.title, baseContent: note.content }),
      content, updatedAt: Date.now(),
    });
  }

  return {
    api: {
      ...server,
      createNote, carryDailyTodos, createDailyNote, patchNote, moveNotes, setNoteTags, deleteNote,
      createFolder, patchFolder, deleteFolder, createTag, syncChanges,
      getNote, listNotes, listFolders,
      listTags: guarded(server.listTags),
      listTemplates: guarded(server.listTemplates),
      listShortcuts: guarded(server.listShortcuts),
      searchNotes: guarded(server.searchNotes),
      restoreNote: guarded(server.restoreNote),
      emptyTrash: guarded(server.emptyTrash),
      listVersions: guarded(server.listVersions),
      restoreVersion: guarded(server.restoreVersion),
      uploadAttachment, deleteAttachment,
      syncNotes: guarded(server.syncNotes),
      setFolderLock,
      setFolderArchive,
    },
    getNoteOrCopy,
    listAllNotesOrCopies,
    localNotes,
    replacedBy,
    keepEdit,
    subscribe,
    flush,
    loadFile,
    sendFiles,
    prefetchFiles,
  };
}

const offline = createOfflineApi(serverApi, offlineStore);
export const { api, getNoteOrCopy, listAllNotesOrCopies, localNotes, replacedBy, keepEdit, flush: sendOutbox, subscribe: subscribeOffline, loadFile, sendFiles, prefetchFiles } = offline;
