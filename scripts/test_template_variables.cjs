// 템플릿 실행기(web/src/components/memo/templateRuntime.js)를 앱에서와 같은 원문으로 돌려 본다.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const web = path.join(__dirname, "../web");
const context = vm.createContext({ console });
for (const file of ["node_modules/moment/min/moment.min.js", "node_modules/moment/locale/ko.js", "src/components/memo/templateRuntime.js"]) {
  vm.runInContext(fs.readFileSync(path.join(web, file), "utf8"), context);
}

const now = new Date(2026, 0, 2, 3, 4).getTime(); // 금요일
function run(content, { calls = {}, ...input } = {}) {
  const call = async (method, ...args) => {
    if (!(method in calls)) throw new Error(`unexpected call: ${method}`);
    return calls[method](...args);
  };
  return context.createTemplateRunner(context.moment, call)({
    mode: "create", titleTemplate: null, title: "Daily", content, folder: ["기록", "데일리"], noteContent: "", selection: "",
    tags: [], createdAt: now, updatedAt: now, now, ...input,
  });
}
const text = async (content, input) => (await run(content, input)).content;
const fails = (content, pattern, input) => assert.rejects(() => run(content, input), pattern);

(async () => {
  // {{변수}}
  assert.equal(await text("{{title}} / {{date}} / {{time}}"), "Daily / 2026-01-02 / 03:04");
  assert.equal(await text("{{title}} {{title}}", { title: "$& {{date}} <% 1 %>" }), "$& {{date}} <% 1 %> $& {{date}} <% 1 %>");
  assert.equal(await text("{{unknown}} {{ datex }}"), "{{unknown}} {{ datex }}");
  assert.equal(await text("{{date:YYYY년 M월 D일 dddd}} {{time:HH시 mm분}}"), "2026년 1월 2일 금요일 03시 04분");
  assert.equal(await text("{{date-1d}} {{date+1w:MM/DD}} {{date-1M:YYYY-MM}} {{yesterday}} {{tomorrow:D}} {{time+1}}"),
    "2026-01-01 01/09 2025-12 2026-01-01 3 04:04");

  // tp.date
  assert.equal(await text('<% tp.date.now() %> <% tp.date.now("ddd", 1) %> <% tp.date.now("YYYY-MM-DD", "P-1M") %>'), "2026-01-02 토 2025-12-02");
  assert.equal(await text('<% tp.date.now("YYYY-MM-DD", 7, tp.file.title, "YYYY-MM-DD") %>', { title: "2026-02-27" }), "2026-03-06");
  assert.equal(await text('<% tp.date.yesterday() %> <% tp.date.tomorrow("D") %> <% tp.date.weekday("YYYY-MM-DD", 1) %>'), "2026-01-01 3 2025-12-29");
  await fails('<% tp.date.now("YYYY", 0, "아무말", "YYYY-MM-DD") %>', /날짜로 읽을 수 없습니다/);

  // 코드, 공백 조절
  assert.equal(await text("<%* const n = 2; for (let i = 0; i < n; i++) { %>- [ ] <% i + 1 %>\n<%* } -%>\n끝"), "- [ ] 1\n- [ ] 2\n끝");
  assert.equal(await text('<%* ["a","b"].forEach((x) => { %>[<% x; %>]<%* }) %>'), "[a][b]");
  assert.equal(await text("a  \n<%_ 1 _%>\n\n b"), "a1b");
  assert.equal(await text("a\n\n<%- 1 -%>\n\nb"), "a\n1\nb");
  assert.equal(await text("<%* tR += '앞'; if (true) return; %>뒤"), "앞");
  assert.equal(await text("<% null %><% undefined %><% 0 %>"), "0");
  assert.equal(await text('<%* tR = "새로" %>'), "새로");

  // 노트 정보, 커서
  assert.equal(await text("<% tp.file.folder() %>|<% tp.file.folder(true) %>|<% tp.file.path(true) %>|<% tp.file.tags.join() %>", { tags: ["일"] }),
    "데일리|기록/데일리|기록/데일리/Daily|#일");
  let result = await run("가\r\n<% tp.file.cursor(2) %>나<% tp.file.cursor(1) %>다");
  assert.deepEqual([result.content, result.cursor], ["가\n나다", 3]);
  result = await run("가");
  assert.deepEqual([result.cursor, result.usedSelection], [null, false]);
  result = await run("> <% tp.file.selection() %>", { selection: "인용" });
  assert.deepEqual([result.content, result.usedSelection], ["> 인용", true]);

  // 물어보기: await 를 빠뜨려도, 콜백 안에서도 된다
  const calls = {
    prompt: async ({ text: label }) => (label === "빈칸" ? null : `<${label}>`),
    pick: async ({ items, multiple }) => (multiple ? [0, 2] : [items.length - 1]),
    clipboard: async () => "복사 {{date}}",
  };
  assert.equal(await text('<% await tp.system.prompt("a") %><% tp.system.prompt("b") %><% tp.system.prompt("빈칸") %>', { calls }), "<a><b>");
  assert.equal(await text('<% tp.system.suggester((x) => x.n, [{n:"가",v:1},{n:"나",v:2}]).then((x) => x.v) %>', { calls }), "2");
  assert.equal(await text('<% (await tp.system.multi_suggester(["a","b","c"], [1,2,3])).join("+") %>', { calls }), "1+3");
  assert.equal(await text("<% tp.system.clipboard() %>", { calls }), "복사 {{date}}");
  await fails('<% await tp.system.prompt("빈칸", "", true) %>', /멈췄습니다/, { calls });

  // 불러오기: 템플릿은 실행하고, 노트는 글로만 넣는다
  const include = async (name) => ({
    머리: { kind: "template", content: "[<% tp.file.title %><% tp.file.cursor() %>]" },
    노트: { kind: "note", content: "<% 1 + 1 %> {{date}}" },
    반복: { kind: "template", content: '<% await tp.file.include("반복") %>' },
  })[name] ?? null;
  result = await run('x<% tp.file.include("[[머리]]") %>', { calls: { include } });
  assert.deepEqual([result.content, result.cursor], ["x[Daily]", 7]);
  assert.equal(await text('<% tp.file.include("[[노트|별칭]]") %>', { calls: { include } }), "<% 1 + 1 %> {{date}}");
  await fails('<% await tp.file.include("반복") %>', /끝없이/, { calls: { include } });
  await fails('<% await tp.file.include("없음") %>', /찾을 수 없습니다/, { calls: { include } });

  // 제목 양식, 이름 바꾸기, 옮기기
  result = await run("# {{title}}", { titleTemplate: "일지 {{date}}\n", calls: { uniqueTitle: async (title) => `${title} 2` } });
  assert.deepEqual([result.title, result.content, result.folder], ["일지 2026-01-02 2", "# 일지 2026-01-02 2", null]);
  result = await run('<% await tp.file.move("/데일리/2026/01월/새 제목.md") %>{{title}}');
  assert.deepEqual([result.title, [...result.folder], result.content], ["새 제목", ["데일리", "2026", "01월"], "새 제목"]);
  result = await run('<% await tp.file.move("/보관/") %><% await tp.file.rename("이름") %>');
  assert.deepEqual([result.title, [...result.folder]], ["이름", ["보관"]]);
  await fails('<% await tp.file.rename("x") %>', /새 노트를 만들 때만/, { mode: "insert" });

  // 오류 안내
  await fails("<% 1 + %>", /`1 \+` 의 문법/);
  await fails("<%* if ( { %>", /문법이 잘못/);
  await fails("a <% b", /닫는/);
  await fails("<% nope.x %>", /`nope\.x` 실행 중 오류/);
  await fails("<% tp.web.daily_quote() %>", /`tp\.web` 은\(는\) 지원하지 않는/);
  await fails("<% tp.file.find_tfile('x') %>", /`tp\.file\.find_tfile`/);

  console.log("PASS: template variables, tp.date/file/system, code blocks, whitespace control, cursor, include, errors");
})().catch((error) => { console.error(error); process.exit(1); });
