// 임시 확인용: 진짜 iOS 사파리(시뮬레이터)에서 앱을 열고, 화면 안에 넣은 코드가 결과를 보내온다.
const http = require("http"), fs = require("fs"), path = require("path");
const { execFileSync } = require("child_process");
const ROOT = path.join(__dirname, "..", "..", "web", "out"), OUT = path.join(process.env.RUNNER_TEMP || "/tmp", "shots");
fs.mkdirSync(OUT, { recursive: true });
const API = "http://127.0.0.1:8000", BASE = "http://localhost:3000";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".png": "image/png", ".woff2": "font/woff2" };
let reports = [];
const PROBE = `<script>(()=>{
const send=(k,v)=>fetch("/__report",{method:"POST",body:JSON.stringify([k,v])}).catch(()=>{});
addEventListener("error",e=>send("error",String(e.message)));
addEventListener("unhandledrejection",e=>send("rejection",String(e.reason)));
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const until=async(f,n=60)=>{for(let i=0;i<n;i++){const v=await f();if(v)return v;await wait(500)}return null};
addEventListener("load",async()=>{
 const small=()=>[...document.querySelectorAll("input,textarea,select,[contenteditable=true]")].filter(e=>e.offsetWidth&&!/checkbox|radio|file|range|color/.test(e.type)).filter(e=>parseFloat(getComputedStyle(e).fontSize)<16).map(e=>(e.getAttribute("aria-label")||e.placeholder||e.type||e.className).slice(0,30)+" "+getComputedStyle(e).fontSize);
 if(location.pathname.startsWith("/login")){
  const p=await until(()=>document.querySelector("input[type=password]"));
  await wait(6000);
  if(!document.querySelector("input[type=password]"))return;
  await send("login-small-inputs",small());
  const c=document.querySelector("input[type=checkbox]");if(!c.checked)c.click();
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(p,"1234");
  p.dispatchEvent(new Event("input",{bubbles:true}));await wait(300);
  document.querySelector("form").requestSubmit();
  await until(()=>location.pathname.startsWith("/memo"));
 }
 const ed=await until(()=>document.querySelector(".cm-content"));
 await wait(5000);
 let q=null;try{q=[await navigator.storage.persisted(),(await navigator.storage.estimate()).quota]}catch(e){q=String(e)}
 await send("memo",{ua:navigator.userAgent,path:location.href,w:innerWidth,h:innerHeight,sw:document.documentElement.scrollWidth,editor:!!ed,
  text:ed&&ed.innerText.slice(0,120),title:document.querySelector(".memo-title-input")?.value,small:small(),q,
  sw_ctrl:!!navigator.serviceWorker?.controller,push:"PushManager" in window,notif:"Notification" in window,
  rec:typeof MediaRecorder!=="undefined"&&["audio/webm;codecs=opus","audio/mp4"].map(m=>MediaRecorder.isTypeSupported(m)),
  tiny:[...document.querySelectorAll("button")].filter(b=>b.offsetWidth&&(b.offsetWidth<32||b.offsetHeight<32)).map(b=>(b.getAttribute("aria-label")||b.textContent).slice(0,20)+" "+b.offsetWidth+"x"+b.offsetHeight).slice(0,15)});
 const n=document.querySelector('button[aria-label="노트 목록 열기"]');
 if(location.hash==="#list"&&n){n.click();await wait(1200);await send("list",[...document.querySelectorAll("li,a,span")].length)}
 await wait(9000);await send("ready",!!navigator.serviceWorker?.controller);
})})()</script>`;
let server;
const up = () => new Promise((done) => { server = http.createServer((q, s) => {
  const u = new URL(q.url, BASE);
  if (u.pathname === "/__report") { let b = ""; q.on("data", (d) => (b += d)); q.on("end", () => { const r = JSON.parse(b); reports.push(r); console.log("REPORT", b.slice(0, 1800)); s.end(); }); return; }
  if (u.pathname.startsWith("/api/")) { const c = http.request({ host: "127.0.0.1", port: 8000, path: q.url, method: q.method, headers: q.headers }, (a) => { s.writeHead(a.statusCode, a.headers); a.pipe(s); }); c.on("error", () => { s.writeHead(502); s.end(); }); q.pipe(c); return; }
  const f = path.join(ROOT, path.normalize(decodeURIComponent(u.pathname)));
  for (const c of [f, f + ".html", path.join(f, "index.html")]) if (c.startsWith(ROOT) && fs.existsSync(c) && fs.statSync(c).isFile()) {
    let body = fs.readFileSync(c); if (c.endsWith(".html")) body = body.toString().replace("</head>", PROBE + "</head>");
    s.writeHead(200, { "content-type": TYPES[path.extname(c)] || "application/octet-stream" }); return s.end(body); }
  s.writeHead(404); s.end();
}).listen(3000, done); });
const down = () => { server.closeAllConnections(); return new Promise((r) => server.close(r)); };
const sim = (...a) => execFileSync("xcrun", ["simctl", ...a], { encoding: "utf8", maxBuffer: 1 << 28, timeout: 240000 });
async function openUrl(id, url) { for (let i = 0; ; i++) { try { return sim("openurl", id, url); } catch (e) { if (i > 4) throw e; console.log("RETRY", i); await sleep(20000); } } }
function shot(id, name) {
  const p = path.join(OUT, name + ".png"), j = path.join(OUT, name + ".jpg");
  sim("io", id, "screenshot", p);
  execFileSync("sips", ["-Z", "900", "-s", "format", "jpeg", "-s", "formatOptions", "45", p, "--out", j]);
  console.log(`SHOT ${name} ${fs.readFileSync(j).toString("base64")}`);
}
const got = async (k, n) => { for (let i = 0; i < n; i++) { const r = reports.find((x) => x[0] === k); if (r) return r[1]; await sleep(1000); } console.log("MISSING", k); return null; };
(async () => {
  const t = (await (await fetch(API + "/api/auth/login", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "username=local&password=1234&grant_type=password" })).json()).access_token;
  const note = await (await fetch(API + "/api/notes", { method: "POST", headers: { authorization: "Bearer " + t, "content-type": "application/json" }, body: JSON.stringify({ title: "아이폰 확인", content: "# 오늘 할 일\n\n- [ ] 우유 사기 @내일 14:00\n- [x] 빨래\n\n**굵은 글**과 *기울인 글*, `코드`\n\n| 이름 | 값 |\n| --- | --- |\n| 가 | 1 |\n| 나 | 2 |\n\n> 인용문\n\n긴 문단입니다. 화면 폭에 맞게 줄이 넘어가는지 보려고 조금 길게 적습니다.\n" }) })).json();
  await up();
  const all = JSON.parse(sim("list", "devices", "available", "-j")).devices;
  const list = Object.entries(all).filter(([k]) => /iOS/.test(k)).sort((a, b) => a[0].localeCompare(b[0], "en", { numeric: true })).flatMap(([k, v]) => v.map((d) => ({ ...d, os: k.split(".").pop() })));
  const pick = (re) => list.filter((d) => re.test(d.name)).pop();
  for (const [tag, re] of [["ipad", /^iPad (Air|Pro) 11/]]) {
    const d = pick(re); if (!d) { console.log("NO DEVICE", tag); continue; }
    console.log("DEVICE", tag, d.name, d.os); reports = [];
    try {
      sim("boot", d.udid); sim("bootstatus", d.udid, "-b"); await sleep(45000);
      await openUrl(d.udid, `${BASE}/login`); await got("login-small-inputs", 120); shot(d.udid, tag + "-login");
      await got("ready", 120); shot(d.udid, tag + "-memo"); reports = [];
      await openUrl(d.udid, `${BASE}/memo?note=${note.id}#list`); await got("memo", 90); await sleep(300); shot(d.udid, tag + "-note"); await got("ready", 60); shot(d.udid, tag + "-list"); 
      await down(); sim("terminate", d.udid, "com.apple.mobilesafari"); await sleep(1500);
      await openUrl(d.udid, `${BASE}/memo?note=${note.id}`); await sleep(20000); shot(d.udid, tag + "-offline"); await up();
    } catch (e) { console.log("FAILED", tag, String(e).slice(0, 600)); }
    try { sim("shutdown", d.udid); } catch {}
  }
  process.exit(0);
})();
