// 사이드바 노트 정렬 (web/src/components/memo/noteSort.ts).
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const ts = require("../web/node_modules/typescript");
function load(name) {
  const source = fs.readFileSync(path.join(__dirname, `../web/src/components/memo/${name}.ts`), "utf8");
  const context = { exports: {}, require: (id) => load(path.basename(id)) };
  vm.runInNewContext(ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, context);
  return context.exports;
}
const { sortNotes, parseNoteSort, NOTE_SORTS } = load("noteSort");
const note = (title, created_at, updated_at) => ({ id: title, title, created_at, updated_at });
const notes = [
  note("나", "2026-01-02T00:00:00Z", "2026-02-01T00:00:00Z"),
  note("10", "2026-01-01T00:00:00Z", "2026-02-03T00:00:00Z"),
  // 한국 시각 표기: 08:00+09:00 은 전날 23:00Z 라서 글자로 비교하면 순서가 틀린다.
  note("2", "2026-01-02T08:00:00+09:00", "2026-02-03T08:00:00+09:00"),
  note("가", "2026-01-02T00:00:00.000Z", "2026-02-05T00:00:00.123456+00:00"),
];
const order = (sort) => sortNotes(notes, sort).map((n) => n.title).join(" ");
assert.equal(order("name-asc"), "2 10 가 나");
assert.equal(order("name-desc"), "나 가 10 2");
assert.equal(order("updated-desc"), "가 10 2 나");
assert.equal(order("updated-asc"), "나 2 10 가");
assert.equal(order("created-asc"), "10 2 가 나");
assert.equal(order("created-desc"), "가 나 2 10", "날짜가 같으면 이름순");
assert.equal(notes[0].title, "나", "받은 배열은 그대로 둔다");
assert.equal(NOTE_SORTS.length, 6);
assert.equal(parseNoteSort("updated-asc"), "updated-asc");
assert.equal(parseNoteSort("모르는 값"), "name-asc");
assert.equal(parseNoteSort(null), "name-asc");
console.log("PASS: note sort");
