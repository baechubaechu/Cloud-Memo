// 못 끝낸 할 일을 오늘 노트에 이어 넣는 계산 (dailyCarry.ts).
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("../web/node_modules/typescript");

const src = path.join(__dirname, "../web/src");
function load(file) {
  const code = ts.transpileModule(fs.readFileSync(path.join(src, `${file}.ts`), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const module = { exports: {} };
  const localRequire = (name) => name === "@/lib/api" ? { api: {} } : load(path.join(path.dirname(file), name));
  new Function("exports", "module", "require", code)(module.exports, module, localRequire);
  return module.exports;
}
const { addCarried } = load("components/memo/dailyCarry");

// 글머리표로 적은 Todos: 빈 칸을 채우고, 양식에 있는 할 일은 한 번만.
const form = "# Intro\nToday's Works\n\n# Todos\n- check [[03 Plans]]\n- 블로그 여행기\n-\n\n# Memo & Diary\nAnything, Any Idea";
let result = addCarried({ content: form, cursor: null }, ["블로그  여행기", "치과 예약", "Check [[03 Plans]]", "장보기", "치과 예약"]);
assert.equal(result.content, form.replace("여행기\n-\n", "여행기\n- 치과 예약\n- 장보기\n"));
assert.deepEqual(result.added, ["치과 예약", "장보기"]);

// 가져올 것이 없으면 그대로.
assert.deepEqual(addCarried({ content: form, cursor: 3 }, ["블로그 여행기"]), { content: form, cursor: 3, added: [] });

// 다른 제목 아래의 글머리표는 할 일이 아니므로 겹친 것으로 보지 않는다.
assert.deepEqual(addCarried({ content: "# Todos\n- a\n\n# 메모\n- b", cursor: null }, ["b"]).added, ["b"]);

// 커서는 있던 글을 따라간다.
const written = "# Todos\n- a\n\n# 메모\n여기";
result = addCarried({ content: written, cursor: written.length }, ["b"]);
assert.equal(result.content.slice(0, result.cursor), "# Todos\n- a\n- b\n\n# 메모\n여기");
assert.equal(addCarried({ content: written, cursor: 4 }, ["b"]).cursor, 4);
console.log("PASS: carried todos");
