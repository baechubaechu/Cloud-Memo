// 녹음을 글로 바꾸기를 진짜 브라우저와 진짜 모델로 써 본다. API 와 웹이 떠 있어야 하고, 시험용 DB 에서만 돌린다.
//   node web/fetch-stt.mjs && bash scripts/dev-linux.sh up && node scripts/test_transcribe_browser.cjs [이름 일부]
// 소리: scripts/fixtures/korean_speech.webm (FLEURS, CC BY 4.0) "히브리 가족의 삶은 거의 야외에서 이루어졌습니다."
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { chromium } = require("../web/node_modules/playwright");

const WEB = process.env.WEB_URL || "http://localhost:3000";
const API = process.env.API_URL || "http://localhost:8000";
const PASSWORD = process.env.INITIAL_USER_PASSWORD || "1234";
const only = process.argv[2];
const SPEECH = fs.readFileSync(path.join(__dirname, "fixtures/korean_speech.webm"));
const HEARD = /가족의 삶은 거의 야외에서 이루어졌습니다/;
const made = [];
let token;
let browser;
let speech48k;

async function api(url, options = {}) {
  const res = await fetch(`${API}/api${url}`, {
    ...options,
    headers: { Authorization: `Bearer ${token}`, ...(typeof options.body === "string" ? { "Content-Type": "application/json" } : {}) },
  });
  if (!res.ok) throw new Error(`${url}: ${res.status} ${await res.text()}`);
  return res.json();
}

async function audioNote(name, bytes = SPEECH, type = "audio/webm") {
  const note = await api("/notes", { method: "POST", body: JSON.stringify({ title: `ZZSTT ${Date.now()} ${name}`, content: "" }) });
  made.push(note.id);
  const form = new FormData();
  form.append("file", new Blob([bytes], { type }), "recording-2027-01-01T00-00-00-000Z.webm");
  const res = await fetch(`${API}/api/notes/${note.id}/attachments`, { method: "POST", headers: { Authorization: `Bearer ${token}` }, body: form });
  const marker = `![audio:recording-2027-01-01T00-00-00-000Z.webm](attachment://${(await res.json()).id})`;
  await api(`/notes/${note.id}`, { method: "PATCH", body: JSON.stringify({ content: `위\n${marker}\n아래` }) });
  return { ...note, marker };
}

async function open(note, { viewport = { width: 1300, height: 900 }, context } = {}) {
  context ??= await browser.newContext({ viewport, locale: "ko-KR", permissions: ["microphone"] });
  await context.addInitScript((t) => localStorage.setItem("cloud_memo_token", t), token);
  const page = await context.newPage();
  await page.goto(`${WEB}/memo?note=${note.id}`);
  await page.waitForFunction((title) => document.querySelector(".memo-title-input")?.value === title && document.querySelector(".cm-content"), note.title, { timeout: 60000 });
  const doc = () => page.evaluate(() => document.querySelector(".cm-content").cmTile.view.state.doc.toString());
  const waitDoc = (pattern) =>
    page.waitForFunction((source) => new RegExp(source).test(document.querySelector(".cm-content")?.cmTile.view.state.doc.toString() ?? ""), pattern.source, { timeout: 60000 });
  return { page, context, doc, waitDoc, button: page.locator(".memo-transcribe") };
}

/** "이 기기에 노트 보관"을 켠 기기. 하다 만 것과 녹음은 이때만 기기에 남는다. */
async function keepingDevice() {
  const context = await browser.newContext({ viewport: { width: 1300, height: 900 }, locale: "ko-KR", permissions: ["microphone"] });
  const page = await context.newPage();
  await page.goto(`${WEB}/login`);
  await page.fill('input[type="password"]', PASSWORD);
  const keep = page.getByLabel(/보관/);
  if (!(await keep.isChecked())) await keep.check();
  await page.click('button[type="submit"]');
  await page.waitForURL(/\/memo/, { timeout: 60000 });
  await page.waitForTimeout(3000);
  await page.close();
  return context;
}

