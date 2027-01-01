// 본문의 녹음·오디오를 글로 바꿔 바로 아랫줄에 넣는다. 일은 worker.ts 가 하고, 여기서는 순서와 단추, 넣을 자리를 맡는다.
import type { EditorView } from "@codemirror/view";
import { getMemoEditorContext } from "../editorContext";
import type { WorkerReply } from "./worker";

type Job =
  | { phase: "waiting" }
  | { phase: "download"; got: number; total: number }
  | { phase: "work"; ratio: number }
  /** 글은 나왔는데 그 사이 다른 노트로 갔다. 녹음이 다시 보일 때 넣는다. */
  | { phase: "ready"; text: string }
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
  if (view.state.doc !== doc) setJob(id, undefined);
}

async function decode(blob: Blob): Promise<Float32Array> {
  const context = new OfflineAudioContext(1, 1, RATE);
  const audio = await context.decodeAudioData(await blob.arrayBuffer());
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

function recognize(id: string, pcm: Float32Array): Promise<string> {
  window.clearTimeout(idleTimer);
  worker ??= new Worker(new URL("./worker.ts", import.meta.url));
  const current = worker;
  return new Promise<string>((resolve, reject) => {
    const broken = (detail: string) => {
      dropWorker();
      reject(new Failure("바꾸지 못함", detail));
    };
    current.onerror = (ev) => {
      ev.preventDefault();
      broken(ev.message || "음성 인식을 시작하지 못했습니다.");
    };
    current.onmessage = ({ data }: MessageEvent<WorkerReply>) => {
      if (data.type === "download") setJob(id, { phase: "download", got: data.got, total: data.total });
      else if (data.type === "work") setJob(id, { phase: "work", ratio: data.ratio });
      else if (data.type === "done") resolve(data.text);
      else if (data.reason === "download") reject(new Failure("받지 못함", "인터넷에 연결되어 있는지 확인해 주세요. 처음 한 번은 연결이 필요합니다."));
      else broken(data.detail);
    };
    current.postMessage(pcm, [pcm.buffer]);
  }).finally(() => {
    idleTimer = window.setTimeout(dropWorker, IDLE_MS);
  });
}

/** 한 번에 하나씩 바꾼다. */
let queue: Promise<void> = Promise.resolve();

export function transcribe(view: EditorView, id: string): void {
  const before = jobs.get(id);
  if (before?.phase === "ready") return insertReady(view, id);
  if (before && before.phase !== "failed") return;
  const load = getMemoEditorContext(view)?.loadFile(id) ?? Promise.resolve(null);
  setJob(id, { phase: "waiting" });
  queue = queue.then(async () => {
    try {
      const blob = await load.catch(() => null);
      if (!blob) throw new Failure("녹음 없음", "녹음을 불러오지 못했습니다. 연결을 확인해 주세요.");
      const pcm = await decode(blob).catch((e) => {
        throw new Failure("읽지 못함", `이 기기가 읽지 못하는 소리 형식입니다. (${e})`);
      });
      const text = await recognize(id, pcm);
      if (!text) throw new Failure("말소리 없음", "녹음에서 말소리를 찾지 못했습니다.");
      setJob(id, { phase: "ready", text });
      insertReady(view, id);
    } catch (e) {
      setJob(id, { phase: "failed", label: e instanceof Failure ? e.label : "바꾸지 못함", detail: e instanceof Error ? e.message : String(e) });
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
