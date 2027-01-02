// 초대받은 사람이 맥에서 하는 일을 처음부터: 브라우저로 링크 열기, 앱 받기, 켜기, 앱 안에서 비밀번호 정하기, 메모와 위젯 쓰기.
// 진짜 API 와 화면으로 돈다 (저장소에는 두지 않는 시험. 프로젝트 파일 friends-trial/mac-test/).
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { webkit, chromium } = require("../../web/node_modules/playwright");

const WEB = "http://localhost:3000";
const OUT = path.join(process.cwd(), "out", "friend");
const HOOK = "/tmp/cloudmemo-test";
const INSTALLED = "/Applications/Cloud Memo.app";
fs.mkdirSync(OUT, { recursive: true });
const run = (tool, ...args) => spawnSync(tool, args, { encoding: "utf8", timeout: 120000 });
const wait = (ms) => new Promise((done) => setTimeout(done, ms));
const ok = (name) => console.log(`ok    ${name}`);
const lines = (file) => (fs.existsSync(file) ? fs.readFileSync(file, "utf8").split("\n").filter(Boolean) : []);
async function until(name, job, seconds = 60) {
  const end = Date.now() + seconds * 1000; let last;
  while (Date.now() < end) { try { const r = await job(); if (r) return r; } catch (e) { last = e; } await wait(400); }
  throw new Error(`기다리다 그만둠: ${name} ${last ?? ""}`);
}
function shot(name, file) {
  if (!file) {
    file = path.join(OUT, `${name}.jpg`);
    run("screencapture", "-x", "-t", "jpg", file);
    run("sips", "-Z", "1400", "-s", "formatOptions", "45", file);
  }
  if (fs.existsSync(file)) console.log(`SHOT ${name} ${fs.readFileSync(file).toString("base64")}`);
}
async function call(token, url, method = "GET", body) {
  const r = await fetch(`${WEB}/api${url}`, { method, headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: body && JSON.stringify(body) });
  assert.ok(r.ok, `${url} ${r.status}`); return r.json();
}

// 앱 안의 화면에서 js 를 실행한다 (mac/Sources/TestHook.swift).
let asked = 0;
async function ask(view, what, seconds = 15) {
  const id = String(++asked);
  const answer = path.join(HOOK, `answer-${id}.json`);
  fs.mkdirSync(HOOK, { recursive: true });
  fs.writeFileSync(path.join(HOOK, "ask.tmp"), JSON.stringify({ id, view, ...what }));
  fs.renameSync(path.join(HOOK, "ask.tmp"), path.join(HOOK, "ask.json"));
  const end = Date.now() + seconds * 1000;
  while (!fs.existsSync(answer)) { if (Date.now() > end) { fs.rmSync(path.join(HOOK, "ask.json"), { force: true }); return undefined; } await wait(150); }
  const { value } = JSON.parse(fs.readFileSync(answer, "utf8"));
  fs.rmSync(answer);
  return value;
}
const js = (view, code) => ask(view, { js: code });
const text = async (view) => String((await js(view, "return document.body.innerText")) ?? "");
const shows = (view, what, seconds = 60) => until(`${view}: ${what}`, async () => (await text(view)).includes(what), seconds);
const click = (view, name, seconds = 30) => until(`${view}: 단추 ${name}`, () => js(view, `
  const all = [...document.querySelectorAll('button, [role=button]')].filter((b) => b.getClientRects().length && !b.disabled);
  const b = all.find((b) => b.innerText.trim() === ${JSON.stringify(name)} || b.getAttribute('aria-label') === ${JSON.stringify(name)});
  if (!b) return false; b.click(); return true;`), seconds);
const fill = (view, selector, value) => js(view, `
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
  const fields = [...document.querySelectorAll(${JSON.stringify(selector)})];
  for (const field of fields) { field.focus(); set.call(field, ${JSON.stringify(value)}); field.dispatchEvent(new Event('input', { bubbles: true })); }
  return fields.length;`);
