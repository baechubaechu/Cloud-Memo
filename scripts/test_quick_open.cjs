// 이름으로 노트 열기, 검색 문장, 목차, 서식 단축키의 계산 (화면 없이).
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");
const ts = require("../web/node_modules/typescript");

const MEMO = path.join(__dirname, "../web/src/components/memo");
const webRequire = Module.createRequire(path.join(__dirname, "../web/package.json"));
const cache = new Map();
function load(name) {
  if (cache.has(name)) return cache.get(name);
  const exports = {};
  cache.set(name, exports);
  const source = fs.readFileSync(path.join(MEMO, `${name}.ts`), "utf8");
  const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  new Function("require", "exports", js)((id) => (id.startsWith("./") ? load(id.slice(2)) : webRequire(id)), exports);
  return exports;
}

// ---- 아카이브: 폴더는 자기 목록이나 그 안에 보일 것이 있는 쪽에만 나온다 ----
const { visibleFolderIds } = load("workbenchHelpers");
const tree = [
  { id: "brain", parent_id: null }, { id: "daily", parent_id: "brain" }, { id: "logs", parent_id: "brain", archived: true },
  { id: "2026", parent_id: "logs", archived: true }, { id: "lost", parent_id: "gone", archived: false },
];
const visible = (notes, archive) => [...visibleFolderIds(tree, notes.map((folder_id) => ({ folder_id })), archive)].sort();
assert.deepEqual(visible([null, "daily"], false), ["brain", "daily", "lost"]);
assert.deepEqual(visible(["2026"], true), ["2026", "brain", "logs"]);
// 아카이브한 폴더에 새 노트가 생기면 전체 목록에도 다시 보인다.
assert.deepEqual(visible(["2026"], false), ["2026", "brain", "daily", "logs", "lost"]);

// ---- 검색 문장: 서버와 같은 규칙 ----
const { findMatches, matchRanges, searchText, MAX_MATCHES } = load("searchText");
for (const item of require("./fixtures/search_snippets.json")) {
  const got = findMatches(item.content, item.text);
  assert.deepEqual([got.matches.map((m) => [m.line_index, m.text]), got.match_count], [item.matches, item.count], item.name);
}
assert.equal(findMatches("가".repeat(100) + "찾는말" + "나".repeat(200), "찾는말").matches[0].text, `…${"가".repeat(40)}찾는말${"나".repeat(117)}…`);
assert.deepEqual([findMatches("줄\n".repeat(50), "줄")].map((r) => [r.matches.length, r.match_count]), [[MAX_MATCHES, 50]]);
assert.equal(searchText("#일기 #공부 React 메모"), "React 메모");
assert.deepEqual(matchRanges("aXAx", "x"), [[1, 2], [3, 4]]);

// ---- 이름으로 노트 열기 ----
const { quickOpenResults } = load("quickOpen");
const note = (id, title, notePath = "최상위", updated_at = `2026-12-0${id}`) => ({ id, title, path: notePath, updated_at });
const notes = [
  note("1", "2026-12-28 월", "Brain / 00 Daily"), note("2", "2026-12-28", "Agents"), note("3", "회의 정리"),
  note("4", "주간 회의"), note("5", "회의"), note("6", "React Hooks", "공부"),
];
const ids = (query, recent = [], current) => quickOpenResults(notes, query, recent, current).found.map((n) => n.id).join("");
assert.equal(ids("", ["3", "1"], "6"), "31542", "최근에 연 것, 그다음 최근에 고친 것. 보고 있는 노트는 뺀다");
assert.equal(ids("회의"), "534", "같은 제목, 앞에서 맞는 것, 가운데서 맞는 것");
assert.equal(ids("회의", ["4"]), "534");
assert.equal(ids("1228"), "21");
assert.equal(ids("1228 daily"), "");
assert.equal(ids("12-28 daily"), "1", "폴더 이름으로도 좁힌다");
assert.equal(ids("ㅎㅇ"), "543");
assert.equal(ids("hooks react"), "6");
assert.equal(ids("회의".normalize("NFD")), "534");
assert.equal(quickOpenResults(notes, " 새 이름 ", []).create, "새 이름");
assert.equal(quickOpenResults(notes, "회의", []).create, null);
assert.equal(quickOpenResults(notes, "react hooks", []).create, null);
assert.equal(quickOpenResults(notes, "", []).create, null);

