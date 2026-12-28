// 오늘 노트의 폴더와 제목 형식을 짐작하는 규칙 (dailySetup.ts).
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("../web/node_modules/typescript");

const src = path.join(__dirname, "../web/src/components/memo");
const stubs = { "./dailyNote": { folderIds } };
function folderIds(id, folders) {
  const ids = [];
  for (let at = id; at; at = folders.find((folder) => folder.id === at)?.parent_id ?? null) ids.push(at);
  return ids;
}
function load(file) {
  const code = ts.transpileModule(fs.readFileSync(path.join(src, `${file}.ts`), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const module = { exports: {} };
  new Function("exports", "module", "require", code)(module.exports, module, (name) => stubs[name] ?? load(name.slice(2)));
  return module.exports;
}
const { suggestDailySetup } = load("dailySetup");

const day = (ago) => {
  const date = new Date(Date.now() - ago * 86400000);
  const pad = (n) => String(n).padStart(2, "0");
  return { plain: `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`, weekday: "일월화수목금토"[date.getDay()] };
};
const folder = (id, name, parent_id = null) => ({ id, name, parent_id });
const notes = (folder_id, count, { from = 0, weekday = false } = {}) => Array.from({ length: count }, (_, i) => {
  const { plain, weekday: name } = day(from + i);
  return { id: `${folder_id}-${from + i}`, title: weekday ? `${plain} ${name}` : plain, folder_id };
});
const folders = [
  folder("archive", "08 Archiving"), folder("claw", "Openclaw Daily Memories", "archive"),
  folder("brain", "Brain"), folder("daily", "00 Daily", "brain"), folder("month", "2026-11", "daily"),
];
const form = { id: "form", title: "Templates", folder_id: "daily" };

// 이름에 daily 가 들어간 기록 폴더에 노트가 더 많아도 "00 Daily" 를 고른다.
let found = suggestDailySetup([], folders, [
  ...notes("claw", 200), ...notes("daily", 2, { weekday: true }), ...notes("month", 5, { from: 2, weekday: true }), form,
]);
assert.equal(found.draft.target_folder_id, "daily");
assert.equal(found.draft.title, "{{date:YYYY-MM-DD ddd}}");
assert.equal(found.templateNoteId, "form");
assert.equal(found.certain, true);

// "00 Daily" 가 비어 있어도 다른 기록 폴더로 가지 않는다. 다만 자동으로 정하지는 않는다.
found = suggestDailySetup([], folders, notes("claw", 200));
assert.equal(found.draft.target_folder_id, "daily");
assert.equal(found.certain, false);

// 자동으로 정하지 않는 경우: 오래 쓰지 않음, 후보가 둘, 이름이 비슷할 뿐, 이미 같은 이름의 템플릿.
const good = notes("daily", 5, { weekday: true });
assert.equal(suggestDailySetup([], folders, notes("daily", 5, { from: 60 })).certain, false);
assert.equal(suggestDailySetup([], [...folders, folder("second", "데일리")], good).certain, false);
assert.equal(suggestDailySetup([], folders.filter((item) => item.id !== "daily"), notes("claw", 9)).certain, false);
assert.equal(suggestDailySetup([{ id: "t", name: "데일리", title: "", content: "", target_folder_id: null }], folders, good).certain, false);
console.log("PASS: daily folder guess");
