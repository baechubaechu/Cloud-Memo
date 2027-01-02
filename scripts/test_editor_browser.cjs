// 본문 에디터(web/src/components/memo/live)를 진짜 브라우저에서 써 본다. API 와 웹이 떠 있어야 하고, 시험용 DB 에서만 돌린다.
//   bash scripts/dev-linux.sh up && node scripts/test_editor_browser.cjs [이름 일부]
// 줄 위치 비교: 손그림은 픽셀 좌표로 저장되므로 줄 위치가 fixtures/editor_layout.json 에 적힌 것과 같아야 한다.
// 줄을 통째로 그리던 예전 에디터에서 잰 값이다. 그 자리에 맞춰 그린 그림이 있으므로 새로 재서 덮어쓰지 말 것.
// 컴퓨터마다 글자 폭이 조금 달라 긴 문단이 한 줄 더 넘어갈 수 있어서, 긴 문단은 [x, y, 줄 수]로 적고 줄 수의 차이만큼은 빼고 본다.
// 한글: 개발자 도구 통로의 imeSetComposition 으로 실제 조합 이벤트를 낸다. 실제 입력기는 사람이 확인한다.
const assert = require("node:assert/strict");
const { chromium } = require("../web/node_modules/playwright");
const LAYOUT_AT = require("./fixtures/editor_layout.json");

const WEB = process.env.WEB_URL || "http://localhost:3000";
const API = process.env.API_URL || "http://localhost:8000";
const PASSWORD = process.env.INITIAL_USER_PASSWORD || "1234";
const only = process.argv[2];
const run = Math.random().toString(36).slice(2, 7);
const made = [];
let token;

async function api(path, options = {}) {
  const res = await fetch(`${API}/api${path}`, {
    ...options,
    headers: { Authorization: `Bearer ${token}`, ...(typeof options.body === "string" ? { "Content-Type": "application/json" } : {}) },
  });
  if (!res.ok) throw new Error(`${path}: ${res.status} ${await res.text()}`);
  return res.json();
}

/** 노트의 ⋮ 메뉴에서 고른다. */
async function fromMenu(page, name) {
  await page.click('button[aria-label="노트 메뉴 열기"]');
  await page.locator("#note-menu button").filter({ hasText: name }).first().click();
}

async function newNote(name, content, title = `ZZED ${run} ${name}`) {
  const note = await api("/notes", { method: "POST", body: JSON.stringify({ title, content }) });
  made.push(note.id);
  return note;
}

async function attach(noteId, name, type, bytes) {
  const form = new FormData();
  form.append("file", new Blob([bytes], { type }), name);
  const res = await fetch(`${API}/api/notes/${noteId}/attachments`, { method: "POST", headers: { Authorization: `Bearer ${token}` }, body: form });
  if (!res.ok) throw new Error(`첨부: ${res.status} ${await res.text()}`);
  return (await res.json()).id;
}

let browser;
/** 노트를 연 화면과, 자주 쓰는 동작. */
async function open(note, { viewport = { width: 1300, height: 900 }, touch = false } = {}) {
  const context = await browser.newContext({ viewport, hasTouch: touch, isMobile: touch, locale: "ko-KR" });
  await context.addInitScript((t) => localStorage.setItem("cloud_memo_token", t), token);
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => { if (m.type() === "error" && /CodeMirror|RangeError|TypeError/.test(m.text())) errors.push(m.text()); });
  await page.goto(`${WEB}/memo?note=${note.id}`);
  await page.waitForFunction((title) => document.querySelector(".memo-title-input")?.value === title && document.querySelector(".cm-content"), note.title, { timeout: 60000 });
  await page.evaluate(() => document.fonts.ready);
  await page.waitForFunction(() => [...document.querySelectorAll(".memo-attachment-img")].every((img) => img.complete && img.naturalWidth > 0));
  await page.waitForTimeout(400);
  const ed = {
    page,
    errors,
    doc: () => page.evaluate(() => document.querySelector(".cm-content").cmTile.view.state.doc.toString()),
    head: () => page.evaluate(() => document.querySelector(".cm-content").cmTile.view.state.selection.main.head),
    /** 커서를 원문의 위치에 둔다. 글을 주면 그 글 바로 뒤. */
    put: (at) => page.evaluate((where) => {
      const view = document.querySelector(".cm-content").cmTile.view;
      const doc = view.state.doc.toString();
      const anchor = typeof where === "number" ? where : doc.indexOf(where) + where.length;
      view.focus();
      view.dispatch({ selection: { anchor }, scrollIntoView: true });
    }, at).then(() => page.waitForTimeout(60)),
    /** 숨긴 기호를 뺀, 화면에 보이는 글. */
    shown: () => page.evaluate(() => [...document.querySelectorAll(".cm-content > *")].map((el) => el.innerText.replace(/[\u200b\n]/g, "")).join("\n")),
    keys: async (...keys) => { for (const key of keys) await page.keyboard.press(key); await page.waitForTimeout(40); },
    type: (text) => page.keyboard.type(text, { delay: 5 }).then(() => page.waitForTimeout(40)),
    async ime(steps, end) {
      ed.cdp ??= await context.newCDPSession(page);
      for (const text of steps) {
        await ed.cdp.send("Input.imeSetComposition", { text, selectionStart: text.length, selectionEnd: text.length });
        await page.waitForTimeout(30);
      }
      await ed.cdp.send("Input.insertText", { text: end ?? steps[steps.length - 1] });
      await page.waitForTimeout(80);
    },
    saved: async () => { await page.waitForTimeout(2500); return (await api(`/notes/${note.id}`)).content; },
    async close() {
      assert.deepEqual(errors, [], "화면 오류");
      await context.close();
    },
  };
  return ed;
}

const tests = {};
module.exports = { tests };

const long = "긴 문단이 여러 줄로 넘어가도 두 에디터에서 같은 자리에 줄이 놓여야 그 위에 그린 그림이 어긋나지 않는다. ".repeat(3);
const LAYOUT = [
  "p00 첫 줄", "", `p01 ${long}`, "# p02 큰 제목", "p03 본문", "## p04 **굵은** 중간 제목", "### p05 작은 제목", "#### p06 더 작은 제목", "p07 본문",
  "- p08 목록", "- p09 **굵게** 와 `코드` 와 [링크](https://example.com/a)", "    - p10 하위 목록", `- p11 ${long}`, "1. p12 번호", "2. p13 번호", `    1. p14 ${long}`,
  "- [ ] p15 할 일", "- [x] p16 한 일", `- [ ] p17 ${long}`, "p18 본문", "> p19 인용", "p20 본문", "---", "p21 본문",
  "```js", "p22 = 1;", "", "```", "p23 본문", "p24 [[폴더/노트|별명]] 과 [[다른 노트]] 링크", `p25 **${long.trim()}**`, `p26 앞 \`${"코드 ".repeat(30)}\` 뒤`,
  "", "", "p27 끝에서 둘째", "p28 마지막 줄",
];

