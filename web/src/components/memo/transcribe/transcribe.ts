// 본문의 녹음·오디오를 글로 바꿔 바로 아랫줄에 넣는다. 일은 worker.ts 가 하고, 여기서는 순서와 단추, 넣을 자리를 맡는다.
import type { EditorView } from "@codemirror/view";
import { keepAwake } from "@/lib/keepAwake";
import { offlineStore } from "@/lib/offlineStore";
import { getMemoEditorContext } from "../editorContext";
import { PART_SECONDS, splitAudio } from "./split";
import { appendWords, tidy, type Word } from "./words";
import type { WorkerReply, WorkerRequest } from "./worker";

type Job =
  | { phase: "waiting" }
  | { phase: "download"; got: number; total: number }
  | { phase: "work"; ratio: number }
  /** 글은 나왔는데 그 사이 다른 노트로 갔다. 녹음이 다시 보일 때 넣는다. */
  | { phase: "ready"; text: string }
  /** 전에 하다 만 것이 이 기기에 있다. */
  | { phase: "paused"; ratio: number }
  | { phase: "failed"; label: string; detail: string };

const RATE = 16000;
/** 모델이 메모리를 100MB 넘게 쓰므로, 한동안 안 쓰면 일꾼을 내보낸다. */
const IDLE_MS = 60_000;
const jobs = new Map<string, Job>();

class Failure extends Error {
  constructor(readonly label: string, detail: string) {
    super(detail);
  }
}

function labelOf(job: Job | undefined): string {
  switch (job?.phase) {
    case undefined:
      return "글로 바꾸기";
    case "waiting":
      return "기다리는 중";
    case "download":
      return `받는 중 ${Math.round(job.got / 1e6)}/${Math.round(job.total / 1e6)}MB`;
    case "work":
      return `바꾸는 중 ${Math.round(job.ratio * 100)}%`;
    case "ready":
      return "글 넣기";
    case "paused":
      return `이어서 바꾸기 ${Math.round(job.ratio * 100)}%`;
    case "failed":
      return `${job.label} · 다시`;
  }
}

function paint(button: HTMLButtonElement, job: Job | undefined): void {
  button.textContent = labelOf(job);
  button.disabled = job?.phase === "waiting" || job?.phase === "download" || job?.phase === "work";
  button.title = job?.phase === "failed" ? job.detail : "녹음을 글로 바꿔 아랫줄에 넣기. 소리는 이 기기 밖으로 나가지 않습니다.";
}

function setJob(id: string, job: Job | undefined): void {
  if (job) jobs.set(id, job);
  else jobs.delete(id);
  for (const button of document.querySelectorAll<HTMLButtonElement>(".memo-transcribe")) {
    if (button.dataset.attachment === id) paint(button, job);
  }
}

/** 나온 글을 녹음 아랫줄에 넣는다. 이 화면에 그 녹음이 없으면 그대로 둔다. */
function insertReady(view: EditorView, id: string): void {
  const job = jobs.get(id);
  if (job?.phase !== "ready" || !view.dom.isConnected) return;
  // 한글을 조합하는 중에 본문을 바꾸면 글자가 끊긴다.
  if (view.composing) {
    window.setTimeout(() => insertReady(view, id), 300);
    return;
  }
  const { doc } = view.state;
  const at = doc.toString().indexOf(`(attachment://${id})`);
  if (at < 0) return;
  view.dispatch({ changes: { from: doc.lineAt(at).to, insert: `\n${job.text}` } });
  // 링크 미리 보기처럼 고칠 수 없는 화면은 바뀌지 않는다. 그때는 글을 들고 있는다.
  if (view.state.doc !== doc) {
    setJob(id, undefined);
    void forget(id);
  }
}

async function decode(bytes: Uint8Array<ArrayBuffer>): Promise<Float32Array<ArrayBuffer>> {
  const context = new OfflineAudioContext(1, 1, RATE);
  const audio = await context.decodeAudioData(bytes.buffer);
  const mixed = audio.getChannelData(0).slice();
  for (let channel = 1; channel < audio.numberOfChannels; channel += 1) {
    const other = audio.getChannelData(channel);
    for (let i = 0; i < mixed.length; i += 1) mixed[i] += other[i];
  }
  if (audio.numberOfChannels > 1) for (let i = 0; i < mixed.length; i += 1) mixed[i] /= audio.numberOfChannels;
  return mixed;
}

