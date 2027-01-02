// 시험용 가짜 메모 앱. 받은 요청의 주소를 한 줄씩 파일에 적는다. 화면이 하는 일도 요청으로 알린다.
// Windows 앱의 시험(smoke.ps1)과 맥 앱의 시험(mac/test/smoke.cjs)이 같이 쓴다.
const fs = require("node:fs");
const [, , log, apps] = process.argv; // apps: 새 버전 파일을 두는 폴더 (서버의 /apps/)
const style = `<!doctype html><meta charset="utf-8"><style>html,body{margin:0;height:100%;font:16px sans-serif;color:#fff}
header{height:60px;-webkit-app-region:drag;app-region:drag;background:#054}button{display:block;width:100%;height:100px}</style>`;
const pages = {
  "/widget": `${style}<body style="background:#0a7f5a"><header data-window-drag>drag</header>
<button onclick="window.open('/memo?today=1','_blank','noopener')">open</button>
<button style="height:40px" onclick="for(const end of ['',':save'])chrome.webview.postMessage('transparency:50'+end)">half</button>
<script>chrome.webview.addEventListener("message",(e)=>fetch("/told-"+e.data));localStorage.setItem("login","widget");addEventListener("load",()=>{chrome.webview.postMessage("theme:dark");chrome.webview.postMessage("transparency?");
fetch("/remind").then((r)=>r.text()).then((text)=>{if(text.startsWith("reminders:"))chrome.webview.postMessage(text)});fetch("/ready-widget")})</script>`,
  "/login": `${style}<script>fetch("/invited-"+location.hash.replace("#invite=","")).then(()=>location.replace("/memo"))</script>`,
  "/memo": `${style}<body style="background:#246"><button onclick="window.open('http://localhost:8099/outside','_blank','noopener')">outside</button>
<textarea autofocus style="display:block;width:90%;height:300px"></textarea>
<button style="height:40px" onclick="chrome.webview.postMessage(widget==='widget:on'?'widget:off':'widget:on')">widget</button>
<script>let widget;chrome.webview.addEventListener("message",(e)=>{widget=e.data;fetch("/told-"+e.data)});chrome.webview.postMessage("widget?");addEventListener("compositionstart",()=>fetch("/composing"));window.cloudMemoHost={open:(search)=>{fetch("/opened"+search);fetch("/login-from-"+localStorage.getItem("login"));return true},
save:()=>{fetch("/saved");return true}};addEventListener("load",()=>fetch("/ready-memo"))</script>`,
};
const start = Date.now();
require("node:http").createServer((request, response) => {
  fs.appendFileSync(log, `${request.url}\n`);
  if (request.url.startsWith("/apps/")) {
    const file = `${apps}/${request.url.slice(6)}`;
    response.statusCode = fs.existsSync(file) ? 200 : 404;
    response.end(response.statusCode === 200 ? fs.readFileSync(file) : "");
    return;
  }
  if (request.url === "/remind") {
    // 위젯이 처음 뜰 때 세 가지를 준다: 곧 올 것, 한 시간 전에 지난 것, 내일 것.
    const row = (seconds, label) => `${start + seconds * 1000}\t0f8fad5b-d9cb-469f-a165-70867728950e\t${label}`;
    response.setHeader("Content-Type", "text/plain; charset=utf-8");
    response.end(["reminders:", row(20, "약 먹기"), row(-3600, "지난 회의"), row(86400, "내일 일")].join("\n"));
    return;
  }
  response.setHeader("Content-Type", "text/html; charset=utf-8");
  response.end(pages[request.url.split("?")[0]] ?? "ok");
}).listen(8099);