async function probes(ed) {
  return ed.page.evaluate(() => {
    const layer = document.querySelector(".memo-overlay-layer").getBoundingClientRect();
    const out = {};
    const walker = document.createTreeWalker(document.querySelector(".cm-content"), NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const node = walker.currentNode;
      for (const m of node.data.matchAll(/p\d\d/g)) {
        const range = document.createRange();
        range.setStart(node, m.index);
        range.setEnd(node, m.index + 3);
        const r = range.getBoundingClientRect();
        out[m[0]] = { x: Math.round((r.left - layer.left) * 10) / 10, y: Math.round((r.top - layer.top) * 10) / 10 };
        range.selectNodeContents(node.parentElement.closest(".cm-line"));
        const line = parseFloat(getComputedStyle(document.querySelector(".cm-content")).lineHeight);
        const rects = [...range.getClientRects()].filter((b) => b.width > 0);
        const height = Math.max(...rects.map((b) => b.bottom)) - Math.min(...rects.map((b) => b.top));
        Object.assign(out[m[0]], { line, rows: Math.max(1, Math.ceil(height / line - 0.3)) });
      }
    }
    document.querySelectorAll(".memo-attachment-img").forEach((img, i) => {
      const r = img.getBoundingClientRect();
      out[`image${i}`] = { x: Math.round((r.left - layer.left) * 10) / 10, y: Math.round((r.top - layer.top) * 10) / 10 };
    });
    return out;
  });
}

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAoAAAAFCAIAAADzBuo/AAAAFklEQVR42mNkYPj/n4GBgYGJAQkMbQ4AqEQCCZkRsqYAAAAASUVORK5CYII=", "base64");

for (const [name, view] of Object.entries({
  "데스크톱": { viewport: { width: 1300, height: 3200 } },
  "좁은 창": { viewport: { width: 900, height: 3200 } },
  "폰": { viewport: { width: 390, height: 4200 }, touch: true },
})) {
  tests[`줄 위치가 그대로다 (${name})`] = async () => {
    const note = await newNote(`위치 ${name}`, "");
    const id = await attach(note.id, "그림.png", "image/png", PNG);
    const file = await attach(note.id, "글.txt", "text/plain", "글");
    const image = (alt) => `![${alt}](attachment://${id})`;
    const lines = [...LAYOUT.slice(0, -1), image("그림|w=200"), "p30 이미지 아래", image("그림|w=200|align=center"), image("그림|w=300"), "p31 이미지 둘 아래", `[글.txt](attachment://${file})`, "p32 파일 아래", LAYOUT.at(-1)];
    await api(`/notes/${note.id}`, { method: "PATCH", body: JSON.stringify({ content: lines.join("\n") }) });
    const ed = await open(note, view);
    const now = await probes(ed);
    if (process.env.SHOTS) await ed.page.screenshot({ path: `${process.env.SHOTS}/${name}.png` });
    const moved = [];
    let wrapped = 0;
    for (const [key, [x, y, rows]] of Object.entries(LAYOUT_AT[name]).sort((p, q) => p[1][1] - q[1][1])) {
      const got = now[key];
      if (!got || Math.abs(y + wrapped - got.y) > 0.6 || Math.abs(x - got.x) > 1.1) moved.push(`${key} ${x},${y + wrapped} → ${got?.x},${got?.y}`);
      if (rows && got) wrapped += (got.rows - rows) * got.line;
    }
    assert.deepEqual(moved, []);
    await ed.close();
  };
}

const at = (text, needle) => text.indexOf(needle) + needle.length;

tests["커서가 닿은 기호만 보인다"] = async () => {
  const ed = await open(await newNote("기호", "첫 줄\n**굵은** 글과 *기운* 글 ~~지운~~ ==칠한== **'인용'**은\n## 제목\n- 목록\n1 * 2 * 3 과 snake_case_name\n글\n---\n끝"));
  const drawn = "첫 줄\n굵은 글과 기운 글 지운 칠한 '인용'은\n제목\n- 목록\n1 * 2 * 3 과 snake_case_name\n글\n\n끝";
  assert.equal(await ed.shown(), drawn);
  await ed.put("첫 줄");
  assert.equal(await ed.shown(), drawn);
  await ed.put("**굵");
  assert.equal(await ed.shown(), drawn.replace("굵은", "**굵은**"));
  await ed.put("기운");
  assert.equal(await ed.shown(), drawn.replace("기운", "*기운*"));
  await ed.put("제목");
  assert.equal(await ed.shown(), drawn.replace("제목", "## 제목"));
  await ed.put("\n---");
  assert.equal(await ed.shown(), drawn.replace("\n\n끝", "\n---\n끝"));
  const style = await ed.page.evaluate(() => ["memo-em", "memo-strike", "memo-strong"].map((c) => { const s = getComputedStyle(document.querySelector(`.${c}`)); return [s.fontStyle, s.textDecorationLine, s.fontWeight]; }));
  assert.equal(style[0][0], "italic");
  assert.equal(style[1][1], "line-through");
  assert.equal(style[2][2], "700");
  await ed.close();
};

tests["방향키는 보이는 줄 단위로 움직인다"] = async () => {
  const para = "가나다라 마바사 아자차카 타파하 ".repeat(20).trim();
  const ed = await open(await newNote("방향키", `위\n${para}\n아래`));
  await ed.put(0);
  await ed.keys("ArrowDown", "ArrowDown");
  const head = await ed.head();
  assert.ok(head > 2 + 20 && head < 2 + para.length - 20, `문단 가운데: ${head}`);
  await ed.keys("End");
  await ed.keys("Home");
  await ed.close();
};

