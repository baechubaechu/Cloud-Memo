const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const ts = require("../web/node_modules/typescript");
const fixture = require("./fixtures/wikilink_paths.json");
const source = fs.readFileSync(path.join(__dirname, "../web/src/components/memo/wikilinkPaths.ts"), "utf8");
const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
const context = { exports: {} };
vm.runInNewContext(js, context);
const { buildLinkCandidates, resolveLink, newLinkTarget, linkCreationLocation, linkTargetWithoutSuffix, wikilinkDisplayLabel, linkHeading } = context.exports;
const candidates = buildLinkCandidates(fixture.notes, fixture.folders);
for (const check of fixture.cases) {
  assert.deepEqual(Array.from(resolveLink(check.target, candidates, check.source), (n) => n.id), check.ids, check.target);
}
assert.equal(newLinkTarget("새 노트", "project", fixture.folders), "/업무/프로젝트/새 노트");
const sharpNotes = [{ id: "a", title: "회의", folder_id: null, path: "/회의" }, { id: "b", title: "C#", folder_id: null, path: "/C%23" }];
for (const [target, heading] of [["회의", ""], ["회의#결정", "결정"], ["회의#큰#작은|별명", "작은"], ["회의|별#명", ""], ["C#", ""], ["C##문법", "문법"], ["#여기", "여기"], ["없음#제목", ""]]) {
  assert.equal(linkHeading(target, sharpNotes, null), heading, target);
}
const created = linkCreationLocation("/업무/프로젝트/새 노트", fixture.folders);
assert.equal(created.folderId, "project");
assert.equal(created.title, "새 노트");
assert.equal(linkCreationLocation("/없는폴더/새 노트", fixture.folders), null);
assert.equal(linkCreationLocation("/업무/새 노트", fixture.folders), null);
const special = candidates.find((n) => n.id === "special");
assert.equal(linkCreationLocation(special.path, fixture.folders).title, "회의/메모%");
assert.equal(wikilinkDisplayLabel("/링크 테스트"), "링크 테스트");
assert.equal(wikilinkDisplayLabel("/업무/프로젝트/회의록"), "회의록");
assert.equal(wikilinkDisplayLabel("/업무/회의%2F메모%25"), "회의/메모%");
assert.equal(wikilinkDisplayLabel("제목%20그대로"), "제목%20그대로");
assert.equal(wikilinkDisplayLabel("/잘못된%경로"), "잘못된%경로");
assert.equal(wikilinkDisplayLabel("/업무/회의록#결정|지난 회의"), "지난 회의");
assert.equal(wikilinkDisplayLabel("회의록\\|표 안"), "표 안");
assert.equal(wikilinkDisplayLabel("/업무/회의록#결정"), "회의록#결정");
assert.equal(linkTargetWithoutSuffix("새 노트#소제목|별칭"), "새 노트");
assert.equal(linkTargetWithoutSuffix("C# 정리"), "C# 정리");
const markdownSource = fs.readFileSync(path.join(__dirname, "../web/src/components/memo/markdown.ts"), "utf8");
const markdownJs = ts.transpileModule(markdownSource, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
const markdownContext = { exports: {}, require: () => context.exports };
vm.runInNewContext(markdownJs, markdownContext);
const { parseListLine } = markdownContext.exports;
// 목록 줄: 단계와 본문 시작 위치. 체크리스트·가로줄·글머리표 없는 줄은 목록이 아니다.
const list = (line) => { const l = parseListLine(line); return l && [l.marker, l.depth, l.prefixLen, l.text].join("|"); };
assert.equal(list("- 본문"), "•|0|2|본문");
assert.equal(list("\t\t* 본문"), "•|2|4|본문");
assert.equal(list("  - 본문"), "•|1|4|본문");
assert.equal(list("10. 본문"), "10.|0|4|본문");
assert.equal(list("- "), "•|0|2|");
for (const line of ["- [ ] 할 일", "---", "-본문", "2026-12-28", "본문"]) assert.equal(list(line), null, line);
console.log("PASS: wikilink resolution, creation, title-only display, preserved targets, list lines");
