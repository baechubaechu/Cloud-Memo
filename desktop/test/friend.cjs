// 초대받은 사람이 Windows PC 에서 하는 일을 처음부터: 브라우저로 링크 열기, 앱 받기, 켜기, 앱 안에서 비밀번호 정하기, 메모와 위젯 쓰기.
const assert = require("node:assert/strict");
const { spawn, execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require("../../web/node_modules/playwright");
const WEB = "http://localhost:3000";
const OUT = path.join(process.cwd(), "out", "friend");
fs.mkdirSync(OUT, { recursive: true });
const PS = (script) => execFileSync("powershell", ["-NoProfile", "-Command", script], { encoding: "utf8" });
const wait = (ms) => new Promise((done) => setTimeout(done, ms));
async function until(name, job, seconds = 60) {
  const end = Date.now() + seconds * 1000; let last;
  while (Date.now() < end) { try { const r = await job(); if (r) return r; } catch (e) { last = e; } await wait(400); }
  throw new Error(`기다리다 그만둠: ${name} ${last ?? ""}`);
}
function desktop(name) {
  PS(`Add-Type -AssemblyName System.Windows.Forms,System.Drawing; $a=[Windows.Forms.SystemInformation]::VirtualScreen; $i=New-Object Drawing.Bitmap $a.Width,$a.Height; [Drawing.Graphics]::FromImage($i).CopyFromScreen($a.Location,[Drawing.Point]::Empty,$a.Size); $c=[Drawing.Imaging.ImageCodecInfo]::GetImageEncoders()|?{$_.MimeType -eq 'image/jpeg'}; $p=New-Object Drawing.Imaging.EncoderParameters 1; $p.Param[0]=New-Object Drawing.Imaging.EncoderParameter @([Drawing.Imaging.Encoder]::Quality,[long]60); $i.Save('${path.join(OUT, name)}.jpg',$c,$p)`);
  console.log(`SHOT ${name} ${fs.readFileSync(path.join(OUT, `${name}.jpg`)).toString("base64")}`);
}
const ok = (name) => console.log(`ok    ${name}`);
async function call(token, url, method = "GET", body) {
  const r = await fetch(`${WEB}/api${url}`, { method, headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: body && JSON.stringify(body) });
  assert.ok(r.ok, `${url} ${r.status}`); return r.json();
}
(async () => {
  const owner = (await (await fetch(`${WEB}/api/auth/login`, { method: "POST", body: new URLSearchParams({ username: "local", password: process.env.INITIAL_USER_PASSWORD }) })).json()).access_token;
  const { invite } = await call(owner, "/accounts", "POST", { name: "민지" });
  const link = `${WEB}/login#invite=${invite}`;

  const browser = await chromium.launch({ headless: false });
  const page = await browser.newPage({ viewport: { width: 900, height: 640 } });
  await page.goto(link, { waitUntil: "networkidle" });
  await page.getByText("이 PC에서 어떻게 쓸지 골라 주세요.").waitFor();
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "PC 앱 받기" }).click()]);
  const exe = path.join(OUT, "CloudMemo.exe");
  await download.saveAs(exe);
  await page.getByText("추가 정보").waitFor();
  desktop("1-browser");
  await browser.close();
  ok("browser offers the app and downloads it");

  // 관리자로 도는 시험 환경에서는 환경 변수를 듣지 않아 정책으로도 적는다.
  PS(`foreach ($root in 'HKLM:','HKCU:') { $k="$root\\Software\\Policies\\Microsoft\\Edge\\WebView2\\AdditionalBrowserArguments"; New-Item $k -Force | Out-Null; Set-ItemProperty $k 'CloudMemo.exe' '--remote-debugging-port=9222 --remote-allow-origins=*' }`);
  spawn(exe, { detached: true, stdio: "ignore", env: { ...process.env, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: "--remote-debugging-port=9222" } });
  const app = await until("앱의 화면", () => chromium.connectOverCDP("http://127.0.0.1:9222"), 90);
  const pages = () => app.contexts().flatMap((c) => c.pages());
  const find = (test) => until("창", async () => { for (const p of pages()) if (await test(p)) return p; }, 60);
  const memo = await find((p) => p.getByRole("heading", { name: "민지 님, 반갑습니다" }).isVisible());
  const widget = await find((p) => p.getByText("메모 창에서 로그인하면").isVisible());
  await wait(1500); desktop("2-invite-in-app");
  ok("the app opens on the invite, the widget waits");
  for (const field of await memo.locator('input[type="password"]').all()) await field.fill("friend-password-1");
  await memo.getByRole("button", { name: "시작하기" }).click();
  await memo.getByTestId("recovery-code").waitFor();
  await memo.getByRole("button", { name: "복사" }).click();
  await memo.getByText("복사했습니다.").waitFor();
  desktop("3-recovery");
  await memo.getByRole("button", { name: "보관했습니다. 메모 열기" }).click();
  await memo.getByText("이 노트는 지워도 됩니다.").waitFor();
  ok("password set inside the app, welcome note opens");

  // 위젯은 다시 로그인하지 않고 따라온다. 03시 전이면 오늘 노트가 아직 없어 단추로 만든다.
  await widget.getByRole("heading", { name: "할 일", exact: true }).waitFor({ timeout: 30000 });
  await wait(2000); desktop("4-first-memo-and-widget");
  const input = widget.getByLabel("할 일 추가");
  if (!(await input.isVisible())) {
    await widget.getByRole("button", { name: "오늘 노트 만들기" }).click();
    await input.waitFor({ timeout: 40000 });
  }
  const at = new Date(Date.now() + 2 * 60000);
  const clock = `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`;
  await input.fill("우유 사기"); await input.press("Enter");
  await widget.getByText("우유 사기").first().waitFor();
  await input.fill(`약 먹기 @${clock}`); await input.press("Enter");
  await widget.getByText("약 먹기").first().waitFor();
  await widget.getByRole("button", { name: "오늘 노트 열기" }).click();
  await memo.getByText("우유 사기").first().waitFor({ timeout: 40000 });
  ok("a todo added in the widget shows in the memo window");
  await widget.getByRole("checkbox").first().check();
  await wait(4000); desktop("5-todos");

  const settings = path.join(process.env.LOCALAPPDATA, "CloudMemo", "settings.txt");
  await until("알림", () => /^reminded=.+/m.test(fs.readFileSync(settings, "utf8")), 200);
  await wait(800); desktop("6-reminder");
  ok("the app reminds at the time");

  const friend = (await (await fetch(`${WEB}/api/auth/login`, { method: "POST", body: new URLSearchParams({ username: "민지", password: "friend-password-1" }) })).json()).access_token;
  assert.equal((await call(friend, "/auth/me")).encrypted, true);
  const text = (await Promise.all((await call(friend, "/notes")).map((n) => call(friend, `/notes/${n.id}`)))).map((n) => n.content).join("\n");
  assert.ok(text.includes("우유 사기"));
  const dump = execFileSync(path.join(process.env.PGBIN, "psql.exe"), [process.env.DATABASE_URL, "-Atc", "select title, content from notes"], { encoding: "utf8" });
  assert.ok(dump.length > 50 && !dump.includes("우유") && !dump.includes("처음 오셨나요"));
  ok("notes are encrypted in the database");
  console.log("FRIEND PASSED");
  process.exit(0);
})().catch((error) => { console.log("FRIEND FAILED", error); try { console.log(PS("Get-CimInstance Win32_Process -Filter \"name='msedgewebview2.exe'\" | select -First 1 -Expand CommandLine").slice(0, 1500)); } catch {} try { desktop("failed"); } catch {} process.exit(1); });
