// 녹음을 글로 바꾸는 일꾼. TinyASR(WebAssembly)을 화면과 따로 돌려, 바꾸는 동안에도 글을 쓸 수 있다.
// 소리는 이 기기를 떠나지 않는다. 받는 것은 모델뿐이고, 한 번 받으면 연결 없이도 된다.
import { MODEL, STT_CACHE, STT_CACHE_PREFIX, sttSize, sttUrl, type SttFile } from "./files";
import type { Word } from "./words";

/** 녹음 하나는 start, 소리 조각들(Float32Array, 이어진 것), finish 순서로 온다. */
export type WorkerRequest = "start" | "finish" | Float32Array;

export type WorkerReply =
  | { type: "download"; got: number; total: number }
  /** 어디까지 들었는지 (초) */
  | { type: "work"; seconds: number }
  /** 받은 것을 다 들었다. 그동안 나온 낱말들. 뒤를 더 들어야 정해지는 낱말은 다음에 온다. */
  | { type: "heard"; words: Word[] }
  | { type: "error"; reason: "download" | "engine"; detail: string };

type Exports = {
  memory: WebAssembly.Memory;
  tinyasr_alloc(n: number): number;
  tinyasr_dealloc(p: number, n: number): void;
  tinyasr_load(model: number, modelLen: number, vad: number, vadLen: number, err: number, errLen: number): number;
  tinyasr_set_para(m: number, para: number, paraLen: number, err: number, errLen: number): number;
  tinyasr_file_new(m: number, lang: number, beam: number, err: number, errLen: number): number;
  tinyasr_file_push(f: number, pcm: number, n: number): void;
  tinyasr_file_finish(f: number): void;
  tinyasr_file_next(f: number): number;
  tinyasr_file_position(f: number): number;
  tinyasr_file_free(f: number): void;
};

const scope = self as unknown as { postMessage(reply: WorkerReply): void; onmessage: ((ev: MessageEvent<WorkerRequest>) => void) | null };
const RATE = 16000;
const CHUNK = RATE * 5;
const ERR = 512;
/** 0 은 라이브러리의 기본값(빔 4). 1 보다 2할쯤 느리고 조금 더 정확하다. */
const BEAM = 0;

class DownloadError extends Error {}

/** relaxed SIMD 명령 하나만 든 모듈. 되는 브라우저에서는 약 1.5배 빠른 엔진을 쓴다. */
const RELAXED = new Uint8Array([
  0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 15, 1, 13, 0, 65, 1, 253, 15, 65, 2, 253, 15, 253, 128, 2, 11,
]);

async function gunzip(bytes: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> {
  // 중간의 서버가 이미 풀어서 줄 수도 있다.
  if (bytes[0] !== 0x1f || bytes[1] !== 0x8b) return bytes;
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function loadFiles(names: SttFile[]): Promise<Uint8Array<ArrayBuffer>[]> {
  const cache = await caches.open(STT_CACHE).catch(() => null);
  const kept = await Promise.all(names.map((name) => cache?.match(sttUrl(name))));
  const missing = names.filter((_, i) => !kept[i]);
  const total = missing.reduce((sum, name) => sum + sttSize(name), 0);
  let got = 0;
  const download = async (name: SttFile) => {
    try {
      const res = await fetch(sttUrl(name), { cache: "no-store" });
      // 없는 주소에도 화면(HTML)이 200 으로 올 수 있다.
      if (!res.ok || !res.body || res.headers.get("content-type")?.includes("text/html")) throw new Error(`${name}: ${res.status}`);
      const reader = res.body.getReader();
      const parts: Uint8Array<ArrayBuffer>[] = [];
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        parts.push(value);
        got += value.length;
        scope.postMessage({ type: "download", got: Math.min(got, total), total });
      }
      const body = new Blob(parts);
      // 저장 공간이 모자라면 이번에만 쓴다.
      await cache?.put(sttUrl(name), new Response(body)).catch(() => undefined);
      return body;
    } catch (e) {
      throw new DownloadError(String(e));
    }
  };
  return Promise.all(
    names.map(async (name, i) => {
      const body = kept[i] ? await kept[i].blob() : await download(name);
      return gunzip(new Uint8Array(await body.arrayBuffer()));
    }),
  );
}

async function createEngine() {
  const [wasm, model, vad, para] = await loadFiles([
    WebAssembly.validate(RELAXED) ? "tinyasr-relaxed.wasm" : "tinyasr.wasm",
    MODEL,
    "silero_vad.onnx.gz",
    "tinypar.tpar.gz",
  ]);
  const { instance } = await WebAssembly.instantiate(wasm, { env: { now: () => performance.now() / 1000 } });
  const x = instance.exports as unknown as Exports;
  // 메모리가 늘어나면 buffer 가 바뀌므로 볼 때마다 새로 만든다.
  const memory = () => new Uint8Array(x.memory.buffer);
  const put = (bytes: Uint8Array) => {
    const at = x.tinyasr_alloc(bytes.length);
    memory().set(bytes, at);
    return at;
  };
  const read = (at: number) => {
    const all = memory();
    return new TextDecoder().decode(all.slice(at, all.indexOf(0, at)));
  };
  const err = put(new Uint8Array(ERR));
  const withBytes = <T>(bytes: Uint8Array, call: (at: number) => T): T => {
    const at = put(bytes);
    const result = call(at);
    x.tinyasr_dealloc(at, bytes.length);
    return result;
  };
  const models = withBytes(model, (m) => withBytes(vad, (v) => x.tinyasr_load(m, model.length, v, vad.length, err, ERR)));
  if (!models) throw new Error(read(err));
  // 문단 나누기는 없어도 된다.
  withBytes(para, (p) => x.tinyasr_set_para(models, p, para.length, err, ERR));
  const lang = put(new TextEncoder().encode("ko\0"));

  let file = 0;
  const close = () => {
    if (file) x.tinyasr_file_free(file);
    file = 0;
  };
  const drain = (words: Word[]) => {
    for (let at = x.tinyasr_file_next(file); at; at = x.tinyasr_file_next(file)) words.push(...(JSON.parse(read(at)) as Word[]));
    scope.postMessage({ type: "work", seconds: x.tinyasr_file_position(file) });
  };
  return (request: WorkerRequest): Word[] => {
    const words: Word[] = [];
    if (request === "start") {
      close();
      file = x.tinyasr_file_new(models, lang, BEAM, err, ERR);
      if (!file) throw new Error(read(err));
    } else if (request === "finish") {
      x.tinyasr_file_finish(file);
      drain(words);
      close();
    } else {
      for (let from = 0; from < request.length; from += CHUNK) {
        const part = request.subarray(from, from + CHUNK);
        withBytes(new Uint8Array(part.buffer, part.byteOffset, part.byteLength), (at) => x.tinyasr_file_push(file, at, part.length));
        drain(words);
      }
    }
    return words;
  };
}

let engine: ReturnType<typeof createEngine> | null = null;

// 화면은 답을 받은 뒤에 다음 것을 보낸다.
scope.onmessage = async ({ data: request }) => {
  try {
    engine ??= createEngine();
    const run = await engine;
    scope.postMessage({ type: "heard", words: run(request) });
    if (request !== "finish") return;
    for (const key of await caches.keys().catch(() => [])) {
      if (key.startsWith(STT_CACHE_PREFIX) && key !== STT_CACHE) void caches.delete(key);
    }
  } catch (e) {
    engine = null;
    scope.postMessage({ type: "error", reason: e instanceof DownloadError ? "download" : "engine", detail: String(e) });
  }
};
