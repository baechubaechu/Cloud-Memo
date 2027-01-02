// 가상 폰에서 앱을 실제로 써 본다: 로그인, 내려받기, 바깥 링크, 연결 없이 다시 열기와 쓰기, 다시 연결.
// GitHub Actions 의 "Android app" 이 돌린다. 직접 돌리려면:
//   - API 가 127.0.0.1:8000 에 빈 시험 DB 로 떠 있고 (scripts/test-live.sh 가 쓰는 환경 변수와 같게), web 을 빌드해 두고
//   - `./gradlew assembleDebug -PdefaultAddress=http://localhost:3000` 로 만든 앱과 켜진 에뮬레이터가 있을 때
//   node android/test/smoke.cjs
// 화면은 앱 안 WebView 의 개발자 도구 통로로 조작한다 (시험 빌드에서만 열린다).
const { execFileSync, spawn } = require("child_process");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const PACKAGE = "app.cloudmemo.android";
const ACTIVITY = `${PACKAGE}/app.cloudmemo.MainActivity`;
const APK = path.join(__dirname, "..", "app", "build", "outputs", "apk", "debug", "app-debug.apk");
const OUT = path.join(__dirname, "out");
const API = "http://127.0.0.1:8000";
const PASSWORD = process.env.INITIAL_USER_PASSWORD || "1234";

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const adb = (...args) => execFileSync("adb", args, { encoding: "utf8", maxBuffer: 1 << 27 });
let failures = 0;
function check(name, passed, detail = "") {
  if (!passed) failures += 1;
  console.log(passed ? "PASS" : "FAIL", name, detail);
}
async function until(what, probe, seconds = 30) {
  const end = Date.now() + seconds * 1000;
  let last;
  while (Date.now() < end) {
    try {
      last = await probe();
      if (last) return last;
    } catch (error) {
      last = error;
    }
    await sleep(500);
  }
  throw new Error(`기다리다 그만둠: ${what} (${last instanceof Error ? last.message : JSON.stringify(last)})`);
}

// ── 서버 ──────────────────────────────────────────────────────────────────────
let server = null;
async function serverUp() {
  server = spawn(process.execPath, [path.join(__dirname, "serve.cjs"), "3000"], { stdio: "inherit" });
  await until("시험 서버", async () => (await fetch("http://127.0.0.1:3000/api/health")).ok);
  adb("reverse", "tcp:3000", "tcp:3000");
}
function serverDown() {
  // 폰에서 PC 로 오는 통로도 끊는다. 윈도우에서는 닫힌 포트로 잇느라 adb 가 몇 초씩 멈춘다.
  adb("reverse", "--remove", "tcp:3000");
  server.kill();
  server = null;
}

// ── 화면 ──────────────────────────────────────────────────────────────────────
let socket = null;
let waiting = new Map();
let nextId = 0;
async function send(method, params = {}) {
  // 앱을 껐다 켜면 통로가 끊긴다. 그때는 새 화면에 다시 붙는다.
  if (!socket || socket.readyState !== WebSocket.OPEN) await attach();
  const mine = socket;
  return new Promise((resolve, reject) => {
    const id = ++nextId;
    const timer = setTimeout(() => {
      waiting.delete(id);
      reject(new Error(`화면이 답하지 않음: ${method}`));
    }, 30000);
    waiting.set(id, [(value) => { clearTimeout(timer); resolve(value); }, (error) => { clearTimeout(timer); reject(error); }]);
    mine.send(JSON.stringify({ id, method, params }));
  });
}
/** 화면에서 코드를 돌린다. `body` 는 async 함수의 본문. */
async function page(body) {
  const answer = await send("Runtime.evaluate", {
    expression: `(async () => { ${HELPERS}\n${body} })()`, awaitPromise: true, returnByValue: true, userGesture: true,
  });
  if (answer.exceptionDetails) throw new Error(answer.exceptionDetails.exception?.description || answer.exceptionDetails.text);
  return answer.result.value;
}
const HELPERS = `
  const named = (name) => [...document.querySelectorAll("button, [role=button], a")].find((el) =>
    [el.getAttribute("aria-label"), el.getAttribute("title"), el.textContent].some((text) => (text || "").trim() === name));
  const withText = (text) => [...document.querySelectorAll("button, a, li, span, div, p")].find((el) =>
    el.childElementCount === 0 && (el.textContent || "").trim() === text);
`;
const type = (text) => send("Input.insertText", { text });

async function attach() {
  if (socket) socket.close();
  socket = null;
  let missing = 0;
  const name = await until("앱 화면의 개발자 도구 통로", () => {
    let pid = "";
    try {
      pid = adb("shell", "pidof", PACKAGE).trim().split(/\s+/)[0];
    } catch {
      // 폰이 앱을 끈 것이다 (아래 main 의 설명). 쓰던 사람처럼 다시 켠다.
      missing += 1;
      if (missing === 6) {
        console.log("앱이 꺼져 있어 다시 켠다. 까닭은 끝의 폰 기록에 있다.");
        launch();
      }
      return null;
    }
    const found = adb("shell", "cat", "/proc/net/unix").match(new RegExp(`webview_devtools_remote_${pid}\\b`));
    return pid && found ? found[0] : null;
  });
  adb("forward", "tcp:9222", `localabstract:${name}`);
  const target = await until("앱 화면", async () => {
    const list = await (await fetch("http://127.0.0.1:9222/json")).json();
    return list.find((entry) => entry.type === "page" && entry.url.startsWith("http://localhost:3000"));
  });
  const fresh = new WebSocket(target.webSocketDebuggerUrl);
  const pending = new Map();
  fresh.onclose = () => {
    for (const entry of pending.values()) entry[1](new Error("화면과 연결이 끊김"));
    pending.clear();
  };
  socket = fresh;
  waiting = pending;
  socket.onmessage = (event) => {
    const message = JSON.parse(event.data);
    const entry = waiting.get(message.id);
    if (!entry) return;
    waiting.delete(message.id);
    if (message.error) entry[1](new Error(message.error.message));
    else entry[0](message.result);
  };
  await new Promise((resolve, reject) => {
    socket.onopen = resolve;
    socket.onerror = () => reject(new Error("개발자 도구에 연결하지 못함"));
  });
}