tests["한글 조합이 끊기지 않는다"] = async () => {
  const text = "글 \n- \n- [ ] \n# \n> \n**굵게**\n| a | b |\n|---|---|\n| 1 | 2 |\n끝";
  const note = await newNote("한글", text);
  const ed = await open(note);
  await ed.page.evaluate(() => {
    window.ends = 0;
    document.addEventListener("compositionend", () => { window.ends += 1; }, true);
  });
  const steps = ["ㅎ", "하", "한", "한ㄱ", "한그", "한글"];
  let want = text;
  let n = 0;
  for (const spot of ["글 ", "\n- ", "- [ ] ", "\n# ", "\n> ", "**굵", "**굵한글게**", "끝"]) {
    await ed.put(spot);
    await ed.ime(steps);
    want = want.slice(0, at(want, spot)) + "한글" + want.slice(at(want, spot));
    assert.equal(await ed.doc(), want, `자리: ${JSON.stringify(spot)}`);
    n += 1;
    assert.equal(await ed.page.evaluate(() => window.ends), n, `조합이 한 번에 끝난다: ${JSON.stringify(spot)}`);
  }
  await ed.page.click(".memo-live-table td >> nth=0");
  await ed.keys("End");
  await ed.ime(steps);
  want = want.replace("| 1 |", "| 1한글 |");
  assert.equal(await ed.doc(), want, "표 칸");
  assert.equal(await ed.page.evaluate(() => window.ends), n + 1, "표 칸의 조합");
  await ed.type(" 셋");
  want = want.replace("1한글", "1한글 셋");
  assert.equal(await ed.doc(), want);
  assert.equal(await ed.saved(), want);
  await ed.close();
};

tests["이미지와 오디오가 입력 중에 다시 그려지지 않는다"] = async () => {
  const note = await newNote("첨부", "");
  const image = await attach(note.id, "그림.png", "image/png", PNG);
  const audio = await attach(note.id, "소리.mp3", "audio/mpeg", "x");
  const text = `위\n![그림](attachment://${image})\n![audio:소리](attachment://${audio})\n아래`;
  await api(`/notes/${note.id}`, { method: "PATCH", body: JSON.stringify({ content: text }) });
  const ed = await open(note);
  await ed.page.evaluate(() => {
    window.kept = [document.querySelector(".memo-attachment-img"), document.querySelector("audio")];
    window.changes = 0;
    new MutationObserver((list) => { for (const m of list) for (const node of [...m.addedNodes, ...m.removedNodes]) if (node.nodeType === 1 && window.kept.some((k) => node.contains(k))) window.changes += 1; })
      .observe(document.querySelector(".cm-content"), { childList: true, subtree: true });
  });
  const same = () => ed.page.evaluate(() => window.kept[0] === document.querySelector(".memo-attachment-img") && window.kept[1] === document.querySelector("audio") && window.kept.every((k) => k.isConnected));
  await ed.put("위");
  await ed.type(" 글을 친다");
  await ed.keys("Enter");
  await ed.type("새 줄");
  assert.ok(await same(), "위에 쓰는 동안");
  assert.equal(await ed.page.evaluate(() => window.changes), 0, "떼었다 붙이지도 않는다");
  // 정렬과 크기
  await ed.page.click(".memo-attachment-img");
  assert.ok(await same(), "눌러 골라도");
  await ed.page.click(".memo-image-toolbar button >> nth=1");
  assert.match(await ed.doc(), /!\[그림\|align=center\]/);
  assert.ok(await same(), "정렬을 바꿔도");
  const grip = await ed.page.locator(".memo-image-resize-handle").boundingBox();
  await ed.page.mouse.move(grip.x + 5, grip.y + 5);
  await ed.page.mouse.down();
  await ed.page.mouse.move(grip.x - 95, grip.y + 5, { steps: 4 });
  await ed.page.mouse.up();
  assert.match(await ed.doc(), /!\[그림\|w=260\|align=center\]/);
  assert.ok(await same(), "크기를 바꿔도");
  // 이미지 바로 뒤에 치면 다음 줄로 내려간다
  const marker = (await ed.doc()).split("\n")[2];
  await ed.put(marker);
  await ed.type("영문");
  await ed.put(marker);
  await ed.ime(["ㅎ", "하", "한"]);
  assert.equal(await ed.doc(), `위 글을 친다\n새 줄\n${marker}\n한\n영문\n![audio:소리](attachment://${audio})\n아래`);
  await ed.put("한\n영문");
  // 지우기: 이미지 뒤에서 Backspace, 삭제 단추
  await ed.put(marker);
  await ed.keys("Backspace");
  assert.ok(!(await ed.doc()).includes("그림"));
  await ed.keys("Control+z");
  assert.ok((await ed.doc()).includes(marker));
  await ed.page.click(".memo-attachment-img");
  await ed.page.click(".memo-image-remove");
  assert.ok(!(await ed.doc()).includes("그림"));
  await ed.close();
};

