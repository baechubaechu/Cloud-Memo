// 그래프 계산 (web/src/components/memo/noteGraph.ts): 링크 찾기, 이웃, 폴더 묶음.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const ts = require("../web/node_modules/typescript");
function load(name, req) {
  const source = fs.readFileSync(path.join(__dirname, "../web/src/components/memo", name), "utf8");
  const context = { exports: {}, require: req };
  vm.runInNewContext(ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, context);
  return context.exports;
}
const paths = load("wikilinkPaths.ts");
const G = load("noteGraph.ts", () => paths);
const plain = (value) => JSON.parse(JSON.stringify(value));

// 색인으로 푼 링크는 하나씩 푼 것(resolveLink, 서버의 LinkIndex)과 같다.
const fixture = require("./fixtures/wikilink_paths.json");
const candidates = paths.buildLinkCandidates(fixture.notes, fixture.folders);
const resolve = paths.linkResolver(candidates);
for (const check of fixture.cases) assert.deepEqual(Array.from(resolve(check.target, check.source), (n) => n.id), check.ids, check.target);

const note = (id, folder_id, content = "", is_archived = false) => ({ id, title: id, folder_id, content, is_archived });
const links = plain(G.findNoteLinks([note("a", null, "[[b]] [[b|별명]] [[b#제목]] [[a]] [[없음]]"), note("b", null, "[[a]]\n[[c]]"), note("c", null), note("d", null)], []));
assert.deepEqual(links, [["a", "b"], ["b", "a"], ["b", "c"]]);
assert.deepEqual(plain(G.visibleLinks(links, new Set(["a", "b", "c"]))), [["a", "b"], ["b", "c"]]);
assert.deepEqual(plain(G.visibleLinks(links, new Set(["a", "b"]))), [["a", "b"]]);
assert.deepEqual([...G.around("a", links, 1)].sort(), ["a", "b"]);
assert.deepEqual([...G.around("a", links, 2)].sort(), ["a", "b", "c"]);
assert.deepEqual([...G.around("d", links, 2)], ["d"]);
assert.equal(G.neighborsOf(links).get("b").size, 2);

// 한 폴더에 몰려 있으면 그 폴더만 나누고, 바로 든 노트는 그 폴더로 남는다.
const folders = [["brain", null], ["daily", "brain"], ["study", "brain"], ["deep", "study"], ["agents", null]].map(([id, parent_id]) => ({ id, name: id, parent_id }));
const many = ["daily", "daily", "daily", "deep", "study", "brain", "agents", null].map((folder, i) => note(`n${i}`, folder));
const { groups, groupOf } = G.groupByFolder(many, folders);
assert.deepEqual(plain(groups.map((g) => [g.name, g.count])), [["daily", 3], ["study", 2], ["최상위", 1], ["agents", 1], ["brain", 1]]);
assert.equal(groupOf.get("n3"), "study");
assert.equal(plain(G.groupByFolder([], [])).groups.length, 0);
assert.equal(G.groupByFolder([note("x", "daily")], folders).groups[0].name, "daily");
console.log("PASS: graph links, neighbors, folder groups");
