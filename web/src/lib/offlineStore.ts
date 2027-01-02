/**
 * 기기 보관소 (IndexedDB). 원본은 항상 서버이고, 여기는 오프라인용 사본이다.
 *
 * 프라이버시 원칙
 *  - 기본은 꺼짐. 로그인할 때 "이 기기에 노트 보관" 을 켠 기기에서만 무언가를 남긴다.
 *    꺼진 기기에서는 이 모듈의 모든 동작이 아무 일도 하지 않는다 (남의 PC 에 노트가 남지 않는다).
 *  - 남기는 것은 전부 암호화한다 (AES-GCM 256). 키는 비밀번호에서 만든다(PBKDF2).
 *  - 키는 이 브라우저에 기억해 둔다 (꺼낼 수 없는 CryptoKey 를 별도 IndexedDB 에). 그래서 페이지를
 *    새로 열어도 비밀번호를 다시 묻지 않는다. 대가로, 이 기기의 브라우저를 그대로 쓸 수 있는 사람은
 *    사본을 읽을 수 있다 — 로그인 상태인 브라우저가 노트를 볼 수 있는 것과 같은 수준이다.
 *    로그아웃하거나 보관을 끄면 키와 사본을 함께 지운다.
 *  - 데이터는 이 기기 밖으로 나가지 않는다. 오가는 곳은 사용자의 서버뿐이다.
 *
 * 저장소
 *  - notes:  서버에서 내려받은 노트 사본 (암호화).
 *  - drafts: 서버에 아직 닿지 못한 편집과 그 기준점 (암호화).
 *  - outbox: 연결이 없을 때 한 일 (새 노트, 삭제, 이동 등)을 한 순서대로 (암호화). ./offlineApi 가 보낸다.
 *  - files:  첨부 원본 (암호화). fileInfo 는 그 크기와 어느 노트의 것인지, 아직 안 올렸는지 (내용과 이름 없음, 평문).
 *  - kv:     폴더·태그 목록, 사본을 어디까지 받았는지(cacheSeq) (암호화).
 *  - seqs:   노트 id → change_seq. 사본이 낡았는지 비교용 (내용 없음, 평문).
 */

import type { NoteDetail } from "@/lib/api";

export type PendingDraft = {
  noteId: string;
  title: string;
  content: string;
  baseRevision: number;
  baseTitle: string;
  baseContent: string;
  updatedAt: number;
};

export type FileInfo = {
  id: string;
  noteId: string;
  size: number;
  /** 마지막으로 본 때. 자리가 모자라면 오래된 것부터 지운다. */
  used: number;
  /** 아직 서버에 올리지 못했다. 이것이 유일한 원본이므로 올릴 때까지 지우지 않는다. */
  queued: boolean;
  /** 서버가 받지 않았다 (너무 큼 등). 다시 보내지 않고 이 기기에만 둔다. */
  refused?: boolean;
};

type Sealed = { iv: Uint8Array; data: ArrayBuffer };

const DB_NAME = "cloud-memo-offline";
// v4: 암호화 도입. 그 전 버전에서 올라오면 이전(평문) 저장소를 모두 지운다.
// v5: outbox 추가. v4 의 사본과 못 보낸 편집은 그대로 둔다.
// v6: files, fileInfo 추가.
const DB_VERSION = 6;
const FIRST_ENCRYPTED_VERSION = 4;
const DRAFTS = "drafts";
const NOTES = "notes";
const KV = "kv";
const SEQS = "seqs";
const OUTBOX = "outbox";
const FILES = "files";
const FILE_INFO = "fileInfo";

const PREF_KEY = "cloud_memo_keep_on_device";
const SALT_KEY = "cloud_memo_vault_salt";
const CHECK_KEY = "cloud_memo_vault_check";
const CHECK_TEXT = "cloud-memo-vault";
const PBKDF2_ITERATIONS = 600_000;
// 기억해 둔 키는 사본과 다른 DB 에 둔다 (사본 DB 는 버전을 올리면 통째로 비운다).
const KEY_DB_NAME = "cloud-memo-vault-key";
const KEY_STORE = "key";
const KEY_ID = "vault";

let vaultKey: CryptoKey | null = null;
let dbPromise: Promise<IDBDatabase | null> | null = null;
let storageGeneration = 0;

async function lockAndClose(): Promise<void> {
  vaultKey = null;
  storageGeneration += 1;
  const pending = dbPromise;
  dbPromise = null;
  (await pending)?.close();
}