tests["표 칸을 바로 고친다"] = async () => {
  const text = "위\n| 이름 | 값 |\n|:--|--:|\n| 가 | **나** |\n| 다 | [[노트\\|별명]] |\n아래";
  const ed = await open(await newNote("표", text));
  const cell = (row, col) => ed.page.locator(`.memo-live-table [data-row="${row}"][data-col="${col}"]`);
  assert.equal(await cell(1, 1).innerText(), "나");
  assert.equal(await cell(2, 1).innerText(), "별명");
  await cell(1, 0).click();
  await ed.type("|b");
  assert.ok((await ed.doc()).includes("| 가\\|b | **나** |"), await ed.doc());
  assert.equal(await ed.page.locator(".memo-live-table").count(), 1);
  await ed.keys("Tab");
  await ed.keys("End");
  await ed.type("!");
  assert.ok((await ed.doc()).includes("| **나**! |"), await ed.doc());
  await ed.keys("Tab", "Tab", "Tab");
  assert.equal((await ed.doc()).split("\n").length, 7, "마지막 칸에서 Tab 은 줄을 늘린다");
  await ed.type("새 줄");
  assert.equal((await ed.doc()).split("\n")[5], "| 새 줄 |  |");
  await ed.page.click(".memo-table-tools button >> text=열 추가");
  await ed.type("열");
  assert.equal((await ed.doc()).split("\n").slice(1).join("\n"), "| 이름 |  | 값 |\n| :-- | --- | --: |\n| 가\\|b |  | **나**! |\n| 다 |  | [[노트\\|별명]] |\n| 새 줄 | 열 |  |\n아래");
  await ed.page.click(".memo-table-tools button >> text=열 삭제");
  await ed.page.click(".memo-table-tools button >> text=행 삭제");
  assert.equal((await ed.doc()).split("\n").slice(1).join("\n"), "| 이름 | 값 |\n| :-- | --: |\n| 가\\|b | **나**! |\n| 다 | [[노트\\|별명]] |\n아래");
  await ed.page.waitForTimeout(700);
  await ed.type("X");
  await ed.keys("Control+z");
  assert.ok(!(await ed.doc()).includes("X"), "되돌리기");
  // 붙여넣은 줄바꿈은 <br>
  await cell(1, 0).click();
  await ed.keys("Control+a");
  await ed.page.evaluate(() => { const data = new DataTransfer(); data.setData("text/plain", "한\n두"); document.activeElement.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true })); });
  assert.ok((await ed.doc()).includes("| 한<br>두 |"), await ed.doc());
  // 방향키로 드나들기
  await ed.keys("Escape");
  assert.equal(await ed.head(), (await ed.doc()).length - 2);
  await ed.keys("ArrowUp");
  await ed.page.waitForTimeout(80);
  assert.equal(await ed.page.locator(".memo-live-table .is-editing").count(), 1, "↑ 로 표에 들어간다");
  await ed.keys("ArrowUp", "ArrowUp", "ArrowUp");
  assert.ok((await ed.head()) <= 1, "맨 윗줄에서 ↑ 는 표를 나간다");
  await ed.keys("ArrowDown");
  await ed.page.waitForTimeout(80);
  await ed.type("Z");
  assert.ok(/\| (Z이름|이름Z|이Z름) \|/.test(await ed.doc()), await ed.doc());
  // 원문
  await ed.page.click(".memo-table-tools button >> text=</>");
  assert.equal(await ed.page.locator(".memo-live-table").count(), 0);
  await ed.put("위");
  assert.equal(await ed.page.locator(".memo-live-table").count(), 1);
  const doc = await ed.doc();
  assert.equal(await ed.saved(), doc);
  await ed.close();
};

tests["글 끝의 표 아래에 쓸 수 있다"] = async () => {
  const ed = await open(await newNote("끝 표", "| a | b |\n|---|---|\n| 1 | 2 |"));
  await ed.page.click('.memo-live-table [data-row="1"][data-col="0"]');
  await ed.keys("ArrowDown");
  await ed.type("아래");
  assert.equal(await ed.doc(), "| a | b |\n|---|---|\n| 1 | 2 |\n아래");
  await ed.page.click('.memo-live-table [data-row="0"][data-col="0"]');
  await ed.keys("ArrowUp");
  await ed.type("위");
  assert.equal(await ed.doc(), "위\n| a | b |\n|---|---|\n| 1 | 2 |\n아래");
  await ed.close();
};

tests["다른 기기의 수정이 들어와도 쓰던 칸이 남는다"] = async () => {
  const note = await newNote("동기화", "위\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n아래");
  const ed = await open(note);
  await ed.page.click('.memo-live-table [data-row="1"][data-col="0"]');
  await ed.type("x");
  await ed.saved();
  const now = await api(`/notes/${note.id}`);
  await api(`/notes/${note.id}`, { method: "PATCH", body: JSON.stringify({ content: now.content.replace("위", "위 새 글") }) });
  await ed.page.waitForFunction(() => document.querySelector(".cm-content").innerText.includes("새 글"), null, { timeout: 15000 });
  await ed.type("y");
  assert.equal(await ed.doc(), "위 새 글\n\n| a | b |\n|---|---|\n| 1xy | 2 |\n\n아래");
  await ed.close();
};

tests["누르기: 체크박스, 링크, 끌어 고르기, 접기"] = async () => {
  const target = await newNote("링크 대상", "대상 글");
  const text = `- [ ] 할 일\n    - [x] 하위\n[바깥](https://example.com/x) 와 https://example.com/bare 를\n[[${target.title}]] 로\n앞 **굵은 글** 뒤\n# 하나\n본문 하나\n| a | b |\n|---|---|\n| 1 | 2 |\n## 둘\n본문 둘\n# 셋\n끝`;
  const ed = await open(await newNote("누르기", text));
  await ed.page.click(".memo-live-check button >> nth=0");
  assert.ok((await ed.doc()).startsWith("- [x] 할 일"));
  await ed.page.click(".memo-live-check button >> nth=0");
  assert.equal(await ed.doc(), text);
  const boxes = await ed.page.evaluate(() => [...document.querySelectorAll(".memo-live-check button")].map((b) => b.getBoundingClientRect().left));
  assert.equal(boxes[1] - boxes[0], 24, "하위 할 일은 들여쓴다");
  await ed.page.context().route("https://example.com/**", (route) => route.fulfill({ body: "ok" }));
  for (const href of ["https://example.com/x", "https://example.com/bare"]) {
    const [popup] = await Promise.all([ed.page.waitForEvent("popup"), ed.page.click(`[data-href="${href}"]`)]);
    await popup.waitForLoadState();
    assert.equal(popup.url(), href);
    await popup.close();
  }
  // 굵은 글을 가로질러 끌어도 누르고 있는 동안 글이 밀리지 않는다
  const box = await ed.page.locator(".memo-strong").boundingBox();
  await ed.page.mouse.move(box.x + 1, box.y + 8);
  await ed.page.mouse.down();
  await ed.page.mouse.move(box.x + box.width - 1, box.y + 8, { steps: 6 });
  assert.equal((await ed.page.locator(".memo-strong").boundingBox()).x, box.x);
  await ed.page.mouse.up();
  await ed.page.waitForTimeout(60);
  assert.equal(await ed.page.evaluate(() => { const s = document.querySelector(".cm-content").cmTile.view.state; return s.sliceDoc(s.selection.main.from, s.selection.main.to); }), "굵은 글");
  // 접기
  const line = await ed.page.locator(".memo-foldable >> nth=0").boundingBox();
  await ed.page.mouse.click(line.x - 11, line.y + line.height / 2);
  assert.ok(!(await ed.shown()).includes("본문"), await ed.shown());
  assert.ok((await ed.shown()).includes("셋"));
  await ed.page.click(".cm-foldPlaceholder");
  assert.ok((await ed.shown()).includes("본문 둘"));
  assert.equal(await ed.doc(), text);
  await ed.page.click(`[data-link="${target.title}"]`);
  await ed.page.waitForFunction((title) => document.querySelector(".memo-title-input").value === title, target.title);
  await ed.close();
};