let worker: Worker | null = null;
let idleTimer = 0;

function dropWorker(): void {
  worker?.terminate();
  worker = null;
}

/** 일꾼에게 하나를 시키고 그동안 나온 낱말을 받는다. */
function ask(request: WorkerRequest, onReply: (reply: WorkerReply) => void): Promise<Word[]> {
  worker ??= new Worker(new URL("./worker.ts", import.meta.url));
  const current = worker;
  return new Promise<Word[]>((resolve, reject) => {
    const broken = (detail: string) => {
      dropWorker();
      reject(new Failure("바꾸지 못함", detail));
    };
    current.onerror = (ev) => {
      ev.preventDefault();
      broken(ev.message || "음성 인식을 시작하지 못했습니다.");
    };
    current.onmessage = ({ data }: MessageEvent<WorkerReply>) => {
      if (data.type === "heard") resolve(data.words);
      else if (data.type !== "error") onReply(data);
      else if (data.reason === "download") reject(new Failure("받지 못함", "인터넷에 연결되어 있는지 확인해 주세요. 처음 한 번은 연결이 필요합니다."));
      else broken(data.detail);
    };
    current.postMessage(request, typeof request === "string" ? [] : [request.buffer]);
  });
}

// ---------- 하다 만 것 ----------

/** 여기까지의 글과, 다음에 들을 곳(조각 번호와 그 안에서 지나간 소리의 수). */
type Checkpoint = { text: string; part: number; skip: number; ratio: number };

/** 기기 보관소에 두는 이름. 노트 글이 들어 있어 잠근 폴더의 것은 두지 않는다. */
export const CHECKPOINT = "stt:";
const START: Checkpoint = { text: "", part: 0, skip: 0, ratio: 0 };
const checkpoints = new Map<string, Checkpoint>();

export async function forget(id: string): Promise<void> {
  checkpoints.delete(id);
  await offlineStore.deleteKv(CHECKPOINT + id);
}

/** 소리를 조각마다 풀어 차례로 들려준다. 조각이 끝날 때마다 keep 을 부른다. */
async function recognize(id: string, blob: Blob, from: Checkpoint, keep: (point: Checkpoint) => Promise<void>): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let parts = splitAudio(bytes);
  if (!parts && from !== START) from = START;
  const unreadable = (e: unknown) => {
    throw new Failure("읽지 못함", `이 기기가 읽지 못하는 소리 형식입니다. (${e})`);
  };
  let first: Float32Array<ArrayBuffer> | null = null;
  if (parts && from.part < parts.count) first = await decode(parts.part(from.part)).catch(() => null);
  if (!first && !(parts && from.part >= parts.count)) {
    parts = null;
    from = START;
    first = await decode(bytes).catch(unreadable);
  }
  const count = parts?.count ?? 1;
  let { text } = from;
  /** 이번에 들은 소리에서 조각마다의 시작 */
  const starts: { part: number; at: number }[] = [];
  let heard = 0;
  let resume = from;
  let total = count * PART_SECONDS;
  const before = from.part * PART_SECONDS + from.skip / RATE;
  let ratio = from.ratio;
  const onReply = (reply: WorkerReply) => {
    if (reply.type === "download") setJob(id, { phase: "download", got: reply.got, total: reply.total });
    if (reply.type !== "work") return;
    ratio = Math.min(1, (before + reply.seconds) / total);
    setJob(id, { phase: "work", ratio });
  };
  if (from.part < count) await ask("start", onReply);
  setJob(id, { phase: "work", ratio });
  for (let part = from.part; part < count; part += 1) {
    let pcm = first ?? (await decode(parts!.part(part)).catch(unreadable))!;
    first = null;
    starts.push({ part, at: heard });
    if (part === from.part) {
      starts[0].at = -from.skip;
      pcm = pcm.subarray(from.skip);
    }
    heard += pcm.length;
    total = before + heard / RATE + (count - 1 - part) * PART_SECONDS;
    const words = await ask(pcm, onReply);
    text = appendWords(text, words);
    if (words.length) {
      // 뒤를 더 들어야 정해지는 낱말은 아직 안 나왔으므로, 나온 마지막 낱말의 끝부터 다시 듣는다.
      const at = Math.round(Math.max(...words.map((word) => word.end)) * RATE);
      const inside = starts.findLast((start) => start.at <= at) ?? starts[0];
      resume = { text, part: inside.part, skip: at - inside.at, ratio: Math.min(1, (before + at / RATE) / total) };
    }
    if (part + 1 < count) await keep(resume);
  }
  if (from.part < count) text = appendWords(text, await ask("finish", onReply));
  await keep({ text, part: count, skip: 0, ratio: 1 });
  return tidy(text);
}

