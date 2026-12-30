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
const { renderInlineMarkdown, parseWikilinks, isWikilinkEditPosition, parseListLine, getRenderedOffset, getRawOffset } = markdownContext.exports;
const rendered = renderInlineMarkdown("[[/업무/회의록]]");
assert.ok(rendered.includes('data-link="/업무/회의록"'));
assert.ok(rendered.endsWith('>회의록</a>'));
assert.ok(renderInlineMarkdown("[[/폴더/%3Cimg%3E]]").endsWith('>&lt;img&gt;</a>'));
assert.ok(renderInlineMarkdown("[[/폴더/A&B]]").endsWith('>A&amp;B</a>'));
assert.ok(renderInlineMarkdown("앞 ![[/업무/회의록|표]]").startsWith("앞 <a "));
// 링크 제목 안의 굵게·코드 문자는 서식으로 바뀌지 않고, 링크 밖 서식은 그대로 적용된다.
const marked = renderInlineMarkdown("**굵게** [[a **b** `c`]] `코드`");
assert.ok(marked.includes('data-link="a **b** `c`"'), marked);
assert.ok(marked.startsWith("<strong>굵게</strong> "), marked);
assert.ok(marked.endsWith('<code class="rounded bg-black/5 px-1 py-0.5 font-mono text-[0.9em]">코드</code>'), marked);
assert.ok(!/<a[^>]*<strong>/.test(marked) && !/<a[^>]*<code/.test(marked), marked);
assert.ok(renderInlineMarkdown("**[[노트]] 굵게**").startsWith("<strong><a "));
assert.equal(renderInlineMarkdown("\uE0000\uE001"), "0");
const editLine = "x [[/폴더/노트]]  y";
const editLink = parseWikilinks(editLine)[0];
for (const cursor of [editLink.from - 1, editLink.from, editLink.from + 2, editLink.to, editLink.to + 1]) {
  assert.equal(isWikilinkEditPosition(editLine, editLink, cursor), true, `edit cursor ${cursor}`);
}
for (const cursor of [editLink.from - 2, editLink.to + 2]) {
  assert.equal(isWikilinkEditPosition(editLine, editLink, cursor), false, `render cursor ${cursor}`);
}
const compactLine = "x[[노트]]y";
const compactLink = parseWikilinks(compactLine)[0];
assert.equal(isWikilinkEditPosition(compactLine, compactLink, compactLink.from - 1), false);
assert.equal(isWikilinkEditPosition(compactLine, compactLink, compactLink.to + 1), false);
// 목록 줄: 단계, 본문 시작 위치, 선택 표시용 위치 변환. 체크리스트·가로줄·글머리표 없는 줄은 목록이 아니다.
const list = (line) => { const l = parseListLine(line); return l && [l.marker, l.depth, l.prefixLen, l.text].join("|"); };
assert.equal(list("- 본문"), "•|0|2|본문");
assert.equal(list("\t\t* 본문"), "•|2|4|본문");
assert.equal(list("  - 본문"), "•|1|4|본문");
assert.equal(list("10. 본문"), "10.|0|4|본문");
assert.equal(list("- "), "•|0|2|");
for (const line of ["- [ ] 할 일", "---", "-본문", "2026-12-28", "본문"]) assert.equal(list(line), null, line);
assert.equal(getRenderedOffset("\t- 본문", 1), 0);
assert.equal(getRenderedOffset("\t- 본문", 4), 2);
assert.equal(getRenderedOffset("10. 본문", 4), 3);
// 화면에서 누른 글자 위치 → 원문 위치. 숨은 기호(굵게, 코드, 링크 주소, 목록 표시)를 건너뛴다.
for (const [line, visible, raw] of [
  ["본문이다", 2, 2], ["본문이다", 4, 4], ["## 제목", 1, 4], ["- 항목", 0, 2], ["- 항목", 2, 3],
  ["앞 **굵게** 뒤", 3, 5], ["앞 **굵게** 뒤", 5, 9], ["[글](https://a.b/c) 뒤", 2, 19],
  ["`x` y", 2, 4], ["[[폴더/노트]] 뒤", 3, 10], ["- [x] 끝", 1, 6], ["> 인용", 1, 3],
]) assert.equal(getRawOffset(line, visible), raw, `${line} @${visible}`);
assert.equal(getRenderedOffset("앞 **굵게** 뒤", 9), 5);
assert.equal(getRenderedOffset("- [x] 끝난 일", 10), 5);
console.log("PASS: wikilink resolution, creation, title-only display, preserved targets, HTML escaping, list lines");