if (typeof window !== "undefined") {
  window.addEventListener("storage", (event) => {
    if (event.key === null || [PREF_KEY, SALT_KEY, CHECK_KEY].includes(event.key)) {
      void lockAndClose();
    }
  });
}

// ---------- 켜기/끄기 · 잠금 ----------

/** 이 브라우저에서 암호화 보관이 가능한가 (HTTPS 또는 localhost 에서만 WebCrypto 가 열린다). */
function isSupported(): boolean {
  return typeof indexedDB !== "undefined" && typeof crypto !== "undefined" && !!crypto.subtle;
}

function keepOnDevice(): boolean {
  try {
    return window.localStorage.getItem(PREF_KEY) === "1";
  } catch {
    return false;
  }
}

function isUnlocked(): boolean {
  return vaultKey !== null;
}

/** 보관이 켜져 있고 잠금도 풀려 있어 실제로 읽고 쓸 수 있는 상태. */
function isActive(): boolean {
  return vaultKey !== null && keepOnDevice();
}

function b64(buf: ArrayBuffer | Uint8Array): string {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}

function unb64(text: string): Uint8Array {
  const s = atob(text);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i += 1) out[i] = s.charCodeAt(i);
  return out;
}

async function deriveKey(password: string, salt: Uint8Array): Promise<CryptoKey> {
  const material = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, [
    "deriveKey",
  ]);
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", salt: salt as BufferSource, iterations: PBKDF2_ITERATIONS, hash: "SHA-256" },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

async function seal(key: CryptoKey, value: unknown): Promise<Sealed> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plain = new TextEncoder().encode(JSON.stringify(value));
  const data = await crypto.subtle.encrypt({ name: "AES-GCM", iv: iv as BufferSource }, key, plain);
  return { iv, data };
}

async function unseal<T>(key: CryptoKey, sealed: Sealed | undefined): Promise<T | undefined> {
  if (!sealed || !sealed.iv || !sealed.data) return undefined;
  try {
    const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: sealed.iv as BufferSource }, key, sealed.data);
    return JSON.parse(new TextDecoder().decode(plain)) as T;
  } catch {
    return undefined;
  }
}

// ---------- 기억해 둔 키 ----------

function openKeyDb(): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    if (typeof indexedDB === "undefined") {
      resolve(null);
      return;
    }
    const timer = window.setTimeout(() => resolve(null), 3000);
    try {
      const req = indexedDB.open(KEY_DB_NAME, 1);
      req.onupgradeneeded = () => {
        req.result.createObjectStore(KEY_STORE);
      };
      req.onsuccess = () => {
        window.clearTimeout(timer);
        resolve(req.result);
      };
      req.onerror = () => {
        window.clearTimeout(timer);
        resolve(null);
      };
    } catch {
      window.clearTimeout(timer);
      resolve(null);
    }
  });
}

/** 키를 이 브라우저에 기억한다. 실패해도 괜찮다 (다음에 비밀번호를 한 번 더 물을 뿐이다). */
async function rememberKey(key: CryptoKey): Promise<void> {
  const db = await openKeyDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(KEY_STORE, "readwrite");
      tx.objectStore(KEY_STORE).put(key, KEY_ID);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
  db.close();
}

async function forgetKey(): Promise<void> {
  const db = await openKeyDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(KEY_STORE, "readwrite");
      tx.objectStore(KEY_STORE).delete(KEY_ID);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
  db.close();
}

async function keyOpensVault(key: CryptoKey): Promise<boolean> {
  const checkText = window.localStorage.getItem(CHECK_KEY);
  if (!checkText) return false;
  const parsed = JSON.parse(checkText) as { iv: string; data: string };
  const got = await unseal<string>(key, {
    iv: unb64(parsed.iv),
    data: unb64(parsed.data).buffer as ArrayBuffer,
  });
  return got === CHECK_TEXT;
}

/**
 * 기억해 둔 키로 보관소를 연다 (비밀번호 없이). 앱이 뜰 때 한 번 부른다.
 * 키가 없거나 지금 보관소와 맞지 않으면 false — 그때는 비밀번호로 `unlock` 해야 한다.
 */