tests["찾기, 슬래시 메뉴, 위키링크 자동완성"] = async () => {
  const target = await newNote("자동 완성", "");
  const ed = await open(await newNote("찾기", "**찾을 말** 하나\n| 찾을 말 | b |\n|---|---|\n| 1 | 2 |\n끝"));
  await ed.put("끝");
  await ed.keys("Control+f");
  await ed.page.keyboard.type("찾을 말");
  await ed.page.waitForTimeout(100);
  assert.ok(await ed.page.locator(".cm-searchMatch").count() >= 1);
  await ed.keys("Enter", "Enter");
  assert.equal(await ed.page.locator(".memo-live-table").count(), 0, "표 안에서 찾은 말은 원문에서 보여 준다");
  await ed.keys("Escape");
  await ed.put("끝");
  await ed.keys("Enter");
  await ed.type("/체크");
  await ed.page.waitForTimeout(100);
  await ed.keys("Enter");
  await ed.page.waitForTimeout(100);
  await ed.type("할 일");
  await ed.keys("Enter");
  await ed.type("다음");
  assert.ok((await ed.doc()).endsWith("끝\n- [ ] 할 일\n- [ ] 다음"), await ed.doc());
  await ed.page.click('.memo-live-table [data-row="1"][data-col="0"]');
  await ed.type(` [[${target.title}`);
  await ed.page.waitForSelector(".memo-wikilink-completion li");
  await ed.page.waitForTimeout(150);
  await ed.keys("Enter");
  assert.ok((await ed.doc()).includes(`| 1 [[/${target.title}]] | 2 |`), await ed.doc());
  await ed.close();
};

tests["서식 단축키와 목차"] = async () => {
  const text = ["첫 줄", "| 가 | 나 |", "|---|---|", "| 하나 | 둘 |", "", "# 큰 제목", "본문", "## 작은 제목", "끝"].join("\n");
  const ed = await open(await newNote("서식", text));
  const view = () => ed.shown();
  await ed.put("첫");
  await ed.keys("End", "Control+b");
  await ed.ime(["ㄱ", "구", "굵"], "굵게");
  assert.ok((await ed.doc()).startsWith("첫 줄**굵게**\n"), await ed.doc());
  await ed.keys("Control+b");
  await ed.type(" 끝");
  assert.ok((await view()).startsWith("첫 줄굵게 끝"), await view());
  // 표 칸 안
  await ed.page.click('.memo-live-table [data-row="1"][data-col="0"]');
  await ed.keys("Control+a", "Control+i");
  assert.ok((await ed.doc()).includes("| *하나* | 둘 |"), await ed.doc());
  await ed.keys("Control+l");
  assert.ok((await ed.doc()).includes("\n| *하나* | 둘 |"), "표 줄 앞에 체크박스를 넣지 않는다");
  await ed.keys("End", "Control+d");
  assert.ok(/\| \*하나\*\d{4}-\d\d-\d\d \| 둘 \|/.test(await ed.doc()), await ed.doc());
  // 체크박스
  await ed.put("본문");
  await ed.keys("Control+l");
  assert.ok((await ed.doc()).includes("\n- [ ] 본문"));
  await ed.keys("Control+l");
  assert.ok((await ed.doc()).includes("\n- [x] 본문"));
  await ed.put("끝\n".trim());
  await ed.keys("Control+End", "Enter");
  await ed.type("[] 새 일");
  assert.ok((await ed.doc()).endsWith("끝\n- [ ] 새 일"), await ed.doc());
  // 목차: 접힌 제목 안의 제목으로 가면 펼쳐진다.
  if (!(await ed.page.locator('nav[aria-label="목차"]').count())) await fromMenu(ed.page, "목차");
  await ed.page.waitForTimeout(400);
  const at = await ed.page.locator(".cm-line.memo-foldable").first().boundingBox();
  await ed.page.mouse.click(at.x - 11, at.y + at.height / 2);
  await ed.page.waitForTimeout(80);
  assert.ok(!(await view()).includes("작은 제목"), await view());
  await ed.page.click('nav[aria-label="목차"] >> text=작은 제목');
  await ed.page.waitForTimeout(100);
  assert.ok((await view()).includes("작은 제목"), "목차로 가면 펼쳐진다");
  assert.equal(await ed.head(), (await ed.doc()).indexOf("작은 제목") + 5);
  await ed.close();
};

tests["그림을 표 안의 커서 자리에 넣어도 표가 깨지지 않는다"] = async () => {
  const ed = await open(await newNote("표와 그림", "| a | b |\n|---|---|\n| 1 | 2 |\n끝"));
  await ed.page.click('.memo-live-table [data-row="1"][data-col="0"]');
  await ed.page.setInputFiles('input[type=file][accept="image/*"]', { name: "a.png", mimeType: "image/png", buffer: PNG });
  await ed.page.waitForSelector(".memo-attachment-img");
  assert.match(await ed.doc(), /^\| a \| b \|\n\|---\|---\|\n\| 1 \| 2 \|\n!\[a\.png\]\(attachment:[^\n]+\)\n+끝$/);
  await ed.close();
};

tests["목록 표시 뒤의 Backspace 는 스페이스를 치기 전으로 되돌린다"] = async () => {
  const ed = await open(await newNote("목록 되돌리기", "- [ ] 할 일\n끝\n- 점\n끝2\n    - [x] 하위"));
  const { page } = ed;
  const checks = () => page.locator(".memo-live-check").count();
  await ed.put("할 일");
  await ed.keys("Enter", "Backspace");
  assert.equal(await ed.doc(), "- [ ] 할 일\n[]\n끝\n- 점\n끝2\n    - [x] 하위");
  assert.equal(await page.locator(".cm-line").nth(1).innerText(), "[]", "글자로 보인다");
  assert.equal(await checks(), 2);
  await ed.keys("Space");
  assert.equal(await checks(), 3, "스페이스를 치면 다시 체크박스다");
  await ed.type("둘째");
  await ed.put("- 점");
  await ed.keys("Enter", "Backspace");
  assert.equal(await ed.doc(), "- [ ] 할 일\n- [ ] 둘째\n끝\n- 점\n-\n끝2\n    - [x] 하위");
  const dash = page.locator(".cm-line").nth(4);
  assert.equal(await dash.innerText(), "-");
  assert.notEqual(await dash.evaluate((el) => getComputedStyle(el).color), "rgba(0, 0, 0, 0)");
  assert.equal(await page.locator(".memo-live-bullet").count(), 1);
  await ed.keys("Space");
  assert.equal(await page.locator(".memo-live-bullet").count(), 2, "스페이스를 치면 다시 글머리표다");
  await ed.type("둘");
  // 들여쓴 항목은 들여쓰기를 지키고, 뒤에 글이 있어도 된다.
  await ed.put("    - [x] ");
  await ed.keys("Backspace");
  assert.ok((await ed.doc()).endsWith("\n- 둘\n끝2\n    []하위"), await ed.doc());
  await ed.keys("Space");
  assert.ok((await ed.doc()).endsWith("\n    - [ ] 하위"), await ed.doc());
  await ed.close();
};

