// 앱을 실제 맥에 설치해 써 본다. 받은 앱을 여는 것부터 새 버전으로 바뀌는 것까지.
// 이 사용자에게 설치된 Cloud Memo 를 바꾸고 마지막에 지우므로, 쓰던 맥에서는 돌리지 않는다.
//   node mac/test/smoke.cjs OUT
// OUT 에는 mac/build.sh --testing 으로 만든 build/, older/(1.0.0), auto/(99.0.0), auto/signature 와 ts/(typescript)가 있어야 한다.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn, spawnSync } = require("node:child_process");

const OUT = path.resolve(process.argv[2]);
const HOOK = "/tmp/cloudmemo-test"; // mac/Sources/TestHook.swift
const INSTALLED = "/Applications/Cloud Memo.app";
const PROGRAM = `${INSTALLED}/Contents/MacOS/CloudMemo`;
const AGENT = path.join(os.homedir(), "Library/LaunchAgents/app.cloudmemo.mac.plist");
const NOTE = "Contents/Resources/ko.lproj/locversion.plist";
const ADDRESS = "http://127.0.0.1:8099";
const requests = path.join(OUT, "requests.log");
const apps = path.join(OUT, "apps");

let failed = 0;
const wait = (ms) => new Promise((done) => setTimeout(done, ms));
const run = (tool, ...args) => spawnSync(tool, args, { encoding: "utf8", timeout: 120000 });
const lines = (file) => (fs.existsSync(file) ? fs.readFileSync(file, "utf8").split("\n").filter(Boolean) : []);
const seen = (url) => lines(requests).includes(url);
const times = (url) => lines(requests).filter((line) => line === url).length;
const said = (start) => lines(path.join(HOOK, "log.txt")).filter((line) => line.startsWith(start));
const pids = () => run("pgrep", "-f", PROGRAM).stdout.split("\n").filter(Boolean);
function check(name, ok) {
  console.log(`${ok ? "ok   " : "FAIL "} ${name}`);
  if (ok) return;
  failed++;
  for (const line of lines(requests).slice(-8)) console.log(`      request ${line}`);
  for (const line of lines(path.join(HOOK, "log.txt")).slice(-4)) console.log(`      app ${line}`);
}
async function until(test, seconds = 30) {
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await wait(250)) {
    try { if (await test()) return true; } catch { /* 아직 */ }
  }
  return false;
}
function shot(name) {
  const file = path.join(OUT, `${name}.jpg`);
  run("screencapture", "-x", "-t", "jpg", file);
  run("sips", "-Z", "1400", "-s", "formatOptions", "45", file);
  if (fs.existsSync(file)) console.log(`SHOT ${name} ${fs.readFileSync(file).toString("base64")}`);
}

