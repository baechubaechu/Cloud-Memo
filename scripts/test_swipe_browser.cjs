// 폰과 태블릿 크기의 진짜 브라우저에서 손가락으로 밀어 사이드바, 오른쪽 패널, 달력을 움직여 본다.
// API 와 웹이 떠 있어야 하고, 시험용 DB 에서만 돌린다.
//   bash scripts/dev-linux.sh up && node scripts/test_swipe_browser.cjs
const assert = require("node:assert/strict");
const { chromium } = require("../web/node_modules/playwright");

const WEB = process.env.WEB_URL || "http://localhost:3000";
const API = process.env.API_URL || "http://localhost:8000";
const PASSWORD = process.env.INITIAL_USER_PASSWORD || "1234";
const SHOTS = process.env.SHOTS;
const run = Math.random().toString(36).slice(2, 7);
const PLAIN = `밀기 시험 ${run}`;
const WIDE = Array.from({ length: 14 }, (_, i) => `아주 넓은 칸 ${i}`);
const BODY = [
  "# 첫 제목", PLAIN, "",
  `| ${WIDE.join(" | ")} |`, `| ${WIDE.map(() => "---").join(" | ")} |`, `| ${WIDE.join(" | ")} |`, "",
  ...Array.from({ length: 80 }, (_, i) => `줄 ${i}`),
].join("\n");
let token;

