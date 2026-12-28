// 여러 줄 블록 찾기와 표·속성 풀기 (web/src/components/memo/markdownBlocks.ts).
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const ts = require("../web/node_modules/typescript");
const dir = path.join(__dirname, "../web/src/components/memo");
const load = (name) => {
  const js = ts.transpileModule(fs.readFileSync(path.join(dir, `${name}.ts`), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const context = { exports: {}, require: (id) => load(id.replace("./", "")) };
  vm.runInNewContext(js, context);
  return context.exports;
};
const B = load("markdownBlocks");
const found = (text) => B.findMarkdownBlocks(text.split("\n")).map((b) => `${b.kind}:${b.fromLine}-${b.toLine}`).join(" ");
const plain = (value) => JSON.parse(JSON.stringify(value));

// 표: 구분 줄이 있고 칸 수가 맞아야 한다.
assert.equal(found("글\n| a | b |\n|---|:-:|\n| 1 | 2 |\n\n끝"), "table:2-4");
assert.equal(found("a | b\n--- | ---\n1 | 2"), "table:1-3");
assert.equal(found("| a | b |\n|---|"), "");
assert.equal(found("| a | b |\n글"), "");
assert.deepEqual(plain(B.splitTableRow("| a | [[노트\\|별명]] |  |")).map((c) => c.text), ["a", "[[노트\\|별명]]", ""]);
assert.deepEqual(plain(B.splitTableRow("|  a |b|")), [{ text: "a", from: 3 }, { text: "b", from: 6 }]);
assert.deepEqual(plain(B.tableAligns("|:--|:-:|--:|---|")), ["left", "center", "right", null]);

// 코드 블록 안의 표와 구분선은 코드다. 닫지 않은 것은 블록이 아니다.
assert.equal(found("```js\n| a |\n|---|\n---\n```\n---"), "code:1-5 rule:6-6");
assert.equal(found("````\n```\n````"), "code:1-3");
assert.equal(found("```js\n글\n글"), "");

// 구분선과 목록, 체크박스를 헷갈리지 않는다.
assert.equal(found("글\n***\n- - -\n___\n--\n- 목록\n- [ ] 할 일"), "rule:2-2 rule:3-3 rule:4-4");

// 속성은 맨 위에서만, 속성처럼 생겼을 때만.
assert.equal(found("---\ntags: [a, b]\n---\n글"), "properties:1-3");
assert.equal(found("---\n그냥 글\n---"), "rule:1-1 rule:3-3");
assert.equal(found("글\n---\ntags: a\n---"), "rule:2-2 rule:4-4");
assert.deepEqual(plain(B.parseProperties(["---", "title: \"회의: 1\"", "tags:", "  - 업무", "  - AI", "alias: [a, 'b']", "link: \"[[노트]]\"", "비고:", "---"])), [
  { key: "title", values: ["회의: 1"], list: false, line: 1 },
  { key: "tags", values: ["업무", "AI"], list: true, line: 2 },
  { key: "alias", values: ["a", "b"], list: true, line: 5 },
  { key: "link", values: ["[[노트]]"], list: false, line: 6 },
  { key: "비고", values: [], list: false, line: 7 },
]);

// 접는 블록은 빈 줄이 있어도 짝까지, 그 밖의 HTML 은 빈 줄 앞까지.
assert.equal(found("<details>\n<summary>a</summary>\n\n- 글\n\n</details>\n글"), "html:1-6");
assert.equal(found("<details>\n<details>\n</details>\n</details>\n<details></details>"), "html:1-4 html:5-5");
assert.equal(found("<details>\n<summary>쓰는 중\n글\n\n글"), "");
assert.equal(found("<div>\n글\n</div>\n\n글"), "html:1-3");
assert.equal(found("<divider> 글\na < b\n<https://a.b>"), "");

// 표 칸: 줄바꿈과 글자 서식만 살고 나머지 태그는 글자로 남는다.
assert.match(B.renderTableCellHtml("a<br>b **c**"), /^a<br>b <strong>c<\/strong>$/);
const hostile = B.renderTableCellHtml('<img src=x onerror=alert(1)><script>x</script><b onclick="x">y</b>`<br>`');
assert.doesNotMatch(hostile, /<(img|script|b |br)/);

// 닫지 않은 <details> 가 많아도 느려지지 않는다.
const started = Date.now();
B.findMarkdownBlocks(Array(20000).fill("<details>\n글").join("\n").split("\n"));
assert.ok(Date.now() - started < 1000);
console.log("markdown blocks: ok");