async function addTodo(value) {
  assert.equal(await fill("widget", 'input[aria-label="할 일 추가"]', value), 1);
  await wait(300);
  await js("widget", `document.querySelector('input[aria-label="할 일 추가"]').form.requestSubmit(); return true;`);
}

(async () => {
  console.log(`macOS ${run("sw_vers", "-productVersion").stdout.trim()} ${os.arch()}`);
  const owner = (await (await fetch(`${WEB}/api/auth/login`, { method: "POST", body: new URLSearchParams({ username: "local", password: process.env.INITIAL_USER_PASSWORD }) })).json()).access_token;
  const { invite } = await call(owner, "/accounts", "POST", { name: "민지" });
  const link = `${WEB}/login#invite=${invite}`;

  // 1. 브라우저: 사파리와 같은 엔진(webkit)과 크롬. 둘 다 같은 앱을 받아야 한다.
  const zips = {};
  for (const [name, engine] of [["webkit", webkit], ["chromium", chromium]]) {
    const browser = await engine.launch();
    const page = await browser.newPage({ viewport: { width: 900, height: 700 } });
    await page.goto(link, { waitUntil: "networkidle" });
    await page.getByText("이 맥에서 어떻게 쓸지 골라 주세요.").waitFor();
    if (name === "webkit") { await page.screenshot({ path: path.join(OUT, "1-invite.jpg"), quality: 60 }); shot("1-invite", path.join(OUT, "1-invite.jpg")); }
    const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "맥 앱 받기" }).click()]);
    assert.equal(download.suggestedFilename(), "Cloud Memo.zip");
    zips[name] = path.join(OUT, `${name}.zip`);
    await download.saveAs(zips[name]);
    await page.getByText("그래도 열기").first().waitFor();
    if (name === "webkit") { await page.screenshot({ path: path.join(OUT, "2-after-download.jpg"), quality: 60 }); shot("2-after-download", path.join(OUT, "2-after-download.jpg")); }
    await browser.close();
    ok(`${name}: the invite offers the Mac app and downloads it (${fs.statSync(zips[name]).size} bytes)`);
  }

  // 2. 받은 것을 풀어 연다 (사파리는 스스로 풀고, 크롬은 두 번 눌러 푼다).
  const folder = path.join(os.homedir(), "Downloads", "friend");
  fs.rmSync(folder, { recursive: true, force: true });
  fs.mkdirSync(folder, { recursive: true });
  assert.equal(run("ditto", "-x", "-k", zips.webkit, folder).status, 0);
  const downloaded = path.join(folder, "Cloud Memo.app");
  const seal = run("codesign", "--verify", "--deep", "--strict", downloaded);
  assert.equal(seal.status, 0, seal.stderr);
  ok("the downloaded app is whole (not \"damaged\")");
  run("open", downloaded);
  await until("앱이 응용 프로그램 폴더에서 켜짐", async () => (await ask("app", { do: "state" }))?.path === INSTALLED, 60);
  ok("opens and moves itself to Applications");

  await shows("main", "민지 님, 반갑습니다");
  await shows("widget", "메모 창에서 로그인하면");
  await wait(1500); shot("3-invite-in-app");
  ok("the app opens on the invite, the widget waits");

  // 3. 앱 안에서 비밀번호를 정한다.
  assert.equal(await fill("main", 'input[type="password"]', "friend-password-1"), 2);
  await click("main", "시작하기");
  await until("복구 코드", () => js("main", `return !!document.querySelector('[data-testid="recovery-code"]')`), 60);
  await click("main", "복사");
  try { await shows("main", "복사했습니다.", 8); ok("the recovery code can be copied"); console.log(`      clipboard: ${run("pbpaste").stdout.length} characters`); }
  catch { console.log("NOTE  copying the recovery code did not say it worked"); }
  shot("4-recovery");
  await click("main", "보관했습니다. 메모 열기");
  await shows("main", "이 노트는 지워도 됩니다.");
  ok("password set inside the app, welcome note opens");

  // 4. 위젯은 다시 로그인하지 않고 따라온다. 오늘 노트가 아직 없으면 단추로 만든다.
  await until("위젯의 할 일", () => js("widget", `return [...document.querySelectorAll('h1, h2, h3')].some((h) => h.innerText.trim() === '할 일')`), 40);
  await wait(2000); shot("5-first-memo-and-widget");
  if (!(await js("widget", `return !!document.querySelector('input[aria-label="할 일 추가"]')`))) {
    await click("widget", "오늘 노트 만들기");
    await until("할 일 칸", () => js("widget", `return !!document.querySelector('input[aria-label="할 일 추가"]')`), 40);
  }
  const at = new Date(Date.now() + 2 * 60000);
  const clock = `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`;
  await addTodo("우유 사기");
  await shows("widget", "우유 사기");
  await addTodo(`약 먹기 @${clock}`);
  await shows("widget", "약 먹기");
  await click("widget", "오늘 노트 열기");
  await shows("main", "우유 사기", 40);
  ok("a todo added in the widget shows in the memo window");
  await js("widget", `document.querySelector('input[type="checkbox"]').click(); return true;`);
  await wait(3000);
  await ask("app", { do: "ontop" }); // 그림에 위젯이 보이게 잠깐 위로
  await wait(1000); shot("6-todos");
  await ask("app", { do: "ontop" });

  await until("알림", () => lines(path.join(HOOK, "log.txt")).some((line) => line.startsWith("reminder\t") && line.includes("약 먹기")), 200);
  await wait(2500); shot("7-reminder");
  console.log(`      ${lines(path.join(HOOK, "log.txt")).filter((line) => /^(reminder|notifications|shown)\t/.test(line)).join("\n      ")}`);
  console.log(`      windows: ${JSON.stringify(((await ask("app", { do: "windows" })) ?? []).map((w) => w.title))}`);
  ok("the app reminds at the time");

  // 5. 끝냈다 켜도 로그인이 남아 있다.
  await ask("app", { do: "quit" });
  await until("끝남", () => run("pgrep", "-f", `${INSTALLED}/Contents/MacOS/CloudMemo`).stdout.trim() === "", 20);
  run("open", INSTALLED);
  await shows("main", "우유 사기", 60);
  assert.ok(String(await js("main", "return location.pathname")).startsWith("/memo"));
  ok("stays logged in after quitting and opening again");
  await wait(1000); shot("8-opened-again");

  // 6. 서버에서 본다: 계정이 암호화되어 있고, DB 에는 글이 읽을 수 있게 남지 않는다.
  const friend = (await (await fetch(`${WEB}/api/auth/login`, { method: "POST", body: new URLSearchParams({ username: "민지", password: "friend-password-1" }) })).json()).access_token;
  assert.equal((await call(friend, "/auth/me")).encrypted, true);
  const all = (await Promise.all((await call(friend, "/notes")).map((n) => call(friend, `/notes/${n.id}`)))).map((n) => n.content).join("\n");
  assert.ok(all.includes("우유 사기"));
  const dump = run(path.join(process.env.PGBIN, "psql"), process.env.DATABASE_URL, "-Atc", "select title, content from notes").stdout;
  assert.ok(dump.length > 50 && !dump.includes("우유") && !dump.includes("처음 오셨나요"));
  ok("notes are encrypted in the database");
  await ask("app", { do: "quit" });
  console.log("FRIEND PASSED");
  process.exit(0);
})().catch(async (error) => {
  console.log("FRIEND FAILED", error);
  try { shot("failed"); } catch {}
  try { console.log(`      main: ${(await text("main")).slice(0, 600).replace(/\n/g, " | ")}`); console.log(`      widget: ${(await text("widget")).slice(0, 400).replace(/\n/g, " | ")}`); } catch {}
  for (const line of lines(path.join(HOOK, "log.txt")).slice(-10)) console.log(`      app ${line}`);
  process.exit(1);
});