async function restore(): Promise<boolean> {
  if (vaultKey) return true;
  if (!isSupported() || !keepOnDevice()) return false;
  try {
    const db = await openKeyDb();
    if (!db) return false;
    const key = await new Promise<CryptoKey | undefined>((resolve) => {
      try {
        const req = db.transaction(KEY_STORE, "readonly").objectStore(KEY_STORE).get(KEY_ID);
        req.onsuccess = () => resolve(req.result as CryptoKey | undefined);
        req.onerror = () => resolve(undefined);
      } catch {
        resolve(undefined);
      }
    });
    db.close();
    if (!key || !(await keyOpensVault(key)) || !keepOnDevice()) return false;
    vaultKey = key;
    return true;
  } catch {
    return false;
  }
}

/**
 * 비밀번호로 보관소 잠금을 푼다.
 * - `serverVerified`: 방금 서버가 이 비밀번호를 확인해 줬는가. 그런데도 기존 보관소가
 *   안 열리면 비밀번호가 바뀐 것이므로, 옛 보관소를 지우고 새로 만든다.
 * - 서버 확인 없이(오프라인) 풀 때 안 열리면 "wrong" 을 돌려준다.
 */
async function unlock(password: string, serverVerified: boolean): Promise<"ok" | "wrong" | "unsupported"> {
  if (!isSupported()) return "unsupported";
  try {
    const saltText = window.localStorage.getItem(SALT_KEY);
    const checkText = window.localStorage.getItem(CHECK_KEY);
    if (saltText && checkText) {
      const key = await deriveKey(password, unb64(saltText));
      const parsed = JSON.parse(checkText) as { iv: string; data: string };
      const got = await unseal<string>(key, {
        iv: unb64(parsed.iv),
        data: unb64(parsed.data).buffer as ArrayBuffer,
      });
      if (got === CHECK_TEXT) {
        vaultKey = key;
        await rememberKey(key);
        return "ok";
      }
      if (!serverVerified) return "wrong";
      await wipeAll();
    }
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const key = await deriveKey(password, salt);
    const check = await seal(key, CHECK_TEXT);
    window.localStorage.setItem(SALT_KEY, b64(salt));
    window.localStorage.setItem(CHECK_KEY, JSON.stringify({ iv: b64(check.iv), data: b64(check.data) }));
    vaultKey = key;
    await rememberKey(key);
    return "ok";
  } catch {
    return "unsupported";
  }
}

/** 이 기기에 보관할지 설정한다. 끄면 남아 있던 것을 전부 지운다. */
async function setKeepOnDevice(keep: boolean): Promise<void> {
  if (keep) {
    window.localStorage.setItem(PREF_KEY, "1");
  } else {
    window.localStorage.removeItem(PREF_KEY);
    await wipeAll();
  }
}

/** 사본·초안·키 재료를 이 기기에서 전부 지운다 (로그아웃, 보관 끄기). */
async function wipeAll(): Promise<void> {
  await lockAndClose();
  await forgetKey();
  try {
    window.localStorage.removeItem(SALT_KEY);
    window.localStorage.removeItem(CHECK_KEY);
  } catch {
    /* noop */
  }
  if (typeof indexedDB === "undefined") return;
  await new Promise<void>((resolve, reject) => {
    const timer = window.setTimeout(() => {
      reject(new Error("기기 보관소 삭제가 지연되고 있습니다. 다른 탭을 닫고 다시 시도해 주세요."));
    }, 5000);
    try {
      const req = indexedDB.deleteDatabase(DB_NAME);
      req.onsuccess = () => {
        window.clearTimeout(timer);
        resolve();
      };
      req.onerror = () => {
        window.clearTimeout(timer);
        reject(req.error);
      };
      // Other tabs close their connection in onversionchange; wait for actual deletion.
    } catch (error) {
      window.clearTimeout(timer);
      reject(error);
    }
  });
}

/**
 * 보관이 꺼진 기기에 예전에 남은 것이 있으면 지운다 (암호화 이전 버전이 남긴 평문 사본 포함).
 * 앱이 뜰 때마다 불러도 된다.
 */
async function purgeIfDisabled(): Promise<void> {
  if (keepOnDevice()) return;
  await wipeAll();
}

// ---------- IndexedDB ----------

