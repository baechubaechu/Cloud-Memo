// 녹음을 글로 바꾸는 모델과 엔진(TinyASR)을 받아 <폴더>/<커밋 앞 8자>/ 에 둔다. 커 저장소에는 넣지 않는다 (docs/TRANSCRIBE.md).
//   node fetch-stt.mjs [폴더]   기본은 public/stt
// 커밋과 sha256 을 stt-files.json 에 못박아 두므로, 원본이 바뀌거나 잘못 받으면 멈춘다.
import { createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const here = fileURLToPath(new URL(".", import.meta.url));
const { commit, files } = JSON.parse(await readFile(join(here, "stt-files.json"), "utf8"));
const dir = join(process.argv[2] || join(here, "public/stt"), commit.slice(0, 8));
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

async function download({ path, sha256: want }) {
  const sources = [`https://raw.githubusercontent.com/dkaraush/tinyasr/${commit}/${path}`];
  if (path.startsWith("models/")) sources.push(`https://huggingface.co/TelegramMessenger/TinyASR/resolve/main/${path}`);
  const problems = [];
  for (const url of [...sources, ...sources]) {
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error(String(res.status));
      const bytes = Buffer.from(await res.arrayBuffer());
      if (sha256(bytes) !== want) throw new Error("내용이 적어 둔 것과 다름");
      return bytes;
    } catch (e) {
      problems.push(`${url}: ${e.message}`);
    }
  }
  throw new Error(problems.join("\n"));
}

await mkdir(dir, { recursive: true });
await Promise.all(
  Object.entries(files).map(async ([name, file]) => {
    const target = join(dir, name);
    const kept = await readFile(target).catch(() => null);
    if (kept && sha256(kept) === file.sha256) return;
    await writeFile(`${target}.part`, await download(file));
    await rename(`${target}.part`, target);
  }),
);
console.log(`음성 인식 파일: ${dir}`);
