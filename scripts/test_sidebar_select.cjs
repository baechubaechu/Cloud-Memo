// 사이드바에서 끌어 여러 개 고르고 한꺼번에 옮기기·아카이브·삭제하기를 진짜 브라우저에서 해 본다.
// API 와 웹이 떠 있어야 하고, 시험용 DB 에서만 돌린다.
//   bash scripts/dev-linux.sh up && node scripts/test_sidebar_select.cjs
const assert = require("node:assert/strict");
const { chromium } = require("../web/node_modules/playwright");

const WEB = process.env.WEB_URL || "http://localhost:3000";
const API = process.env.API_URL || "http://localhost:8000";
const PASSWORD = process.env.INITIAL_USER_PASSWORD || "1234";
const SHOTS = process.env.SHOTS;
const run = Math.random().toString(36).slice(2, 7);
const folders = [];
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
const post = (path, body) => api(path, { method: "POST", body: JSON.stringify(body) });
async function folder(name, parent = null) {
  const made = await post("/folders", { name, parent_id: parent });
  folders.push(made.id);
  return made.id;
}
async function note(title, folderId) {
  const made = await post("/notes", { title, content: `본문 ${title}`, folder_id: folderId });
  notes.push(made.id);
  return made.id;
}
const noteOf = (id) => api(`/notes/${id}`);
const folderOf = async (id) => (await api("/folders")).find((f) => f.id === id);