function launch(...extra) {
  const said = adb("shell", "am", "start", "-W", "-n", ACTIVITY, ...extra);
  if (!/Status: ok/.test(said)) console.log("am start:", said.trim());
}
/** 폰이 남긴 기록 중 앱이 왜 꺼졌는지 알려 줄 줄만. 기록은 시작할 때부터 파일로 받는다. */
let recorder = null;
function record() {
  adb("logcat", "-c");
  recorder = spawn("adb", ["logcat", "-v", "time"], { stdio: ["ignore", fs.openSync(path.join(OUT, "logcat.txt"), "w"), "ignore"] });
}
function systemLog() {
  const wanted = /ActivityManager.*cloudmemo|ActivityTaskManager.*cloudmemo|CloudMemo|FATAL EXCEPTION|AndroidRuntime|cloudmemo.*has died|WIN DEATH.*cloudmemo|Force stopping|lowmemorykiller|lmkd|RenderProcess|Fatal signal|F DEBUG|chromium.*(FATAL|ERROR)/;
  const noise = /StrictMode|AppsFilter|cronet|simple_file_enumerator/;
  return fs.readFileSync(path.join(OUT, "logcat.txt"), "utf8").split("\n")
    .filter((line) => wanted.test(line) && !noise.test(line)).slice(-150).map((line) => line.slice(0, 240)).join("\n");
}
async function restart() {
  adb("shell", "am", "force-stop", PACKAGE);
  await sleep(1000);
  launch();
  await attach();
}
const focused = () => adb("shell", "dumpsys", "window").split("\n").filter((line) => /mCurrentFocus|mFocusedApp/.test(line)).join(" ").trim();
/** 앱의 「열지 못했습니다」 안내가 화면을 가리지 않는지. 안내에 가려도 뒤의 화면은 답하므로 폰에 보이는 것을 따로 본다. */
async function noProblemShown(name) {
  const shown = () => {
    adb("shell", "uiautomator", "dump", "/sdcard/ui.xml");
    return adb("shell", "cat", "/sdcard/ui.xml").includes("메모 앱을 열지 못했습니다");
  };
  await until("안내가 없는 화면", () => !shown(), 15).then(() => check(name, true), (error) => check(name, false, String(error)));
}
let shots = 0;
function shot(name, width = 300) {
  shots += 1;
  const file = path.join(OUT, `${shots}-${name}.png`);
  fs.writeFileSync(file, execFileSync("adb", ["exec-out", "screencap", "-p"], { maxBuffer: 1 << 27 }));
  // 결과 파일을 못 받는 곳에서도 볼 수 있게 줄인 그림을 로그에 적는다.
  try {
    const code = "import sys,io,base64;from PIL import Image;im=Image.open(sys.argv[1]).convert('RGB');"
      + "w=int(sys.argv[2]);im=im.resize((w,im.height*w//im.width));o=io.BytesIO();im.save(o,'JPEG',quality=55);print(base64.b64encode(o.getvalue()).decode())";
    console.log(`SHOT ${name} ${execFileSync("python3", ["-c", code, file, String(width)], { encoding: "utf8" }).trim()}`);
  } catch {
    console.log(`SHOT ${name} (줄이지 못함)`);
  }
}

