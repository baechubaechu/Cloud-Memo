// 노트 탭 계산 (web/src/components/memo/noteTabs.ts): 열기, 앞뒤 이동, 닫기, 지워진 노트, 저장한 탭 읽기.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const ts = require("../web/node_modules/typescript");
const source = fs.readFileSync(require("node:path").join(__dirname, "../web/src/components/memo/noteTabs.ts"), "utf8");
const context = { exports: {} };
vm.runInNewContext(ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, context);
const T = context.exports;
const notes = (state) => state.tabs.map(T.tabNote).join(",");
const historyOf = (state) => T.activeTab(state).history.join(",");

// 새 탭에서 노트를 열면 그 탭이 노트가 되고, 뒤로 갈 곳은 없다.
let s = T.visitNote(T.emptyTabs(), "a");
assert.equal(notes(s), "a");
assert.equal(T.canStep(s, -1), false);
assert.equal(T.visitNote(s, "a"), s);

// 앞뒤 이동. 뒤로 간 다음 새로 열면 앞으로 갈 기록은 버린다.
s = T.visitNote(T.visitNote(s, "b"), "c");
s = T.stepHistory(T.stepHistory(s, -1), -1);
assert.equal(T.currentNote(s), "a");
assert.equal(T.stepHistory(s, -1), s);
assert.equal(T.currentNote(T.stepHistory(s, 1)), "b");
s = T.visitNote(s, "d");
assert.equal(historyOf(s), "a,d");
assert.equal(T.canStep(s, 1), false);

// 앱 바깥에서 고른 노트: 보고 있는 탭이 있으면 그 탭, 빈 탭이면 그 자리, 아니면 새 탭. 쓰던 탭은 남는다.
{
  const two = T.revealNote(T.visitNote(T.emptyTabs(), "a"), "b");
  assert.equal(notes(two), "a,b");
  assert.equal(T.currentNote(two), "b");
  assert.equal(T.revealNote(two, "a").tabs, two.tabs);
  assert.equal(T.currentNote(T.revealNote(two, "a")), "a");
  assert.equal(notes(T.revealNote(T.emptyTabs(), "a")), "a");
  assert.equal(T.currentNote(T.revealNote(two, null)), null);
}

// 새 탭은 지금 탭 바로 옆에 생기고, 탭마다 기록이 따로 있다.
const first = s.activeId;
s = T.openTab(s, "x");
s = T.openTab(T.activateTab(s, first), null);
assert.equal(notes(s), "d,,x");
assert.equal(T.currentNote(s), null);
assert.equal(new Set(s.tabs.map((tab) => tab.id)).size, 3);

// 보던 탭을 닫으면 오른쪽, 없으면 왼쪽. 뒤에 있는 탭을 닫으면 보던 탭 그대로.
s = T.closeTab(s, s.activeId);
assert.equal(T.currentNote(s), "x");
assert.equal(T.currentNote(T.closeTab(s, first)), "x");
s = T.closeTab(s, s.activeId);
assert.equal(T.currentNote(s), "d");
assert.equal(notes(T.closeTab(s, s.activeId)), "");
assert.equal(T.currentNote(T.cycleTab(T.openTab(s, "y"), 1)), "d");
assert.equal(T.currentNote(T.cycleTab(T.openTab(s, "y"), -1)), "d");

// 지워진 노트: 보여 주던 탭은 닫고, 다른 탭의 기록에서도 뺀다 (양옆이 같아지면 하나로).
s = ["a", "gone", "a", "b"].reduce(T.visitNote, T.emptyTabs());
s = T.openTab(s, "gone");
s = T.forgetNotes(s, new Set(["gone"]));
assert.equal(notes(s), "b");
assert.equal(historyOf(s), "a,b");
assert.equal(T.activeTab(s).index, 1);
assert.equal(T.forgetNotes(s, new Set(["other"])), s);

// 그래프도 탭의 기록에 들어가지만 노트는 아니다. 이미 연 그래프가 있으면 그 탭으로 간다.
{
  const G = (state) => T.revealScreen(state, "view:graph");
  const g = G(T.visitNote(T.emptyTabs(), "a"));
  assert.equal(g.tabs.length, 2);
  assert.equal(T.currentNote(g), null);
  assert.equal(T.tabScreen(T.activeTab(g)), "view:graph");
  assert.equal(G(T.emptyTabs()).tabs.length, 1);
  const opened = T.visitNote(g, "b");
  assert.equal(notes(opened), "a,b");
  assert.equal(T.tabScreen(T.activeTab(T.stepHistory(opened, -1))), "view:graph");
  const away = T.activateTab(g, g.tabs[0].id);
  assert.equal(G(away).tabs, away.tabs);
  assert.equal(T.revealNote(g, null).tabs.length, 3);
  assert.equal(T.revealNote(g, "b").tabs.length, 3);
  assert.equal(T.tabScreen(T.activeTab(T.forgetNotes(g, new Set(["a"])))), "view:graph");
}

// 화면을 닫으면 열기 전 자리로 돌아간다.
{
  let two = T.openTab(T.visitNote(T.emptyTabs(), "a"), "b");
  const [left] = two.tabs;
  two = T.activateTab(two, left.id);
  const open = T.revealScreen(two, "view:calendar");
  assert.equal(notes(open), "a,,b");
  assert.equal(T.currentNote(T.leaveScreen(open)), "a");
  assert.equal(notes(T.leaveScreen(open)), "a,b");
  const alone = T.revealScreen(T.emptyTabs(), "view:calendar");
  assert.equal(T.tabScreen(T.activeTab(T.leaveScreen(alone))), null);
  assert.equal(T.leaveScreen(alone).tabs.length, 1);
  assert.equal(T.revealScreen(open, "view:graph").tabs.length, 4);
  assert.equal(T.tabScreen(T.activeTab(T.parseTabs(JSON.stringify(open)))), "view:calendar");
}

// 기록 길이 제한.
s = Array.from({ length: 80 }, (_, i) => `n${i}`).reduce(T.visitNote, T.emptyTabs());
assert.equal(T.activeTab(s).history.length, 50);
assert.equal(T.currentNote(s), "n79");

// 저장했다 읽기. 모양이 틀리면 버린다.
assert.equal(JSON.stringify(T.parseTabs(JSON.stringify(s))), JSON.stringify(s));
for (const bad of [null, "", "{", "null", "[]", '{"tabs":[],"activeId":"t1"}',
  '{"tabs":[{"id":"t1","history":["a"],"index":3}],"activeId":"t1"}',
  '{"tabs":[{"id":"t1","history":["a"],"index":0}],"activeId":"t2"}']) assert.equal(T.parseTabs(bad), null);
console.log("PASS: note tabs open, history, close, deleted notes, restore");

// 오프라인에서 만든 오늘 노트가 서버의 것과 합쳐지면 기록 속 id 도 바뀐다.
{
  const before = T.visitNote(T.visitNote(T.emptyTabs(), "local"), "b");
  assert.equal(historyOf(T.replaceNote(before, "local", "server")), "server,b");
  assert.equal(T.replaceNote(before, "none", "server"), before);
}