async function main() {
  const login = await fetch(`${API}/api/auth/login`, { method: "POST", body: new URLSearchParams({ username: "local", password: PASSWORD }) });
  token = (await login.json()).access_token;
  const top = await folder(`000 ${run}`);
  const a = await folder("A", top);
  const b = await folder("B", top);
  const c = await folder("C", top);
  const inA = await note("a1", a);
  const n = [];
  const star = await note(`즐겨찾기 ${run}`, null);
  await api(`/notes/${star}`, { method: "PATCH", body: JSON.stringify({ is_favorite: true }) });
  const thrown = await note(`버린 노트 ${run}`, null);
  await api(`/notes/${thrown}`, { method: "DELETE" });
  for (let i = 0; i < 60; i += 1) n.push(await note(`n${String(i).padStart(2, "0")}`, top));

  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  try {
    const context = await browser.newContext({ viewport: { width: 1200, height: 800 }, locale: "ko-KR", deviceScaleFactor: SHOTS ? 2 : 1 });
    await context.addInitScript((t) => localStorage.setItem("cloud_memo_token", t), token);
    const page = await context.newPage();
    page.setDefaultTimeout(20000);
    const errors = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    let atOnce = 0;
    let most = 0;
    const isWrite = (r) => ["PATCH", "DELETE", "PUT"].includes(r.method()) && r.url().includes("/api/");
    page.on("request", (r) => { if (isWrite(r)) most = Math.max(most, (atOnce += 1)); });
    for (const done of ["requestfinished", "requestfailed"]) page.on(done, (r) => { if (isWrite(r)) atOnce -= 1; });
    await page.goto(`${WEB}/memo`, { timeout: 60000 });
    const row = (id) => page.locator(`[data-tree-id="${id}"]`);
    const list = page.locator("ul:has(> li [data-tree-row])").first();
    await row(top).click();
    await row(n[0]).waitFor();
    await page.waitForTimeout(400); // 펼치는 움직임

    // 폴더를 누른 뒤에도 즐겨찾기와 휴지통에는 그 폴더 밖의 노트까지 모두 나온다.
    const ribbon = (name) => page.getByRole("button", { name, exact: true }).first().click();
    await ribbon("즐겨찾기");
    await row(n[0]).waitFor({ state: "detached" }); // 전체 목록이 새 목록으로 바뀐 뒤에 본다
    await row(star).waitFor({ timeout: 5000 });
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/favorite.png` });
    await ribbon("휴지통");
    await page.getByText(`버린 노트 ${run}`).waitFor({ timeout: 5000 });
    await ribbon("전체");
    await row(n[0]).waitFor();
    await page.waitForTimeout(400);

    // 정렬: 노트는 고른 순서, 폴더는 늘 위에서 이름순(이름 역순이면 역순). 다시 열어도 남는다.
    const order = () => page.evaluate((id) => [...document.querySelector(`[data-tree-id="${id}"]`).parentElement.querySelectorAll("ul > li > [data-tree-row]")].filter((r) => !r.closest("[data-tree-collapsed]")).map((r) => r.dataset.treeId).slice(1), top);
    const sortButton = page.getByRole("button", { name: "정렬 순서", exact: true });
    const sortBy = async (name) => {
      await sortButton.click();
      await page.getByRole("menuitemradio", { name }).click();
      assert.equal(await page.getByRole("menu").count(), 0, "고르면 메뉴가 닫힌다");
    };
    const back = [...n].reverse();
    assert.deepEqual(await order(), [a, b, c, ...n]);
    await sortBy("이름 (가나다 역순)");
    assert.deepEqual(await order(), [c, b, a, ...back]);
    await sortBy("생성 날짜 (최신순)");
    assert.deepEqual(await order(), [a, b, c, ...back]);
    await sortBy("생성 날짜 (오래된 순)");
    assert.deepEqual(await order(), [a, b, c, ...n]);
    await api(`/notes/${n[5]}`, { method: "PATCH", body: JSON.stringify({ content: "고친 글" }) });
    await sortBy("수정 날짜 (최신순)");
    await page.reload();
    await row(top).click();
    await row(n[5]).waitFor();
    await page.waitForTimeout(400);
    assert.deepEqual((await order()).slice(0, 5), [a, b, c, n[5], n[59]]);
    await sortBy("수정 날짜 (오래된 순)");
    assert.equal((await order()).at(-1), n[5]);
    await sortButton.click();
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/sort.png` });
    await page.getByRole("menuitemradio", { name: "이름 (가나다순)" }).click();
    await ribbon("휴지통");
    await page.getByText(`버린 노트 ${run}`).waitFor();
    assert.equal(await sortButton.isDisabled(), true, "휴지통은 버린 순서 그대로");
    await ribbon("전체");
    await row(n[0]).waitFor();
    await page.waitForTimeout(400);

    const box = async (id) => (await row(id).boundingBox());
    const frame = await list.boundingBox();
    const margin = frame.x + (await list.evaluate((el) => el.clientWidth)) - 12;
    const picked = () => page.evaluate(() => [...document.querySelectorAll("[data-tree-row].bg-sky-100")].filter((r) => !r.closest("[data-tree-collapsed]")).map((r) => r.dataset.treeId));
    const mid = (r) => r.y + r.height / 2;
    /** 오른쪽 여백에서 곧게 끈다. */
    async function sweep(from, to, { hold = false, key } = {}) {
      if (key) await page.keyboard.down(key);
      await page.mouse.move(margin, mid(await box(from)));
      await page.mouse.down();
      await page.mouse.move(margin - 3, mid(await box(to)), { steps: 8 });
      if (!hold) await page.mouse.up();
      if (key) await page.keyboard.up(key);
    }
    /** 끌기 시작하면 맨 위에 "루트로 이동" 칸이 생겨 줄이 밀리므로, 놓을 자리는 그 뒤에 잰다. */
    async function drag(from, to, look) {
      const at = await box(from);
      await page.mouse.move(at.x + 60, mid(at));
      await page.mouse.down();
      await page.mouse.move(at.x + 70, mid(at) + 6, { steps: 4 });
      await page.waitForTimeout(200);
      const goal = await box(to);
      await page.mouse.move(goal.x + 60, mid(goal), { steps: 6 });
      await page.mouse.move(goal.x + 64, mid(goal), { steps: 2 });
      await page.waitForTimeout(100);
      if (look) await look();
      await page.mouse.up();
    }
    const hint = () => page.locator("[data-drag-hint]").evaluate((el) => (el.style.visibility === "visible" ? [...el.children].map((c) => c.textContent) : null));
    const same = async (ids, message) => assert.deepEqual((await picked()).sort(), [...ids].sort(), message);

    // 본문에 커서를 둔 채로 시작해도 Delete 가 본문이 아니라 고른 것에 간다.
    await row(n[0]).click();
    await page.locator(".cm-content").click();
    await sweep(b, n[2]);
    await same([b, c, n[0], n[1], n[2]], "접힌 폴더 안의 노트는 빼고 고른다");
    assert.equal(await page.evaluate(() => !!document.activeElement.closest(".cm-editor")), false, "본문에서 커서가 빠진다");

    await sweep(n[4], n[5], { key: "Control" });
    await same([b, c, n[0], n[1], n[2], n[4], n[5]], "Ctrl 을 누르면 더한다");
    await row(a).click({ modifiers: ["Control"] });
    await row(n[0]).click({ modifiers: ["Control"] });
    await same([a, b, c, n[1], n[2], n[4], n[5]], "Ctrl+클릭으로 폴더도 넣고 뺀다");
    await page.locator("body").press("Escape").catch(() => {});
    await same([], "Esc 로 해제");

    await sweep(n[1], n[3], { hold: true });
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/drag.png` });
    await page.keyboard.press("Escape");
    await page.mouse.up();
    await same([], "끄는 중 Esc 는 되돌린다");

    await sweep(n[1], n[3]);
    await page.mouse.click(margin, mid(await box(n[7])));
    await same([], "빈 곳을 누르면 해제");

    // 아래 끝에 대고 있으면 스크롤하며 계속 고른다.
    await page.mouse.move(margin, mid(await box(n[3])));
    await page.mouse.down();
    await page.mouse.move(margin, frame.y + frame.height - 4, { steps: 5 });
    await page.waitForFunction(() => { const u = document.querySelector("[data-tree-row]").closest("ul"); return u.scrollTop + u.clientHeight >= u.scrollHeight - 1; });
    await page.waitForTimeout(100);
    await page.mouse.up();
    assert.ok((await picked()).length >= 57, `스크롤하며 고름: ${(await picked()).length}`);
    await page.mouse.click(margin, frame.y + frame.height / 2);
    await list.evaluate((el) => { el.scrollTop = 0; });
    await same([]);

    // 고르지 않은 항목은 끌면 그것만 옮겨진다.
    await drag(n[8], a, async () => assert.deepEqual(await hint(), ["n08", '"A" 폴더에 넣기']));
    assert.equal(await page.locator("[data-drag-hint]").count(), 0, "놓으면 안내가 사라진다");
    await page.waitForTimeout(800);
    assert.equal((await noteOf(n[8])).folder_id, a, "하나 끌기는 그대로");
    await row(a).click();
    await page.waitForTimeout(300);

    // 폴더와 노트를 함께 옮긴다. 자기 자신에는 놓지 못한다.
    await sweep(b, n[19]);
    assert.equal((await picked()).length, 21);
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/picked.png` });
    await drag(n[3], b, async () => assert.deepEqual(await hint(), ["폴더 2개, 노트 19개"], "놓을 수 없는 곳"));
    await page.waitForTimeout(500);
    assert.equal((await noteOf(n[3])).folder_id, top, "고른 폴더 안으로는 못 간다");
    most = 0;
    const started = Date.now();
    const sent = [];
    page.on("request", (r) => { if (r.method() !== "GET" && /\/api\/notes\//.test(r.url())) sent.push(`${r.method()} ${new URL(r.url()).pathname}`); });
    await drag(n[3], a, async () => {
      assert.deepEqual(await hint(), ["폴더 2개, 노트 19개", '"A" 폴더에 넣기']);
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/move.png` });
    });
    await page.waitForFunction((id) => !document.querySelector(`[data-tree-id="${id}"]`).closest("ul").parentElement.closest("li").querySelector(".opacity-40"), n[0]);
    for (let i = 0; i < 40 && (await folderOf(c)).parent_id !== a; i += 1) await page.waitForTimeout(250);
    for (const id of n.slice(0, 20)) assert.equal((await noteOf(id)).folder_id, a);
    assert.equal((await folderOf(b)).parent_id, a);
    assert.equal((await folderOf(c)).parent_id, a);
    assert.deepEqual(sent, ["POST /api/notes/move"], "노트는 요청 하나로 옮긴다");
    if (SHOTS) console.log('옮기는 데', Date.now() - started, 'ms');
    assert.ok(most <= 4, `동시에 보낸 요청 ${most}개`);
    await page.waitForTimeout(800);

    // 이미 들어 있는 폴더 위에 놓으면 그대로다 (바깥 폴더나 루트로 나가지 않는다).
    await page.keyboard.press("Escape");
    await drag(n[5], a);
    await page.waitForTimeout(500);
    assert.equal((await noteOf(n[5])).folder_id, a);

    // 같은 이름이 있어 못 옮긴 것만 제자리에 남고, 어느 노트인지 알려 준다.
    await page.setViewportSize({ width: 1200, height: 1500 }); // A 를 펼친 채로 n22 까지 보이게
    const clash = await note("n21", a);
    const clash2 = await note("n22", a);
    await row(clash2).waitFor({ timeout: 10000 });
    await page.waitForTimeout(400);
    await sweep(n[20], n[22]);
    await drag(n[20], a);
    await page.getByText("3개 중 2개는 옮기지 못했습니다. 'n21', 'n22': 옮길 폴더에 같은 이름의 노트가 이미 있습니다.").waitFor();
    assert.deepEqual(await Promise.all([20, 21, 22].map(async (i) => (await noteOf(n[i])).folder_id)), [a, top, top]);
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/clash.png` });
    await same([n[21], n[22]], "못 옮긴 것은 고른 채로 남는다");
    for (const id of [clash, clash2]) await api(`/notes/${id}?permanent=true`, { method: "DELETE" });
    await row(clash2).waitFor({ state: "detached", timeout: 10000 });
    await page.setViewportSize({ width: 1200, height: 800 });
    await page.waitForTimeout(400);

    // 아카이브: 폴더는 폴더째, 노트는 하나씩.
    await page.keyboard.press("Escape");
    await sweep(c, n[1]);
    await same([c, inA, n[0], n[1]]);
    await row(n[0]).click({ button: "right" });
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/menu.png` });
    await page.locator("#tree-context-menu").getByText("아카이브에 넣기").click();
    await page.getByRole("dialog").getByText("폴더 1개, 노트 3개").waitFor();
    await page.getByRole("dialog").getByRole("button", { name: "아카이브에 넣기" }).click();
    await row(n[1]).waitFor({ state: "detached" });
    assert.equal((await noteOf(n[0])).is_archived, true);
    assert.equal((await folderOf(c)).archived, true);

    // 삭제: 노트는 휴지통, 폴더는 삭제, 고르지 않은 것은 루트로.
    const leftover = await note(`left ${run}`, b);
    await page.reload();
    await row(top).waitFor();
    if (await row(n[2]).evaluate((el) => !!el.closest("[data-tree-collapsed]"))) {
      for (const id of [top, a]) if (await row(id).evaluate((el) => el.nextElementSibling.hasAttribute("data-tree-collapsed"))) await row(id).click();
    }
    await page.waitForTimeout(500);
    await sweep(b, n[3]);
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/before-delete.png` });
    await same([b, n[2], n[3]]);
    await page.keyboard.press("Delete");
    await page.getByRole("dialog").getByText("고르지 않은 노트 1개는 지우지 않고 루트로").waitFor();
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/delete.png` });
    await page.getByRole("dialog").getByRole("button", { name: "삭제", exact: true }).click();
    await row(b).waitFor({ state: "detached" });
    assert.equal(await folderOf(b), undefined);
    assert.equal((await noteOf(leftover)).folder_id, null);
    const trash = (await api("/notes?trash=true")).map((x) => x.id);
    assert.ok(trash.includes(n[2]) && trash.includes(n[3]) && !trash.includes(n[4]), "고른 노트만 휴지통으로");
    assert.deepEqual(errors, []);
    console.log("PASS 사이드바 여러 개 선택");
  } finally {
    await browser.close();
    for (const id of notes) await api(`/notes/${id}?permanent=true`, { method: "DELETE" }).catch(() => {});
    for (const id of folders.reverse()) await api(`/folders/${id}`, { method: "DELETE" }).catch(() => {});
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
