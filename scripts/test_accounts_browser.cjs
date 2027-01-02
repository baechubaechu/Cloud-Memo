// 초대 링크로 들어와 쓰기, 복구 코드, 암호화 켜고 끄기, 한 기기에서 계정 바꾸기, 비밀번호 바꾸기, 계정 지우기를 진짜 브라우저에서 해 본다.
// API 와 웹이 떠 있어야 하고, 시험용 DB 에서만 돌린다.
//   bash scripts/dev-linux.sh up && node scripts/test_accounts_browser.cjs
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { chromium, devices } = require("../web/node_modules/playwright");

const WEB = process.env.WEB_URL || "http://localhost:3000";
const API = process.env.API_URL || "http://localhost:8000";
const PASSWORD = process.env.INITIAL_USER_PASSWORD || "1234";
const SHOTS = process.env.SHOTS;
const run = Math.random().toString(36).slice(2, 7);
const NAME = `민지 ${run}`;
const FRIEND_PASSWORD = "friend-password-1";
const OWNER_NOTE = `주인의 비밀 ${run}`;

async function login(username, password) {
  const res = await fetch(`${API}/api/auth/login`, { method: "POST", body: new URLSearchParams({ username, password }) });
  return res.ok ? (await res.json()).access_token : null;
}
async function api(token, path, method = "GET", body) {
  const res = await fetch(`${API}/api${path}`, {
    method, headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: body && JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`${path}: ${res.status} ${await res.text()}`);
  return res.json();
}

async function main() {
  let owner = await login("local", PASSWORD);
  const secret = await api(owner, "/notes", "POST", { title: OWNER_NOTE, content: "주인만 보는 글" });
  const browser = await chromium.launch();
  const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` }); };
  const open = async (options = {}) => {
    const context = await browser.newContext(options);
    // 개발 서버의 자동 로그인을 끈다.
    await context.addInitScript(() => window.sessionStorage.setItem("cloud_memo_skip_autologin", "1"));
    const page = await context.newPage();
    page.setDefaultTimeout(20_000);
    return page;
  };
  const signIn = async (page, name, password, keep = false) => {
    // 화면이 살아나기 전에 누르면 그냥 새로고침된다.
    await page.goto(`${WEB}/login`, { waitUntil: "networkidle" });
    await page.getByLabel("이름").fill(name);
    await page.locator('input[type="password"]').fill(password);
    await page.getByRole("checkbox").setChecked(keep);
    await page.getByRole("button", { name: "계속하기" }).click();
  };
  const account = async (page) => {
    await page.getByRole("button", { name: "계정", exact: true }).click();
    return page.getByRole("dialog");
  };
  let friendId = null;
  try {
    // 주인이 초대한다.
    const boss = await open({ viewport: { width: 1200, height: 800 } });
    await signIn(boss, "", PASSWORD);
    await boss.waitForURL("**/memo");
    let dialog = await account(boss);
    await dialog.getByLabel("초대할 사람의 이름").fill(NAME);
    await dialog.getByRole("button", { name: "초대 링크 만들기" }).click();
    const link = await dialog.getByLabel("초대 링크", { exact: true }).inputValue();
    assert.match(link, /\/login#invite=/);
    friendId = (await api(owner, "/accounts")).find((item) => item.name === NAME).id;
    await shot(boss, "1-owner");
    assert.equal(await dialog.getByText("바탕화면 위젯", { exact: true }).count(), 0, "브라우저에는 위젯이 없다");

    // Windows 앱 안에서는 계정 창에서 위젯을 켜고 끈다. 앱이 하는 대답을 흉내 낸다 (desktop/App.cs).
    const inApp = await open({ viewport: { width: 1200, height: 800 } });
    await inApp.addInitScript(() => {
      const target = new EventTarget();
      const tell = (data) => target.dispatchEvent(new MessageEvent("message", { data }));
      let widget = "widget:on";
      window.chrome = { ...window.chrome, webview: {
        addEventListener: target.addEventListener.bind(target),
        removeEventListener: target.removeEventListener.bind(target),
        postMessage: (message) => {
          if (message === "widget:on" || message === "widget:off") widget = message;
          if (String(message).startsWith("widget")) setTimeout(() => tell(widget));
        },
      } };
    });
    await signIn(inApp, "", PASSWORD);
    await inApp.waitForURL("**/memo");
    const box = (await account(inApp)).getByRole("checkbox", { name: /바탕화면에 달력/ });
    await box.waitFor();
    assert.ok(await box.isChecked());
    await box.click();
    await inApp.waitForFunction((el) => !el.checked, await box.elementHandle());
    await box.scrollIntoViewIfNeeded();
    await shot(inApp, "1d-widget-off");
    await box.click();
    await inApp.waitForFunction((el) => el.checked, await box.elementHandle());
    await inApp.context().close();

    // Windows 의 브라우저에서는 앱으로 시작할지 고른다. 받은 앱 끝에 주소와 초대가 붙어 있다 (desktop/StartNote.cs).
    const pc = await open({ userAgent: devices["Desktop Chrome"].userAgent, viewport: { width: 1200, height: 800 } });
    assert.match(devices["Desktop Chrome"].userAgent, /Windows NT/);
    await pc.goto(link, { waitUntil: "networkidle" });
    await pc.getByText("이 PC에서 어떻게 쓸지 골라 주세요.").waitFor();
    assert.equal(await pc.locator('input[type="password"]').count(), 0);
    await shot(pc, "1b-windows");
    const [download] = await Promise.all([pc.waitForEvent("download"), pc.getByRole("button", { name: "PC 앱 받기" }).click()]);
    assert.equal(download.suggestedFilename(), "CloudMemo.exe");
    const program = fs.readFileSync(await download.path());
    const published = fs.readFileSync(path.join(__dirname, "../web/public/apps/CloudMemo.exe"));
    assert.ok(program.subarray(0, published.length).equals(published));
    assert.equal(program.subarray(published.length).toString("latin1"),
      `\r\nCloudMemoStart\r\naddress=${new URL(link).origin}\r\ninvite=${new URL(link).hash.slice("#invite=".length)}\r\n`);
    await pc.getByText("추가 정보").waitFor();
    await shot(pc, "1c-downloaded");
    await pc.getByRole("button", { name: "브라우저에서 시작하기" }).click();
    await pc.getByRole("button", { name: "시작하기", exact: true }).waitFor();

    // 맥의 브라우저에서도 같다. 받은 앱 안에 주소와 초대를 적은 쪽지가 들어 있다 (mac/Sources/StartNote.swift).
    const mac = await open({ userAgent: devices["Desktop Safari"].userAgent, viewport: { width: 1200, height: 800 } });
    assert.match(devices["Desktop Safari"].userAgent, /Macintosh/);
    await mac.goto(link, { waitUntil: "networkidle" });
    await mac.getByText("이 맥에서 어떻게 쓸지 골라 주세요.").waitFor();
    assert.equal(await mac.locator('input[type="password"]').count(), 0);
    const [macDownload] = await Promise.all([mac.waitForEvent("download"), mac.getByRole("button", { name: "맥 앱 받기" }).click()]);
    assert.equal(macDownload.suggestedFilename(), "Cloud Memo.zip");
    const zip = fs.readFileSync(await macDownload.path());
    const publishedZip = fs.readFileSync(path.join(__dirname, "../web/public/apps/CloudMemo-mac.zip"));
    assert.ok(zip.length > publishedZip.length && zip.subarray(0, 4096).equals(publishedZip.subarray(0, 4096)));
    assert.ok(zip.includes(Buffer.from("Cloud Memo.app/Contents/Resources/ko.lproj/locversion.plist")));
    assert.ok(zip.includes(Buffer.from(`<key>CloudMemoAddress</key><string>${new URL(link).origin}</string><key>CloudMemoInvite</key><string>${new URL(link).hash.slice("#invite=".length)}</string>`)));
    await mac.getByText("그래도 열기").first().waitFor();
    await shot(mac, "1e-mac-downloaded");
    await mac.context().close();

    // 폰에서 링크를 열어 비밀번호만 정한다.
    const phone = await open({ ...devices["iPhone 13"], defaultBrowserType: undefined });
    await phone.goto(link, { waitUntil: "networkidle" });
    await phone.getByRole("heading", { name: `${NAME} 님, 반갑습니다` }).waitFor();
    await shot(phone, "2-invite");
    const fields = phone.locator('input[type="password"]');
    await fields.nth(0).fill("short");
    await fields.nth(1).fill("short");
    await phone.getByRole("button", { name: "시작하기" }).click();
    await phone.getByText("비밀번호는 8자 이상으로 정해 주세요.").waitFor();
    await fields.nth(0).fill(FRIEND_PASSWORD);
    await fields.nth(1).fill(FRIEND_PASSWORD);
    await phone.getByRole("button", { name: "시작하기" }).click();
    // 복구 코드를 보관해야 들어간다.
    const code = await phone.getByTestId("recovery-code").innerText();
    assert.match(code, /^([0-9A-Z]{4}-){5}[0-9A-Z]{4}$/);
    await shot(phone, "2b-recovery");
    await phone.getByRole("button", { name: "보관했습니다. 메모 열기" }).click();
    // 노트가 하나뿐인 첫날에는 안내 노트가 바로 열린다.
    await phone.getByText("앱처럼 쓰려면 홈 화면에 추가하세요.").waitFor();
    assert.equal(await phone.getByText(OWNER_NOTE).count(), 0, "주인의 노트가 보이지 않는다");
    await shot(phone, "3-first");

    // 끝난 링크.
    const late = await open();
    await late.goto(link);
    await late.getByRole("alert").filter({ hasText: /링크/ }).waitFor();
    assert.equal(await late.locator('input[type="password"]').count(), 0);

    // 주인이 노트를 보관하던 기기에 못 보낸 편집이 있는 채로 다른 사람이 로그인한다.
    const shared = await open({ viewport: { width: 1200, height: 800 } });
    await signIn(shared, "", PASSWORD, true);
    await shared.waitForURL("**/memo");
    await shared.getByText(OWNER_NOTE).first().waitFor();
    await shared.route("**/api/**", (route) => (route.request().url().includes("/api/auth/") ? route.continue() : route.abort()));
    await shared.getByRole("button", { name: "새 노트" }).first().click();
    const queued = () => shared.evaluate(() => new Promise((resolve) => {
      const req = indexedDB.open("cloud-memo-offline");
      req.onsuccess = () => {
        const count = req.result.transaction("outbox").objectStore("outbox").count();
        count.onsuccess = () => { req.result.close(); resolve(count.result); };
      };
    }));
    for (let i = 0; i < 60 && !(await queued()); i += 1) await shared.waitForTimeout(500);
    assert.ok(await queued(), "연결 없이 만든 노트가 쌓였다");
    await shared.evaluate(() => window.localStorage.removeItem("cloud_memo_token"));
    await signIn(shared, NAME, FRIEND_PASSWORD, true);
    await shared.getByText("보내지 못한 변경이").waitFor();
    assert.equal(await shared.evaluate(() => window.localStorage.getItem("cloud_memo_token")), null, "묻는 동안은 들어가지 않는다");
    await shot(shared, "4-leftover");
    await shared.unroute("**/api/**");
    await shared.getByRole("button", { name: "지우고 계속" }).click();
    await shared.waitForURL("**/memo");
    await shared.getByText("처음 오셨나요?").first().waitFor();
    assert.equal(await shared.getByText(OWNER_NOTE).count(), 0, "앞사람의 노트가 남지 않는다");
    const copies = await shared.evaluate(() => new Promise((resolve) => {
      const req = indexedDB.open("cloud-memo-offline");
      req.onsuccess = () => {
        const keys = req.result.transaction("notes").objectStore("notes").getAllKeys();
        keys.onsuccess = () => { req.result.close(); resolve(keys.result); };
      };
    }));
    assert.ok(!copies.includes(secret.id), "앞사람의 사본도 지워진다");

    // 초대받은 사람에게는 계정 목록과 구글 연결이 없다.
    await shared.getByRole("button", { name: "캘린더", exact: true }).click();
    await shared.getByRole("button", { name: "캘린더 닫기" }).waitFor();
    assert.equal(await shared.getByRole("button", { name: "구글 캘린더 연결" }).count(), 0);
    dialog = await account(shared);
    await dialog.getByRole("heading", { name: `계정 · ${NAME}` }).waitFor();
    assert.equal(await dialog.getByText("함께 쓰는 사람").count(), 0);

    // 새 복구 코드를 만들면 앞의 것은 끝난다. 끄는 것은 초대받은 사람에게 없다.
    await dialog.getByText("노트 암호화 · 켜짐").waitFor();
    assert.equal(await dialog.getByRole("button", { name: "암호화 끄기" }).count(), 0);
    await dialog.getByRole("button", { name: "복구 코드 새로 만들기" }).click();
    await dialog.getByLabel("확인을 위한 비밀번호").fill(FRIEND_PASSWORD);
    await dialog.getByRole("button", { name: "새 코드 만들기" }).click();
    const newCode = await dialog.getByTestId("recovery-code").innerText();
    assert.notEqual(newCode, code);

    // 비밀번호를 바꾸면 이 기기는 그대로 쓰고, 옛 비밀번호는 끝난다.
    await dialog.getByLabel("지금 비밀번호").fill(FRIEND_PASSWORD);
    await dialog.getByLabel("새 비밀번호 (8자 이상)").fill("changed-password-2");
    await dialog.getByLabel("새 비밀번호 한 번 더").fill("changed-password-2");
    const reloaded = shared.waitForEvent("load");
    await dialog.getByRole("button", { name: "비밀번호 바꾸기" }).click();
    await reloaded;
    await shared.getByText("처음 오셨나요?").first().waitFor();
    assert.ok(shared.url().endsWith("/memo"));
    assert.equal(await login(NAME, FRIEND_PASSWORD), null);
    assert.ok(await login(NAME, "changed-password-2"));

    // 비밀번호를 잊으면 새 링크와 복구 코드로 다시 정한다.
    await boss.reload();
    dialog = await account(boss);
    await dialog.getByRole("listitem").filter({ hasText: NAME }).getByRole("button", { name: "비밀번호 다시 정하기" }).click();
    await dialog.getByText("그 사람이 받은 복구 코드가 있어야 합니다.").waitFor();
    const again = await open({ ...devices["iPhone 13"], defaultBrowserType: undefined });
    await again.goto(await dialog.getByLabel("초대 링크", { exact: true }).inputValue(), { waitUntil: "networkidle" });
    for (const field of await again.locator('input[type="password"]').all()) await field.fill("forgotten-password-3");
    await again.getByLabel("복구 코드").fill(code);
    await again.getByRole("button", { name: "시작하기" }).click();
    await again.getByText("복구 코드가 맞지 않습니다.").waitFor();
    await shot(again, "4b-forgotten");
    await again.getByLabel("복구 코드").fill(newCode.toLowerCase());
    await again.getByRole("button", { name: "시작하기" }).click();
    await again.waitForURL("**/memo");
    const regained = await login(NAME, "forgotten-password-3");
    const welcome = (await api(regained, "/notes")).find((note) => note.title === "처음 오셨나요?");
    assert.match((await api(regained, `/notes/${welcome.id}`)).content, /앱처럼 쓰려면 홈 화면에 추가하세요/, "전에 쓰던 노트가 다시 열린다");

    // 주인이 지금 있는 노트를 암호화하고, 되돌린다. 짧은 비밀번호로는 켤 수 없다.
    if (PASSWORD.length >= 8 && !(await api(owner, "/auth/me")).encrypted) {
      await boss.keyboard.press("Escape");
      const bossToken = () => boss.evaluate(() => window.localStorage.getItem("cloud_memo_token"));
      const run = async (openLabel, doLabel, done) => {
        await dialog.getByRole("button", { name: openLabel }).click();
        await dialog.getByLabel("확인을 위한 비밀번호").fill(PASSWORD);
        await shot(boss, doLabel === "암호화 풀기" ? "6-off" : "6-on");
        await dialog.getByRole("button", { name: doLabel }).click();
        await dialog.getByText(done).waitFor();
      };
      dialog = await account(boss);
      await run("암호화 켜기", "모든 노트 암호화하기", "모든 노트를 암호화했습니다.");
      await dialog.getByTestId("recovery-code").waitFor();
      await dialog.getByText("노트 암호화 · 켜짐").waitFor();
      await shot(boss, "7-encrypted");
      assert.equal((await api(await bossToken(), `/notes/${secret.id}`)).content, "주인만 보는 글");
      await boss.reload();
      await boss.getByText(OWNER_NOTE).first().waitFor();
      dialog = await account(boss);
      await run("암호화 끄기", "암호화 풀기", "암호화를 껐습니다.");
      await dialog.getByText("노트 암호화 · 꺼짐").waitFor();
      owner = await login("local", PASSWORD);
    }

    // 주인이 지운다. 이름을 정확히 적어야 한다.
    await boss.reload();
    dialog = await account(boss);
    const row = dialog.getByRole("listitem").filter({ hasText: NAME });
    await row.getByRole("button", { name: "지우기" }).click();
    assert.ok(await row.getByRole("button", { name: "계정 지우기" }).isDisabled());
    await row.locator("input").fill(NAME);
    await shot(boss, "5-delete");
    await row.getByRole("button", { name: "계정 지우기" }).click();
    await dialog.getByText("계정과 노트를 지웠습니다.").waitFor();
    friendId = null;
    assert.equal(await login(NAME, "forgotten-password-3"), null);
    console.log("PASS: 초대, 암호화, 계정 바꾸기, 비밀번호, 지우기");
  } finally {
    await browser.close();
    if (friendId) await api(owner, `/accounts/${friendId}`, "DELETE", { name: NAME });
    await api(owner, `/notes/${secret.id}`, "DELETE").catch(() => undefined);
  }
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
