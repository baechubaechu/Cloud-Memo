// 긴 녹음을 1분쯤씩 나누기 (web/src/components/memo/transcribe/split.ts). 나눈 조각을 ffmpeg 로 풀어 원래 소리와 맞춰 본다.
//   node scripts/test_audio_split.cjs        (ffmpeg 가 없으면 건너뛴다)
const assert = require("node:assert/strict");
const { execFileSync, spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");
const ts = require("../web/node_modules/typescript");

if (spawnSync("ffmpeg", ["-version"]).error) {
  console.log("SKIP test_audio_split: ffmpeg 없음");
  process.exit(0);
}
const source = fs.readFileSync(path.join(__dirname, "../web/src/components/memo/transcribe/split.ts"), "utf8");
const context = { exports: {}, TextEncoder };
vm.runInNewContext(ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, context);
const { splitAudio } = context.exports;

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "split-"));
const RATE = 8000;
const SECONDS = 47;
const ffmpeg = (...args) => execFileSync("ffmpeg", ["-v", "error", "-y", ...args], { maxBuffer: 1e9 });
const decode = (bytes) => {
  const file = path.join(dir, "part");
  fs.writeFileSync(file, bytes);
  const out = ffmpeg("-i", file, "-ac", "1", "-ar", String(RATE), "-f", "f32le", "-");
  return new Float32Array(out.buffer.slice(out.byteOffset, out.byteOffset + out.length));
};
/** vm 안의 배열은 바깥의 것과 종류가 달라, 안에서 쓸 수 있게 그대로 넘긴다. */
const split = (bytes, seconds) => splitAudio(new Uint8Array(bytes), seconds);

const FORMATS = {
  "webm (오퍼스)": ["a.webm", "-c:a", "libopus", "-b:a", "32k"],
  "m4a": ["a.m4a", "-c:a", "aac", "-b:a", "64k"],
  "m4a (목록이 앞)": ["b.m4a", "-c:a", "aac", "-movflags", "faststart", "-ar", "44100"],
  "mp4 (조금씩 적은 것, 아이폰)": ["c.mp4", "-c:a", "aac", "-movflags", "frag_keyframe+empty_moov+default_base_moof", "-frag_duration", "1000000"],
  "mp3": ["a.mp3", "-c:a", "libmp3lame", "-b:a", "64k", "-metadata", "title=강의", "-write_id3v1", "1"],
  "mp3 (낮은 주파수)": ["b.mp3", "-c:a", "libmp3lame", "-b:a", "32k", "-ar", "22050"],
  "aac": ["a.aac", "-c:a", "aac", "-f", "adts"],
  "wav": ["a.wav", "-c:a", "pcm_s16le"],
};
try {
  // 초마다 높이가 다른 소리. 자리가 밀리거나 빠지면 바로 드러난다.
  const original = path.join(dir, "original.wav");
  ffmpeg("-f", "lavfi", "-i", `aevalsrc=0.4*sin(2*PI*(300+37*floor(t))*t):d=${SECONDS}:s=48000`, original);
  const pitch = (pcm, second) => {
    const from = Math.round((second + 0.3) * RATE);
    let crossings = 0;
    for (let i = from; i < from + RATE * 0.4; i += 1) if (pcm[i] < 0 !== pcm[i + 1] < 0) crossings += 1;
    return crossings / 0.8;
  };
  for (const [name, [file, ...args]] of Object.entries(FORMATS)) {
    const target = path.join(dir, file);
    ffmpeg("-i", original, "-map_metadata", "-1", ...args, target);
    const bytes = fs.readFileSync(target);
    const parts = split(bytes, 10);
    assert.equal(parts?.count, 5, name);
    const pcm = [];
    for (let i = 0; i < parts.count; i += 1) {
      const got = decode(parts.part(i));
      if (i < 4) assert.ok(Math.abs(got.length / RATE - 10) < 0.15, `${name} ${i}: ${got.length / RATE}초`);
      pcm.push(...got);
    }
    assert.ok(Math.abs(pcm.length / RATE - SECONDS) < 0.3, `${name}: 모두 ${pcm.length / RATE}초`);
    for (let second = 0; second < SECONDS - 1; second += 1) {
      assert.ok(Math.abs(pitch(pcm, second) - (300 + 37 * second)) < 12, `${name}: ${second}초의 소리가 ${pitch(pcm, second)}Hz`);
    }
    console.log("PASS", name);
  }
  // 앱이 꺼져 끝이 잘린 녹음도 온전한 데까지 나눈다.
  const cut = fs.readFileSync(path.join(dir, "a.webm"));
  assert.equal(split(cut.subarray(0, Math.floor(cut.length / 2)), 10).count, 3);
  // 모르는 것은 null. 부르는 쪽이 통째로 푼다.
  for (const odd of [Buffer.from("x"), Buffer.alloc(0), Buffer.from("OggS".padEnd(5000, "a")), Buffer.alloc(5000, 0xff)]) assert.equal(split(odd, 10), null);
  console.log("PASS 잘린 것과 모르는 것");
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