// ---- 목차 ----
const { noteOutline, headingLine } = load("outline");
assert.equal(headingLine("앞\n# 하나\n## 둘: **굵게**\n", "둘 굵게"), 3);
assert.equal(headingLine("# 하나", "없음"), null);
assert.deepEqual(
  noteOutline("---\na: 1\n---\n## 첫 **제목**\n글 # 아님\n#태그\n### [[폴더/노트|별칭]] `코드` ##\n```\n# 주석\n```\n## [링크](https://a.b)\n# "),
  [{ lineIndex: 3, depth: 0, text: "첫 제목" }, { lineIndex: 6, depth: 1, text: "별칭 코드" }, { lineIndex: 10, depth: 0, text: "링크" }],
);
assert.deepEqual(noteOutline("글만"), []);

// ---- 서식 ----
const { EditorState } = webRequire("@codemirror/state");
const { formatTransaction, checkboxOnSpace } = load("editorFormat");
/** `|` 는 커서, `<` `>` 는 고른 범위. */
function parse(marked) {
  const from = marked.search(/[|<]/);
  const to = marked.includes(">") ? marked.lastIndexOf(">") - 1 : from;
  return EditorState.create({ doc: marked.replace(/[|<>]/g, ""), selection: { anchor: from, head: to } });
}
function show(state) {
  const { from, to } = state.selection.main;
  const doc = state.doc.toString();
  return from === to ? `${doc.slice(0, from)}|${doc.slice(from)}` : `${doc.slice(0, from)}<${doc.slice(from, to)}>${doc.slice(to)}`;
}
const format = (marked, command) => show(parse(marked).update(formatTransaction(parse(marked), command, new Date(2026, 0, 5, 9, 7))).state);
for (const [before, command, after] of [
  ["오늘 <할 일> 정리", "bold", "오늘 **<할 일>** 정리"],
  ["오늘 **<할 일>** 정리", "bold", "오늘 <할 일> 정리"],
  ["오늘 <**할 일**> 정리", "bold", "오늘 <할 일> 정리"],
  ["**<할 일>**", "italic", "***<할 일>***"],
  ["***<할 일>***", "bold", "*<할 일>*"],
  ["***<할 일>***", "italic", "**<할 일>**"],
  ["<a **b** c>", "bold", "**<a b c>**"],
  ["글 |", "bold", "글 **|**"],
  ["글 **|**", "bold", "글 |"],
  ["글 **굵게|**", "bold", "글 **굵게**|"],
  ["**굵|은 글**", "bold", "굵|은 글"],
  ["단|어 하나", "italic", "*단|어* 하나"],
  ["단어|", "italic", "단어*|*"],
  ["<- [ ] 하나\n\n1. 둘>", "bold", "<- [ ] **하나**\n\n1. **둘>**"],
  ["할 일|", "checklist", "- [ ] 할 일|"],
  ["- [ ] 할 일|", "checklist", "- [x] 할 일|"],
  ["- [x] 할| 일", "checklist", "- [ ] 할| 일"],
  ["  * 하위|", "checklist", "  - [ ] 하위|"],
  ["|", "checklist", "- [ ] |"],
  ["<하나\n\n- [x] 둘>", "checklist", "- [ ] <하나\n\n- [x] 둘>"],
  ["<- [ ] 하나\n- [x] 둘>", "checklist", "<- [x] 하나\n- [x] 둘>"],
  ["지금 |", "date", "지금 2026-01-05|"],
  ["지금 <어제>", "time", "지금 09:07|"],
]) assert.equal(format(before, command), after, `${command}: ${before}`);

const space = (marked) => {
  const state = parse(marked);
  const change = checkboxOnSpace(state, state.selection.main.head);
  return change && show(state.update(change).state);
};
for (const [before, after] of [
  ["[]|", "- [ ] |"], ["[|]", "- [ ] |"], ["  - []|", "  - [ ] |"], ["1. []|", "- [ ] |"], ["[]|할 일", "- [ ] |할 일"],
  ["- [|]", null], ["글 []|", null], ["```\n[]|", null], ["```js\n[]|\n```", null], ["```\na\n```\n[]|", "```\na\n```\n- [ ] |"], ["[ ]|", null],
]) assert.equal(space(before), after, before);

// ---- 기울임 그리기: 화면의 글자 자리와 원문의 자리가 맞는다 ----
const { renderInlineMarkdown, getRawOffset, getRenderedOffset } = load("markdown");
assert.equal(renderInlineMarkdown("a *기울임* **굵게** ***둘 다***"), "a <em>기울임</em> <strong>굵게</strong> <em><strong>둘 다</strong></em>");
for (const same of ["3*4*5", "*.ts 와 *.js", "* 별 *", "a * b * c"]) assert.equal(renderInlineMarkdown(same), same);
assert.equal(getRawOffset("a *bc* d", 2), 3);
assert.equal(getRawOffset("a *bc* d", 5), 7);
assert.equal(getRenderedOffset("a *bc* d", 7), 5);
console.log("PASS: quick open, search snippets, outline, formatting, checkbox input, italics");