/** 말소리 하나를 간격을 두고 되풀이한 긴 소리 (16kHz wav) */
function longSpeech(times) {
  const gap = new Int16Array(16000);
  const one = Int16Array.from({ length: Math.floor(speech48k.length / 3) }, (_, i) => speech48k[i * 3]);
  const all = new Int16Array(times * (one.length + gap.length));
  for (let i = 0; i < times; i += 1) all.set(one, i * (one.length + gap.length));
  return wavFile(Buffer.from(all.buffer), 16000);
}

function wavFile(pcm, rate) {
  const head = Buffer.alloc(44);
  head.write("RIFF", 0); head.writeUInt32LE(36 + pcm.length, 4); head.write("WAVEfmt ", 8); head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22); head.writeUInt32LE(rate, 24); head.writeUInt32LE(rate * 2, 28);
  head.writeUInt16LE(2, 32); head.writeUInt16LE(16, 34); head.write("data", 36); head.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([head, pcm]);
}

const tests = {};

tests["긴 녹음은 나눠서 바꾸고, 껐다 켜도 하던 데부터 잇는다"] = async () => {
  const context = await keepingDevice();
  const times = 40;
  const bytes = longSpeech(times);
  const seconds = bytes.length / 32000;
  assert.ok(seconds > 180, `${seconds}초`);
  const note = await audioNote("긴 녹음", bytes, "audio/wav");
  const { page, doc, waitDoc, button } = await open(note, { context });
  await button.click();
  await page.waitForFunction(() => /바꾸는 중 (4[5-9]|[5-7]\d)%/.test(document.querySelector(".memo-transcribe").textContent), null, { timeout: 60000 });
  assert.equal(await doc(), `위\n${note.marker}\n아래`, "다 되기 전에는 넣지 않는다");
  await page.reload();
  await page.getByText(/이어서 바꾸기 \d+%/).waitFor({ timeout: 60000 });
  assert.ok(Number(/\d+/.exec(await button.textContent())[0]) >= 10);
  await button.click();
  await waitDoc(HEARD);
  const text = (await doc()).split("\n").slice(2, -1).join("\n");
  assert.equal(text.match(/거의 야외에서 이루어졌습니다/g).length, times, text);
  await page.waitForTimeout(500);
  assert.equal(await button.textContent(), "글로 바꾸기");
  await page.reload();
  await button.waitFor();
  await page.waitForTimeout(1500);
  assert.equal(await button.textContent(), "글로 바꾸기", "다 넣었으면 남은 것이 없다");
  await context.close();
};

tests["녹음하다 꺼지면 다음에 켤 때 새 노트로 되살린다"] = async () => {
  const context = await keepingDevice();
  const note = await audioNote("꺼진 녹음");
  const { page } = await open(note, { context });
  await page.waitForTimeout(2000);
  await page.click('button[aria-label="음성 녹음 시작"]:visible');
  await page.waitForTimeout(11500);
  await page.close({ runBeforeUnload: false });
  const again = await open(note, { context });
  await again.page.getByText(/끊긴 녹음을 .* 노트로 되살렸습니다/).waitFor({ timeout: 30000 });
  const found = (await api("/notes?limit=50")).filter?.((item) => item.title.startsWith("녹음 (복구)")) ?? [];
  assert.equal(found.length, 1);
  made.push(found[0].id);
  const rescued = await api(`/notes/${found[0].id}`);
  assert.equal(rescued.attachments.length, 1);
  assert.match(rescued.content, new RegExp(`'${note.title}' 노트에서[\\s\\S]*attachment://${rescued.attachments[0].id}`));
  const next = await open(rescued, { context });
  await next.button.click();
  await next.waitDoc(HEARD);
  // 한 번만 되살린다.
  await next.page.waitForTimeout(1000);
  assert.equal((await api("/notes?limit=50")).filter((item) => item.title.startsWith("녹음 (복구)")).length, 1);
  await context.close();
};