tests["글이 없는 체크박스 뒤에도 커서가 보인다"] = async () => {
  const ed = await open(await newNote("체크박스 커서", "첫 줄\n"));
  const caret = () => ed.page.evaluate(() => {
    const r = document.querySelector(".cm-cursor-primary").getBoundingClientRect();
    return { x: r.x, y: r.y, height: r.height };
  });
  const same = (a, b, what) => {
    for (const key of ["x", "y", "height"]) assert.ok(Math.abs(a[key] - b[key]) <= 1, `${what}: ${JSON.stringify([a, b])}`);
  };
  await ed.put("첫 줄\n");
  await ed.type("[] ");
  assert.equal(await ed.doc(), "첫 줄\n- [ ] ");
  // 글이 있을 때 글 맨 앞에 놓은 커서와 자리도 높이도 같아야 한다.
  const made = await caret();
  assert.ok(made.height > 10, `커서 높이 ${made.height}`);
  await ed.type("가");
  await ed.keys("Home");
  same(made, await caret(), "새로 만든 체크박스");
  await ed.keys("End", "Enter", "Tab");
  const next = await caret();
  await ed.type("나");
  await ed.keys("Home");
  same(next, await caret(), "Enter 로 이어 만들고 들여쓴 체크박스");
  await ed.close();
};

tests["제목의 접기 화살표는 제목 높이 어디를 눌러도 된다"] = async () => {
  const ed = await open(await newNote("화살표", "처음\n# 큰 제목\n본문\n## 중간\n글\n### 작은\n글\n#### 더 작은\n글"));
  for (const level of [4, 3, 2, 1]) {
    const line = ed.page.locator(`.cm-line.cm-heading-l${level}`);
    const at = await line.evaluate((el) => {
      const box = el.getBoundingClientRect();
      const pad = parseFloat(getComputedStyle(el).paddingTop);
      return { left: box.left, top: box.top + pad, bottom: box.bottom, arrow: parseFloat(getComputedStyle(el, "::before").height), text: box.height - pad };
    });
    assert.ok(Math.abs(at.arrow - at.text) < 1, `h${level}: ${JSON.stringify(at)}`);
    for (const y of [at.top + 3, at.bottom - 3]) {
      await ed.page.mouse.click(at.left - 10, y);
      const folded = await line.evaluate((el) => el.classList.contains("is-folded"));
      assert.equal(folded, y < at.bottom - 3, `h${level}`);
    }
  }
  await ed.close();
};

tests["끌어다 놓은 파일은 놓은 줄 아래에 들어간다"] = async () => {
  const ed = await open(await newNote("끌어 놓기", "첫 줄\n둘째 줄\n셋째 줄\n끝"));
  await ed.put("끝");
  await ed.page.locator(".cm-line").nth(1).evaluate((line) => {
    const at = line.getBoundingClientRect();
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(new File(["글"], "글.txt", { type: "text/plain" }));
    for (const type of ["dragover", "drop"]) {
      line.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer, clientX: at.left + 10, clientY: at.top + 10 }));
    }
  });
  await ed.page.waitForSelector(".memo-live-attachment");
  assert.match(await ed.doc(), /^첫 줄\n둘째 줄\n\[글\.txt\]\(attachment:[^\n]+\)\n+셋째 줄\n끝$/);
  await ed.close();
};

tests["읽기 화면에서는 글을 고칠 수 없고, 할 일 체크는 된다"] = async () => {
  const text = "# 제목\n첫 줄 **굵게**\n- [ ] 할 일\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n끝";
  const ed = await open(await newNote("읽기", text));
  const { page } = ed;
  await page.click('button[aria-label="읽기 화면"]');
  await page.locator('.cm-content[aria-readonly="true"]').waitFor();
  const press = async () => {
    await ed.type("가나다 abc");
    await ed.keys("Enter", "Backspace", "Delete", "Control+b", "Control+d", "Control+z", "Control+x", "Tab");
  };
  await page.getByText("굵게", { exact: true }).click();
  await press();
  assert.ok(!(await page.locator(".cm-content").innerText()).includes("**"), "커서가 있는 줄도 기호가 숨어 있다");
  await page.locator("td", { hasText: "1" }).click();
  await press();
  assert.equal(await page.locator("table").count(), 1);
  assert.equal(await page.locator("td .cm-editor").count(), 0, "표 칸이 열리지 않는다");
  const box = await page.locator(".cm-content").boundingBox();
  await page.mouse.click(box.x + 60, box.y + box.height - 4);
  await press();
  assert.equal(await ed.doc(), text);
  assert.ok(await page.locator(".memo-title-input").evaluate((el) => el.readOnly));
  assert.ok(await page.getByLabel("이미지 본문에 삽입").isDisabled());
  await page.locator(".memo-live-check button").click();
  assert.equal(await ed.doc(), text.replace("[ ]", "[x]"));
  await page.click('button[aria-label="읽기 화면"]');
  await page.locator('.cm-content[aria-readonly="true"]').waitFor({ state: "detached" });
  await page.click(".cm-line:last-child");
  await ed.keys("Control+End");
  await ed.type("!");
  assert.ok((await ed.doc()).endsWith("끝!"), await ed.doc());
  await ed.close();
};

tests["PDF로 내보내기는 긴 노트도 빠짐없이 그리고, 끝나면 치운다"] = async () => {
  const text = `- [ ] 할 일 @14:00\n- 안쪽 점이다\n${Array.from({ length: 398 }, (_, i) => `${i + 1}번째 줄`).join("\n")}`;
  const ed = await open(await newNote("인쇄", text));
  await ed.page.evaluate(() => { window.print = () => { window.printed = [document.title, document.querySelectorAll("#memo-print .cm-content > *").length]; }; });
  await fromMenu(ed.page, "PDF로 내보내기");
  await ed.page.waitForFunction(() => window.printed);
  const [name, lines] = await ed.page.evaluate(() => window.printed);
  assert.ok(name.includes("인쇄"), name);
  assert.equal(lines, 400);
  assert.deepEqual(await ed.page.locator("#memo-print .memo-when").allTextContents(), ["@14:00"], "시각 색이 다른 줄에 묻지 않는다");
  await ed.page.evaluate(() => window.dispatchEvent(new Event("afterprint")));
  assert.equal(await ed.page.locator("#memo-print").count(), 0);
  await ed.close();
};

