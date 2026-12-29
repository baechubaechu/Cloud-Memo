// 할 일을 넣는 자리(widgetTodos.ts)가 서버(daily_notes.py add_todo)와 같은지, 이어 넣은 뒤의 커서(dailyCarry.ts).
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
  const localRequire = (name) => name.startsWith("@/lib/") ? { api: {} } : load(path.join(path.dirname(file), name));
  new Function("exports", "module", "require", code)(module.exports, module, localRequire);
  return module.exports;
}
const { addTodo } = load("components/widget/widgetTodos");
const { moveCursor } = load("components/memo/dailyCarry");

// 같은 파일을 test_daily_server.py 가 서버 쪽에서 확인한다.
for (const { content, text, expected } of JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures/add_todo.json"), "utf8"))) {
  assert.equal(addTodo(content, text), expected);
}

const before = "# Todos\n- a\n\n# 메모\n여기";
const after = "# Todos\n- a\n- b\n\n# 메모\n여기";
assert.equal(moveCursor(before, after, before.length), after.length);
assert.equal(moveCursor(before, after, 4), 4);
assert.equal(moveCursor(before, after, null), null);
assert.equal(moveCursor(before, before, 9), 9);
console.log("PASS: same todo placement as the server, cursor");
