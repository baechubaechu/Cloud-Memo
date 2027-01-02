// 임시: 설명용 사진을 실제 Windows 에서 찍는다.
const { spawn, execFileSync } = require("node:child_process");
const fs = require("node:fs"), path = require("node:path");
const { chromium } = require("../../web/node_modules/playwright");
const WEB = "http://localhost:3000", HERE = __dirname;
const PS = (script) => { const r = execFileSync("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", `. '${HERE}\\guide.ps1'; ${script}`], { encoding: "utf8", maxBuffer: 1e9 }); process.stdout.write(r); return r; };
const wait = (ms) => new Promise((d) => setTimeout(d, ms));
async function until(name, job, seconds = 60) { const end = Date.now() + seconds * 1000; let last; while (Date.now() < end) { try { const r = await job(); if (r) return r; } catch (e) { last = e; } await wait(400); } throw new Error(`기다리다 그만둠: ${name} ${last ?? ""}`); }
async function call(token, url, method = "GET", body) { const r = await fetch(`${WEB}/api${url}`, { method, headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: body && JSON.stringify(body) }); if (!r.ok) throw new Error(`${url} ${r.status}`); return r.json(); }
(async () => {
  const owner = (await (await fetch(`${WEB}/api/auth/login`, { method: "POST", body: new URLSearchParams({ username: "local", password: process.env.INITIAL_USER_PASSWORD }) })).json()).access_token;
  const { invite } = await call(owner, "/accounts", "POST", { name: "지훈" });
  // 진짜 크롬으로, 받은 파일이 내려받기 폴더에 그대로 떨어지게 한다.
  const chrome = ["C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe", "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe"].find(fs.existsSync);
  const browser = spawn(chrome, ["--remote-debugging-port=9333", "--remote-allow-origins=*", `--user-data-dir=${path.join(process.env.TEMP, "guide-chrome")}`, "--no-first-run", "--no-default-browser-check", "--lang=ko", "--force-device-scale-factor=2", "--window-position=40,20", "--window-size=900,500", `${WEB}/login#invite=${invite}`], { detached: true, stdio: "ignore", env: { ...process.env, LANGUAGE: "ko" } });
  const target = await until("크롬", async () => (await (await fetch("http://127.0.0.1:9333/json")).json()).find((t) => t.type === "page" && t.url.includes("3000")));
  const ws = new WebSocket(target.webSocketDebuggerUrl); await new Promise((d) => (ws.onopen = d));
  let id = 0; const evaluate = (expression) => new Promise((d) => { const n = ++id; const on = (e) => { const m = JSON.parse(e.data); if (m.id === n) { ws.removeEventListener("message", on); d(m.result?.result?.value); } }; ws.addEventListener("message", on); ws.send(JSON.stringify({ id: n, method: "Runtime.evaluate", params: { expression, userGesture: true } })); });
  const button = (t) => `[...document.querySelectorAll("button")].find((b) => b.textContent.includes("${t}"))`;
  await until("초대 화면", () => evaluate(`!!${button("PC 앱 받기")}`));
  await wait(1500); PS("Hide-Terminals; Start-Sleep 1; [void][G]::SetCursorPos(5, 900); Shot '1-link'");
  await evaluate(`${button("PC 앱 받기")}.click()`);
  const downloads = path.join(process.env.USERPROFILE, "Downloads");
  await wait(3500); PS("Shot '2-downloaded'");
  console.log("DOWNLOADS", fs.readdirSync(downloads));
  let exe = path.join(downloads, "CloudMemo.exe");
  if (!fs.existsSync(exe)) { // 크롬이 확인을 기다리면 이름이 다르다
    const raw = fs.readdirSync(downloads).map((n) => path.join(downloads, n)).sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0];
    fs.copyFileSync(raw, exe);
  }
  PS(`if (-not (Get-Item '${exe}' -Stream Zone.Identifier -ErrorAction SilentlyContinue)) { 'no mark, adding'; Set-Content '${exe}' -Stream Zone.Identifier -Value "[ZoneTransfer]\`r\`nZoneId=3" }`);
  try { process.kill(browser.pid); } catch {}
  PS(`foreach ($root in 'HKLM:','HKCU:') { $k="$root\\Software\\Policies\\Microsoft\\Edge\\WebView2\\AdditionalBrowserArguments"; New-Item $k -Force | Out-Null; Set-ItemProperty $k 'CloudMemo.exe' '--remote-debugging-port=9222 --remote-allow-origins=* --force-device-scale-factor=2' }; Start-Process explorer.exe '"${exe}"'; Start-Sleep 9; Shot '3-warning'; if (Element @('추가 정보','More info') -press) { Start-Sleep 2; Shot '4-run'; [void](Element @('실행','Run anyway') -press) } else { 'NO WARNING' }`);
  const app = await until("앱의 화면", () => chromium.connectOverCDP("http://127.0.0.1:9222"), 90);
  const pages = () => app.contexts().flatMap((c) => c.pages());
  const find = (test) => until("창", async () => { for (const p of pages()) if (await test(p)) return p; }, 60);
  const memo = await find((p) => p.getByRole("heading", { name: "지훈 님, 반갑습니다" }).isVisible());
  const widget = await find((p) => p.getByText("메모 창에서 로그인하면").isVisible());
  PS("Hide-Terminals; Place 'Cloud Memo' 40 20 1800 1000; Start-Sleep 2");
  for (const f of await memo.locator('input[type="password"]').all()) await f.fill("jihun-memo-1");
  await wait(600); PS("Shot '5-password'");
  await memo.getByRole("button", { name: "시작하기" }).click();
  await memo.getByTestId("recovery-code").waitFor();
  await wait(600); PS("Shot '6-code'");
  await memo.getByRole("button", { name: "보관했습니다. 메모 열기" }).click();
  await memo.getByText("이 노트는 지워도 됩니다.").waitFor();
  await widget.getByRole("heading", { name: "할 일", exact: true }).waitFor({ timeout: 30000 });
  const input = widget.getByLabel("할 일 추가");
  await wait(1500);
  if (!(await input.isVisible())) { await widget.getByRole("button", { name: "오늘 노트 만들기" }).click(); await input.waitFor({ timeout: 40000 }); }
  for (const t of ["우유 사기", "책 반납하기"]) { await input.fill(t); await input.press("Enter"); await widget.getByText(t).first().waitFor(); }
  await memo.bringToFront(); await wait(1500); PS("Shot '7-memo'");
  await memo.getByRole("button", { name: "계정", exact: true }).click();
  const box = memo.getByRole("checkbox", { name: /바탕화면에 달력/ });
  await box.waitFor(); await box.scrollIntoViewIfNeeded(); await wait(800); PS("Shot '8-account'");
  await memo.keyboard.press("Escape");
  PS("$w=[G]::FindWindow([NullString]::Value,'Cloud Memo 위젯'); Place 'Cloud Memo 위젯' 1150 40 720 940; (New-Object -ComObject Shell.Application).MinimizeAll(); Start-Sleep 3; Shot '9-desktop'");
  console.log("GUIDE DONE"); process.exit(0);
})().catch((e) => { console.log("GUIDE FAILED", e); try { PS("Shot 'failed'"); } catch {} process.exit(1); });
