// 바탕화면 위젯의 계산: 할 일 추가(widgetTodos.ts), 앱 주소(appLinks.ts).
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("../web/node_modules/typescript");

const src = path.join(__dirname, "../web/src");
function load(file) {
  const full = [`${file}.ts`, `${file}.tsx`].map((name) => path.join(src, name)).find(fs.existsSync);
  const code = ts.transpileModule(fs.readFileSync(full, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const module = { exports: {} };
  const localRequire = (name) => load(name.startsWith("@/") ? name.slice(2) : path.join(path.dirname(file), name));
  new Function("exports", "module", "require", code)(module.exports, module, localRequire);
  return module.exports;
}

const { addTodo } = load("components/widget/widgetTodos");
const { afterLoginPath, loginPath, parseMemoLink, writtenLink } = load("lib/appLinks");

const note = "# 오늘\n\n## 할 일\n- [ ] 우유\n  - [ ] 저지방\n- [x] 빨래\n\n끝";
// 추가: 첫 묶음 끝, 빈 칸 채우기, 체크리스트가 없는 노트, 빈 노트.
assert.equal(addTodo(note, "  운동   하기 "), note.replace("- [x] 빨래", "- [x] 빨래\n- [ ] 운동 하기"));
assert.equal(addTodo("## 할 일\n- [ ] \n\n## 습관\n- [ ] 물", "장보기"), "## 할 일\n- [ ] 장보기\n\n## 습관\n- [ ] 물");
assert.equal(addTodo("- [ ]", "장보기"), "- [ ] 장보기");
assert.equal(addTodo("* [ ] 하나\n글", "둘"), "* [ ] 하나\n* [ ] 둘\n글");
assert.equal(addTodo("일기\n\n", "장보기"), "일기\n\n- [ ] 장보기\n");
assert.equal(addTodo("", "장보기"), "- [ ] 장보기\n");
assert.equal(addTodo(note, "   "), note);

// "Todos" 제목 아래에서는 일반 글머리표도 할 일이다. 다른 제목 아래의 글머리표는 아니다.
const plain = "# 2026-12-28 월\n\n## Todos\n- 장보기\n  - 계란\n- 회의\n\n## 메모\n- 그냥 글";
assert.equal(addTodo(plain, "운동"), plain.replace("- 회의", "- 회의\n- 운동"));
assert.equal(addTodo("### Todos\n-\n\n### 메모\n- [ ] x", "운동"), "### Todos\n- 운동\n\n### 메모\n- [ ] x");
assert.equal(addTodo("## ✅ **Todos:**\n- a", "b"), "## ✅ **Todos:**\n- a\n- b");
assert.equal(addTodo("## 할 일\n\n## 메모\n글", "운동"), "## 할 일\n- [ ] 운동\n\n## 메모\n글");
assert.equal(addTodo("## Todos\n- [ ] a\n  설명\n", "b"), "## Todos\n- [ ] a\n  설명\n- [ ] b\n");

// 앱 주소. 정해 둔 화면 밖으로는 보내지 않는다.
const id = "0f8fad5b-d9cb-469f-a165-70867728950e";
assert.deepEqual(parseMemoLink(`?note=${id}`), { noteId: id, today: false, newNote: false, day: null, link: null });
assert.equal(parseMemoLink("?day=2027-01-05").day, "2027-01-05");
for (const bad of ["2027-02-30", "2027-13-01", "2027-1-5", "x"]) assert.equal(parseMemoLink(`?day=${bad}`).day, null);
assert.equal(afterLoginPath(loginPath("memo", "?day=2027-01-05").slice("/login".length)), "/memo?day=2027-01-05");
assert.equal(parseMemoLink("?new=1").newNote, true);
assert.equal(afterLoginPath("?new=1"), "/memo?new=1");
assert.equal(parseMemoLink("?note=//evil.example").noteId, null);
assert.equal(afterLoginPath(loginPath("memo", `?note=${id}`).slice("/login".length)), `/memo?note=${id}`);
assert.equal(afterLoginPath(loginPath("memo", "?today=1").slice("/login".length)), "/memo?today=1");
assert.equal(afterLoginPath(loginPath("widget").slice("/login".length)), "/widget");
assert.equal(afterLoginPath("?to=https://evil.example"), "/memo");
assert.equal(loginPath("memo", "?x=1"), "/login");
// 할 일에 적힌 링크: 폴더 이름에 든 특수 문자도 그대로 돌아오고, 로그인을 거쳐도 남는다.
const written = { target: "/Brain/03 Plans/A&B 100%25?#1", from: id };
const address = writtenLink(written);
assert.deepEqual(parseMemoLink(address.slice("/memo".length)).link, written);
assert.equal(afterLoginPath(loginPath("memo", address.slice("/memo".length)).slice("/login".length)), address);
assert.equal(parseMemoLink("?link=x&from=nope").link, null);

const { linkParts, textWithLinkNames } = load("components/memo/wikilinkPaths");
assert.deepEqual(linkParts("check [[/Brain/03 Plans/03 Plans]] 하기"), [
  { text: "check ", target: null }, { text: "03 Plans", target: "/Brain/03 Plans/03 Plans" }, { text: " 하기", target: null },
]);
assert.equal(textWithLinkNames("[[a|별명]] [[/x/나]] [[]] [그냥]"), "별명 나 [[]] [그냥]");

// Windows 앱에 넘기는 알림 목록 (desktop/Reminders.cs): 할 일에 든 탭과 줄바꿈이 줄을 나누지 않는다.
const { reminderMessage } = load("lib/reminderMessage");
assert.equal(reminderMessage([]), "reminders:");
assert.equal(reminderMessage([{ at: 1, note_id: id, label: "가\t나\n다" }]), `reminders:\n1\t${id}\t가 나 다`);

// 받는 앱에 붙이는 쪽지 (desktop/StartNote.cs)
const { startNote } = load("lib/windowsApp");
assert.equal(startNote("https://memo.example.org", "abc"), "\r\nCloudMemoStart\r\naddress=https://memo.example.org\r\ninvite=abc\r\n");
assert.equal(startNote("https://memo.example.org"), "\r\nCloudMemoStart\r\naddress=https://memo.example.org\r\n");

// 받는 맥 앱에 넣는 쪽지 (mac/Sources/StartNote.swift). zip 에 파일 하나를 더하고, 있던 내용은 그대로 둔다.
const mac = load("lib/macApp");
assert.equal(mac.startNote("https://memo.example.org", "a<b"),
  '<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict><key>CloudMemoAddress</key><string>https://memo.example.org</string><key>CloudMemoInvite</key><string>a&lt;b</string></dict></plist>\n');
assert.ok(!mac.startNote("https://memo.example.org").includes("Invite"));
{
  const empty = new Uint8Array(22);
  empty.set([0x50, 0x4b, 5, 6]);
  const one = mac.addToZip(empty, "a/first.txt", new TextEncoder().encode("hello"));
  const two = mac.addToZip(one, mac.START_NOTE_PATH, new TextEncoder().encode("note"));
  const view = new DataView(two.buffer, two.byteOffset, two.byteLength);
  const end = two.length - 22;
  assert.equal(view.getUint32(end, true), 0x06054b50);
  assert.equal(view.getUint16(end + 10, true), 2);
  const listAt = view.getUint32(end + 16, true);
  assert.equal(listAt + view.getUint32(end + 12, true), end, "목록이 끝까지 이어진다");
  // 첫 파일은 자리도 내용도 그대로다.
  assert.ok(Buffer.from(two.subarray(0, 30 + 11 + 5)).equals(Buffer.from(one.subarray(0, 30 + 11 + 5))));
  const names = [];
  for (let at = listAt; at < end; ) {
    assert.equal(view.getUint32(at, true), 0x02014b50);
    const [size, length, fileAt] = [view.getUint32(at + 24, true), view.getUint16(at + 28, true), view.getUint32(at + 42, true)];
    const name = Buffer.from(two.subarray(at + 46, at + 46 + length)).toString();
    assert.equal(view.getUint32(fileAt, true), 0x04034b50);
    assert.equal(Buffer.from(two.subarray(fileAt + 30, fileAt + 30 + length)).toString(), name);
    names.push(`${name}=${Buffer.from(two.subarray(fileAt + 30 + length, fileAt + 30 + length + size))}`);
    at += 46 + length;
  }
  assert.deepEqual(names, ["a/first.txt=hello", `${mac.START_NOTE_PATH}=note`]);
  assert.equal(view.getUint32(listAt + 16, true), 0x3610a686, "CRC-32 of hello");
  assert.throws(() => mac.addToZip(new Uint8Array(30), "x", new Uint8Array(1)));
}

// 앱이 알려 주는 투명도 (desktop/WidgetForm.cs). 다른 말은 듣지 않는다.
const { transparencyFrom } = load("components/widget/transparencyMessage");
assert.equal(transparencyFrom("transparency:35"), 35);
for (const other of ["transparency?", "transparency:35:save", "theme:dark", { a: 1 }, null]) assert.equal(transparencyFrom(other), null);

console.log("PASS: widget todo insertion, app links, login return");
