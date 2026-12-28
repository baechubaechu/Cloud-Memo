// 시험용 가짜 메모 앱. 받은 요청의 주소를 한 줄씩 파일에 적는다.
const fs = require("node:fs");
const [, , log] = process.argv;
const page = `<!doctype html><meta charset="utf-8"><title>widget</title>
<style>html,body{margin:0;height:100%;font:16px sans-serif;background:#0a7f5a;color:#fff}
header{height:60px;-webkit-app-region:drag;app-region:drag;background:#054}button{display:block;width:100%;height:100px}</style>
<header>drag</header><button onclick="window.open('/memo?today=1','_blank','noopener')">open</button>
<script>addEventListener("load",()=>fetch("/ready"))</script>`;
require("node:http").createServer((request, response) => {
  fs.appendFileSync(log, `${request.url}\n`);
  response.setHeader("Content-Type", "text/html; charset=utf-8");
  response.end(request.url === "/widget" ? page : "ok");
}).listen(8099, "127.0.0.1");