tests["긴 노트에서도 글자마다 걸리는 시간이 짧다"] = async () => {
  const text = Array.from({ length: 3000 }, (_, i) => (i % 7 ? `- 목록 **${i}** 과 [[링크]] 글` : `# 제목 ${i}`)).join("\n");
  const ed = await open(await newNote("긴 노트", text));
  const ms = await ed.page.evaluate(() => {
    const view = document.querySelector(".cm-content").cmTile.view;
    view.focus();
    const start = performance.now();
    for (let i = 0; i < 20; i += 1) view.dispatch({ changes: { from: 20, insert: "가" }, userEvent: "input.type" });
    return (performance.now() - start) / 20;
  });
  console.log("     3,000줄 노트에서 한 글자:", ms.toFixed(1), "ms");
  assert.ok(ms < 60, `${ms} ms`);
  await ed.close();
};

const SELECT_DOC = ["# 큰 제목", "", "## 할 일", "- [ ] 개발하기", "- 목록 글", "", "## 기록", "ㅇㅇ", "", "", "ㅇㅇㅇㅇㅇㅇㅇㅇ"].join("\n");
const selected = (ed) => ed.page.evaluate(() => {
  const { main } = document.querySelector(".cm-content").cmTile.view.state.selection;
  return [main.anchor, main.head];
});

tests["Shift+위아래는 한 줄씩 고른다"] = async () => {
  const ed = await open(await newNote("한 줄씩", SELECT_DOC));
  const lines = SELECT_DOC.split("\n");
  const lineOf = (pos) => SELECT_DOC.slice(0, pos).split("\n").length;
  await ed.put(2);
  for (let n = 2; n <= lines.length; n += 1) {
    await ed.keys("Shift+ArrowDown");
    const [anchor, head] = await selected(ed);
    assert.deepEqual([anchor, lineOf(head)], [2, n]);
  }
  for (let n = lines.length - 1; n >= 1; n -= 1) {
    await ed.keys("Shift+ArrowUp");
    const [anchor, head] = await selected(ed);
    assert.deepEqual([anchor, lineOf(head)], [2, n]);
  }
  await ed.close();
};

tests["Shift+위아래는 빈 줄을 지나도 가로 자리를 지킨다"] = async () => {
  const ed = await open(await newNote("가로 자리", "가나다라\n\n마바사아"));
  await ed.put(2);
  await ed.keys("Shift+ArrowDown", "Shift+ArrowDown");
  assert.deepEqual(await selected(ed), [2, 8]);
  await ed.close();
};

tests["끌어서 고르다 본문 왼쪽 밖으로 나가도 풀리지 않는다"] = async () => {
  const ed = await open(await newNote("왼쪽 밖", SELECT_DOC));
  const { page } = ed;
  const end = SELECT_DOC.length;
  const target = SELECT_DOC.indexOf("ㅇㅇ");
  // 커서가 있던 줄에서 시작할 때와, 다른 줄에 커서가 있을 때
  for (const cursor of [end, 2]) {
    await ed.put(cursor);
    const at = await page.evaluate(() => {
      const box = (text) => {
        const walker = document.createTreeWalker(document.querySelector(".cm-content"), NodeFilter.SHOW_TEXT);
        while (walker.nextNode()) {
          if (walker.currentNode.data !== text) continue;
          const range = document.createRange();
          range.selectNodeContents(walker.currentNode);
          const r = range.getBoundingClientRect();
          return { left: r.left, right: r.right, y: r.top + r.height / 2 };
        }
      };
      return { from: box("ㅇㅇㅇㅇㅇㅇㅇㅇ"), to: box("ㅇㅇ") };
    });
    await page.mouse.move(at.from.right + 6, at.from.y);
    await page.mouse.down();
    for (let i = 1; i <= 12; i += 1) {
      await page.mouse.move(at.from.right + 6 + ((at.to.left - 20 - at.from.right - 6) * i) / 12, at.from.y + ((at.to.y - at.from.y) * i) / 12);
      await page.waitForTimeout(15);
    }
    assert.deepEqual(await selected(ed), [end, target], `끄는 중, 커서 ${cursor}`);
    await page.mouse.up();
    await page.waitForTimeout(300);
    assert.deepEqual(await selected(ed), [end, target], `놓은 뒤, 커서 ${cursor}`);
    // 고른 뒤 그냥 누르면 풀려야 한다.
    await page.mouse.click(at.to.right + 1, at.to.y);
    assert.deepEqual(await selected(ed), [target + 2, target + 2]);
    // 방향키도 선택을 푼다.
    await ed.put(end);
    await ed.keys("Shift+ArrowUp", "Shift+ArrowUp", "Shift+ArrowUp", "ArrowLeft");
    const [anchor, head] = await selected(ed);
    assert.equal(anchor, head);
    await page.waitForTimeout(500);
  }
  await ed.close();
};

tests["골라 둔 글을 오른쪽 단추로 눌러도 풀리지 않는다"] = async () => {
  const ed = await open(await newNote("오른쪽 단추", SELECT_DOC));
  await ed.put(0);
  await ed.keys("Control+a");
  await ed.page.locator(".cm-line").nth(6).click({ button: "right" });
  await ed.page.waitForTimeout(200);
  assert.deepEqual((await selected(ed)).sort((a, b) => a - b), [0, SELECT_DOC.length]);
  await ed.close();
};

