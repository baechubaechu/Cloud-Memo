// 그래프 탭과 노트 주변 그래프를 진짜 브라우저에서 써 본다.
// API 와 웹이 떠 있어야 하고, 시험용 DB 에서만 돌린다.
//   bash scripts/dev-linux.sh up && node scripts/test_graph_browser.cjs
const assert = require("node:assert/strict");
const { chromium } = require("../web/node_modules/playwright");

const WEB = process.env.WEB_URL || "http://localhost:3000";
const API = process.env.API_URL || "http://localhost:8000";
const PASSWORD = process.env.INITIAL_USER_PASSWORD || "1234";
const run = Math.random().toString(36).slice(2, 7);
const notes = [];
let token;

async function api(path, options = {}) {
  const res = await fetch(`${API}/api${path}`, {
    ...options,
    headers: { Authorization: `Bearer ${token}`, ...(typeof options.body === "string" ? { "Content-Type": "application/json" } : {}) },
  });
  if (!res.ok) throw new Error(`${path}: ${res.status} ${await res.text()}`);
  return res.json();
}
async function note(title, content = "") {
  const made = await api("/notes", { method: "POST", body: JSON.stringify({ title: `${title} ${run}`, content }) });
  notes.push(made.id);
  return made.id;
}

async function main() {
  const login = await fetch(`${API}/api/auth/login`, { method: "POST", body: new URLSearchParams({ username: "local", password: PASSWORD }) });
  token = (await login.json()).access_token;
  await note("그끝");
  await note("그둘", `[[그끝 ${run}]]`);
  const hub = await note("그중심", `[[그둘 ${run}]]`);
  await note("그혼자");

  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  try {
    const errors = [];
    const open = async (options) => {
      const context = await browser.newContext({ locale: "ko-KR", ...options });
      await context.addInitScript((t) => localStorage.setItem("cloud_memo_token", t), token);
      const page = await context.newPage();
      page.setDefaultTimeout(20000);
      page.on("pageerror", (e) => errors.push(String(e)));
      await page.goto(`${WEB}/memo?note=${hub}`, { timeout: 60000 });
      return page;
    };
    const page = await open({ viewport: { width: 1300, height: 800 } });
    const title = page.locator(".memo-title-input");
    const titleIs = (text) => page.waitForFunction((t) => document.querySelector(".memo-title-input")?.value === t, `${text} ${run}`);
    const tabs = page.locator('nav[aria-label="열린 탭"] > div > div');
    await titleIs("그중심");

    // 새 탭으로 열리고, 쓰던 글은 저장된다.
    await page.locator(".cm-content").click();
    await page.keyboard.press("Control+End");
    await page.keyboard.type(" typed");
    const before = await tabs.count();
    await page.getByRole("button", { name: "그래프 보기" }).click();
    const canvas = page.locator('section[aria-label="그래프"] canvas');
    await canvas.waitFor();
    assert.equal(await tabs.count(), before + 1);
    assert.equal(await title.count(), 0);
    assert.ok((await api(`/notes/${hub}`)).content.endsWith("typed"), "the note was not saved");

    // 찾아서 가운데로 옮기고, 가운데 있는 점을 눌러 연다. 뒤로 가면 그래프다.
    await page.getByLabel("노트 찾기").fill(`그둘 ${run}`);
    await page.getByText("1개 찾음").waitFor();
    await page.keyboard.press("Enter");
    await page.getByText("이어진 노트 2개").waitFor();
    await page.waitForTimeout(3000); // 자리 잡기가 끝날 때까지
    await page.keyboard.press("Enter");
    await page.waitForTimeout(200);
    const box = await canvas.boundingBox();
    const middle = [box.x + (box.width - 244) / 2, box.y + box.height / 2];
    await page.mouse.click(...middle);
    await titleIs("그둘");
    assert.equal(await tabs.count(), before + 1);
    await page.getByRole("button", { name: "뒤로" }).first().click();
    await canvas.waitFor();

    // 보던 자리가 그대로라 같은 곳을 Ctrl 로 눌러 새 탭에 연다. 그래프를 다시 열면 있던 탭으로 간다.
    await page.waitForTimeout(300);
    await page.keyboard.down("Control");
    await page.mouse.click(...middle);
    await page.keyboard.up("Control");
    await titleIs("그둘");
    assert.equal(await tabs.count(), before + 2);
    await page.getByRole("button", { name: "그래프 보기" }).click();
    await canvas.waitFor();
    assert.equal(await tabs.count(), before + 2);

    // 연결 없는 노트 빼기. 새로고침해도 그래프 탭과 설정이 남는다.
    const count = async () => Number(/노트 (\d+)개/.exec(await canvas.getAttribute("aria-label"))[1]);
    const all = await count();
    await page.getByLabel("연결 없는 노트").uncheck();
    await page.waitForTimeout(200);
    assert.ok((await count()) < all);
    await page.reload();
    await canvas.waitFor();
    assert.equal(await page.getByLabel("연결 없는 노트").isChecked(), false);

    // 노트 주변 그래프: 바로 이어진 것과 한 번 더 건넌 것. 링크를 지우면 따라 바뀐다.
    await page.goto(`${WEB}/memo?note=${hub}`);
    await titleIs("그중심");
    await page.getByRole("button", { name: "노트 메뉴 열기" }).click();
    await page.getByRole("button", { name: "노트 주변 그래프" }).click();
    const local = page.locator("aside canvas");
    await local.waitFor();
    assert.equal(await local.getAttribute("aria-label"), "이어진 노트 1개의 그래프");
    await page.getByRole("button", { name: "한 번 더 건너서" }).click();
    await page.locator('aside canvas[aria-label="이어진 노트 2개의 그래프"]').waitFor();
    await page.locator(".cm-content").click();
    await page.keyboard.press("Control+a");
    await page.keyboard.press("Delete");
    await page.getByText("이 노트와 이어진 노트가 없습니다").waitFor();

    // 폰: 한 번 누르면 고르고, 단추로 연다.
    const phone = await open({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    await phone.getByRole("button", { name: "노트 목록 열기" }).tap();
    await phone.getByRole("button", { name: "그래프 보기" }).tap();
    await phone.locator('section[aria-label="그래프"] canvas').waitFor();
    await phone.getByRole("button", { name: "찾기와 보기 설정" }).tap();
    await phone.getByLabel("노트 찾기").fill(`그끝 ${run}`);
    await phone.getByText("1개 찾음").waitFor();
    await phone.keyboard.press("Enter");
    await phone.getByRole("button", { name: "노트 열기", exact: true }).last().tap();
    await phone.waitForFunction((t) => document.querySelector(".memo-title-input")?.value === t, `그끝 ${run}`);

    assert.deepEqual(errors, []);
    console.log("PASS: graph tab, opening notes, local graph, phone");
  } finally {
    await browser.close();
  }
}

main()
  .finally(async () => {
    for (const id of notes) await api(`/notes/${id}?permanent=true`, { method: "DELETE" }).catch(() => undefined);
  })
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  });