tests["큰 녹음은 들을 때 받는다"] = async () => {
  const note = await audioNote("큰 녹음", wavFile(Buffer.alloc(11 * 1024 * 1024), 16000), "audio/wav");
  const { page, context } = await open(note);
  const asked = [];
  page.on("request", (r) => r.url().includes("/download") && asked.push(r.url()));
  await page.reload();
  const listen = page.getByText("듣기 (11MB)");
  await listen.waitFor();
  await page.waitForTimeout(1000);
  const height = () => page.evaluate(() => document.querySelector(".memo-attachment-audio-wrap").getBoundingClientRect().height);
  assert.equal(await height(), 62);
  assert.deepEqual(asked, []);
  await listen.click();
  await page.waitForFunction(() => document.querySelector(".memo-attachment-audio-wrap audio")?.src.startsWith("blob:"));
  assert.equal(asked.length, 1);
  assert.equal(await height(), 62);
  await context.close();
};

tests["누르면 아랫줄에 글이 들어가고 저장된다"] = async () => {
  const note = await audioNote("단추");
  const { page, context, doc, waitDoc, button } = await open(note);
  await button.click();
  // 바꾸는 동안에도 쓸 수 있고, 커서는 그 자리에 남는다.
  await page.evaluate(() => {
    const view = document.querySelector(".cm-content").cmTile.view;
    view.focus();
    view.dispatch({ selection: { anchor: view.state.doc.length } });
  });
  await page.keyboard.type(" 더", { delay: 5 });
  await waitDoc(HEARD);
  await page.keyboard.type(" 쓴다", { delay: 5 });
  const lines = (await doc()).split("\n");
  assert.equal(lines[1], note.marker);
  assert.match(lines[2], HEARD);
  assert.deepEqual([lines[0], lines[3], lines.length], ["위", "아래 더 쓴다", 4]);
  assert.equal(await button.textContent(), "글로 바꾸기");
  await page.waitForTimeout(2500);
  assert.match((await api(`/notes/${note.id}`)).content, HEARD);

  // 한 번 받은 모델은 다시 받지 않는다.
  const again = await open(await audioNote("다시"), { context });
  const asked = [];
  again.page.on("request", (r) => asked.push(r.url()));
  await again.page.reload();
  await again.button.click();
  await again.waitDoc(HEARD);
  assert.deepEqual(asked.filter((url) => url.includes("/stt/")), []);
  // 읽기 화면에는 단추가 없다.
  await again.page.click('button[aria-label="읽기 화면"]');
  await again.button.waitFor({ state: "hidden" });
  await context.close();
};

tests["다른 노트에 가 있으면 돌아왔을 때 들어간다"] = async () => {
  const note = await audioNote("떠나기");
  const other = await audioNote("다른 노트");
  const { page, context, doc, waitDoc, button } = await open(note);
  await button.click();
  await page.evaluate((id) => { location.hash = ""; window.zzOther = id; }, other.id);
  await page.getByText(other.title).first().click();
  await page.waitForFunction((title) => document.querySelector(".memo-title-input")?.value === title, other.title);
  await page.waitForTimeout(15000);
  assert.equal(await doc(), `위\n${other.marker}\n아래`, "다른 노트는 그대로");
  await page.getByText(note.title).first().click();
  await waitDoc(HEARD);
  await context.close();
};

tests["실패하면 이유를 보이고 다시 누를 수 있다"] = async () => {
  const { page, context, doc, button } = await open(await audioNote("깨진 소리", Buffer.from("x")));
  const before = await doc();
  await button.click();
  await page.getByText("읽지 못함 · 다시").waitFor();
  assert.ok(await button.isEnabled());
  assert.equal(await doc(), before);
  await context.close();

  const offline = await open(await audioNote("받지 못함"));
  await offline.context.route("**/stt/**", (route) => route.abort());
  await offline.button.click();
  await offline.page.getByText("받지 못함 · 다시").waitFor();
  await offline.context.unroute("**/stt/**");
  await offline.button.click();
  await offline.waitDoc(HEARD);
  await offline.context.close();
};