function openDb(): Promise<IDBDatabase | null> {
  if (dbPromise) return dbPromise;
  const generation = storageGeneration;
  dbPromise = new Promise((resolve) => {
    if (typeof indexedDB === "undefined") {
      resolve(null);
      return;
    }
    let expired = false;
    const timer = window.setTimeout(() => {
      expired = true;
      resolve(null);
    }, 5000);
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = (event) => {
        const db = req.result;
        if (event.oldVersion < FIRST_ENCRYPTED_VERSION) {
          // 이전 버전은 평문이었다. 남기지 않고 새로 만든다.
          for (const name of Array.from(db.objectStoreNames)) db.deleteObjectStore(name);
          db.createObjectStore(DRAFTS);
          db.createObjectStore(NOTES);
          db.createObjectStore(KV);
          db.createObjectStore(SEQS);
        }
        // 키는 넣은 순서대로 커진다 — 보내는 순서가 된다.
        if (!db.objectStoreNames.contains(OUTBOX)) db.createObjectStore(OUTBOX, { autoIncrement: true });
        db.createObjectStore(FILES);
        db.createObjectStore(FILE_INFO, { keyPath: "id" });
      };
      req.onsuccess = () => {
        window.clearTimeout(timer);
        const db = req.result;
        if (expired || generation !== storageGeneration) {
          db.close();
          resolve(null);
          return;
        }
        db.onversionchange = () => {
          db.close();
          void lockAndClose();
        };
        resolve(db);
      };
      req.onerror = () => {
        window.clearTimeout(timer);
        resolve(null);
      };
    } catch {
      window.clearTimeout(timer);
      resolve(null);
    }
  });
  const pending = dbPromise;
  void pending.then((db) => {
    if (!db && dbPromise === pending) dbPromise = null;
  });
  return pending;
}

async function run<T>(
  storeName: string,
  mode: IDBTransactionMode,
  fn: (store: IDBObjectStore) => IDBRequest<T>,
  fallback: T,
): Promise<T> {
  if (!isActive()) return fallback;
  const db = await openDb();
  if (!db) return fallback;
  return new Promise((resolve) => {
    try {
      const req = fn(db.transaction(storeName, mode).objectStore(storeName));
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(fallback);
    } catch {
      resolve(fallback);
    }
  });
}

async function putSealed(storeName: string, key: IDBValidKey | undefined, value: unknown): Promise<boolean> {
  const k = vaultKey;
  if (!k || !isActive()) return false;
  try {
    const sealed = await seal(k, value);
    const db = await openDb();
    if (!db || k !== vaultKey || !isActive()) return false;
    return await new Promise<boolean>((resolve) => {
      const tx = db.transaction(storeName, "readwrite");
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
      tx.onabort = () => resolve(false);
      tx.objectStore(storeName).put(sealed, key);
    });
  } catch {
    return false;
  }
}

async function getSealed<T>(storeName: string, key: IDBValidKey): Promise<T | undefined> {
  const k = vaultKey;
  if (!k) return undefined;
  const sealed = await run<Sealed | undefined>(storeName, "readonly", (s) => s.get(key), undefined);
  return unseal<T>(k, sealed);
}

async function getAllSealed<T>(storeName: string): Promise<T[]> {
  const k = vaultKey;
  if (!k) return [];
  const rows = await run<Sealed[]>(storeName, "readonly", (s) => s.getAll(), []);
  const out: T[] = [];
  for (const row of rows) {
    const value = await unseal<T>(k, row);
    if (value !== undefined) out.push(value);
  }
  return out;
}

// ---------- 못 보낸 것 ----------

const unsentListeners = new Set<() => void>();

/** 못 보낸 편집이나 변경이 늘거나 줄 때 부른다. 돌려주는 함수로 그만 듣는다. */
function onUnsentChange(listener: () => void): () => void {
  unsentListeners.add(listener);
  return () => void unsentListeners.delete(listener);
}

function unsentChanged(): void {
  for (const listener of unsentListeners) listener();
}

/** 아직 서버에 보내지 못한 편집과 변경의 수. */
async function countUnsent(): Promise<number> {
  const drafts = await run<number>(DRAFTS, "readonly", (s) => s.count(), 0);
  const files = (await listFiles()).filter((file) => file.queued).length;
  return drafts + files + (await countOutbox());
}

