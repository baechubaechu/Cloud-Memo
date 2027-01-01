// 할 일 화면의 날짜·반복 칸(planForm.ts): 고른 것이 서버가 읽는 글이 되는지, 고칠 때 같은 것이 다시 골라져 있는지.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("../web/node_modules/typescript");

const load = (name) => {
  const code = ts.transpileModule(fs.readFileSync(path.join(__dirname, `../web/src/components/memo/${name}.ts`), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const module_ = { exports: {} };
  new Function("exports", "module", "require", code)(module_.exports, module_, require);
  return module_.exports;
};
const { emptyForm, formOf, missing, planText, ruleLabel, toggleMonthDay } = load("planForm");
const { findWhen } = load("todoWhen");

const today = "2027-01-02"; // 토요일
const base = { ...emptyForm(today), text: " 월세  내기 " };
const dates = (kind, start, end = null) => ({ kind, start, end });
// [고른 것, 보내는 글, 서버가 돌려주는 모양, 목록에 보이는 말]
for (const [pick, text, { when = null, repeat = null, time = null }, label] of [
  [{}, "@2027-01-02", { when: dates("on", "2027-01-02") }, "1월 2일"],
  [{ day: "2028-03-04", time: "09:05" }, "@2028-03-04 09:05", { when: dates("on", "2028-03-04"), time: "09:05" }, "2028년 3월 4일 · 09:05"],
  [{ rule: "until", day: "2027-01-10" }, "@~2027-01-10", { when: dates("until", null, "2027-01-10") }, "1월 10일까지"],
  [{ rule: "from", day: "2027-01-10" }, "@2027-01-10~", { when: dates("from", "2027-01-10") }, "1월 10일부터"],
  [{ rule: "range", day: "2027-01-10", end: "2027-01-20" }, "@2027-01-10~2027-01-20", { when: dates("range", "2027-01-10", "2027-01-20") }, "1월 10일~1월 20일"],
  [{ rule: "daily" }, "@매일", { repeat: "매일" }, "매일"],
  [{ rule: "daily", daily: "평일", time: "08:00" }, "@평일 08:00", { repeat: "평일", time: "08:00" }, "평일 · 08:00"],
  [{ rule: "weekly", weekdays: ["수", "월"] }, "@매주 월·수", { repeat: "매주 월·수" }, "매주 월·수"],
  [{ rule: "monthly", monthDays: [15, 1] }, "@매달 1일·15일", { repeat: "매달 1일·15일" }, "매달 1일·15일"],
  [{ rule: "monthly", monthDays: [0] }, "@매달 말일", { repeat: "매달 말일" }, "매달 말일"],
  [{ rule: "yearly", day: "2027-03-24" }, "@매년 3/24", { repeat: "매년 3/24" }, "매년 3/24"],
  [{ rule: "times", period: "월", times: 2 }, "@월 2회", { repeat: "월 2회" }, "월 2회"],
  [{ rule: "times", times: 3, since: "2027-02-01" }, "@2027-02-01~ @주 3회", { when: dates("from", "2027-02-01"), repeat: "주 3회" }, "주 3회 · 2월 1일부터"],
  [{ rule: "daily", till: "2027-02-01" }, "@~2027-02-01 @매일", { when: dates("until", null, "2027-02-01"), repeat: "매일" }, "매일 · 2월 1일까지"],
]) {
  const form = { ...base, ...pick };
  assert.equal(missing(form), null, text);
  assert.equal(planText(form), `월세 내기 ${text}`);
  assert.ok(findWhen(planText(form)).length > 0, text);
  const todo = { label: "월세 내기", when, repeat, time };
  assert.equal(ruleLabel(todo, today), label);
  assert.equal(planText(formOf(todo, today)), planText(form), "고치지 않고 저장하면 그대로");
}

assert.deepEqual(emptyForm(today).weekdays, ["토"]);
for (const pick of [{ text: " " }, { day: "" }, { rule: "range", end: "2027-01-01" }, { rule: "weekly", weekdays: [] }, { rule: "monthly", monthDays: [] }, { rule: "daily", since: "2027-02-01", till: "2027-01-01" }]) {
  assert.ok(missing({ ...base, ...pick }), JSON.stringify(pick));
}
assert.deepEqual(toggleMonthDay([1, 15], 0), [0]);
assert.deepEqual(toggleMonthDay([0], 3), [3]);
assert.deepEqual(toggleMonthDay([1, 3], 3), [1]);
console.log("PASS: picking dates and repeats, and reading them back");
