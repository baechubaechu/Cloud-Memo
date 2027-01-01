// 오프라인에서 한 일을 쌓았다가 보내는 규칙 (web/src/lib/offlineApi.ts). 서버와 기기 저장소는 흉내 낸 것을 쓴다.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const ts = require("../web/node_modules/typescript");

class ApiError extends Error {
  constructor(status, message = `HTTP ${status}`) { super(message); this.status = status; }
}
class StaleUnlockError extends ApiError {}
const source = fs.readFileSync(path.join(__dirname, "../web/src/lib/offlineApi.ts"), "utf8");
const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
const clone = (value) => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));

function setup() {
  let time = 1_000_000;
  class FakeDate extends Date {
    constructor(...args) { super(...(args.length ? args : [time])); }
    static now() { return time; }
  }
  // ---------- 기기 ----------
  const notes = new Map(), drafts = new Map(), kv = new Map(), outbox = new Map(), files = new Map(), fileInfo = new Map();
  let nextKey = 1;
  const store = {
    active: true,
    isActive: () => store.active,
    getNote: async (id) => clone(notes.get(id)), putNote: async (n) => void notes.set(n.id, clone(n)),
    deleteNote: async (id) => void notes.delete(id), listNotes: async () => clone([...notes.values()]),
    getDraft: async (id) => clone(drafts.get(id)), putDraft: async (d) => { drafts.set(d.noteId, clone(d)); return true; },
    deleteDraft: async (id) => void drafts.delete(id), listDrafts: async () => clone([...drafts.values()]),
    getKv: async (k) => clone(kv.get(k)), setKv: async (k, v) => void kv.set(k, clone(v)),
    countOutbox: async () => outbox.size,
    putOutbox: async (op, key = nextKey++) => { outbox.set(key, clone(op)); return true; },
    firstOutbox: async () => { const key = Math.min(...outbox.keys()); return outbox.size ? { key, value: clone(outbox.get(key)) } : undefined; },
    listOutbox: async () => [...outbox].sort((a, b) => a[0] - b[0]).map(([key, value]) => ({ key, value: clone(value) })),
    deleteOutbox: async (key) => void outbox.delete(key),
    putFile: async (info, file) => { files.set(info.id, { ...file }); fileInfo.set(info.id, { ...info }); return true; },
    getFile: async (id) => { const f = files.get(id); return f && { name: f.name, blob: new Blob([f.bytes], { type: f.type }) }; },
    listFiles: async () => clone([...fileInfo.values()]), getFileInfo: async (id) => clone(fileInfo.get(id)),
    putFileInfo: async (info) => void fileInfo.set(info.id, { ...info }),
    deleteFile: async (id) => { files.delete(id); fileInfo.delete(id); },
  };
  // ---------- 서버 ----------
  const db = { files: new Map(), notes: new Map(), folders: new Map(), tags: new Map(), daily: null };
  const net = { up: true, loseAnswers: false, fail: null, calls: [] };
  let counter = 0;
  const lock = { token: null };
  const live = (id) => { const n = db.notes.get(id); if (!n || n.deleted_at) throw new ApiError(404); return n; };
  const taken = (title, folder, id) => [...db.notes.values()].some((n) => !n.deleted_at && n.id !== id && n.title === title && n.folder_id === folder);
  const make = (id, title, content, folder_id, tag_ids = []) => {
    const n = { id, title, content, folder_id: folder_id ?? null, tags: tag_ids.map((t) => ({ id: t })), revision: 1, change_seq: ++counter, deleted_at: null, is_favorite: false };
    db.notes.set(id, n);
    return n;
  };
  const handlers = {
    createNote(p) {
      if (db.notes.has(p.id)) return db.notes.get(p.id);
      if (p.folder_id && !db.folders.has(p.folder_id)) throw new ApiError(404);
      let title = p.title;
      if (!title) for (let i = 1; !title; i += 1) { const t = i === 1 ? "무제 노트" : `무제 노트 ${i}`; if (!taken(t, p.folder_id ?? null)) title = t; }
      else if (taken(title, p.folder_id ?? null)) throw new ApiError(409);
      return make(p.id, title, p.content ?? "", p.folder_id, p.tag_ids);
    },
    getNote: (id) => live(id),
    listNotes: () => [...db.notes.values()].filter((n) => !n.deleted_at),
    patchNote(id, body) {
      const n = live(id);
      if (body.title !== undefined && taken(body.title, body.folder_id ?? n.folder_id, id)) throw new ApiError(409);
      let content = body.content;
      if (content !== undefined && body.base_revision !== n.revision) {
        const { base_content: base } = body;
        content = content === base ? n.content : n.content === base ? content : content.startsWith(base) ? n.content + content.slice(base.length) : content;
      }
      if (content !== undefined || body.title !== undefined) n.revision += 1;
      if (content !== undefined) n.content = content;
      for (const k of ["title", "folder_id", "is_favorite", "overlay_strokes"]) if (body[k] !== undefined) n[k] = body[k];
      n.change_seq = ++counter;
      return n;
    },
    moveNotes(ids, folder_id) {
      const moved = [], failed = [];
      for (const id of ids) {
        const n = db.notes.get(id);
        if (!n || n.deleted_at || taken(n.title, folder_id, id)) { failed.push({ id, title: n?.title ?? "", detail: "x" }); continue; }
        Object.assign(n, { folder_id, change_seq: ++counter });
        moved.push(id);
      }
      return { moved, failed, updated_link_note_count: 0 };
    },
    setNoteTags(id, ids) { const n = live(id); n.tags = ids.map((t) => ({ id: t })); return n; },
    deleteNote(id) { const n = live(id); n.deleted_at = "x"; return n; },
    listFolders: () => [...db.folders.values()],
    createFolder(name, parent_id, id) { if (!db.folders.has(id)) db.folders.set(id, { id, name, parent_id: parent_id ?? null }); return db.folders.get(id); },
    patchFolder(id, body) { return Object.assign(db.folders.get(id), body); },
    deleteFolder(id) { if (!db.folders.delete(id)) throw new ApiError(404); for (const n of db.notes.values()) if (n.folder_id === id) n.folder_id = null; return {}; },
    listTags: () => [...db.tags.values()],
    createTag(name, id) { db.tags.set(id, { id, name }); return db.tags.get(id); },
    downloadAttachment: () => null,
    carryDailyTodos: ({ content }) => ({ content: `${content}\n- [ ] 어제 일`, carried: { items: 1 } }),
    createDailyNote(p) {
      if (db.daily) return { created: false, note_id: db.daily };
      db.daily = "server-daily";
      make(db.daily, p.title, p.content, p.folder_id);
      return { created: true, note_id: db.daily };
    },
    uploadAttachment(noteId, file, id) {
      const n = live(noteId);
      if (!db.files.has(id)) { db.files.set(id, noteId); n.attachments = [...(n.attachments ?? []), { id, original_filename: file.name, size_bytes: file.size }]; }
      return { id, original_filename: file.name, kind: "attachment", has_thumbnail: false };
    },
    deleteAttachment(id) { if (!db.files.delete(id)) throw new ApiError(404); return { ok: true }; },
    syncChanges: () => ({ seq: counter, notes: [], deleted: [], meta_changed: false }),
  };
  const server = Object.fromEntries(Object.entries(handlers).map(([name, handle]) => [name, async (_token, ...args) => {
    if (!net.up) throw new TypeError("fetch failed");
    net.calls.push(name);
    if (net.fail?.(name, ...args)) throw new ApiError(net.fail(name, ...args));
    if (name === "downloadAttachment") return new Blob(["x".repeat(net.fileSize ?? 1)]);
    const result = clone(handle(...args));
    if (net.loseAnswers) throw new TypeError("connection lost");
    return result;
  }]));
  const context = {
    exports: {}, File, Blob, crypto: { randomUUID: () => `local-${++counter}` }, Date: FakeDate, console,
    require: (name) => (name.endsWith("/api") ? { ApiError, StaleUnlockError, api: server } : name.endsWith("/folderUnlock") ? { folderUnlockToken: () => lock.token } : { offlineStore: store }),
  };
  vm.runInNewContext(compiled, context);
  const offline = context.exports.createOfflineApi(server, store);
  const events = [];
  offline.subscribe({
    replaced: (localId, note, sent) => events.push(["replaced", localId, note.id, sent]),
    rejected: (message) => events.push(["rejected", message]),
    conflictCopy: (title) => events.push(["copy", title]),
  });
  /** 다시 연결되고 다음 폴링이 돈다. */
  const reconnect = async () => { net.up = true; net.loseAnswers = false; await offline.api.syncChanges("t"); };
  return { api: offline.api, offline, store, notes, drafts, kv, outbox, files, fileInfo, lock, db, net, events, reconnect, wait: (ms) => { time += ms; } };
}