async function api(path, options = {}) {
  const res = await fetch(`${API}/api${path}`, { ...options, headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" } });
  if (!res.ok) throw new Error(`${path}: ${res.status} ${await res.text()}`);
  return res.json();
}

async function open(browser, size, noteId) {
  const context = await browser.newContext({ viewport: size, hasTouch: true, isMobile: true, locale: "ko-KR", deviceScaleFactor: SHOTS ? 2 : 1 });
  await context.addInitScript((t) => localStorage.setItem("cloud_memo_token", t), token);
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.goto(`${WEB}/memo?note=${noteId}`, { timeout: 60000 });
  await page.getByText(PLAIN).waitFor();
  const cdp = await context.newCDPSession(page);
  const touch = (type, x, y) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" || type === "touchCancel" ? [] : [{ x, y }] });
  /** 손가락으로 민다. pause: 떼기 전에 멈춘 시간, hold: 움직이기 전에 누른 시간, halfway: 뗄 때까지 중간에 할 일. */
  async function swipe([x1, y1], [x2, y2], { pause = 0, hold = 0, halfway, end = "touchEnd" } = {}) {
    await touch("touchStart", x1, y1);
    if (hold) await page.waitForTimeout(hold);
    for (let i = 1; i <= 8; i += 1) {
      await touch("touchMove", x1 + ((x2 - x1) * i) / 8, y1 + ((y2 - y1) * i) / 8);
      await page.waitForTimeout(12);
    }
    if (pause) await page.waitForTimeout(pause);
    if (halfway) await halfway();
    await touch(end);
    await page.waitForTimeout(350);
  }
  const left = (selector) => page.evaluate((s) => {
    const el = document.querySelector(s);
    return el && getComputedStyle(el).visibility !== "hidden" ? Math.round(el.getBoundingClientRect().left) + 0 : null;
  }, selector);
  const drawer = () => left("[data-sidebar]");
  const panel = () => left("[data-right-panel]");
  const at = async (locator) => {
    const box = await locator.boundingBox();
    return [box.x + Math.min(box.width / 2, 150), box.y + box.height / 2];
  };
  const shot = (name) => (SHOTS ? page.screenshot({ path: `${SHOTS}/${name}.png` }) : undefined);
  return { context, page, errors, swipe, drawer, panel, at, shot, left };
}

async function phone(browser, noteId) {
  const { context, page, errors, swipe, drawer, panel, at, shot, left } = await open(browser, { width: 390, height: 844 }, noteId);
  const [, y] = await at(page.getByText(PLAIN));
  assert.equal(await drawer(), null);

  let middle;
  await swipe([120, y], [280, y], { halfway: async () => { middle = await drawer(); await shot("drawer-half"); } });
  assert.ok(middle < -20 && middle > -340, `손가락을 따라온다: ${middle}`);
  assert.equal(await drawer(), 0, "오른쪽으로 밀면 사이드바가 열린다");
  assert.equal(await page.evaluate(() => document.querySelector("[data-sidebar]").getAttribute("style")), "", "끝나면 임시 모양이 남지 않는다");
  await shot("drawer-open");
  const row = await at(page.locator(`[data-tree-id="${noteId}"]`));
  await swipe([row[0], 500], [row[0], 300]);
  assert.equal(await drawer(), 0, "위아래로 넘길 때는 그대로");
  await swipe(row, [row[0] - 40, row[1]], { pause: 200 });
  assert.equal(await drawer(), 0, "조금 밀다 멈추면 되돌아온다");
  await swipe(row, [row[0] - 110, row[1]], { end: "touchCancel" });
  assert.equal(await drawer(), 0, "기기가 동작을 가져가면 되돌아온다");
  await swipe(row, [row[0] - 110, row[1]]);
  assert.equal(await drawer(), null, "왼쪽으로 밀면 닫힌다");
  assert.equal(await page.locator("[data-drawer-scrim]").count(), 0);
  await swipe([120, y], [280, y]);
  await swipe([375, 400], [250, 400]);
  assert.equal(await drawer(), null, "어두운 바깥을 밀어도 닫힌다");

  await swipe([300, y], [140, y], { halfway: () => shot("panel-half") });
  assert.equal(await panel(), 10, "왼쪽으로 밀면 오른쪽 패널이 열린다");
  await page.locator("[data-right-panel]").getByRole("button", { name: "첨부", exact: true }).tap();
  await swipe([150, 500], [300, 500]);
  assert.equal(await panel(), null, "오른쪽으로 밀면 패널이 닫힌다");
  assert.equal(await drawer(), null, "패널을 닫는 동작이 사이드바를 열지 않는다");
  await swipe([300, y], [140, y]);
  await page.locator("[data-right-panel]").getByText("올리기").or(page.locator("[data-right-panel] input[type=file]")).first().waitFor({ state: "attached" });
  await swipe([150, 500], [300, 500]);

  const table = page.locator(".memo-table-scroll").first();
  const cell = await at(table);
  await swipe([300, cell[1]], [140, cell[1]]);
  assert.equal(await panel(), null, "넓은 표를 밀면 표만 움직인다");
  assert.ok(await table.evaluate((el) => el.scrollLeft) > 50, "표가 옆으로 넘어간다");
  await swipe([140, cell[1]], [300, cell[1]]);
  assert.equal(await drawer(), null);

  await swipe([200, 600], [190, 300]);
  assert.ok(await page.evaluate(() => [...document.querySelectorAll("main")].some((el) => el.scrollTop > 100)), "본문은 위아래로 넘어간다");
  assert.equal(await drawer(), null);
  await swipe([120, 500], [280, 500], { hold: 700 });
  assert.equal(await drawer(), null, "길게 누른 뒤 끄는 것은 글자 고르기다");
  await page.evaluate(() => document.getSelection().removeAllRanges());
  await page.keyboard.press("Escape");

  // 달력을 밀면 달이 바뀌고, 달력 아래 목록을 밀면 사이드바가 열린다.
  await page.getByRole("button", { name: "노트 목록 열기" }).tap();
  await page.waitForTimeout(300);
  await page.getByRole("button", { name: "캘린더", exact: true }).first().tap();
  const month = () => page.locator('section[aria-label="캘린더"] h2').textContent();
  await page.locator('section[aria-label="캘린더"]').waitFor();
  await page.waitForTimeout(400);
  const now = await month();
  await swipe([300, 330], [140, 330], { halfway: () => shot("calendar-half") });
  const next = await month();
  assert.notEqual(next, now, "왼쪽으로 밀면 다음 달");
  await swipe([140, 330], [300, 330]);
  assert.equal(await month(), now, "오른쪽으로 밀면 이전 달");
  await swipe([200, 330], [180, 330], { pause: 200 });
  assert.equal(await month(), now);
  assert.equal(await drawer(), null);
  await swipe([120, 760], [280, 760]);
  assert.equal(await drawer(), 0, "달력 아래를 밀면 사이드바");
  assert.equal(await month(), now);
  await swipe([300, 400], [140, 400]);
  await page.getByRole("group", { name: "보기" }).getByRole("button", { name: "일주일 보기" }).tap();
  const thisWeek = await month();
  await swipe([300, 450], [140, 450]);
  assert.notEqual(await month(), thisWeek, "일주일 보기에서는 다음 주");
  assert.deepEqual(errors, []);
  await context.close();
}

async function tablet(browser, noteId) {
  const { context, page, errors, swipe, panel, at, shot } = await open(browser, { width: 1180, height: 820 }, noteId);
  const [, y] = await at(page.getByText(PLAIN));
  const tree = page.locator(`[data-tree-id="${noteId}"]`);
  const shown = () => tree.evaluate((el) => el.getBoundingClientRect().width > 0 && el.closest(".overflow-hidden.border-r-0") === null);
  assert.equal(await shown(), true);
  await swipe([250, 600], [90, 600]);
  assert.equal(await shown(), false, "사이드바를 왼쪽으로 밀면 접힌다");
  await swipe([900, y], [700, y]);
  assert.equal(await panel(), 800, "본문을 왼쪽으로 밀면 패널이 뜬다");
  await shot("tablet-panel");
  await swipe([400, 600], [600, 600]);
  assert.equal(await panel(), null);
  assert.equal(await shown(), false, "패널부터 닫는다");
  await swipe([400, 600], [600, 600]);
  assert.equal(await shown(), true, "본문을 오른쪽으로 밀면 사이드바가 펴진다");
  assert.deepEqual(errors, []);
  await context.close();
}

async function main() {
  const login = await fetch(`${API}/api/auth/login`, { method: "POST", body: new URLSearchParams({ username: "local", password: PASSWORD }) });
  token = (await login.json()).access_token;
  const note = await api("/notes", { method: "POST", body: JSON.stringify({ title: `000 밀기 ${run}`, content: BODY, folder_id: null }) });
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  try {
    await phone(browser, note.id);
    await tablet(browser, note.id);
    console.log("PASS 손가락으로 밀기");
  } finally {
    await browser.close();
    await api(`/notes/${note.id}?permanent=true`, { method: "DELETE" }).catch(() => {});
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