/** 한 번에 하나씩 바꾼다. */
let queue: Promise<void> = Promise.resolve();

/** file: 방금 녹음한 것처럼 이미 손에 있는 소리. 없으면 불러온다. */
export function transcribe(view: EditorView, id: string, file?: Blob): void {
  const before = jobs.get(id);
  if (before?.phase === "ready") return insertReady(view, id);
  if (before && before.phase !== "failed" && before.phase !== "paused") return;
  const context = getMemoEditorContext(view);
  const noteId = context?.noteId?.();
  const load = file ?? context?.loadFile(id).catch(() => null);
  setJob(id, { phase: "waiting" });
  queue = queue.then(async () => {
    const release = keepAwake("transcribe");
    window.clearTimeout(idleTimer);
    try {
      const blob = await load;
      if (!blob) throw new Failure("녹음 없음", "녹음을 불러오지 못했습니다. 연결을 확인해 주세요.");
      // 기기에 사본이 있는 노트의 것만 적어 둔다. 나머지는 앱이 켜져 있는 동안만 기억한다.
      const storable = !!noteId && !!(await offlineStore.getNote(noteId));
      const from = checkpoints.get(id) ?? (await offlineStore.getKv<Checkpoint>(CHECKPOINT + id)) ?? START;
      const text = await recognize(id, blob, from, async (point) => {
        checkpoints.set(id, point);
        if (storable) await offlineStore.setKv(CHECKPOINT + id, point);
      });
      if (!text) {
        await forget(id);
        throw new Failure("말소리 없음", "녹음에서 말소리를 찾지 못했습니다.");
      }
      setJob(id, { phase: "ready", text });
      insertReady(view, id);
    } catch (e) {
      setJob(id, { phase: "failed", label: e instanceof Failure ? e.label : "바꾸지 못함", detail: e instanceof Error ? e.message : String(e) });
    } finally {
      release();
      idleTimer = window.setTimeout(dropWorker, IDLE_MS);
    }
  });
}

/** 오디오 옆의 「글로 바꾸기」. */
export function transcribeButton(view: EditorView, id: string): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className =
    "memo-transcribe print:hidden shrink-0 whitespace-nowrap rounded border border-ink-900/15 px-2 py-1 text-[12px] text-ink-900/75 enabled:hover:bg-ink-900/5 disabled:opacity-60";
  button.dataset.attachment = id;
  paint(button, jobs.get(id));
  if (!jobs.has(id)) {
    void offlineStore.getKv<Checkpoint>(CHECKPOINT + id).then((point) => {
      if (point && !jobs.has(id)) setJob(id, { phase: "paused", ratio: point.ratio });
    });
  }
  button.addEventListener("mousedown", (ev) => {
    ev.preventDefault();
    ev.stopPropagation();
  });
  button.addEventListener("click", (ev) => {
    ev.preventDefault();
    ev.stopPropagation();
    transcribe(view, id);
  });
  // 그리는 중에는 본문을 바꿀 수 없다.
  if (jobs.get(id)?.phase === "ready") window.setTimeout(() => insertReady(view, id), 0);
  return button;
}
