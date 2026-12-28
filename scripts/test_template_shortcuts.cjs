const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const ts = require("../web/node_modules/typescript");
const source = fs.readFileSync(require("node:path").join(__dirname, "../web/src/components/memo/templateShortcuts.ts"), "utf8");
const context = { exports: {} };
vm.runInNewContext(ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText, context);
const { templateShortcut, enterShortcut, shortcutLabel } = context.exports;
const event = { ctrlKey: true, metaKey: false, altKey: true, shiftKey: false, code: "KeyR", isComposing: false, keyCode: 82 };
assert.equal(templateShortcut(event), "Mod+Alt+KeyR");
assert.equal(templateShortcut({ ...event, ctrlKey: false, metaKey: true, shiftKey: true }), "Mod+Alt+Shift+KeyR");
assert.equal(templateShortcut({ ...event, isComposing: true }), null);
assert.equal(templateShortcut({ ...event, keyCode: 229 }), null);
assert.equal(templateShortcut({ ...event, altKey: false }), null);
assert.equal(templateShortcut({ ...event, code: "Delete" }), null);
assert.equal(templateShortcut({ ...event, ctrlKey: false }), null);
assert.equal(shortcutLabel("Mod+Alt+Shift+KeyR"), "Ctrl/Cmd+Alt+Shift+R");
const enter = { ...event, ctrlKey: false, altKey: false, code: "Enter", keyCode: 13 };
assert.equal(templateShortcut(enter), null);
assert.equal(templateShortcut({ ...enter, shiftKey: true }), "Shift+Enter");
assert.equal(templateShortcut({ ...enter, code: "NumpadEnter", ctrlKey: true, altKey: true, shiftKey: true }), "Mod+Alt+Shift+Enter");
assert.equal(templateShortcut({ ...enter, shiftKey: true, isComposing: true, keyCode: 229 }), null);
assert.equal(enterShortcut({ ...enter, shiftKey: true, isComposing: true, keyCode: 229 }), "Shift+Enter");
assert.equal(shortcutLabel("Shift+Enter"), "Shift+Enter");

// 오늘 노트 첫 설정 짐작
const memo = require("node:path").join(__dirname, "../web/src/components/memo");
const load = (file, requireStub) => {
  const scope = { exports: {}, require: requireStub };
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(`${memo}/${file}`, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, scope);
  return scope.exports;
};
const { suggestDailySetup } = load("dailySetup.ts", (name) => (name === "./dailyNote" ? load("dailyNote.ts", () => ({})) : load("templateExamples.ts")));
const folders = [{ id: "d", name: "00데일리" }, { id: "h", name: "헤르메스" }];
const dated = (folder_id, ...titles) => titles.map((title) => ({ title, folder_id }));
const hermes = dated("h", "2026-12-26", "2026-12-27", "2026-12-28");
let setup = suggestDailySetup([], folders, [...hermes, ...dated("d", "2026-12-28 월", "메모")]);
assert.deepEqual([setup.id, setup.draft.target_folder_id, setup.draft.title, setup.draft.daily], [null, "d", "{{date:YYYY-MM-DD ddd}}", true]);
assert.ok(setup.draft.content.includes('tp.date.now("YYYY-MM-DD ddd", -i)'));
setup = suggestDailySetup([], folders, hermes);
assert.deepEqual([setup.draft.target_folder_id, setup.draft.title], ["d", "{{date}}"]);
setup = suggestDailySetup([{ id: "t", name: "데일리", title: "", content: "내 양식", shortcut: "Shift+Enter", target_folder_id: null, daily: false }], folders, dated("d", "2026-12-28 월"));
assert.equal(JSON.stringify({ ...setup, notice: undefined }), JSON.stringify({ id: "t", certain: false, templateNoteId: null, draft: { name: "데일리", title: "{{date:YYYY-MM-DD ddd}}", content: "내 양식", shortcut: "Shift+Enter", target_folder_id: "d", daily: true } }));
// 월별 하위 폴더에 정리한 노트는 데일리 폴더의 것으로 세고, 그 안의 양식 노트를 찾는다.
setup = suggestDailySetup([], [{ id: "b", name: "Brain" }, { id: "d", name: "00 Daily", parent_id: "b" }, { id: "m", name: "2026-11", parent_id: "d" }, { id: "h", name: "헤르메스" }],
  [...hermes, ...dated("m", "2026-11-02 월", "2026-11-03 화"), { id: "n", title: "Templates", folder_id: "d" }, { id: "x", title: "Templates", folder_id: "h" }]);
assert.deepEqual([setup.draft.target_folder_id, setup.draft.title, setup.templateNoteId], ["d", "{{date:YYYY-MM-DD ddd}}", "n"]);
assert.equal(suggestDailySetup([], [], []).draft.target_folder_id, null);

// 폴더별 템플릿: 가까운 폴더가 이기고, 노트에서 옮길 후보와 같은 이름 처리
const dailyNote = load("dailyNote.ts", () => ({}));
const { folderTemplate, noteTemplateSetup, suggestedFolder, templateNoteCandidates } = load("folderTemplates.ts", () => dailyNote);
const tree = [{ id: "p", name: "Projects", parent_id: null }, { id: "a", name: "앱", parent_id: "p" }, { id: "b", name: "문서", parent_id: "a" }, { id: "t", name: "Templates", parent_id: null }];
const byFolder = { templates: [{ id: "1", name: "Project", content: "옛", auto_folder_ids: ["p"] }, { id: "2", auto_folder_ids: ["a"], name: "앱" }, { id: "3", name: "옛 기기 사본" }] };
assert.deepEqual(["p", "a", "b", "t", null].map((id) => folderTemplate(byFolder, id, tree)?.id), ["1", "2", "2", undefined, undefined]);
assert.deepEqual([noteTemplateSetup(byFolder.templates, " project ", "새").id, noteTemplateSetup(byFolder.templates, " project ", "새").draft.content], ["1", "새"]);
assert.deepEqual([noteTemplateSetup([], "회의", "새").id, noteTemplateSetup([], "회의", "새").draft.name], [null, "회의"]);
const nested = [...tree, { id: "pt", name: "Templates", parent_id: "p" }];
assert.deepEqual(["pt", "p", "t", null].map((folder_id) => suggestedFolder({ folder_id }, nested)), ["p", null, null, null]);
const rows = [{ id: "n1", title: "Project Details Template", folder_id: null }, { id: "n2", title: "회의", folder_id: "t" }, { id: "n3", title: "문법 있음", folder_id: "a" }, { id: "n4", title: "보통", folder_id: "a" }];
assert.equal([...templateNoteCandidates(rows, new Set(["n3"]), tree)].join(), "n1,n2,n3");
console.log("PASS: template shortcut modifiers, IME guards, reserved combinations, labels, daily note setup, folder templates");