/** 잠긴 보관소에 남은 못 보낸 편집과 변경의 수. 내용을 풀지 않고 센다 (다른 계정으로 바꾸기 전에 묻는 용도). */
async function countUnsentLocked(): Promise<number> {
  if (!keepOnDevice()) return 0;
  const db = await openDb();
  if (!db) return 0;
  const ask = <T>(name: string, fn: (store: IDBObjectStore) => IDBRequest<T>) =>
    new Promise<T>((resolve, reject) => {
      const req = fn(db.transaction(name, "readonly").objectStore(name));
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  const files = await ask<FileInfo[]>(FILE_INFO, (s) => s.getAll());
  return (await ask(DRAFTS, (s) => s.count())) + (await ask(OUTBOX, (s) => s.count())) + files.filter((file) => file.queued).length;
}

async function countOutbox(): Promise<number> {
  return run<number>(OUTBOX, "readonly", (s) => s.count(), 0);
}

/** 맨 뒤에 넣는다. key 를 주면 그 자리의 것을 바꾼다. 실제로 적혔을 때만 true. */
async function putOutbox(op: unknown, key?: number): Promise<boolean> {
  const stored = await putSealed(OUTBOX, key, op);
  unsentChanged();
  return stored;
}

/** 가장 먼저 한 일. 풀 수 없는 것도 value 없이 돌려준다 (없는 것과 다르다). */
async function firstOutbox<T>(): Promise<{ key: number; value: T | undefined } | undefined> {
  const keys = await run<IDBValidKey[]>(OUTBOX, "readonly", (s) => s.getAllKeys(undefined, 1), []);
  if (keys.length === 0) return undefined;
  const key = keys[0] as number;
  return { key, value: await getSealed<T>(OUTBOX, key) };
}

async function listOutbox<T>(): Promise<{ key: number; value: T }[]> {
  const keys = await run<IDBValidKey[]>(OUTBOX, "readonly", (s) => s.getAllKeys(), []);
  const out: { key: number; value: T }[] = [];
  for (const key of keys as number[]) {
    const value = await getSealed<T>(OUTBOX, key);
    if (value !== undefined) out.push({ key, value });
  }
  return out;
}

async function deleteOutbox(key: number): Promise<void> {
  await run<undefined>(OUTBOX, "readwrite", (s) => s.delete(key), undefined);
  unsentChanged();
}

// ---------- drafts ----------

async function putDraft(draft: PendingDraft): Promise<boolean> {
  const stored = await putSealed(DRAFTS, draft.noteId, draft);
  unsentChanged();
  return stored;
}

async function getDraft(noteId: string): Promise<PendingDraft | undefined> {
  return getSealed<PendingDraft>(DRAFTS, noteId);
}

async function deleteDraft(noteId: string): Promise<void> {
  await run<undefined>(DRAFTS, "readwrite", (s) => s.delete(noteId), undefined);
  unsentChanged();
}

async function listDrafts(): Promise<PendingDraft[]> {
  return getAllSealed<PendingDraft>(DRAFTS);
}

// ---------- 노트 사본 ----------

async function putNote(note: NoteDetail): Promise<void> {
  // 잠근 폴더의 노트는 기기에 두지 않는다. 사본의 키를 이 브라우저가 기억하고 있어 비밀번호 없이 읽힌다.
  if (note.in_locked) return deleteNote(note.id);
  const k = vaultKey;
  if (!k || !isActive()) return;
  const sealed = await seal(k, note);
  const db = await openDb();
  if (!db || k !== vaultKey || !isActive()) return;
  // 사본과 버전 번호를 한 트랜잭션으로 쓴다 (둘이 어긋나면 낡은 사본을 최신으로 착각한다).
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction([NOTES, SEQS], "readwrite");
      tx.objectStore(NOTES).put(sealed, note.id);
      tx.objectStore(SEQS).put(note.change_seq, note.id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
}

async function getNote(id: string): Promise<NoteDetail | undefined> {
  return getSealed<NoteDetail>(NOTES, id);
}

async function deleteNote(id: string): Promise<void> {
  await run<undefined>(NOTES, "readwrite", (s) => s.delete(id), undefined);
  await run<undefined>(SEQS, "readwrite", (s) => s.delete(id), undefined);
  for (const file of await listFiles()) if (file.noteId === id && !file.queued) await deleteFile(file.id);
}

async function listNotes(): Promise<NoteDetail[]> {
  return getAllSealed<NoteDetail>(NOTES);
}

/** 사본마다의 change_seq (본문은 읽지도 풀지도 않는다). */
async function noteSeqs(): Promise<Map<string, number>> {
  const keys = await run<IDBValidKey[]>(SEQS, "readonly", (s) => s.getAllKeys(), []);
  const values = await run<number[]>(SEQS, "readonly", (s) => s.getAll(), []);
  const out = new Map<string, number>();
  keys.forEach((key, i) => out.set(String(key), values[i]));
  return out;
}

// ---------- 첨부 ----------

type SealedFile = { head: Sealed; iv: Uint8Array; data: ArrayBuffer };

async function putFile(info: FileInfo, file: { name: string; type: string; bytes: ArrayBuffer }): Promise<boolean> {
  const k = vaultKey;
  if (!k || !isActive()) return false;
  try {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const data = await crypto.subtle.encrypt({ name: "AES-GCM", iv: iv as BufferSource }, k, file.bytes);
    const row: SealedFile = { head: await seal(k, { name: file.name, type: file.type }), iv, data };
    const db = await openDb();
    if (!db || k !== vaultKey || !isActive()) return false;
    const stored = await new Promise<boolean>((resolve) => {
      const tx = db.transaction([FILES, FILE_INFO], "readwrite");
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
      tx.onabort = () => resolve(false);
      tx.objectStore(FILES).put(row, info.id);
      tx.objectStore(FILE_INFO).put(info);
    });
    unsentChanged();
    return stored;
  } catch {
    return false;
  }
}

async function getFile(id: string): Promise<{ name: string; blob: Blob } | undefined> {
  const k = vaultKey;
  const row = await run<SealedFile | undefined>(FILES, "readonly", (s) => s.get(id), undefined);
  if (!k || !row) return undefined;
  const head = await unseal<{ name: string; type: string }>(k, row.head);
  if (!head) return undefined;
  try {
    const bytes = await crypto.subtle.decrypt({ name: "AES-GCM", iv: row.iv as BufferSource }, k, row.data);
    return { name: head.name, blob: new Blob([bytes], { type: head.type }) };
  } catch {
    return undefined;
  }
}

async function listFiles(): Promise<FileInfo[]> {
  return run<FileInfo[]>(FILE_INFO, "readonly", (s) => s.getAll(), []);
}

async function getFileInfo(id: string): Promise<FileInfo | undefined> {
  return run<FileInfo | undefined>(FILE_INFO, "readonly", (s) => s.get(id), undefined);
}

async function putFileInfo(info: FileInfo): Promise<void> {
  await run<IDBValidKey>(FILE_INFO, "readwrite", (s) => s.put(info), info.id);
  unsentChanged();
}

async function deleteFile(id: string): Promise<void> {
  await run<undefined>(FILES, "readwrite", (s) => s.delete(id), undefined);
  await run<undefined>(FILE_INFO, "readwrite", (s) => s.delete(id), undefined);
  unsentChanged();
}

// ---------- kv ----------

async function setKv(key: string, value: unknown): Promise<boolean> {
  return putSealed(KV, key, value);
}

/** 이름이 prefix 로 시작하는 것을 모두 지운다. */
async function deleteKv(prefix: string): Promise<void> {
  await run<undefined>(KV, "readwrite", (s) => s.delete(IDBKeyRange.bound(prefix, `${prefix}\uffff`)), undefined);
}

/** 이름이 prefix 로 시작하는 것들의 이름. */
async function kvKeys(prefix: string): Promise<string[]> {
  return (await run<IDBValidKey[]>(KV, "readonly", (s) => s.getAllKeys(IDBKeyRange.bound(prefix, `${prefix}\uffff`)), [])).map(String);
}

async function getKv<T>(key: string): Promise<T | undefined> {
  return getSealed<T>(KV, key);
}

/**
 * 브라우저가 디스크가 부족할 때 이 사이트의 저장소를 지우지 않도록 요청한다.
 * 거절돼도 동작에는 문제없다 (원본은 서버에 있다).
 */
async function requestPersistence(): Promise<boolean> {
  if (!isActive()) return false;
  try {
    if (typeof navigator === "undefined" || !navigator.storage?.persist) return false;
    if (await navigator.storage.persisted()) return true;
    return await navigator.storage.persist();
  } catch {
    return false;
  }
}

export const offlineStore = {
  onUnsentChange,
  countUnsent,
  countUnsentLocked,
  countOutbox,
  putOutbox,
  firstOutbox,
  listOutbox,
  deleteOutbox,
  putFile,
  getFile,
  listFiles,
  getFileInfo,
  putFileInfo,
  deleteFile,
  isSupported,
  keepOnDevice,
  setKeepOnDevice,
  isUnlocked,
  isActive,
  unlock,
  restore,
  wipeAll,
  purgeIfDisabled,
  putDraft,
  getDraft,
  deleteDraft,
  listDrafts,
  putNote,
  getNote,
  deleteNote,
  listNotes,
  noteSeqs,
  requestPersistence,
  setKv,
  getKv,
  deleteKv,
  kvKeys,
};
