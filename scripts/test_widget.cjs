// 바탕화면 위젯의 계산: 할 일 켜고 끄기·추가(widgetTodos.ts), 달력 칸(widgetDates.ts), 앱 주소(appLinks.ts).
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("../web/node_modules/typescript");

const src = path.join(__dirname, "../web/src");
function load(file) {
  const full = [`${file}.ts`, `${file}.tsx`].map((name) => path.join(src, name)).find(fs.existsSync);
  const code = ts.transpileModule(fs.readFileSync(full, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const module = { exports: {} };
  const localRequire = (name) => load(name.startsWith("@/") ? name.slice(2) : path.join(path.dirname(file), name));
  new Function("exports", "module", "require", code)(module.exports, module, localRequire);
  return module.exports;
}

const { addTodo, setTodoChecked } = load("components/widget/widgetTodos");
const { dateKey, monthCells } = load("components/widget/widgetDates");
const { afterLoginPath, loginPath, parseMemoLink } = load("lib/appLinks");

// 켜고 끄기. 다른 줄은 그대로다.
const note = "# 오늘\n\n## 할 일\n- [ ] 우유\n  - [ ] 저지방\n- [x] 빨래\n\n끝";
assert.equal(setTodoChecked(note, { lineIndex: 3, text: "우유" }, true), note.replace("- [ ] 우유", "- [x] 우유"));
assert.equal(setTodoChecked(note, { lineIndex: 5, text: "빨래" }, false), note.replace("- [x] 빨래", "- [ ] 빨래"));
// 위에 줄이 늘어 밀렸으면 글로 찾고, 지워졌으면 손대지 않는다.
assert.equal(setTodoChecked(`새 줄\n${note}`, { lineIndex: 3, text: "우유" }, true), `새 줄\n${note}`.replace("- [ ] 우유", "- [x] 우유"));
assert.equal(setTodoChecked(note, { lineIndex: 3, text: "없는 일" }, true), null);
// 같은 글이 여럿이면 가까운 줄.
assert.equal(setTodoChecked("- [ ] a\n- [ ] b\n- [ ] a", { lineIndex: 2, text: "a" }, true), "- [ ] a\n- [ ] b\n- [x] a");

// 추가: 첫 묶음 끝, 빈 칸 채우기, 체크리스트가 없는 노트, 빈 노트.
assert.equal(addTodo(note, "  운동   하기 "), note.replace("- [x] 빨래", "- [x] 빨래\n- [ ] 운동 하기"));
assert.equal(addTodo("## 할 일\n- [ ] \n\n## 습관\n- [ ] 물", "장보기"), "## 할 일\n- [ ] 장보기\n\n## 습관\n- [ ] 물");
assert.equal(addTodo("- [ ]", "장보기"), "- [ ] 장보기");
assert.equal(addTodo("* [ ] 하나\n글", "둘"), "* [ ] 하나\n* [ ] 둘\n글");
assert.equal(addTodo("일기\n\n", "장보기"), "일기\n\n- [ ] 장보기\n");
assert.equal(addTodo("", "장보기"), "- [ ] 장보기\n");
assert.equal(addTodo(note, "   "), note);

// "Todos" 제목 아래에서는 일반 글머리표도 할 일이다. 다른 제목 아래의 글머리표는 아니다.
const plain = "# 2026-12-28 월\n\n## Todos\n- 장보기\n  - 계란\n- 회의\n\n## 메모\n- 그냥 글";
assert.equal(setTodoChecked(plain, { lineIndex: 3, text: "장보기" }, true), plain.replace("- 장보기", "- [x] 장보기"));
assert.equal(setTodoChecked(plain.replace("- 장보기", "- [x] 장보기"), { lineIndex: 3, text: "장보기" }, false), plain.replace("- 장보기", "- [ ] 장보기"));
assert.equal(setTodoChecked(plain, { lineIndex: 8, text: "그냥 글" }, true), null);
assert.equal(setTodoChecked(plain, { lineIndex: 4, text: "계란" }, true), null);
assert.equal(addTodo(plain, "운동"), plain.replace("- 회의", "- 회의\n- 운동"));
assert.equal(addTodo("### Todos\n-\n\n### 메모\n- [ ] x", "운동"), "### Todos\n- 운동\n\n### 메모\n- [ ] x");
assert.equal(addTodo("## ✅ **Todos:**\n- a", "b"), "## ✅ **Todos:**\n- a\n- b");
assert.equal(addTodo("## 할 일\n\n## 메모\n글", "운동"), "## 할 일\n- [ ] 운동\n\n## 메모\n글");
assert.equal(addTodo("## Todos\n- [ ] a\n  설명\n", "b"), "## Todos\n- [ ] a\n  설명\n- [ ] b\n");

// 달력: 일요일 시작, 앞뒤 달로 주를 채운다. 윤년과 해 넘김.
const december = monthCells(2026, 11);
assert.equal(december.length, 35);
assert.deepEqual([december[0].key, december[2].key, december[34].key], ["2026-11-29", "2026-12-01", "2027-01-02"]);
assert.equal(december.filter((cell) => cell.inMonth).length, 31);
assert.equal(monthCells(2028, 1).filter((cell) => cell.inMonth).length, 29);
assert.equal(monthCells(2026, 1).length, 28);
assert.equal(dateKey(new Date(2026, 0, 5)), "2026-01-05");

// 앱 주소. 정해 둔 화면 밖으로는 보내지 않는다.
const id = "0f8fad5b-d9cb-469f-a165-70867728950e";
assert.deepEqual(parseMemoLink(`?note=${id}`), { noteId: id, today: false });
assert.equal(parseMemoLink("?note=//evil.example").noteId, null);
assert.equal(afterLoginPath(loginPath("memo", `?note=${id}`).slice("/login".length)), `/memo?note=${id}`);
assert.equal(afterLoginPath(loginPath("memo", "?today=1").slice("/login".length)), "/memo?today=1");
assert.equal(afterLoginPath(loginPath("widget").slice("/login".length)), "/widget");
assert.equal(afterLoginPath("?to=https://evil.example"), "/memo");
assert.equal(loginPath("memo", "?x=1"), "/login");

console.log("widget: ok");