tests["링크에 마우스를 올리면 미리 보기가 뜬다"] = async () => {
  const inner = await newNote("안쪽", "안쪽 노트의 글");
  const filler = Array.from({ length: 60 }, (_, i) => `줄 ${i}`).join("\n");
  const body = `# 첫 제목\n**굵은** 글과 [[${inner.title}]]\n- [ ] 할 일\n\n| 가 | 나 |\n|---|---|\n| 1 | 2 |\n\n${filler}\n## 아래 제목\n아래 글\n${filler}`;
  const target = await newNote("대상", body);
  const image = await attach(target.id, "점.png", "image/png", PNG);
  await api(`/notes/${target.id}`, { method: "PATCH", body: JSON.stringify({ content: `![점](attachment://${image})\n${body}` }) });
  const source = await newNote("출발", `첫 줄\n\n앞 [[${target.title}|여기]] 뒤\n\n[[${target.title}#아래 제목]]\n\n[[${run} 없는 노트]]\n\n| 표 |\n|---|\n| [[${inner.title}]] |\n\n끝`);
  const ed = await open(source);
  const { page } = ed;
  const box = page.locator(".memo-link-preview");
  const link = (text) => page.locator(".cm-content [data-link]").filter({ hasText: text }).first();
  const away = async () => { await page.mouse.move(700, 880, { steps: 3 }); await box.waitFor({ state: "detached" }); };

  // 스쳐 지나가면 뜨지 않는다.
  await link("여기").hover();
  await page.mouse.move(700, 880, { steps: 3 });
  await page.waitForTimeout(600);
  assert.equal(await box.count(), 0);

  await link("여기").hover();
  await box.waitFor();
  const text = await box.innerText();
  assert.ok(text.includes(target.title) && text.includes("첫 제목") && !text.includes("**"), text);
  assert.equal(await box.locator("table").count(), 1);
  await page.waitForFunction(() => document.querySelector(".memo-link-preview .memo-attachment-img")?.naturalWidth > 0);
  assert.equal(await link("여기").getAttribute("title"), null);

  // 창으로 옮겨 가도 남아 있고, 안을 눌러도 노트는 바뀌지 않는다.
  const at = await box.boundingBox();
  await page.mouse.move(at.x + 60, at.y + 90, { steps: 8 });
  await page.waitForTimeout(500);
  await box.locator("[role=checkbox]").click();
  await box.locator("td").first().click();
  assert.equal(await box.locator(".is-editing").count(), 0);
  assert.equal(await box.locator("[role=checkbox]").getAttribute("aria-checked"), "false");
  await page.mouse.wheel(0, 300);
  await page.waitForTimeout(200);
  assert.equal(await box.count(), 1);
  await away();

  // 소제목 링크는 그 자리부터 보인다.
  await link("아래 제목").hover();
  await box.waitFor();
  await page.waitForTimeout(200);
  const seen = await box.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const heading = [...el.querySelectorAll(".cm-line")].find((line) => line.textContent === "아래 제목")?.getBoundingClientRect();
    return !!heading && heading.top >= r.top && heading.top < r.top + 120;
  });
  assert.ok(seen, "소제목 자리");
  await page.keyboard.press("Escape");
  await box.waitFor({ state: "detached" });
  await page.mouse.move(700, 880);

  await link("없는 노트").hover();
  await box.waitFor();
  assert.match(await box.innerText(), /없/);
  await away();

  await link("안쪽").hover();
  await box.getByText("안쪽 노트의 글").waitFor();
  await away();

  // 창 안의 링크를 누르면 그 노트가 열린다.
  await link("여기").hover();
  await box.locator("[data-link]").first().click();
  await page.waitForFunction((title) => document.querySelector(".memo-title-input")?.value === title, inner.title);
  assert.equal(await box.count(), 0);
  assert.equal((await api(`/notes/${target.id}`)).revision, 2);
  await ed.close();
};

tests["데일리 노트의 할 일: 횟수와 시각만, 날짜는 옮기는 단추"] = async () => {
  const ed = await open(await newNote("할 일", "- [ ] 운동\n- [x] 책 9:00\n- [ ] 약 @14:00\n- [ ] 청소 @매주 월\n끝", `2031-02-03 ${run}`));
  const { page } = ed;
  await ed.put("끝");
  // 데일리 노트가 아니면 적은 글 그대로이고 단추도 없다.
  assert.match(await ed.shown(), /운동\n/);
  assert.equal(await page.locator(".memo-plan").count(), 0);
  const count = (key, period, times, done) => ({ key, period, times, done });
  await page.route("**/api/calendar/counts?*", (route) => route.fulfill({ json: { kind: "daily", counts: [count("운동", "주", 3, 1), count("책 9:00", "월", 2, 0)] } }));
  await page.route("**/api/calendar/todos", (route) => route.fulfill({ json: { configured: true, note_id: null, todos: [] } }));
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await page.getByText("주 1/3회").waitFor();
  assert.match(await ed.shown(), /운동 ?주 1\/3회\n.*책 9:00 ?월 1\/2회\n.*약 @14:00\n.*청소 @매주 월.*예정된 할 일로\n/);
  assert.deepEqual(await page.locator(".memo-when:not(.memo-count)").allTextContents(), ["@14:00"], "데일리 노트에서는 시각만 표시다");
  // 앞 글자와 겹치지 않는다.
  assert.ok(await page.evaluate(() => [...document.querySelectorAll(".memo-count")].every((el) => {
    const range = document.createRange();
    range.selectNodeContents(el);
    return range.getBoundingClientRect().left >= el.getBoundingClientRect().left - 1;
  })), "횟수가 앞 글자와 겹친다");
  await page.locator(".memo-live-check button").first().click();
  await page.getByText("주 2/3회").waitFor();
  // 적던 글을 먼저 저장한 뒤에 보낸다.
  const [sent] = await Promise.all([page.waitForRequest("**/api/calendar/todos"), page.locator(".memo-plan").click()]);
  assert.equal(sent.postDataJSON().text, "청소 @매주 월");
  assert.match(await ed.saved(), /^- \[x\] 운동\n/);
  await ed.close();
};

async function main() {
  const login = await fetch(`${API}/api/auth/login`, { method: "POST", body: new URLSearchParams({ username: "local", password: PASSWORD, grant_type: "password" }) });
  token = (await login.json()).access_token;
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  const queue = Object.entries(tests).filter(([name]) => !only || name.includes(only));
  let failed = 0;
  const worker = async () => {
    for (let next = queue.shift(); next; next = queue.shift()) {
      const [name, test] = next;
      try {
        await test();
        console.log("PASS", name);
      } catch (e) {
        failed += 1;
        console.log("FAIL", name, "\n ", e.stack?.split("\n").slice(0, 40).join("\n  "));
      }
    }
  };
  try {
    await Promise.all(Array.from({ length: 4 }, worker));
  } finally {
    await browser.close();
    for (const id of made) await api(`/notes/${id}?permanent=true`, { method: "DELETE" }).catch(() => {});
  }
  if (failed) process.exit(1);
}

setImmediate(main);
