// 시험용 서버: web/out 의 화면을 주고 /api/* 는 127.0.0.1:8000 의 API 로 넘긴다 (배포에서는 Caddy 가 하는 일).
//   node android/test/serve.cjs [port]
const http = require("http");
const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..", "..", "web", "out");
const EVENTS = path.join(__dirname, "out", "events.json");
const TYPES = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".json": "application/json",
  ".png": "image/png", ".svg": "image/svg+xml", ".ico": "image/x-icon", ".woff2": "font/woff2", ".txt": "text/plain",
};

http
  .createServer((request, response) => {
    const url = new URL(request.url, "http://localhost");
    // 시험이 적어 둔 일정. 시험 서버에는 구글 캘린더가 없다.
    if (url.pathname === "/api/calendar/events" && fs.existsSync(EVENTS)) {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(fs.readFileSync(EVENTS));
      return;
    }
    if (url.pathname.startsWith("/api/")) {
      const call = http.request(
        { host: "127.0.0.1", port: 8000, path: request.url, method: request.method, headers: request.headers },
        (answer) => {
          response.writeHead(answer.statusCode, answer.headers);
          answer.pipe(response);
        },
      );
      call.on("error", () => {
        response.writeHead(502);
        response.end();
      });
      request.pipe(call);
      return;
    }
    const file = path.join(ROOT, path.normalize(decodeURIComponent(url.pathname)));
    for (const candidate of [file, `${file}.html`, path.join(file, "index.html")]) {
      if (candidate.startsWith(ROOT) && fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        response.writeHead(200, { "content-type": TYPES[path.extname(candidate)] || "application/octet-stream" });
        fs.createReadStream(candidate).pipe(response);
        return;
      }
    }
    response.writeHead(404);
    response.end();
  })
  .listen(Number(process.argv[2] || 3000), "127.0.0.1");