// ── 시험 ──────────────────────────────────────────────────────────────────────
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAUAAAAFCAYAAACNbyblAAAAHElEQVQI12P4//8/w38GIAXDIBKE0DHxgljNBAAO9TXL0Y4OHwAAAABJRU5ErkJggg==",
  "base64",
);
const BIG = crypto.randomBytes(1_200_000);

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  fs.rmSync(path.join(OUT, "events.json"), { force: true });
  record();
  const tag = `P${Date.now() % 1e6}`;

  // 다른 기기에서 만든 것처럼 서버에 노트를 둔다. 이 폰에서는 한 번도 열지 않는다.
  const login = await (await fetch(`${API}/api/auth/login`, {
    method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
    body: `username=local&password=${encodeURIComponent(PASSWORD)}&grant_type=password`,
  })).json();
  const auth = { authorization: `Bearer ${login.access_token}` };
  const json = { ...auth, "content-type": "application/json" };
  const get = async (url) => (await fetch(API + url, { headers: auth })).json();
  const note = await (await fetch(`${API}/api/notes`, { method: "POST", headers: json, body: JSON.stringify({ title: `${tag}사진` }) })).json();
  const upload = async (bytes, name, mime) => {
    const form = new FormData();
    form.append("file", new File([bytes], name, { type: mime }));
    return (await fetch(`${API}/api/notes/${note.id}/attachments`, { method: "POST", headers: auth, body: form })).json();
  };
  const photo = await upload(PNG, "pc.png", "image/png");
  const file = await upload(BIG, `${tag}.bin`, "application/octet-stream");
  await fetch(`${API}/api/notes/${note.id}`, {
    method: "PATCH", headers: json,
    body: JSON.stringify({ content: `위\n\n![pc.png](attachment://${photo.id})\n\n[${tag}.bin](attachment://${file.id})\n\n아래` }),
  });

  // 홈 화면 위젯이 읽을 오늘 노트. 날짜는 폰의 오늘이다.
  const day = adb("shell", "date", "+%F").trim();
  const folder = await (await fetch(`${API}/api/folders`, { method: "POST", headers: json, body: JSON.stringify({ name: `${tag}매일` }) })).json();
  const settings = await (await fetch(`${API}/api/templates`, {
    method: "POST", headers: json,
    body: JSON.stringify({ name: `${tag}매일`, title: "", content: "", daily: true, daily_auto: false, target_folder_id: folder.id }),
  })).json();
  const template = settings.templates.find((entry) => entry.name === `${tag}매일`);
  const todayNote = await (await fetch(`${API}/api/notes`, {
    method: "POST", headers: json,
    body: JSON.stringify({ title: day, folder_id: folder.id, content: `# 오늘\n\n## Todos\n- [ ] ${tag}우유\n- [x] ${tag}빨래\n- ${tag}산책\n\n## 메모\n- 할 일 아님\n` }),
  })).json();

  await serverUp();
  // 갓 켠 가상 폰은 1~2분 뒤 구글 플레이 서비스가 스스로 갱신하며 다시 켜지고, 안드로이드는 그 글꼴 제공자에
  // 연결돼 있던 앱을 같이 끈다 ("depends on provider ...FontsProvider in dying proc"). 시험이 그때그때 달라지지
  // 않게 플레이 서비스를 꺼 둔다. 앱은 플레이 서비스를 쓰지 않는다.
  try {
    adb("shell", "pm", "disable-user", "--user", "0", "com.google.android.gms");
  } catch { /* 플레이 서비스가 없는 폰 */ }
  // 느린 가상 폰에서는 홈 화면 같은 다른 앱이 멈췄다는 창이 떠서 메모 앱을 가린다. 그 창을 띄우지 않게 한다.
  // 메모 앱이 멈춘 것은 끝에서 폰 기록으로 확인한다. 이미 떠 있던 창은 홈 화면을 다시 켜면 걷힌다.
  adb("shell", "settings", "put", "global", "hide_error_dialogs", "1");
  try {
    adb("shell", "am", "force-stop", "com.google.android.apps.nexuslauncher");
  } catch { /* 다른 홈 화면을 쓰는 폰 */ }
  adb("install", "-r", APK);
  launch();
  await attach();

  // 1. 로그인 (노트 보관 켬)
  await until("로그인 화면", () => page(`return !!document.querySelector("input[type=password]")`));
  shot("login");
  await page(`document.querySelector("input[type=password]").focus()`);
  await type(PASSWORD);
  await page(`
    const keep = document.querySelector("input[type=checkbox]");
    if (!keep.checked) keep.click();
    document.querySelector("form").requestSubmit();
  `);
  await until("노트 목록", () => page(`return location.pathname.startsWith("/memo") && document.body.textContent.includes("${tag}사진")`), 60);
  const screen = await page(`return { width: innerWidth, height: innerHeight, scroll: document.documentElement.scrollWidth,
    agent: navigator.userAgent, host: typeof window.cloudMemoAndroid, secure: isSecureContext }`);
  check("로그인하고 노트 목록이 보임", true, JSON.stringify(screen));
  check("화면이 가로로 넘치지 않음", screen.scroll <= screen.width);
  check("앱이 화면에 내려받기 통로를 줌", screen.host === "object" && /CloudMemoAndroid\//.test(screen.agent));
  await until("오프라인 준비", () => page(`await navigator.serviceWorker.ready; return !!navigator.serviceWorker.controller`), 60);
  await sleep(12000); // 노트 사본과 첨부를 미리 받는 시간
  shot("memo");

  // 폰을 어두운 테마로 바꾸면 화면과 상태 표시줄이 따라가고, 되돌리면 돌아온다.
  const barColor = () => execFileSync("python3", ["-c",
    "import sys,io;from PIL import Image;im=Image.open(io.BytesIO(sys.stdin.buffer.read())).convert('RGB');print('%02x%02x%02x'%im.getpixel((im.width//3,8)))"],
    { input: execFileSync("adb", ["exec-out", "screencap", "-p"], { maxBuffer: 1 << 27 }), encoding: "utf8" }).trim();
  // 가상 폰은 색을 1 만큼 다르게 그리기도 한다.
  const near = (a, b) => [0, 2, 4].every((at) => Math.abs(parseInt(a.slice(at, at + 2), 16) - parseInt(b.slice(at, at + 2), 16)) <= 2);
  for (const [night, theme, bar] of [["yes", "dark", "1b1c1f"], ["no", "light", "fbfaf8"]]) {
    adb("shell", "cmd", "uimode", "night", night);
    const shown = await until(`${theme} 화면`, () => page(`return document.documentElement.dataset.theme === "${theme}"`), 15).catch((error) => String(error));
    // 가상 폰이 느리면 색이 바뀌는 도중일 수 있어 자리 잡을 때까지 본다.
    let color = "";
    for (let left = 10; left && !near((color = barColor()), bar); left--) await sleep(1000);
    check(`폰 설정을 따라 ${theme} 화면이 됨`, shown === true && near(color, bar), `${shown} ${color}`);
    if (theme === "dark") shot("dark");
  }

  // 뒤로 가기 단추는 열린 서랍부터 닫는다.
  const drawer = `[...document.querySelectorAll("div[aria-hidden=true]")].some((el) => el.className.includes("bg-black/30"))`;
  await page(`named("노트 목록 열기").click()`);
  await sleep(700);
  const opened = await page(`return ${drawer}`);
  adb("shell", "input", "keyevent", "4");
  await sleep(1500);
  check("뒤로 가기 단추가 열린 서랍만 닫음", opened && focused().includes(PACKAGE) && (await page(`return ${drawer}`)) === false, `${opened} ${focused()}`);

  // 2. 파일 내려받기: 앱이 「내려받기」 폴더에 적는다.
  await page(`withText("${tag}사진").click()`);
  await until("첨부 링크", () => page(`return !!document.querySelector(".memo-attachment-file-link")`));
  shot("note");
  await page(`document.querySelector(".memo-attachment-file-link").click()`);
  const saved = await until("내려받은 파일", () => {
    const sum = adb("shell", "sha256sum", `/sdcard/Download/${tag}.bin`).split(" ")[0];
    return sum.length === 64 ? sum : null;
  }, 40).catch((error) => String(error));
  check("내려받은 파일이 원본과 같음", saved === crypto.createHash("sha256").update(BIG).digest("hex"), saved.slice(0, 80));

  // 3. 서버를 끄고 앱을 껐다 켠다.
  serverDown();
  await restart();
  await until("연결 없이 연 노트 목록", () => page(`return document.body.textContent.includes("${tag}사진")`), 40)
    .then(() => check("연결 없이 앱이 열리고 노트 목록이 보임", true), (error) => {
      check("연결 없이 앱이 열리고 노트 목록이 보임", false, String(error));
    });
  await noProblemShown("연결 없이 열어도 안내 화면이 가리지 않음");
  shot("offline-list");
  await page(`withText("${tag}사진").click()`);
  const widths = await until("사진", () => page(`
    const all = [...document.querySelectorAll(".memo-attachment-img")].map((img) => img.naturalWidth);
    return all.length && all.every(Boolean) ? all : null;`), 20).catch((error) => String(error));
  check("한 번도 안 연 노트의 사진이 연결 없이 보임", Array.isArray(widths) && widths[0] === 5, JSON.stringify(widths));
  shot("offline-note");

  // 4. 연결 없이 새 노트를 쓴다.
  await page(`named("새 노트").click()`);
  // 새 노트는 준비되면 제목 칸을 스스로 잡는다. 그 전에 치면 글자가 엉뚱한 칸으로 간다.
  await until("새 노트의 제목 칸", () => page(`return document.activeElement === document.querySelector("main input") && document.activeElement.value !== "${tag}사진"`));
  await sleep(500);
  await type(`${tag}폰`);
  // 손가락으로 본문을 누른 것처럼 한다. 누르지 않고 칸만 옮기면 새 노트가 제목 칸을 도로 잡는다 (useNoteLoader 의 제목 포커스 가드).
  await until("본문 칸", () => page(`
    const body = document.querySelector(".cm-content");
    body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    body.focus();
    return !!document.activeElement.closest(".cm-content");`));
  await type("앱에서 연결 없이 쓴 글");
  await sleep(2500);
  const typed = await page(`return [document.querySelector("main input").value, document.querySelector(".cm-content").innerText]`);
  check("연결 없이 새 노트를 씀", typed[0] === `${tag}폰` && typed[1].includes("앱에서 연결 없이 쓴 글"), JSON.stringify(typed));
  shot("offline-new");

  // 5. 그대로 껐다 켜도 남아 있다.
  await restart();
  await until("다시 연 노트 목록", () => page(`return document.body.textContent.includes("${tag}폰")`), 40)
    .then(() => check("껐다 켜도 쓴 노트가 남음", true), (error) => check("껐다 켜도 쓴 노트가 남음", false, String(error)));
  await noProblemShown("다시 켜도 안내 화면이 가리지 않음");

  // 6. 다시 연결되면 서버로 간다.
  await serverUp();
  const arrived = await until("서버에 온 노트", async () => {
    const found = (await get("/api/notes")).find((entry) => entry.title === `${tag}폰`);
    return found ? get(`/api/notes/${found.id}`) : null;
  }, 90).catch((error) => String(error));
  check("다시 연결되면 서버에 올라감", arrived?.content?.includes("앱에서 연결 없이 쓴 글"), JSON.stringify(arrived).slice(0, 200));
  shot("online-again");

  // 녹음하다 화면을 꺼도 이어진다. 가상 폰의 마이크는 조용하므로 길이와, 폰이 마이크를 막았는지만 본다.
  adb("shell", "pm", "grant", PACKAGE, "android.permission.RECORD_AUDIO");
  await page(`withText("${tag}폰").click()`);
  await until("녹음할 노트", () => page(`return document.querySelector("main input")?.value === "${tag}폰"`));
  await page(`named("음성 녹음 시작").click()`);
  await until("녹음 시작", () => page(`return !!named("녹음 종료")`), 20);
  const startedAt = Date.now();
  await sleep(3000);
  adb("shell", "input", "keyevent", "KEYCODE_SLEEP");
  await sleep(20000);
  const service = adb("shell", "dumpsys", "activity", "services", PACKAGE);
  check("화면을 꺼도 녹음 알림이 살아 있음", /RecordingService/.test(service) && /isForeground=true/.test(service), service.match(/isForeground=.*/)?.[0] ?? "");
  const microphone = adb("shell", "dumpsys", "audio").split("\n").filter((line) => /silenced/.test(line) && /cloudmemo/.test(line)).pop() ?? "";
  check("화면을 꺼도 폰이 마이크를 막지 않음", !/(?<!not )silenced(:true|$)/.test(microphone.trim()), microphone.trim());
  adb("shell", "input", "keyevent", "KEYCODE_WAKEUP");
  adb("shell", "wm", "dismiss-keyguard");
  await sleep(1500);
  const lasted = (Date.now() - startedAt) / 1000;
  await page(`named("녹음 종료").click()`);
  const recorded = await until("올라온 녹음", async () => (await get(`/api/notes/${arrived.id}`)).attachments?.[0], 40).catch((error) => ({ error: String(error) }));
  const sound = recorded.id ? Buffer.from(await (await fetch(`${API}/api/attachments/${recorded.id}/download`, { headers: auth })).arrayBuffer()) : Buffer.alloc(0);
  const length = await page(`
    const bytes = Uint8Array.from(atob("${sound.toString("base64")}"), (c) => c.charCodeAt(0));
    return (await new OfflineAudioContext(1, 1, 16000).decodeAudioData(bytes.buffer)).duration;`).catch((error) => String(error));
  check("화면이 꺼진 동안도 녹음됨", length > lasted - 3, `${length}초 / ${lasted}초, ${sound.length}바이트`);
  await until("녹음 알림이 사라짐", () => !/RecordingService/.test(adb("shell", "dumpsys", "activity", "services", PACKAGE)), 15)
    .then(() => check("녹음을 끝내면 알림이 사라짐", true), (error) => check("녹음을 끝내면 알림이 사라짐", false, String(error)));

  // 7. 바깥 링크는 이 창이 아니라 브라우저로 간다.
  await page(`setTimeout(() => location.assign("https://example.org/"), 0)`);
  await sleep(4000);
  const focus = focused();
  launch();
  await sleep(1500);
  const still = await page(`return location.href`).catch((error) => String(error));
  check("바깥 링크를 눌러도 앱에는 메모 화면이 남음", still.startsWith("http://localhost:3000/memo"), `${still} | ${focus}`);
  check("바깥 링크가 다른 앱에서 열림", !focus.includes(PACKAGE), focus);

  // 8. 아이콘의 「오늘 노트」 바로 가기.
  const openTitle = () => page(`return document.querySelector("main input")?.value`);
  launch("-a", "android.intent.action.VIEW", "-d", "cloudmemo:today");
  await until("오늘 노트", async () => (await openTitle()) === day, 20)
    .then(() => check("「오늘 노트」 바로 가기가 오늘 노트를 엶", true), (error) => check("「오늘 노트」 바로 가기가 오늘 노트를 엶", false, String(error)));
  shot("today");

  // uiautomator 는 가끔 저 혼자 죽는다("Bad file descriptor"). 몇 번 다시 한다.
  const dumpScreen = () => {
    for (let left = 2; ; left--) {
      try {
        return adb("shell", "uiautomator", "dump", "/sdcard/ui.xml");
      } catch (error) {
        if (!left) throw error;
      }
    }
  };

  // 9. 홈 화면 위젯. 홈 화면 대신 시험 빌드의 WidgetHostActivity 가 위젯을 띄운다.
  const ui = () => {
    dumpScreen();
    return adb("shell", "cat", "/sdcard/ui.xml");
  };
  const boundsOf = (xml, attribute, value) => {
    const node = xml.split("<node").find((entry) => entry.includes(`${attribute}="${value}"`));
    const found = node && node.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/);
    return found ? found.slice(1).map(Number) : null;
  };
  const tap = async (attribute, value) => {
    const box = await until(`위젯의 ${value}`, () => boundsOf(ui(), attribute, value), 20);
    adb("shell", "input", "tap", String((box[0] + box[2]) / 2), String((box[1] + box[3]) / 2));
  };
  const showWidget = () => adb("shell", "am", "start", "-W", "-n", `${PACKAGE}/app.cloudmemo.WidgetHostActivity`);
  const noteNow = async () => (await get(`/api/notes/${todayNote.id}`)).content;
  const verdict = (name, wait) => wait.then(() => check(name, true), (error) => check(name, false, String(error)));

  adb("shell", "appwidget", "grantbind", "--package", PACKAGE, "--user", "0");
  showWidget();
  const first = await until("위젯의 할 일", () => {
    const xml = ui();
    return xml.includes(`${tag}우유`) ? xml : null;
  }, 40).catch((error) => String(error) + ui().replace(/<node[^>]*text=""[^>]*>/g, "").slice(0, 1500));
  check("위젯에 오늘 노트의 할 일이 보임", [`${tag}우유`, `${tag}산책`, `${tag}빨래`].every((text) => first.includes(`text="${text}"`)) && !first.includes("할 일 아님"), first.slice(0, 300));
  check("위젯에서 안 끝낸 일이 끝낸 일보다 위", first.indexOf(`${tag}산책`) < first.indexOf(`${tag}빨래`), "");
  shot("widget");

  await tap("content-desc", `한 것으로: ${tag}우유`);
  await verdict("위젯에서 체크하면 노트에 체크됨", until("체크된 노트", async () => (await noteNow()).includes(`- [x] ${tag}우유`), 20));
  await verdict("체크한 것이 위젯에 보임", until("체크된 위젯", () => ui().includes(`안 한 것으로: ${tag}우유`), 20));
  await tap("content-desc", `한 것으로: ${tag}산책`);
  await verdict("글머리표 할 일도 체크됨", until("체크된 노트", async () => (await noteNow()).includes(`- [x] ${tag}산책`), 20));
  await tap("content-desc", `안 한 것으로: ${tag}빨래`);
  await verdict("체크를 다시 풀 수 있음", until("체크 풀린 노트", async () => (await noteNow()).includes(`- [ ] ${tag}빨래`), 20));
  check("다른 줄은 그대로", (await noteNow()).includes("## 메모\n- 할 일 아님"), await noteNow());
  await sleep(1500);
  shot("widget-checked");
  // 폰이 어두운 테마일 때의 모습.
  adb("shell", "cmd", "uimode", "night", "yes");
  await sleep(2500);
  check("어두운 테마에서도 위젯이 보임", ui().includes(`${tag}우유`), "");
  shot("widget-dark");
  adb("shell", "cmd", "uimode", "night", "no");
  await sleep(2500);

  // 한 줄 적기: 앱을 열지 않고 위젯에서 바로 적는다. 화면 자판 대신 adb 로 치므로 글자는 영어다.
  await tap("text", "할 일 추가");
  await until("한 줄 적기 창", () => focused().includes("AddActivity"), 15);
  await sleep(1000);
  shot("add");
  // 폰의 시각으로 다음 분보다 넉넉히 뒤에 알리게 적는다.
  const ring = adb("shell", `date -d @$(($(date +%s)+150)) +%H:%M`).trim();
  adb("shell", "pm", "grant", PACKAGE, "android.permission.POST_NOTIFICATIONS");
  adb("shell", "input", "text", `${tag}call%s@${ring}`);
  await tap("text", "할 일로 추가");
  await verdict("위젯에서 적은 한 줄이 오늘 노트의 할 일이 됨", until("적힌 노트", async () => (await noteNow()).includes(`- [ ] ${tag}call @${ring}`), 20));
  await verdict("적고 나면 창이 닫힘", until("닫힌 창", () => !focused().includes("AddActivity"), 15));
  showWidget();
  const timed = await until("시각이 붙은 할 일", () => {
    const xml = ui();
    return xml.includes(`text="${tag}call"`) && xml.includes(`text="${ring}"`) ? xml : null;
  }, 30).catch((error) => String(error));
  check("위젯에 시각과 함께 보임", timed.includes(`text="${tag}call"`), timed.slice(0, 200));
  shot("widget-timed");
  const alarms = adb("shell", "dumpsys", "alarm");
  check("알람이 걸림", alarms.includes("app.cloudmemo.reminder.RING"), "");
  // 제시간에 알림이 뜨고, 「완료」를 누르면 노트에 체크된다.
  const shade = await until("할 일 알림", () => {
    const list = adb("shell", "dumpsys", "notification", "--noredact");
    return list.includes(`${tag}call`) ? list : null;
  }, 200).catch((error) => String(error));
  check("적은 시각에 알림이 뜸", shade.includes(`${tag}call`), shade.slice(0, 200));
  check("제시간보다 일찍 뜨지 않음", adb("shell", "date", "+%H:%M").trim() >= ring || ring < "00:05", ring);
  adb("shell", "cmd", "statusbar", "expand-notifications");
  await sleep(2000);
  shot("notification");
  await tap("text", "완료").catch(async () => {
    // 접혀 있으면 단추가 보이지 않는다. 알림을 아래로 끌어 편다.
    const box = boundsOf(ui(), "text", `${tag}call`);
    if (box) adb("shell", "input", "swipe", "500", String(box[1]), "500", String(box[1] + 500), "400");
    await tap("text", "완료");
  });
  await verdict("알림의 「완료」가 노트에 체크함", until("체크된 노트", async () => (await noteNow()).includes(`- [x] ${tag}call`), 20));
  await verdict("끝내면 알림이 사라짐", until("알림 없음", () => !adb("shell", "dumpsys", "notification", "--noredact").split("Notification List")[1]?.split("mArchive")[0].includes(`${tag}call`), 15));
  adb("shell", "cmd", "statusbar", "collapse");
  await sleep(1000);
  showWidget();

  const before = (await get("/api/notes")).length;
  await tap("content-desc", "새 노트");
  await verdict("위젯의 ＋ 가 앱에서 새 노트를 엶", until("새 노트", async () => {
    const title = await openTitle();
    return focused().includes("MainActivity") && title !== undefined && title !== day && (await get("/api/notes")).length === before + 1;
  }, 30));
  showWidget();
  await tap("text", `${tag}빨래`);
  await verdict("위젯의 할 일 글을 누르면 그 노트가 열림", until("오늘 노트", async () => focused().includes("MainActivity") && (await openTitle()) === day, 30));

  showWidget();
  serverDown();
  await until("꺼진 시험 서버", () => fetch("http://127.0.0.1:3000/api/health").then(() => false, () => true), 15);
  await sleep(3000); // 앱에서 나오며 시작한 새로 읽기가 끝날 틈
  await tap("content-desc", "새로 고침");
  const offline = await until("연결 안 됨 표시", () => {
    const xml = ui();
    return xml.includes('text="연결 안 됨"') ? xml : null;
  }, 40).catch((error) => String(error));
  check("연결이 없으면 위젯이 마지막 내용을 그대로 두고 알려 줌", offline.includes('text="연결 안 됨"') && offline.includes(`${tag}우유`), offline.slice(0, 200));
  shot("widget-offline");
  await serverUp();
  await tap("content-desc", "새로 고침");
  await verdict("다시 연결되면 위젯이 새로 읽음", until("연결 표시가 사라짐", () => {
    const xml = ui();
    return !xml.includes('text="연결 안 됨"') && xml.includes(`${tag}우유`);
  }, 40));

  // 홈 화면 위젯 「캘린더」. 날짜는 폰의 오늘이 든 달로 만든다.
  const phoneDay = new Date(`${day}T12:00:00Z`);
  const shifted = (months, date) => new Date(Date.UTC(phoneDay.getUTCFullYear(), phoneDay.getUTCMonth() + months, date, 12)).toISOString().slice(0, 10);
  const titleOf = (date) => `${Number(date.slice(0, 4))}년 ${Number(date.slice(5, 7))}월`;
  const labelOf = (date) => `${Number(date.slice(5, 7))}월 ${Number(date.slice(8))}일`;
  const event = (title, color, first, last, time) => ({
    id: title, source_id: "t", title, color, location: "", first_day: first, last_day: last, all_day: !time,
    start: time ? `${first}T${time}:00+00:00` : first, end: time ? `${last}T${time}:00+00:00` : last,
  });
  const EVENTS = path.join(OUT, "events.json");
  const nextDay = shifted(1, 10);
  fs.writeFileSync(EVENTS, JSON.stringify({ errors: [], events: [
    event("회의", "#2563eb", shifted(0, 12), shifted(0, 12), "10:00"), event("점심", "#db2777", shifted(0, 12), shifted(0, 12), "12:00"),
    event("병원", "#0891b2", shifted(0, 12), shifted(0, 12), "15:00"), event("영화", "#ea580c", shifted(0, 12), shifted(0, 12), "19:00"),
    event("제주 여행", "#7c3aed", shifted(0, 20), shifted(0, 23)), event("생일", "#ea580c", nextDay, nextDay),
  ] }));
  const openNow = (await noteNow()).split("\n").filter((line) => line.startsWith("- [ ] ")).length;
  const showCalendar = (height) => adb("shell", "am", "start", "-W", "-n", `${PACKAGE}/app.cloudmemo.WidgetHostActivity`,
    "--ez", "calendar", "true", "--ei", "height", String(height));
  const seen = (what, text, missing) => until(what, () => {
    const xml = ui();
    return xml.includes(text) && !(missing && xml.includes(missing)) ? xml : null;
  }, 40);
  showCalendar(430);
  await verdict("캘린더 위젯에 이번 달과 여러 날 일정이 보임", seen("이번 달", `content-desc="${labelOf(shifted(0, 22))}`).then((xml) => {
    if (!xml.includes(`text="${titleOf(day)}"`)) throw new Error("달 이름이 없음");
    return seen("일정", 'text="제주 여행"');
  }));
  const grid = ui();
  const todayLabel = grid.match(new RegExp(`content-desc="(${labelOf(day)}, 오늘[^"]*)"`))?.[1] ?? "";
  check("오늘 칸에 남은 할 일을 셈", openNow > 0 && todayLabel.includes(`남은 할 일 ${openNow}개`), `${openNow} ${todayLabel}`);
  check("칸에 다 못 적은 일정은 개수로", /text="\+\d+"/.test(grid), "");
  shot("calendar", 600);
  await tap("content-desc", "다음 달");
  await verdict("다음 달로 넘어감", seen("다음 달", `text="${titleOf(nextDay)}"`).then(() => seen("다음 달 일정", 'text="생일"')));
  check("이번 달로 가는 단추가 나옴", ui().includes('content-desc="이번 달로"'));
  shot("calendar-next", 600);
  const cellOf = ui().match(new RegExp(`content-desc="(${labelOf(nextDay)}[^"]*)"`))?.[1];
  await tap("content-desc", cellOf);
  await verdict("날짜를 누르면 앱의 캘린더가 그날로 열림", until("캘린더", async () => focused().includes("MainActivity")
    && (await page(`return document.querySelector('[data-day="${nextDay}"]')?.getAttribute("aria-pressed") === "true"`)), 30));
  await sleep(3000); // 화면이 폰에 그려질 틈
  check("캘린더가 그대로 떠 있음", await page(`return document.querySelector('[data-day="${nextDay}"]')?.getAttribute("aria-pressed") === "true"`));
  shot("calendar-app");
  showCalendar(430);
  await tap("content-desc", "이번 달로");
  await verdict("이번 달로 돌아옴", seen("이번 달", `text="${titleOf(day)}"`, 'content-desc="이번 달로"'));
  adb("shell", "cmd", "uimode", "night", "yes");
  await sleep(2500);
  shot("calendar-dark", 600);
  adb("shell", "cmd", "uimode", "night", "no");
  await sleep(1500);
  showCalendar(260);
  await verdict("작으면 글 대신 점을 찍음", seen("작은 달력", "일정 1개", 'text="제주 여행"'));
  shot("calendar-small", 600);
  showCalendar(430);
  await seen("다시 큰 달력", 'text="제주 여행"');
  serverDown();
  await sleep(3000);
  await tap("content-desc", "새로 고침");
  await verdict("연결이 없으면 캘린더 위젯이 마지막 내용을 둠", seen("연결 안 됨 표시", 'text="연결 안 됨"').then((xml) => {
    if (!xml.includes('text="제주 여행"')) throw new Error("일정이 사라짐");
  }));
  await serverUp();
  fs.rmSync(EVENTS);
  launch();
  await sleep(1500);

  // 10. 새 버전이 나오면 스스로 바뀐다. 처음에는 설치를 허용해 달라고 묻고, 그 뒤에는 앱에서 나간 사이에 묻지 않고 바꾼다.
  const NEWER = process.env.NEWER_APK;
  if (NEWER) {
    const versionOf = () => Number(adb("shell", "dumpsys", "package", PACKAGE).match(/versionCode=(\d+)/)[1]);
    const apps = path.join(__dirname, "..", "..", "web", "out", "apps");
    const old = versionOf();
    fs.mkdirSync(apps, { recursive: true });
    fs.copyFileSync(NEWER, path.join(apps, "CloudMemo.apk"));
    const describe = (sha256) => fs.writeFileSync(path.join(apps, "android.txt"), `version=900000000\nsha256=${sha256}\n`);
    const home = () => adb("shell", "input", "keyevent", "3");

    describe("0".repeat(64));
    home();
    await sleep(1500);
    launch();
    await sleep(6000);
    check("설명과 다른 파일은 받아들이지 않음", !ui().includes("새 버전이 있습니다"));

    describe(crypto.createHash("sha256").update(fs.readFileSync(NEWER)).digest("hex"));
    home();
    await sleep(1500);
    launch();
    await verdict("새 버전이 나오면 설치를 허용해 달라고 알림", until("허용 안내", () => ui().includes("허용하러 가기"), 30));
    shot("update-allow");
    await tap("text", "허용하러 가기");
    await verdict("허용하는 설정 화면이 열림", until("설정 화면", () => focused().includes("com.android.settings"), 15));
    adb("shell", "appops", "set", PACKAGE, "REQUEST_INSTALL_PACKAGES", "allow");
    launch();
    await sleep(6000);
    check("쓰는 동안에는 바꾸지 않음", versionOf() === old && focused().includes("MainActivity"), `${old} → ${versionOf()} ${focused()}`);
    home();
    await verdict("앱에서 나가면 묻지 않고 새 버전으로 바뀜", until("새 버전", () => versionOf() === 900000000, 40));
    await sleep(3000);
    launch();
    await attach();
    // 새 버전 파일에는 주소가 없다. 앞 버전이 쓰던 주소와 로그인이 남아 있어야 열린다.
    await verdict("업데이트한 뒤에도 주소와 로그인, 노트가 그대로", until("노트 목록", () => page(`return location.pathname.startsWith("/memo") && document.body.textContent.includes("${tag}사진")`), 40));
    shot("updated");
    adb("install", "-r", "-d", APK); // 아래 시험은 주소가 든 앱으로 한다
  }

  // 안드로이드 17 은 자료를 지우고 몇 초 뒤에도 앱을 끌 때가 있다. 꺼졌으면 쓰던 사람처럼 다시 켠다.
  const keepOpen = () => {
    try {
      adb("shell", "pidof", PACKAGE);
      if (focused().includes("MainActivity")) return;
    } catch { /* 꺼져 있다 */ }
    launch();
  };
  // 11. 한 번도 연 적 없는 기기가 연결 없이 켜지면 안내 화면이 나오고, 연결된 뒤 「다시 열기」로 열린다.
  serverDown();
  adb("shell", "pm", "clear", PACKAGE);
  await sleep(3000); // 지우는 일이 끝나기 전에 켜면 안드로이드가 방금 켠 앱까지 끈다
  launch();
  const panel = await until("열지 못했다는 안내", () => {
    keepOpen();
    dumpScreen();
    const xml = adb("shell", "cat", "/sdcard/ui.xml");
    const button = xml.match(/text="다시 열기"[^>]*bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/);
    return xml.includes("메모 앱을 열지 못했습니다") && button ? button.slice(1).map(Number) : null;
  }, 30).catch((error) => String(error));
  check("연결 없이 처음 켜면 안내 화면이 나옴", Array.isArray(panel), String(panel));
  shot("problem");
  const press = () => Array.isArray(panel) && adb("shell", "input", "tap", String((panel[0] + panel[2]) / 2), String((panel[1] + panel[3]) / 2));
  press();
  await sleep(1000);
  check("연결이 없는 동안에는 안내가 그대로", ui().includes("메모 앱을 열지 못했습니다"));
  await serverUp();
  press();
  await until("다시 연 로그인 화면", () => page(`return !!document.querySelector("input[type=password]")`), 40)
    .then(() => check("연결된 뒤 「다시 열기」로 열림", true), (error) => check("연결된 뒤 「다시 열기」로 열림", false, String(error)));

  // 12. 안내가 떠 있을 때 연결이 돌아오면 누르지 않아도 열린다.
  serverDown();
  adb("shell", "pm", "clear", PACKAGE);
  await sleep(3000);
  launch();
  await until("열지 못했다는 안내", () => {
    keepOpen();
    return ui().includes("메모 앱을 열지 못했습니다");
  }).catch((error) => check("안내가 다시 나옴", false, String(error)));
  await sleep(3000);
  await serverUp();
  await until("안내가 걷힌 화면", () => !ui().includes("메모 앱을 열지 못했습니다") && page(`return !!document.querySelector("input[type=password]")`), 40)
    .then(() => check("연결이 돌아오면 스스로 열림", true), (error) => check("연결이 돌아오면 스스로 열림", false, String(error)));

  const crashes = adb("logcat", "-d", "-b", "crash").split("\n").filter((line) => line.includes(PACKAGE)); // uiautomator 가 저 혼자 죽은 것은 뺀다
  check("앱이 죽은 적 없음", crashes.length === 0, crashes.slice(0, 5).join(" / "));
  const stuck = fs.readFileSync(path.join(OUT, "logcat.txt"), "utf8").split("\n").filter((line) => line.includes(`ANR in ${PACKAGE}`));
  check("앱이 멈춘 적 없음", stuck.length === 0, stuck.slice(0, 5).join(" / "));

  for (const entry of await get("/api/notes")) {
    if (entry.title.startsWith(tag) || entry.folder_id === folder.id) await fetch(`${API}/api/notes/${entry.id}`, { method: "DELETE", headers: auth });
  }
  if (template) await fetch(`${API}/api/templates/${template.id}`, { method: "DELETE", headers: auth });
  await fetch(`${API}/api/folders/${folder.id}`, { method: "DELETE", headers: auth });
}

// 기다리던 답이 영영 오지 않아도 조용히 "성공"으로 끝나지 않게 한다.
let finished = false;
const alive = setInterval(() => { }, 1000);
process.on("exit", (code) => {
  if (!finished && code === 0) process.exitCode = 1;
});

main()
  .catch(async (error) => {
    failures += 1;
    console.error("FAIL", error);
    try {
      shot("failed");
      console.log("화면:", JSON.stringify(await page(`return [location.href, document.body.innerText.slice(0, 400)]`).catch(String)));
    } catch { /* 폰이 없으면 그림도 없다 */ }
  })
  .finally(() => {
    if (socket) socket.close();
    if (server) server.kill();
    if (recorder) recorder.kill();
    console.log("── 폰 기록 ──\n" + systemLog());
    clearInterval(alive);
    finished = true;
    console.log(failures ? `${failures} FAILED` : "ALL PASSED");
    process.exit(failures ? 1 : 0);
  });
