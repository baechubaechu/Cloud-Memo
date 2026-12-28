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
// 일정 창의 값: 시작을 옮기면 길이가 유지되고, 바뀐 것만 보낸다.
const E = load("eventDraft");
const { readClientFile } = load("googleClientFile");
const same = (a, b) => assert.equal(JSON.stringify(a), JSON.stringify(b));
const night = E.newDraft("2026-12-31", new Date(2026, 11, 31, 23, 10));
same([night.startTime, night.endDay, night.endTime], ["23:00", "2027-01-01", "00:00"]);
const moved = E.moveStart(night, "2027-02-28", "23:30");
same([moved.endDay, moved.endTime], ["2027-03-01", "00:30"]);
const event = { title: "치과", all_day: false, start: "2026-12-28T15:30:00+09:00", end: "2026-12-28T16:00:00+09:00", location: "", description: "" };
const draft = E.draftOf(event);
same(E.changedFields(draft, draft, "Asia/Seoul"), {});
same(E.changedFields(draft, { ...draft, location: "강남" }, "Asia/Seoul"), { location: "강남" });
same(E.changedFields(draft, { ...draft, allDay: true }, "Asia/Seoul").when, { all_day: true, start: "2026-12-28", end: "2026-12-28", tz: "Asia/Seoul" });
assert.match(E.draftProblem({ ...draft, endTime: "15:00" }), /빠릅니다/);
assert.match(E.draftProblem({ ...draft, endTime: "" }), /모두/);
assert.equal(E.draftProblem({ ...draft, allDay: true, endTime: "15:00" }), null);

// 구글에서 받은 클라이언트 파일.
const file = (web) => JSON.stringify({ web: { client_id: "a", client_secret: "b", ...web } });
assert.equal(readClientFile(file({ redirect_uris: ["u"] }), "u").warning, null);
assert.match(readClientFile(file({}), "u").warning, /리디렉션/);
assert.throws(() => readClientFile('{"installed":{}}', "u"), /데스크톱/);
for (const bad of ["x", "null", "{}", '{"web":{}}']) assert.throws(() => readClientFile(bad, "u"), /파일이 아닙니다/);

console.log("Calendar dates and todo lines: OK");
