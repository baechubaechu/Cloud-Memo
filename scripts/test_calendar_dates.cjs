// 캘린더의 날짜 계산(calendarDates.ts)과 할 일 줄 바꾸기(todoLines.ts).
process.env.TZ = process.env.TZ || "America/New_York"; // 서머타임이 있는 곳에서도 하루가 밀리지 않아야 한다.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const ts = require("../web/node_modules/typescript");
const load = (name) => {
  const source = fs.readFileSync(path.join(__dirname, `../web/src/components/memo/${name}.ts`), "utf8");
  const context = { exports: {}, require: (id) => load(id.slice(2)) };
  vm.runInNewContext(ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, context);
  return context.exports;
};
const D = load("calendarDates");
const { toggledTodoLine } = load("todoLines");

assert.equal(D.addDays("2026-12-31", 1), "2027-01-01");
assert.equal(D.addDays("2026-03-08", 1), "2026-03-09");
assert.equal(D.addMonths("2026-01-31", 1), "2026-02-28");
assert.equal(D.addMonths("2026-12-31", 1), "2027-01-31");
assert.equal(D.addMonths("2026-01-15", -1), "2025-12-15");
assert.equal(D.dayLabel("2026-12-28"), "12월 28일 월요일");

// 달마다: 일요일부터 시작하고, 주 단위로 떨어지고, 그 달의 모든 날이 들어 있다.
for (let month = "2026-01-01", i = 0; i < 36; month = D.addMonths(month, 1), i += 1) {
  const grid = D.monthGrid(month);
  assert.equal(D.dayToDate(grid[0]).getDay(), 0);
  assert.equal(grid.length % 7, 0);
  assert.equal(new Set(grid).size, grid.length);
  const last = D.addDays(D.addMonths(month, 1), -1);
  assert.equal(grid.filter((day) => day.startsWith(month.slice(0, 7))).length, Number(last.slice(8)));
  assert.ok(grid.indexOf(month) < 7 && grid.length - grid.indexOf(last) <= 7);
}

const trip = { first_day: "2026-12-30", last_day: "2027-01-02", start: "2026-12-30T22:00:00+09:00", end: "2027-01-02T09:30:00+09:00", all_day: false };
const grouped = D.groupByDay([trip], D.monthGrid("2026-12-01"));
assert.equal([...grouped.keys()].join(), "2026-12-30,2026-12-31,2027-01-01,2027-01-02");
assert.equal(D.eventTime(trip, "2026-12-30"), "22:00부터");
assert.equal(D.eventTime(trip, "2026-12-31"), "종일");
assert.equal(D.eventTime(trip, "2027-01-02"), "09:30까지");
const late = { ...trip, last_day: "2026-12-30", end: "2026-12-31T00:00:00+09:00" };
assert.equal(D.eventTime(late, "2026-12-30"), "22:00–24:00");

assert.equal(toggledTodoLine("- [ ] 장보기", "장보기"), "- [x] 장보기");
assert.equal(toggledTodoLine("  * [X] 운동 ", "운동"), "  * [ ] 운동 ");
assert.equal(toggledTodoLine("- 전화하기", "전화하기"), "- [x] 전화하기");
assert.equal(toggledTodoLine("- [ ] ", ""), "- [x] ");
for (const [line, text] of [["- [ ] 다른 일", "장보기"], ["장보기", "장보기"], ["  - 설명", "설명"], ["- ", ""]]) {
  assert.equal(toggledTodoLine(line, text), null);
}
console.log("Calendar dates and todo lines: OK");