/** 앱이 안 뜨거나 답하지 않을 때: 화면과 맥의 기록을 남긴다. */
function diagnose(why) {
  console.log(`      diagnose: ${why}`);
  shot(`diagnose-${Date.now() % 100000}`);
  console.log(`      running: ${run("pgrep", "-fl", "CloudMemo").stdout.trim().replace(/\n/g, " | ") || "nothing"}`);
  console.log(`      installed: ${fs.existsSync(PROGRAM)}, hook: ${fs.existsSync(HOOK) ? fs.readdirSync(HOOK).join(" ") : "none"}`);
  for (const line of lines(path.join(HOOK, "log.txt")).slice(-20)) console.log(`      app ${line}`);
  const reports = path.join(os.homedir(), "Library/Logs/DiagnosticReports");
  for (const name of fs.existsSync(reports) ? fs.readdirSync(reports).filter((item) => item.startsWith("CloudMemo")) : []) {
    console.log(`      crash ${name}\n${fs.readFileSync(path.join(reports, name), "utf8").split("\n").slice(0, 70).join("\n")}`);
  }
  const log = run("log", "show", "--last", "3m", "--style", "compact", "--predicate",
    'process == "CloudMemo" OR eventMessage CONTAINS[c] "cloudmemo" OR eventMessage CONTAINS[c] "Cloud Memo"');
  console.log(log.stdout.split("\n").filter((line) => !/127\.0\.0\.1:8099|https?:\/\//.test(line)).slice(-80).join("\n"));
}
/** 앱 없이는 나머지를 볼 수 없을 때. 하나씩 기다리다 시간을 다 쓰지 않게 여기서 끝낸다. */
function giveUp(why) {
  diagnose(why);
  clean();
  console.log(`${failed || 1} FAILED (stopped early)`);
  process.exit(1);
}
setTimeout(() => giveUp("took more than 12 minutes"), 12 * 60 * 1000).unref();

// 앱에 부탁한다. view 는 "main" · "widget"(그 화면에서 js 를 실행) 또는 "app"(do 를 시킨다).
let asked = 0;
async function ask(view, what, seconds = 10) {
  const id = String(++asked);
  const answer = path.join(HOOK, `answer-${id}.json`);
  fs.mkdirSync(HOOK, { recursive: true });
  fs.writeFileSync(path.join(HOOK, "ask.tmp"), JSON.stringify({ id, view, ...what }));
  fs.renameSync(path.join(HOOK, "ask.tmp"), path.join(HOOK, "ask.json"));
  if (!(await until(() => fs.existsSync(answer), seconds))) {
    fs.rmSync(path.join(HOOK, "ask.json"), { force: true });
    return undefined;
  }
  const { value } = JSON.parse(fs.readFileSync(answer, "utf8"));
  fs.rmSync(answer);
  return value;
}
const app = (what) => ask("app", { do: what });
const page = (view, js) => ask(view, { js });
const state = async () => (await app("state")) ?? {};
const windows = async () => (await app("windows")) ?? [];
const windowOf = async (title) => (await windows()).find((window) => window.title === title);

// 화면이 받는 앱에 쪽지를 넣는 바로 그 코드 (web/src/lib/macApp.ts).
function loadWeb(file) {
  const ts = require(fs.existsSync(path.join(OUT, "ts")) ? path.join(OUT, "ts/node_modules/typescript") : "../../web/node_modules/typescript");
  const source = fs.readFileSync(path.join(__dirname, "../../web/src", `${file}.ts`), "utf8");
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const module = { exports: {} };
  new Function("exports", "module", "require", code)(module.exports, module, (name) => loadWeb(path.join(path.dirname(file), name)));
  return module.exports;
}
const web = loadWeb("lib/macApp");

/** 브라우저가 내려받은 것처럼: 쪽지를 넣은 zip 을 풀어 그 앱의 자리를 준다. */
function download(name, zip, invite) {
  const folder = path.join(os.tmpdir(), `cloudmemo-download-${name}`);
  fs.rmSync(folder, { recursive: true, force: true });
  fs.mkdirSync(folder, { recursive: true });
  const noted = path.join(folder, "Cloud Memo.zip");
  fs.writeFileSync(noted, web.addToZip(fs.readFileSync(zip), web.START_NOTE_PATH, Buffer.from(web.startNote(ADDRESS, invite))));
  const unzip = run("ditto", "-x", "-k", noted, folder);
  if (unzip.status !== 0) console.log(unzip.stderr);
  return path.join(folder, "Cloud Memo.app");
}
const versionOf = (bundle) => run("/usr/libexec/PlistBuddy", "-c", "Print :CFBundleVersion", `${bundle}/Contents/Info.plist`).stdout.trim();
const sealed = (bundle) => run("codesign", "--verify", "--deep", "--strict", bundle);
const defaults = (key) => run("defaults", "read", "app.cloudmemo.mac", key).stdout.trim();

async function quit() {
  await app("quit");
  return until(() => pids().length === 0, 15);
}
function clean() {
  run("pkill", "-f", "Cloud Memo.app/Contents/MacOS/CloudMemo");
  for (const item of [INSTALLED, AGENT, HOOK, path.join(os.homedir(), "Library/WebKit/app.cloudmemo.mac"),
    path.join(os.homedir(), "Library/Caches/app.cloudmemo.mac"), path.join(os.homedir(), "Library/HTTPStorages/app.cloudmemo.mac"),
    path.join(os.homedir(), "Library/Application Support/CloudMemo")]) fs.rmSync(item, { recursive: true, force: true });
  run("defaults", "delete", "app.cloudmemo.mac");
}

(async () => {
  clean();
  fs.rmSync(requests, { force: true });
  fs.rmSync(apps, { recursive: true, force: true });
  fs.mkdirSync(apps, { recursive: true });
  const build = path.join(OUT, "build/CloudMemo-mac.zip");
  const version = versionOf(path.join(OUT, "build/Cloud Memo.app"));
  console.log(`macOS ${run("sw_vers", "-productVersion").stdout.trim()} ${os.arch()}, Cloud Memo ${version}, Gatekeeper: ${(run("spctl", "--status").stdout + run("spctl", "--status").stderr).trim()}`);

  // 1. 받은 앱에 쪽지를 넣어도 맥이 "손상되었다"고 하지 않아야 한다. 다른 파일을 건드리면 그렇게 되는지도 본다.
  const first = download("first", build, "first-invite-0123456789");
  check("download carries the note", fs.existsSync(path.join(first, NOTE)));
  const seal = sealed(first);
  check("the note does not break the seal", seal.status === 0);
  if (seal.status !== 0) console.log(seal.stderr);
  const broken = download("broken", build);
  fs.appendFileSync(path.join(broken, "Contents/Resources/ko.lproj/InfoPlist.strings"), "\n");
  check("changing any other file breaks the seal", sealed(broken).status !== 0);
  for (const [name, bundle] of [["as built", path.join(OUT, "build/Cloud Memo.app")], ["with the note", first], ["changed", broken]]) {
    const verdict = run("spctl", "--assess", "--type", "execute", "-vv", bundle);
    console.log(`      spctl ${name}: ${(verdict.stdout + verdict.stderr).trim().replace(/\n/g, " | ")}`);
  }

  const server = spawn("node", [path.join(__dirname, "../../desktop/test/server.cjs"), requests, apps], { stdio: "inherit" });
  try {
    await wait(1000);

    // 2. 받은 앱을 연다: 응용 프로그램 폴더로 옮겨지고, 주소와 초대를 쪽지에서 알고, 메모 창과 위젯이 뜬다.
    run("open", first);
    check("moves itself to Applications and starts there", await until(() => pids().length === 1 && fs.existsSync(PROGRAM), 40));
    if (pids().length === 0) giveUp("the app is not running after it was opened");
    if ((await app("state")) === undefined) giveUp("the app does not answer");
    check("opens the invite it was downloaded with", await until(() => seen("/invited-first-invite-0123456789"), 60));
    check("memo window loads", await until(() => seen("/ready-memo"), 60));
    check("widget loads", await until(() => seen("/ready-widget"), 60));
    let now = await state();
    check("runs from Applications", now.path === INSTALLED && now.version === version);
    check("learns the address from the download", now.address === ADDRESS);
    check("installed app carries no note and is sealed", !fs.existsSync(path.join(INSTALLED, NOTE)) && sealed(INSTALLED).status === 0);
    check("starts at login, widget only", fs.existsSync(AGENT) && fs.readFileSync(AGENT, "utf8").includes(`<string>${PROGRAM}</string>`)
      && fs.readFileSync(AGENT, "utf8").includes("<string>--background</string>") && now.login === true);
    let memo = await windowOf("Cloud Memo");
    let widget = await windowOf("Cloud Memo 위젯");
    check("memo window is in front and takes the keys", !!memo && memo.key === true && now.active === true);
    check("widget sits on the desktop, below other windows", !!widget && widget.level === now.desktopLevel && widget.level < 0 && widget.alpha === 1);
    check("reminds of missed and due todos, not of later ones",
      (await until(async () => (await state()).reminded === 2, 45)) && said("reminder\t").length >= 1 && !said("reminder\t").join("\n").includes("내일 일"));
    console.log(`      ${said("reminder\t").join("\n      ")}`);
    // 맥이 알림을 보여 주지 않는 곳(이 시험 환경처럼 허용하지 않은 곳)에서는 앱이 직접 쪽지를 띄운다.
    check("shows the reminder on the screen", (await until(() => said("shown\t").length >= 1, 5))
      && (said("shown\tstatus=2").length > 0 || (await until(async () => !!(await windowOf("Cloud Memo 알림")), 5))));
    console.log(`      ${said("shown\t").join(" ")} ${said("notifications\t").join(" ")}`);
    shot("1-started");
    now = await state();
    check("dark is remembered for the widget only", now.widgetDark === true && now.dark === false);
    check("the page asks for the transparency", await until(() => seen("/told-transparency:0"), 10));

    // 고치는 동안에는 줄여 돌린다: SMOKE_ONLY=update 면 설치한 뒤 바로 새 버전으로 간다.
    const all = process.env.SMOKE_ONLY !== "update";
    if (all) {
    // 3. 위젯: 투명도, 다른 창 위에 두기, 끌어 옮기기, 노트 열기.
    await page("widget", "document.querySelectorAll('button')[1].click()");
    check("the page changes the transparency", await until(async () => Math.abs((await windowOf("Cloud Memo 위젯")).alpha - 0.5) < 0.01, 5));
    check("transparency from the page is remembered", await until(async () => (await state()).transparency === 50, 5));
    await app("slide");
    check("the menu slider changes it and tells the page", (await until(() => seen("/told-transparency:30"), 5))
      && Math.abs((await windowOf("Cloud Memo 위젯")).alpha - 0.7) < 0.01);
    await app("ontop");
    check("can stay above other windows", (await windowOf("Cloud Memo 위젯")).level > 0);
    await app("ontop");
    check("goes back to the desktop", (await windowOf("Cloud Memo 위젯")).level === now.desktopLevel);

    const mouse = path.join(OUT, "mouse");
    const compiled = run("swiftc", "-O", path.join(__dirname, "mouse.swift"), "-o", mouse);
    if (compiled.status !== 0) console.log(compiled.stderr);
    await until(async () => !(await windowOf("Cloud Memo 알림")), 20); // 알림 쪽지가 같은 구석에 12초 떠 있다
    await app("ontop"); // 시험 환경의 다른 창에 가리지 않게 잠깐 위로
    widget = await windowOf("Cloud Memo 위젯");
    const top = now.screen - (widget.y + widget.height);
    run(mouse, "drag", String(widget.x + 60), String(top + 30), String(widget.x - 140), String(top + 130));
    check("dragging the header moves it", await until(async () => widget.x - (await windowOf("Cloud Memo 위젯")).x > 100, 5));
    const moved = await windowOf("Cloud Memo 위젯");
    console.log(`      widget ${widget.x},${widget.y} -> ${moved.x},${moved.y}`);
    await app("ontop");

    const loads = times("/ready-memo");
    await page("widget", "document.querySelector('button').click()");
    check("widget links open in the memo window", await until(() => seen("/opened?today=1"), 10));
    check("page is not reloaded", times("/ready-memo") === loads);
    check("both windows share the login", await until(() => seen("/login-from-widget"), 5));
    check("memo window comes to the front", (await windowOf("Cloud Memo"))?.key === true);

    // 4. 메모 창: 바깥 링크, 계정 창의 위젯 칸, 닫기와 다시 열기.
    await page("main", "document.querySelector('button').click()");
    check("outside links open in the browser", await until(() => seen("/outside"), 60));
    run("pkill", "-x", "Safari");
    check("the page learns that the widget is on", seen("/told-widget:on"));
    await page("main", "document.querySelectorAll('button')[1].click()");
    check("the page turns the widget off", (await until(async () => !(await windowOf("Cloud Memo 위젯")), 5)) && (await until(() => seen("/told-widget:off"), 5)));
    check("widget off is remembered", (await state()).widget === false);
    const widgetLoads = times("/ready-widget");
    await page("main", "document.querySelectorAll('button')[1].click()");
    check("the page turns the widget on", (await until(() => times("/ready-widget") > widgetLoads, 30)) && !!(await windowOf("Cloud Memo 위젯")));
    await app("close");
    check("closing the memo window saves first", await until(() => seen("/saved"), 5));
    check("closing the memo window keeps the widget", (await until(async () => !(await windowOf("Cloud Memo")), 5)) && !!(await windowOf("Cloud Memo 위젯")));
    const running = pids()[0];
    run("open", INSTALLED);
    check("opening the app again shows the window", await until(async () => !!(await windowOf("Cloud Memo")), 10));
    check("without starting twice or reloading", pids().join() === running && times("/ready-memo") === loads);

    // 5. 이미 설치된 맥에서 두 번째 초대를 받아 연다.
    run("open", download("second", build, "second-invite-0123456789"));
    check("opens a second invite in the running app", (await until(() => seen("/invited-second-invite-0123456789"), 30)) && pids().join() === running);
    await until(() => times("/ready-memo") > loads, 20);

    // 6. 끝냈다 켜도 기억한다. 로그인할 때처럼 켜면 위젯만 뜬다.
    check("quits", await quit());
    const before = times("/ready-widget");
    run("open", INSTALLED, "--args", "--background");
    check("starts again", await until(() => times("/ready-widget") > before, 60));
    const again = await windowOf("Cloud Memo 위젯");
    check("widget remembers its place and transparency", !!again && again.x === moved.x && again.y === moved.y && Math.abs(again.alpha - 0.7) < 0.01);
    check("starts quietly at login", !(await windowOf("Cloud Memo")));
    check("does not remind twice", said("reminder\t").join("\n").split("지난 회의").length === 2);
    }

    // 7. 새 버전. 서명이 맞지 않는 파일은 쓰지 않고, 맞는 파일은 창을 안 쓰는 동안 스스로 바꾼다.
    const signature = fs.readFileSync(path.join(OUT, "auto/signature"), "utf8").trim();
    fs.copyFileSync(path.join(OUT, "auto/CloudMemo-mac.zip"), path.join(apps, "CloudMemo-mac.zip"));
    fs.writeFileSync(path.join(apps, "mac.txt"), `version=99.0.0\nsignature=${Buffer.alloc(Buffer.from(signature, "base64").length, 7).toString("base64")}\n`);
    await app("update");
    check("refuses a file that is not signed with its key", (await until(() => said("say\t업데이트하지 못했습니다. 서명이 맞지 않습니다.").length === 1, 30))
      && versionOf(INSTALLED) === version && pids().length === 1);
    check("quits before the real update", await quit());
    fs.writeFileSync(path.join(apps, "mac.txt"), `version=99.0.0\nsignature=${signature}\nsource=test\n`);
    run("open", INSTALLED, "--args", "--background");
    check("updates itself while the window is closed", await until(() => said("started\t99.0.0\t--background --updated").length === 1, 90));
    check("the new version is the installed one", versionOf(INSTALLED) === "99.0.0" && sealed(INSTALLED).status === 0
      && (await until(async () => (await state()).version === "99.0.0", 20)));
    now = await state();
    check("keeps the address, the widget and the login item", now.address === ADDRESS && now.widget === true && now.login === true
      && (await until(async () => !!(await windowOf("Cloud Memo 위젯")), 30)) && !(await windowOf("Cloud Memo")));
    await wait(3000);
    check("does not update again", pids().length === 1 && said("started\t99.0.0").length === 1);
    for (const line of lines(path.join(HOOK, "start.txt"))) console.log(`      ${line}`);

    // 8. 옛 버전을 받아 열어도 되돌리지 않고, 설치된 앱의 창을 띄운다.
    const current = pids()[0];
    run("open", download("older", path.join(OUT, "older/CloudMemo-mac.zip")));
    check("an older download opens the installed app", await until(async () => !!(await windowOf("Cloud Memo")), 30));
    check("and does not put the old version back", versionOf(INSTALLED) === "99.0.0" && pids().join() === current);
    shot("2-updated");
    check("quits at the end", await quit());

    // 9. 참고: 인터넷에서 받은 표시(격리)가 붙은 앱을 열 때 맥이 무엇을 보이는지. 통과 여부에는 넣지 않는다.
    const fresh = download("gatekeeper", build, "third-invite-0123456789");
    run("xattr", "-w", "com.apple.quarantine", `0083;${Math.floor(Date.now() / 1000).toString(16)};Safari;`, fresh);
    const verdict = run("spctl", "--assess", "--type", "execute", "-vv", fresh);
    console.log(`      quarantined spctl: ${(verdict.stdout + verdict.stderr).trim().replace(/\n/g, " | ")}`);
    // 맥이 묻는 동안 open 은 돌아오지 않으므로 기다리지 않는다.
    const opening = spawn("open", [fresh], { stdio: "ignore" });
    await wait(10000);
    shot("3-gatekeeper");
    console.log(`      running after quarantined open: ${run("pgrep", "-fl", "CloudMemo").stdout.trim().replace(/\n/g, " | ") || "nothing"}`);
    opening.kill();
    run("pkill", "-f", "cloudmemo-download-gatekeeper");
  } finally {
    server.kill();
    clean();
  }
  console.log(failed ? `${failed} FAILED` : "all passed");
  process.exit(failed ? 1 : 0);
})().catch((error) => {
  console.log(`FAIL  ${error.stack}`);
  clean();
  process.exit(1);
});