const tests = {
  async "여러 노트 옮기기: 연결되면 한 번에, 끊기면 하나씩 쌓아 두고 다시 보낸다"() {
    const s = setup();
    for (const id of ["a", "b", "c"]) await s.store.putNote(await s.api.createNote("t", { id, title: id }));
    const folder = (await s.api.createFolder("t", "12월")).id;
    s.net.calls.length = 0;
    assert.deepEqual(clone(await s.api.moveNotes("t", ["a", "b"], folder)).moved, ["a", "b"]);
    assert.deepEqual(s.net.calls, ["moveNotes"]);
    // 서버는 옮겼는데 답을 못 받은 때도 두 번 옮겨지거나 사라지지 않는다.
    s.net.loseAnswers = true;
    assert.deepEqual(clone(await s.api.moveNotes("t", ["a", "b", "c"], null)).moved, ["a", "b", "c"]);
    assert.equal(s.outbox.size, 3);
    assert.equal(s.notes.get("c").folder_id, null);
    s.wait(20_000);
    await s.reconnect();
    assert.equal(s.outbox.size, 0);
    for (const id of ["a", "b", "c"]) assert.equal(s.db.notes.get(id).folder_id, null);
    assert.deepEqual(s.events, []);
  },
  async "보관이 꺼져 있으면 서버 요청 그대로"() {
    const s = setup();
    s.store.active = false;
    s.net.up = false;
    await assert.rejects(s.api.createNote("t", { title: "a" }), /fetch failed/);
    assert.equal(s.outbox.size, 0);
  },
  async "새 폴더에 새 노트, 순서대로 한 번만"() {
    const s = setup();
    s.net.up = false;
    const folder = await s.api.createFolder("t", "여행", null);
    const tag = await s.api.createTag("t", "숙소");
    const note = await s.api.createNote("t", { title: "짐", folder_id: folder.id, tag_ids: [tag.id] });
    assert.equal(note.revision, 0);
    assert.equal(s.notes.get(note.id).folder_id, folder.id);
    await assert.rejects(s.api.listNotes("t"), "못 보낸 것이 있으면 서버 목록을 쓰지 않는다");
    // 서버는 받았지만 응답이 끊겼다.
    s.wait(20_000); s.net.up = true; s.net.loseAnswers = true;
    await assert.rejects(s.api.syncChanges("t"));
    await assert.rejects(s.api.syncChanges("t"));
    await s.reconnect();
    assert.equal(s.outbox.size, 0);
    assert.deepEqual([...s.db.notes.values()].map((n) => [n.id, n.title, n.folder_id, n.tags[0].id]), [[note.id, "짐", folder.id, tag.id]]);
    assert.equal(s.db.folders.size, 1);
    assert.deepEqual(s.events, []);
  },
  async "읽기 요청도 쌓인 것을 먼저 보낸다"() {
    const s = setup();
    s.net.up = false;
    await s.api.createNote("t", { title: "a" });
    s.net.up = true; s.wait(20_000);
    assert.equal((await s.api.listNotes("t")).length, 1);
    assert.deepEqual(s.net.calls, ["createNote", "listNotes"]);
  },
  async "서버에 같은 이름이 있으면 노트는 번호, 폴더와 태그는 합친다"() {
    const s = setup();
    s.db.folders.set("F", { id: "F", name: "여행", parent_id: null });
    s.db.tags.set("T", { id: "T", name: "숙소" });
    s.db.notes.set("N", { id: "N", title: "짐", folder_id: "F", content: "", tags: [], revision: 1, deleted_at: null });
    s.net.up = false;
    const folder = await s.api.createFolder("t", "여행", null);
    const tag = await s.api.createTag("t", "숙소");
    const note = await s.api.createNote("t", { title: "짐", folder_id: folder.id });
    await s.api.setNoteTags("t", note.id, [tag.id]);
    await s.reconnect();
    const saved = s.db.notes.get(note.id);
    assert.deepEqual([saved.title, saved.folder_id, saved.tags[0].id], ["짐 2", "F", "T"]);
    assert.equal(s.db.folders.size, 1);
    // 화면이 아직 기기 id 를 들고 있어도 된다.
    assert.equal((await s.api.createNote("t", { title: "b", folder_id: folder.id })).folder_id, "F");
  },
  async "지우기: 그대로면 지우고, 다른 기기가 고쳤으면 남긴다"() {
    const s = setup();
    for (const id of ["a", "b"]) { const n = await s.api.createNote("t", { id, title: id, content: id }); await s.store.putNote(n); }
    s.net.up = false;
    await s.api.deleteNote("t", "a");
    await s.api.deleteNote("t", "b");
    assert.equal(s.notes.size, 0);
    s.db.notes.get("b").revision += 1;
    await s.reconnect();
    assert.ok(s.db.notes.get("a").deleted_at);
    assert.equal(s.db.notes.get("b").deleted_at, null);
    assert.match(s.events[0][1], /'b' 노트는 그 사이 다른 기기에서 고쳐서/);
    assert.equal(s.kv.get("cacheSeq"), null, "기기 사본을 서버와 다시 견준다");
  },
  async "지우기 전에 못 보낸 글을 먼저 보낸다. 이미 지워졌으면 새 노트로 살린다"() {
    const s = setup();
    for (const id of ["a", "b"]) await s.store.putNote(await s.api.createNote("t", { id, title: id, content: "" }));
    s.net.up = false;
    for (const id of ["a", "b"]) {
      await s.store.putDraft({ noteId: id, title: id, content: `${id} 글`, baseRevision: 1, baseTitle: id, baseContent: "" });
      await s.api.deleteNote("t", id);
    }
    assert.equal(s.drafts.size, 0);
    s.db.notes.get("b").deleted_at = "x";
    await s.reconnect();
    assert.equal(s.db.notes.get("a").content, "a 글");
    assert.ok(s.db.notes.get("a").deleted_at);
    const rescued = [...s.db.notes.values()].find((n) => n.title === "b (복구)");
    assert.equal(rescued.content, "b 글");
    assert.equal(s.outbox.size, 0);
  },
  async "본문 저장은 쌓지 않는다"() {
    const s = setup();
    s.net.up = false;
    const note = await s.api.createNote("t", {});
    await assert.rejects(s.api.patchNote("t", note.id, { content: "글", title: "제목" }));
    assert.equal(s.outbox.size, 1);
  },
  async "이름 바꾸기는 못 보낸 초안이 있으면 초안에 싣는다"() {
    const s = setup();
    await s.store.putNote(await s.api.createNote("t", { id: "a", title: "a" }));
    s.net.up = false;
    await s.store.putDraft({ noteId: "a", title: "a", content: "글", baseRevision: 1, baseTitle: "a", baseContent: "" });
    await s.api.patchNote("t", "a", { title: "새 이름" });
    assert.equal(s.drafts.get("a").title, "새 이름");
    assert.equal(s.outbox.size, 0);
  },
  async "그림은 마지막 것만 보낸다"() {
    const s = setup();
    await s.store.putNote(await s.api.createNote("t", { id: "a", title: "a" }));
    s.net.up = false;
    await s.api.patchNote("t", "a", { overlay_strokes: [1] });
    await s.api.patchNote("t", "a", { overlay_strokes: [1, 2] });
    assert.equal(s.outbox.size, 1);
    await s.reconnect();
    assert.deepEqual(s.db.notes.get("a").overlay_strokes, [1, 2]);
  },
  async "오늘 노트: 서버에 이미 있으면 쓴 글만 얹는다"() {
    const s = setup();
    s.net.up = false;
    const base = "# 오늘\n";
    const { later, content } = await s.api.carryDailyTodos("t", { date: "d", content: base });
    assert.equal(later, true);
    const { note_id: localId } = await s.api.createDailyNote("t", { date: "d", title: "오늘", content, folder_id: null }, later);
    await s.store.putDraft({ noteId: localId, title: "오늘", content: `${base}메모`, baseRevision: 0, baseTitle: "오늘", baseContent: base });
    s.db.daily = "server-daily";
    s.db.notes.set("server-daily", { id: "server-daily", title: "오늘", content: `${base}- [ ] 서버가 넣은 일\n`, folder_id: null, tags: [], revision: 3, deleted_at: null });
    await s.reconnect();
    assert.equal(s.db.notes.size, 1);
    assert.equal(s.db.notes.get("server-daily").content, `${base}- [ ] 서버가 넣은 일\n메모`);
    assert.deepEqual(s.events, [["replaced", localId, "server-daily", `${base}메모`]]);
    assert.ok(s.notes.has("server-daily") && !s.notes.has(localId) && s.drafts.size === 0);
    // 늦게 온 저장이 글을 두 번 넣지 않는다.
    await assert.rejects(s.api.patchNote("t", localId, { content: `${base}메모`, base_revision: 0, base_content: base }));
    assert.equal(s.db.notes.get("server-daily").content, `${base}- [ ] 서버가 넣은 일\n메모`);
  },
  async "오늘 노트: 서버에 없으면 못 끝낸 할 일을 넣어 만든다"() {
    const s = setup();
    s.net.up = false;
    await s.api.createDailyNote("t", { date: "d", title: "오늘", content: "# 오늘", folder_id: null }, true);
    await s.reconnect();
    assert.equal(s.db.notes.get("server-daily").content, "# 오늘\n- [ ] 어제 일");
  },
  async "로그인이 풀리면 그대로 두고 알린다"() {
    const s = setup();
    s.net.up = false;
    await s.api.createNote("t", { title: "a" });
    s.net.fail = () => 401;
    s.net.up = true;
    await assert.rejects(s.api.syncChanges("t"), (e) => e.status === 401);
    assert.equal(s.outbox.size, 1);
  },
  async "계속 거절되는 글은 초안으로 남기고 뒤의 것을 보낸다"() {
    const s = setup();
    s.net.up = false;
    const bad = await s.api.createNote("t", { title: "bad", content: "소중한 글" });
    await s.api.createNote("t", { title: "good" });
    s.net.fail = (name, body) => (name === "createNote" && body.title === "bad" ? 500 : 0);
    s.net.up = true;
    for (let i = 0; i < 25; i += 1) await s.api.syncChanges("t").catch(() => {});
    assert.equal(s.outbox.size, 0);
    assert.equal(s.drafts.get(bad.id).content, "소중한 글");
    assert.deepEqual([...s.db.notes.values()].map((n) => n.title), ["good"]);
    assert.equal(s.events.length, 1);
  },
  async "잠근 폴더 안에는 연결 없이 만들거나 옮기지 않는다"() {
    const s = setup();
    await s.store.setKv("folders", [{ id: "secret", name: "s", parent_id: null, locked: true, in_locked: true }, { id: "open", name: "o", parent_id: null, in_locked: false }]);
    await s.store.putNote(await s.api.createNote("t", { id: "a", title: "a" }));
    s.net.up = false;
    for (const folder of ["secret", "secret-child"]) {
      await assert.rejects(s.api.createNote("t", { title: "x", content: "비밀", folder_id: folder }));
      await assert.rejects(s.api.createFolder("t", "x", folder));
      await assert.rejects(s.api.patchNote("t", "a", { folder_id: folder }));
      await assert.rejects(s.api.patchFolder("t", "open", { parent_id: folder }));
      await assert.rejects(s.api.createDailyNote("t", { date: "2026-01-01", title: "d", content: "비밀", folder_id: folder }));
    }
    await assert.rejects(s.api.deleteFolder("t", "secret"));
    assert.equal(s.outbox.size, 0);
    assert.deepEqual([...s.notes.keys()], ["a"]);
  },
  async "그 사이 잠긴 노트의 글은 초안으로 남기고 뒤의 것을 보낸다"() {
    const s = setup();
    await s.store.putNote(await s.api.createNote("t", { id: "a", title: "a", content: "1" }));
    s.net.up = false;
    await s.store.putDraft({ noteId: "a", title: "a", content: "12", baseRevision: 1, baseTitle: "a", baseContent: "1", updatedAt: 0 });
    await s.api.deleteNote("t", "a");
    await s.api.createNote("t", { title: "b" });
    s.net.fail = (name) => (name === "patchNote" || name === "deleteNote" || name === "getNote" ? 423 : 0);
    await s.reconnect();
    assert.equal(s.outbox.size, 0);
    assert.equal(s.drafts.get("a").content, "12");
    assert.deepEqual([...s.db.notes.values()].map((n) => n.title), ["a", "b"]);
  },
  async "폴더를 지우면 안의 노트는 최상위로"() {
    const s = setup();
    await s.api.createFolder("t", "f", null);
    const [folder] = s.db.folders.values();
    await s.store.setKv("folders", [folder, { id: "child", name: "c", parent_id: folder.id }]);
    await s.store.putNote(await s.api.createNote("t", { id: "a", title: "a", folder_id: folder.id }));
    s.net.up = false;
    await s.api.deleteFolder("t", folder.id);
    assert.equal(s.notes.get("a").folder_id, null);
    assert.equal(s.kv.get("folders")[0].parent_id, null);
    await s.reconnect();
    assert.equal(s.db.folders.size, 0);
  },

  async "첨부: 오프라인에서 붙이면 바로 보이고, 노트 다음에 한 번만 올라간다"() {
    const s = setup();
    s.net.up = false;
    const note = await s.api.createNote("t", { title: "a" });
    const att = await s.api.uploadAttachment("t", note.id, new File(["그림"], "a.png", { type: "image/png" }));
    assert.equal(att.kind, "image");
    assert.equal(await (await s.offline.loadFile("t", note.id, att.id)).text(), "그림");
    assert.equal(s.notes.get(note.id).attachments[0].id, att.id);
    s.net.up = true; s.net.loseAnswers = true;
    await s.offline.sendFiles("t");
    await s.reconnect(); await new Promise((r) => setTimeout(r, 5));
    s.wait(60_000);
    await s.offline.sendFiles("t");
    assert.deepEqual([...s.db.files], [[att.id, note.id]]);
    assert.equal(s.fileInfo.get(att.id).queued, false);
  },
  async "첨부: 붙인 노트를 지워도 파일은 먼저 올라간다"() {
    const s = setup();
    await s.store.putNote({ ...(await s.api.createNote("t", { id: "a", title: "a" })), attachments: [] });
    s.net.up = false;
    const att = await s.api.uploadAttachment("t", "a", new File(["x"], "a.txt"));
    await s.api.deleteNote("t", "a");
    await s.reconnect();
    assert.ok(s.db.notes.get("a").deleted_at && s.db.files.has(att.id));
    assert.equal(s.files.size, 0);
    assert.equal(s.db.notes.size, 1);
  },
  async "첨부: 다른 기기가 노트를 지웠으면 새 노트로 살린다"() {
    const s = setup();
    await s.store.putNote({ ...(await s.api.createNote("t", { id: "a", title: "a" })), attachments: [] });
    s.net.up = false;
    const att = await s.api.uploadAttachment("t", "a", new File(["x"], "a[1].txt"));
    s.db.notes.get("a").deleted_at = "x";
    await s.reconnect(); await new Promise((r) => setTimeout(r, 5));
    s.wait(60_000);
    await s.reconnect(); await new Promise((r) => setTimeout(r, 5));
    const rescued = [...s.db.notes.values()].find((n) => !n.deleted_at);
    assert.equal(rescued.content, `[a1.txt](attachment://${att.id})\n`);
    assert.equal(s.db.files.get(att.id), rescued.id);
  },
  async "첨부: 너무 크면 한 번만 알리고 기기에 남긴다. 잠긴 폴더면 열 때 올린다"() {
    const s = setup();
    for (const id of ["a", "b"]) await s.store.putNote({ ...(await s.api.createNote("t", { id, title: id })), attachments: [] });
    s.net.up = false;
    const big = await s.api.uploadAttachment("t", "a", new File(["x"], "big"));
    const locked = await s.api.uploadAttachment("t", "b", new File(["x"], "locked"));
    s.net.fail = (name, noteId) => (name !== "uploadAttachment" ? 0 : noteId === "a" ? 413 : s.lock.token ? 0 : 423);
    await s.reconnect();
    for (let i = 0; i < 3; i += 1) { s.wait(60_000); await s.offline.sendFiles("t"); await new Promise((r) => setTimeout(r, 5)); }
    assert.equal(s.events.length, 1);
    assert.match(s.events[0][1], /'big' 파일을/);
    assert.equal(s.net.calls.filter((name) => name === "uploadAttachment").length, 2);
    assert.ok(s.files.has(big.id));
    s.lock.token = "open";
    await s.offline.sendFiles("t");
    assert.ok(s.db.files.has(locked.id));
  },
  async "첨부: 사본이 없는 노트(잠근 폴더)의 것은 기기에 두지 않는다"() {
    const s = setup();
    assert.ok(await s.offline.loadFile("t", "locked", "f"));
    await new Promise((r) => setTimeout(r, 5));
    assert.equal(s.files.size, 0);
    s.net.up = false;
    await assert.rejects(s.api.uploadAttachment("t", "locked", new File(["x"], "a")));
    assert.equal(s.files.size, 0);
  },
  async "첨부: 미리 받되 한도를 지키고, 못 올린 것은 지우지 않는다"() {
    const s = setup();
    const MB = 1024 * 1024;
    const file = (id, size_bytes) => ({ id, original_filename: id, size_bytes });
    s.notes.set("a", { id: "a", updated_at: "2", attachments: [file("small", 1), file("huge", 11 * MB)] });
    s.notes.set("b", { id: "b", updated_at: "1", attachments: [file("tail", 5 * MB)] });
    s.fileInfo.set("mine", { id: "mine", noteId: "z", size: 297 * MB, used: 0, queued: true });
    s.fileInfo.set("old", { id: "old", noteId: "gone", size: 1, used: 0, queued: false });
    await s.offline.prefetchFiles("t");
    assert.deepEqual([...s.fileInfo.keys()].sort(), ["mine", "small"]);
  },
};

(async () => {
  let failed = 0;
  for (const [name, test] of Object.entries(tests)) {
    try { await test(); } catch (error) { failed += 1; console.error(`FAIL: ${name}\n`, error); }
  }
  if (failed) process.exit(1);
  console.log(`PASS: offline changes queue (${Object.keys(tests).length})`);
})();