tests["모델을 받아 둔 기기에서는 녹음을 끝내면 글도 들어간다"] = async () => {
  const note = await audioNote("녹음");
  const { page, context, doc, waitDoc, button } = await open(note);
  const record = async () => {
    await page.click('button[aria-label="음성 녹음 시작"]:visible');
    await page.waitForTimeout(6000);
    await page.click('button[aria-label="녹음 종료"]:visible >> nth=0');
  };
  const audios = (n) => page.waitForFunction((count) => document.querySelectorAll(".memo-attachment-audio-wrap").length === count, n);
  await record();
  await audios(2);
  await page.waitForTimeout(1500);
  assert.doesNotMatch(await doc(), HEARD, "처음에는 묻지 않고 받지 않는다");
  await button.first().click();
  await waitDoc(HEARD);
  await record();
  await audios(3);
  await waitDoc(/이루어졌습니다[\s\S]*이루어졌습니다/);
  await context.close();
};

tests["단추가 생겨도 줄 높이는 그대로다"] = async () => {
  const note = await audioNote("높이");
  for (const width of [1300, 360]) {
    const { page, context } = await open(note, { viewport: { width, height: 800 } });
    const size = await page.evaluate(() => {
      const wrap = document.querySelector(".memo-attachment-audio-wrap");
      const full = wrap.getBoundingClientRect();
      const audio = wrap.querySelector("audio").getBoundingClientRect();
      const button = wrap.querySelector("button").getBoundingClientRect();
      return { extra: full.height - audio.height, inside: button.right <= Math.min(full.right, innerWidth) };
    });
    assert.deepEqual(size, { extra: 8, inside: true }, `폭 ${width}`);
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${width}.png` });
    await context.close();
  }
};

async function main() {
  const login = await fetch(`${API}/api/auth/login`, { method: "POST", body: new URLSearchParams({ username: "local", password: PASSWORD, grant_type: "password" }) });
  token = (await login.json()).access_token;
  // 가짜 마이크는 wav 만 읽는다. webm 을 브라우저로 풀어 wav 로 만든다.
  const wav = path.join(os.tmpdir(), `korean-speech-${process.pid}.wav`);
  const first = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  const blank = await first.newPage();
  const samples = await blank.evaluate(async (data) => {
    const audio = await new OfflineAudioContext(1, 1, 48000).decodeAudioData(Uint8Array.from(atob(data), (c) => c.charCodeAt(0)).buffer);
    const pcm = Int16Array.from(audio.getChannelData(0), (v) => Math.max(-1, Math.min(1, v)) * 32767);
    let out = "";
    for (const byte of new Uint8Array(pcm.buffer)) out += String.fromCharCode(byte);
    return btoa(out);
  }, SPEECH.toString("base64"));
  await first.close();
  const pcm = Buffer.from(samples, "base64");
  speech48k = new Int16Array(pcm.buffer, pcm.byteOffset, pcm.length / 2);
  fs.writeFileSync(wav, wavFile(pcm, 48000));
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH || undefined,
    args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", `--use-file-for-fake-audio-capture=${wav}`],
  });
  const queue = Object.entries(tests).filter(([name]) => !only || name.includes(only));
  let failed = 0;
  const worker = async () => {
    for (let next = queue.shift(); next; next = queue.shift()) {
      try {
        await next[1]();
        console.log("PASS", next[0]);
      } catch (e) {
        failed += 1;
        console.log("FAIL", next[0], "\n ", e.stack?.split("\n").slice(0, 20).join("\n  "));
      }
    }
  };
  try {
    await Promise.all([worker(), worker(), worker()]);
  } finally {
    await browser.close();
    fs.rmSync(wav, { force: true });
    for (const id of made) await api(`/notes/${id}?permanent=true`, { method: "DELETE" }).catch(() => {});
  }
  if (failed) process.exit(1);
}

main();
