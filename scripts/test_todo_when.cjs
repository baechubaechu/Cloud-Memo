// 할 일의 날짜 표시(todoWhen.ts): 서버와 같은 자리를 표시로 보는지, 노트에서 뜻이 있는 것, 그날의 할 일 모으기.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("../web/node_modules/typescript");

const file = path.join(__dirname, "../web/src/components/memo/todoWhen.ts");
const code = ts.transpileModule(fs.readFileSync(file, "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const module_ = { exports: {} };
new Function("exports", "module", "require", code)(module_.exports, module_, require);
const { byUrgency, canPostpone, findCount, findTime, findWhen, hasPlan, todoKey, todosOf } = module_.exports;

// 같은 파일을 test_todo_dates.py 가 서버 쪽에서 확인한다.
for (const { text, label, kind, time, repeat, plan } of JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures/todo_dates.json"), "utf8"))) {
  const tags = findWhen(text);
  let rest = text;
  for (const tag of [...tags].reverse()) rest = `${rest.slice(0, tag.from)} ${rest.slice(tag.to)}`;
  assert.equal(rest.split(/\s+/).filter(Boolean).join(" "), label, text);
  assert.equal(todoKey(text), label.toLowerCase(), text);
  assert.equal(hasPlan(text), plan ?? !!(kind || repeat), text);
  assert.equal(tags.some((tag) => tag.kind === "repeat"), !!repeat, text);
  assert.equal(tags.some((tag) => tag.time), !!time, text);
  const dated = tags.find((tag) => !["repeat", "time"].includes(tag.kind))?.kind;
  assert.equal(dated ?? (time && !repeat ? "on" : ""), kind ?? "", text);
}

// 데일리 노트에서는 그날의 시각만.
assert.deepEqual(findTime("전화 @14:00").map(({ from, to }) => [from, to]), [[3, 9]]);
assert.deepEqual(findTime("전화 @내일 14:00"), []);

assert.deepEqual(findCount("Run  @매달 2번 9:00 밖에서"), { from: 5, to: 11 });
for (const text of ["운동 @매주 월", "운동 @주8회", "운동 주3회"]) assert.equal(findCount(text), null, text);

const todo = (label, when = null, rest = {}) => ({ line_index: 0, text: label, label, checked: false, checkbox: true, time: null, repeat: null, badge: null, when, ...rest });
const row = { date: "2026-12-30", note: { id: "n", title: "" }, todos: [
  todo("그냥"), todo("나중", { kind: "on", start: "2027-01-10", end: null }), todo("오늘까지", { kind: "until", start: null, end: "2026-12-30" }),
  todo("지남", { kind: "on", start: "2026-12-28", end: null }), todo("끝낸 나중", { kind: "on", start: "2027-01-10", end: null }, { checked: true }),
] };
const due = [{ ...todo("다른 노트", { kind: "on", start: "2026-12-30", end: null }), date: "2026-12-30", note_id: "m", upcoming: false }, { ...todo("내일 것"), date: "2026-12-31" }];
assert.deepEqual(byUrgency(todosOf("2026-12-30", row, due), "2026-12-30").map((item) => item.label), ["지남", "오늘까지", "다른 노트", "그냥", "나중", "끝낸 나중"]);
assert.deepEqual(todosOf("2026-12-31", undefined, due).map((item) => item.label), ["내일 것"]);
assert.equal(canPostpone(todo("a")), true);
assert.equal(canPostpone(todo("a", null, { repeat: "매일" })), false);
assert.equal(canPostpone(todo("a", { kind: "range", start: "2026-12-30", end: "2027-01-02" })), false);
console.log("PASS: dates in todo lines on the web side, what a daily note accepts, todos of a day");
