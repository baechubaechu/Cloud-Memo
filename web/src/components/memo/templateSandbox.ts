// 템플릿을 앱과 분리된 곳에서 실행한다.
//
// 템플릿에는 자바스크립트를 자유롭게 쓸 수 있으므로, 출처가 없는(sandbox) iframe 안의 워커에서
// 돌린다. 그 안에서는 로그인 토큰·기기 보관소·쿠키가 보이지 않고 CSP 로 네트워크도 막혀 있어,
// 할 수 있는 일은 아래 TemplateHost 에 적힌 부탁뿐이다. 끝없이 도는 코드는 시간이 지나면 끊는다.

export type TemplatePromptRequest = { text: string; value: string; multiline: boolean };
export type TemplatePickRequest = { text: string; items: string[]; multiple: boolean };

export type TemplateHost = {
  /** 제목 양식을 채운 결과로 실제로 쓸 제목을 정한다 (중복이면 번호). */
  uniqueTitle: (title: string) => string | Promise<string>;
  exists: (link: string) => boolean | Promise<boolean>;
  include: (link: string) => Promise<{ kind: "template" | "note"; content: string } | null>;
  /** 건너뛰면 null. 템플릿 전체를 그만두려면 TemplateCancelled 를 던진다. */
  prompt: (request: TemplatePromptRequest) => Promise<string | null>;
  pick: (request: TemplatePickRequest) => Promise<number[] | null>;
  clipboard: () => Promise<string>;
};

export type TemplateInput = {
  /** insert 에서는 노트를 옮기거나 이름을 바꿀 수 없다. */
  mode: "create" | "insert";
  /** null 이면 title 을 그대로 쓴다. */
  titleTemplate: string | null;
  title: string;
  content: string;
  /** 최상위부터의 폴더 이름. */
  folder: string[];
  noteContent: string;
  selection: string;
  tags: string[];
  createdAt: number;
  updatedAt: number;
  now: number;
};

export type TemplateResult = {
  title: string;
  /** tp.file.move 로 정한 폴더. 옮기지 않았으면 null. */
  folder: string[] | null;
  content: string;
  /** content 안에서 커서를 둘 자리. */
  cursor: number | null;
  usedSelection: boolean;
};

/** 사용자에게 그대로 보여 줄 템플릿 오류. */
export class TemplateError extends Error {}
/** 사용자가 입력창에서 템플릿을 그만뒀다. */
export class TemplateCancelled extends Error {}

const RUN_LIMIT_MS = 10_000;

const FRAME = `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' blob:; worker-src blob:"><script>
onmessage = (event) => {
  const fail = (reason) => parent.postMessage({ templateWorkerFailed: String(reason) }, "*");
  try {
    const worker = new Worker(URL.createObjectURL(new Blob([event.data.source], { type: "text/javascript" })));
    worker.onerror = (error) => fail(error.message || "worker");
    worker.postMessage(event.data.input, [event.ports[0]]);
  } catch (error) { fail(error); }
};
</script>`;

let sourcePromise: Promise<string> | null = null;
function loadSource(): Promise<string> {
  sourcePromise ??= Promise.all([
    import("!!../../../rawLoader.cjs!moment/min/moment.min.js"),
    import("!!../../../rawLoader.cjs!moment/locale/ko.js"),
    import("!!../../../rawLoader.cjs!./templateRuntime.js"),
  ]).then((parts) => parts.map((part) => part.default).join("\n;\n"))
    .catch((error) => { sourcePromise = null; throw error; });
  return sourcePromise;
}

export async function renderTemplate(input: TemplateInput, host: TemplateHost): Promise<TemplateResult> {
  if (!/<%|\{\{/.test(`${input.titleTemplate ?? ""}\n${input.content}`)) {
    const title = input.titleTemplate === null ? input.title : await host.uniqueTitle(input.titleTemplate.trim());
    return { title, folder: null, content: input.content.replace(/\r\n?/g, "\n"), cursor: null, usedSelection: false };
  }
  const source = await loadSource();
  const frame = document.createElement("iframe");
  frame.setAttribute("sandbox", "allow-scripts");
  frame.hidden = true;
  frame.srcdoc = FRAME;
  const { port1, port2 } = new MessageChannel();

  let timer = 0;
  let onFrameMessage: (event: MessageEvent) => void = () => {};
  try {
    return await new Promise<TemplateResult>((resolve, reject) => {
      // 사용자의 입력을 기다리는 동안은 시간을 재지 않는다.
      let openCalls = 0;
      const watch = () => {
        window.clearTimeout(timer);
        if (openCalls > 0) return;
        timer = window.setTimeout(
          () => reject(new TemplateError("템플릿 실행이 10초 안에 끝나지 않아 멈췄습니다. 끝나지 않는 반복이 있는지 확인해 주세요.")),
          RUN_LIMIT_MS,
        );
      };
      const answer = (method: string, args: unknown[]): unknown => {
        switch (method) {
          case "uniqueTitle": return host.uniqueTitle(String(args[0]));
          case "exists": return host.exists(String(args[0]));
          case "include": return host.include(String(args[0]));
          case "prompt": return host.prompt(args[0] as TemplatePromptRequest);
          case "pick": return host.pick(args[0] as TemplatePickRequest);
          case "clipboard": return host.clipboard();
          default: throw new TemplateError(`알 수 없는 템플릿 요청: ${method}`);
        }
      };
      port1.onmessage = async ({ data }) => {
        if (data.type === "done") return resolve(data.result as TemplateResult);
        if (data.type === "error") return reject(new TemplateError(data.message));
        if (data.type !== "call") return;
        openCalls += 1;
        watch();
        try {
          const value = await answer(data.method, data.args);
          openCalls -= 1;
          watch();
          port1.postMessage({ id: data.id, value });
        } catch (error) {
          reject(error);
        }
      };
      onFrameMessage = (event) => {
        if (event.source === frame.contentWindow && event.data?.templateWorkerFailed) {
          reject(new TemplateError(`템플릿 실행기를 시작하지 못했습니다: ${event.data.templateWorkerFailed}`));
        }
      };
      window.addEventListener("message", onFrameMessage);
      frame.onload = () => {
        frame.onload = null;
        frame.contentWindow?.postMessage({ source, input }, "*", [port2]);
        watch();
      };
      document.body.appendChild(frame);
    });
  } finally {
    window.clearTimeout(timer);
    window.removeEventListener("message", onFrameMessage);
    port1.close();
    frame.remove();
  }
}
