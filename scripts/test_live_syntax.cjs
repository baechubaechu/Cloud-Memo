// 본문 에디터의 계산 (화면 없이): 한 줄 안의 서식 찾기와 표 원문 고치기 (web/src/components/memo/live).
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");
const ts = require("../web/node_modules/typescript");

const webRequire = Module.createRequire(path.join(__dirname, "../web/package.json"));
const cache = new Map();
function load(file) {
  if (cache.has(file)) return cache.get(file);
  const exports = {};
  cache.set(file, exports);
  const js = ts.transpileModule(fs.readFileSync(`${file}.ts`, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  new Function("require", "exports", js)((id) => (id.startsWith(".") ? load(path.join(path.dirname(file), id)) : webRequire(id)), exports);
  return exports;
}
const LIVE = path.join(__dirname, "../web/src/components/memo/live");
const { parseInline } = load(path.join(LIVE, "inlineSyntax"));
const T = load(path.join(LIVE, "tableSource"));

/** 기호를 숨긴 글과, 서식마다 덮는 글. */
function read(text, cell) {
  const { tokens } = parseInline(text, cell);
  const cut = (from, to) => [...Array(to - from).keys()].map((i) => i + from)
    .filter((i) => !tokens.some((t) => t.hidden.some((h) => i >= h.from && i < h.to))).map((i) => text[i]).join("");
  return [cut(0, text.length), ...tokens.map((t) => `${t.styles.join("+")}:${t.label ?? cut(t.from, t.to)}`).sort()];
}

// 닫는 기호 뒤에 한글이 바로 붙어도 서식이다.
assert.deepEqual(read("**'인용'**은 *기울임*과"), ["'인용'은 기울임*과".replace("*", ""), "em:기울임", "strong:'인용'"]);
assert.deepEqual(read("***둘 다*** ~~취소~~ ==형광=="), ["둘 다 취소 형광", "mark:형광", "strike:취소", "strong+em:둘 다"]);
assert.deepEqual(read("**굵게 *안쪽* 끝**"), ["굵게 안쪽 끝", "em:안쪽", "strong:굵게 안쪽 끝"]);
// 서식이 아닌 것.
for (const plain of ["2 * 3 * 4", "a*b*c", "** 띄어쓰기 **", "snake_case_name", "__init__x", "\\*그대로\\*", "****", "**닫지 않음", "a == b"]) {
  assert.deepEqual(read(plain), [plain], plain);
}
// 코드 안은 그대로 둔다.
assert.deepEqual(read("`**코드** [[a]]` 뒤"), ["**코드** [[a]] 뒤", "code:**코드** [[a]]"]);

// 링크와 위키링크.
assert.deepEqual(read("[**이름**](https://a.com/x_(y)) 끝"), ["이름 끝", "link:이름", "strong:이름"]);
assert.equal(parseInline("[이름](https://a.com/x_(y))").tokens[0].href, "https://a.com/x_(y)");
assert.equal(parseInline("보기 https://a.com/b, 끝").tokens[0].href, "https://a.com/b");
assert.equal(parseInline("(https://a.com/b)").tokens[0].href, "https://a.com/b");
assert.deepEqual(read("[[폴더/노트|별명]] [[폴더/노트]]"), ["별명 노트", "wikilink:노트", "wikilink:별명"]);
// 위키링크 이름 안의 기호는 서식이 아니고, 링크를 감싼 서식은 산다.
assert.deepEqual(read("**굵게** [[a **b** c]]"), ["굵게 a **b** c", "strong:굵게", "wikilink:a **b** c"]);
assert.deepEqual(read("**[[노트]] 굵게**"), ["노트 굵게", "strong:노트 굵게", "wikilink:노트"]);
assert.deepEqual(read("앞 ![[/업무/회의록|표]]"), ["앞 표", "wikilink:표"]);
assert.equal(parseInline("[[노트\\|별명]]").tokens[0].target, "노트|별명");
assert.deepEqual(parseInline("![사진](attachment://0123abcd-0000)").tokens, []);
assert.equal(parseInline("앞 ![사진](attachment://0123abcd-0000)").attachments[0].from, 2);
// HTML 서식은 표 칸에서만 읽는다.
assert.deepEqual(read("<b>굵게</b>", true), ["굵게", "strong:굵게"]);
assert.deepEqual(read("<b>굵게</b>"), ["<b>굵게</b>"]);
for (const hostile of ["<img src=x onerror=alert(1)>", "<script>x</script>", '<b onclick="x">y</b>', "`<br>`"]) {
  assert.ok(!read(hostile, true).some((part) => part.startsWith("strong")), hostile);
}

// 표: 고친 칸 말고는 원문 그대로다.
assert.equal(T.withCell("|  a |b  |", 1, 2, "새"), "|  a | 새 |");
assert.equal(T.withCell("a | b", 1, 2, "새"), "a | 새");
assert.equal(T.withCell("| a |", 1, 2, "새"), "| a | 새 |");
assert.equal(T.withCell("| a\\|b | c |", 1, 2, "새"), "| a\\|b | 새 |");
assert.equal(T.cellSource("a|b\n[[노트\\|별명]]"), "a\\|b<br>[[노트\\|별명]]");
const table = ["| a | b |", "|:--|--:|", "| 1 | 2 |"];
assert.deepEqual(T.insertRow(table, 3, 2)[3], "|  |  |");
assert.deepEqual(T.removeRow(table, 2), table.slice(0, 2));
assert.deepEqual(T.insertColumn(table, 1, 2), ["| a |  | b |", "| :-- | --- | --: |", "| 1 |  | 2 |"]);
assert.deepEqual(T.removeColumn(table, 0, 2), ["| b |", "| --: |", "| 2 |"]);
console.log("live syntax: ok");
