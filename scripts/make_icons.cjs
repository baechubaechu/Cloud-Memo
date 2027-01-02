// 앱 로고의 원본. 고친 뒤 `node scripts/make_icons.cjs` 를 돌리면 웹, Windows, 맥, 안드로이드 아이콘을 모두 다시 만든다.
// Windows, 맥, 안드로이드 아이콘이 바뀌면 앱 파일도 다시 만들어야 한다 (docs/APP_UPDATES.md). Playwright 가 필요하다.
const fs = require("fs");
const path = require("path");
const { chromium } = require("playwright");

const root = path.join(__dirname, "..");
const TOP = "#34487a";
const BOTTOM = "#18213a";
const LINE = "#2a3a60";

// 뒤에서 앞으로 겹치는 구름 조각 세 개. [모양, 위 y, 아래 y, 위 색, 아래 색]
const parts = [
  ['<circle cx="254" cy="222" r="88"', 134, 310, "#f4f7fc", "#c3d0e6"],
  ['<circle cx="336" cy="279" r="73"', 206, 352, "#f6f9fd", "#c6d3e8"],
  ['<rect x="112" y="220" width="256" height="132" rx="66"', 220, 352, "#ffffff", "#dbe4f1"],
];
const shape = parts.map(([s]) => `${s}/>`).join("");
const defs = `<defs>
  <linearGradient id="tile" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${TOP}"/><stop offset="1" stop-color="${BOTTOM}"/></linearGradient>
  ${parts.map(([, y1, y2, a, b], i) => `<linearGradient id="p${i}" gradientUnits="userSpaceOnUse" x1="0" y1="${y1}" x2="0" y2="${y2}"><stop offset="0" stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient>`).join("")}
  <clipPath id="cloud">${shape}</clipPath>
  <filter id="soft" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="11"/></filter>
</defs>`;
const cloud = `
  <g transform="translate(0 14)" fill="#070c1a" opacity=".45" filter="url(#soft)">${shape}</g>
  <g clip-path="url(#cloud)">${parts.map(([s], i) => `${i ? `${s} transform="translate(0 -4)" fill="#5a7099" opacity=".5" filter="url(#soft)"/>` : ""}${s} fill="url(#p${i})"/>`).join("")}</g>
  <path d="M157 262H285M157 307H233" stroke="${LINE}" stroke-width="25" stroke-linecap="round"/>`;

/** tile: "round"(모서리가 둥근 네모), "full"(꽉 찬 네모, 기기가 잘라 씀), "none"(구름만). scale 은 512 기준 구름 크기. */
function svg(size, tile, scale = 1.22) {
  const rect = tile === "none" ? "" : `<rect width="512" height="512" rx="${tile === "round" ? 115 : 0}" fill="url(#tile)"/>`;
  // 아주 작은 아이콘은 첫 줄의 가운데를 픽셀 한가운데에 맞춰야 두 줄이 따로 보인다.
  const unit = size / 512;
  const y = (262 + (262 - 246) * scale) * unit;
  const snap = size <= 24 ? (Math.floor(y) + 0.5 - y) / unit : 0;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 512 512">${defs}${rect}<g transform="translate(256 ${262 + snap}) scale(${scale}) translate(-260 -246)">${cloud}</g></svg>`;
}

function ico(images) {
  const head = Buffer.alloc(6 + 16 * images.length);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(images.length, 4);
  let offset = head.length;
  images.forEach(({ size, png }, i) => {
    const at = 6 + 16 * i;
    head[at] = head[at + 1] = size === 256 ? 0 : size;
    head.writeUInt16LE(1, at + 4);
    head.writeUInt16LE(32, at + 6);
    head.writeUInt32LE(png.length, at + 8);
    head.writeUInt32LE(offset, at + 12);
    offset += png.length;
  });
  return Buffer.concat([head, ...images.map((x) => x.png)]);
}

(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage();
  // inner: 그림의 크기. size 보다 작으면 둘레를 비운다.
  const draw = async (size, tile, scale, inner = size) => {
    await page.setViewportSize({ width: size, height: size });
    await page.setContent(`<style>*{margin:0}body{display:grid;place-items:center;height:100vh}svg{display:block}</style>${svg(inner, tile, scale)}`);
    return page.screenshot({ omitBackground: true });
  };
  const small = (size) => (size <= 32 ? 1.45 : 1.22); // 작은 크기에서는 구름을 키워 글 두 줄이 뭉개지지 않게 한다.
  const save = (file, data) => fs.writeFileSync(path.join(root, file), data);

  for (const size of [32, 192, 512]) save(`web/public/icons/logo-${size}.png`, await draw(size, "round", small(size)));
  for (const size of [192, 512]) save(`web/public/icons/logo-full-${size}.png`, await draw(size, "full", 1.1));

  const images = [];
  for (const size of [16, 20, 24, 32, 48, 64, 256]) images.push({ size, png: await draw(size, "round", small(size)) });
  save("desktop/app.ico", ico(images));

  // 맥의 아이콘은 둘레를 조금 비운다 (1024 중 824). 작은 크기는 앱을 만들 때 이 그림을 줄여 쓴다 (mac/build.sh).
  save("mac/icon.png", await draw(1024, "round", 1.22, 824));

  // 안드로이드는 108dp 중 가운데 72dp 만 보이므로 그만큼 작게 그린다. 바탕은 drawable/ic_launcher_background.xml.
  save("android/app/src/main/res/mipmap-xxxhdpi/ic_launcher_foreground.png", await draw(432, "none", (1.2 * 72) / 108));
  await browser.close();
})();
