// 템플릿 실행기. 옵시디언 Templater 문법(`<% %>`, `<%* %>`, `tp.*`)과 코어 템플릿 변수
// (`{{date:YYYY-MM-DD}}`)를 해석한다.
//
// 이 파일은 앱 번들에 섞이지 않는다. templateSandbox.ts 가 원문 그대로 읽어서 앱과 분리된
// 워커 안에서 실행한다 — 템플릿의 자바스크립트가 로그인 토큰·노트 저장소·네트워크에 닿지
// 못하게 하기 위해서다. 그래서 import 를 쓰지 않고, 앱에 부탁할 일은 전부 call() 로 보낸다.

/**
 * @param {any} moment
 * @param {(method: string, ...args: any[]) => Promise<any>} call 앱에 부탁하는 함수
 */
function createTemplateRunner(moment, call) {
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
  const MAX_INCLUDE_DEPTH = 10;
  // 결과 글 안에 잠깐 끼워 두는 표시. 마지막에 전부 걷어 낸다.
  const MARK = /\uE000([cp]):(\d+)\uE001/;

  class TemplateError extends Error {}

  // ---------- 해석 ----------

  function parse(source) {
    const segments = [];
    const tag = /<%([-_]?)([*+]?)([\s\S]*?)([-_]?)%>/g;
    let last = 0;
    let trimNext = "";
    let match;
    const pushText = (text, trimEnd) => {
      if (trimNext === "_") text = text.trimStart();
      else if (trimNext === "-") text = text.replace(/^\n/, "");
      if (trimEnd === "_") text = text.trimEnd();
      else if (trimEnd === "-") text = text.replace(/\n$/, "");
      if (text) segments.push({ type: "text", text });
    };
    while ((match = tag.exec(source))) {
      pushText(source.slice(last, match.index), match[1]);
      segments.push({ type: match[2] === "*" ? "exec" : "expr", code: match[3].trim() });
      trimNext = match[4];
      last = tag.lastIndex;
    }
    const rest = source.slice(last);
    if (rest.includes("<%")) throw new TemplateError("`<%` 를 닫는 `%>` 가 없습니다.");
    pushText(rest, "");
    return segments;
  }

  function shorten(code) {
    const line = code.replace(/\s+/g, " ");
    return line.length > 60 ? `${line.slice(0, 60)}…` : line;
  }

  function compile(segments) {
    let body = "";
    segments.forEach((segment, index) => {
      if (segment.type === "text") {
        body += `tR += __vars(${JSON.stringify(segment.text)});\n`;
      } else if (segment.type === "exec") {
        body += `__at(${index});\n${segment.code}\n`;
      } else if (segment.code) {
        const code = segment.code.replace(/;+$/, "");
        try {
          new AsyncFunction(`return (\n${code}\n);`);
        } catch (error) {
          throw new TemplateError(`\`${shorten(segment.code)}\` 의 문법이 잘못되었습니다: ${error.message}`);
        }
        body += `__at(${index});\ntR += __text(\n${code}\n);\n`;
      }
    });
    try {
      // 코드가 중간에 return 해도 그때까지 만든 글은 남긴다.
      return new AsyncFunction("tp", "moment", "__vars", "__text", "__at", "__done",
        `let tR = "";\ntry {\n${body}\n} finally { __done(tR); }`);
    } catch (error) {
      throw new TemplateError(`\`<%* %>\` 코드의 문법이 잘못되었습니다: ${error.message}`);
    }
  }

  // ---------- 실행 ----------

  /**
   * @param {any} input templateSandbox.ts 의 TemplateInput
   */
  return async function run(input) {
    moment.now = () => input.now;
    const state = { title: input.title, folder: input.folder, moved: false, usedSelection: false };
    const promises = [];
    const cursors = [];
    let depth = 0;

    /** 없는 기능을 쓰면 "undefined is not a function" 대신 무엇이 없는지 알려 준다. */
    const guard = (name, target) => new Proxy(target, {
      get(object, key) {
        if (key in object || typeof key === "symbol" || key === "then" || key === "toJSON") return object[key];
        throw new TemplateError(`\`${name}.${key}\` 은(는) 지원하지 않는 기능입니다.`);
      },
    });

    const toText = (value) => {
      if (value == null) return "";
      if (typeof value.then === "function") {
        // await 를 빠뜨렸거나 콜백 안이라 기다릴 수 없는 값은 자리만 잡아 두고 끝에서 채운다.
        value.then(() => {}, () => {});
        promises.push(value);
        return `\uE000p:${promises.length - 1}\uE001`;
      }
      return String(value);
    };

    const shifted = (date, offset) => {
      if (offset == null || offset === 0 || offset === "") return date;
      return date.add(typeof offset === "number" ? moment.duration(offset, "days") : moment.duration(offset));
    };
    const reference = (value, format) => {
      if (value == null) return moment();
      const date = format ? moment(value, format) : moment(value);
      if (!date.isValid()) throw new TemplateError(`'${value}' 을(를) 날짜로 읽을 수 없습니다.`);
      return date;
    };
    const day = (format = "YYYY-MM-DD", offset, from, fromFormat) =>
      shifted(reference(from, fromFormat), offset).format(format);

    /** `{{date}}`, `{{date+1d:M월 D일}}`, `{{time:HH시}}`, `{{title}}` 등. 모르는 이름은 그대로 둔다. */
    const variables = (text) => text.replace(
      /\{\{\s*(title|(?:date|time|yesterday|tomorrow)(?:\s*([+-]\s*\d+)\s*([dwMyhm]?))?(?:\s*:([^{}]+))?)\s*\}\}/g,
      (_whole, body, amount, unit, format) => {
        if (body === "title") return state.title;
        const name = body.match(/^[a-z]+/)[0];
        const date = moment();
        if (name === "yesterday") date.subtract(1, "day");
        if (name === "tomorrow") date.add(1, "day");
        if (amount) date.add(Number(amount.replace(/\s/g, "")), unit || (name === "time" ? "h" : "d"));
        return date.format(format ? format.trim() : name === "time" ? "HH:mm" : "YYYY-MM-DD");
      },
    );

    const requireNewNote = (name) => {
      if (input.mode !== "create") {
        throw new TemplateError(`\`${name}\` 은(는) 새 노트를 만들 때만 쓸 수 있습니다.`);
      }
    };
    const cleanPath = (path) => String(path).replace(/\\/g, "/").replace(/\.md$/i, "").split("/").map((part) => part.trim()).filter(Boolean);
    const cleanLink = (link) => String(link).trim().replace(/^!?\[\[/, "").replace(/\]\]$/, "").split("|")[0].replace(/\.md$/i, "").trim();
    const labels = (textItems, items) => {
      const values = items ?? (Array.isArray(textItems) ? textItems : []);
      const texts = typeof textItems === "function" ? values.map((item) => textItems(item)) : textItems;
      return { values, texts: Array.from(texts ?? [], String) };
    };
    const cancelled = (throwOnCancel) => {
      if (throwOnCancel) throw new TemplateError("입력을 건너뛰어 템플릿을 멈췄습니다.");
      return null;
    };

    const tp = guard("tp", {
      date: guard("tp.date", {
        now: day,
        tomorrow: (format) => day(format, 1),
        yesterday: (format) => day(format, -1),
        weekday: (format = "YYYY-MM-DD", weekday = 0, from, fromFormat) =>
          reference(from, fromFormat).weekday(weekday).format(format),
      }),
      file: guard("tp.file", {
        get title() { return state.title; },
        get content() { return input.noteContent; },
        get tags() { return input.tags.map((name) => `#${name}`); },
        folder: (absolute = false) => (absolute ? state.folder.join("/") : state.folder[state.folder.length - 1] ?? ""),
        path: () => [...state.folder, state.title].join("/"),
        creation_date: (format = "YYYY-MM-DD HH:mm") => moment(input.createdAt).format(format),
        last_modified_date: (format = "YYYY-MM-DD HH:mm") => moment(input.updatedAt).format(format),
        cursor: (order) => {
          cursors.push(Number(order ?? 0) || 0);
          return `\uE000c:${cursors.length - 1}\uE001`;
        },
        selection: () => { state.usedSelection = true; return input.selection; },
        exists: async (path) => (await call("exists", cleanLink(path))) === true,
        include: async (link) => {
          const found = await call("include", cleanLink(link));
          if (!found) throw new TemplateError(`'${cleanLink(link)}' 템플릿이나 노트를 찾을 수 없습니다.`);
          // 노트 본문은 글로만 넣는다. 코드는 템플릿에 적힌 것만 실행한다.
          return found.kind === "template" ? render(found.content) : found.content;
        },
        rename: async (title) => { requireNewNote("tp.file.rename"); state.title = String(title).trim(); return ""; },
        move: async (path) => {
          requireNewNote("tp.file.move");
          const parts = cleanPath(path);
          if (!/[\\/]\s*$/.test(String(path)) && parts.length) state.title = parts.pop();
          state.folder = parts;
          state.moved = true;
          return "";
        },
      }),
      system: guard("tp.system", {
        prompt: async (text = "", value = "", throwOnCancel = false, multiline = false) =>
          (await call("prompt", { text: String(text ?? ""), value: String(value ?? ""), multiline: !!multiline })) ?? cancelled(throwOnCancel),
        suggester: async (textItems, items, throwOnCancel = false, placeholder = "") => {
          const { values, texts } = labels(textItems, items);
          const picked = await call("pick", { items: texts, text: String(placeholder ?? ""), multiple: false });
          return picked ? values[picked[0]] : cancelled(throwOnCancel);
        },
        multi_suggester: async (textItems, items, throwOnCancel = false, title = "") => {
          const { values, texts } = labels(textItems, items);
          const picked = await call("pick", { items: texts, text: String(title ?? ""), multiple: true });
          return picked ? picked.map((index) => values[index]) : cancelled(throwOnCancel);
        },
        clipboard: () => call("clipboard"),
      }),
    });

    async function render(source) {
      if (depth >= MAX_INCLUDE_DEPTH) throw new TemplateError("템플릿이 서로를 끝없이 불러옵니다.");
      depth += 1;
      const segments = parse(source.replace(/\r\n?/g, "\n"));
      const execute = compile(segments);
      let output = "";
      let at = -1;
      try {
        await execute(tp, moment, variables, toText, (index) => { at = index; }, (text) => { output = String(text ?? ""); });
      } catch (error) {
        if (error instanceof TemplateError) throw error;
        const where = at >= 0 ? `\`${shorten(segments[at].code)}\` 실행 중 오류: ` : "";
        throw new TemplateError(`${where}${error?.message ?? error}`);
      } finally {
        depth -= 1;
      }
      return output;
    }

    /** 표시를 걷어 낸다. 기다리던 값은 채우고, 커서는 번호가 가장 작은 첫 자리를 돌려준다. */
    async function settle(text) {
      let output = "";
      let rest = text;
      let cursor = null;
      let best = Infinity;
      let match;
      while ((match = MARK.exec(rest))) {
        output += rest.slice(0, match.index);
        rest = rest.slice(match.index + match[0].length);
        if (match[1] === "p") {
          rest = toText(await promises[Number(match[2])]) + rest;
        } else if (cursors[Number(match[2])] < best) {
          best = cursors[Number(match[2])];
          cursor = output.length;
        }
      }
      return { text: output + rest, cursor };
    }

    if (input.titleTemplate != null) {
      const { text } = await settle(await render(input.titleTemplate));
      state.title = await call("uniqueTitle", text.replace(/\s+/g, " ").trim());
    }
    const { text: content, cursor } = await settle((await render(input.content)).replace(/\r\n?/g, "\n"));
    return {
      title: state.title,
      folder: state.moved ? state.folder : null,
      content,
      cursor,
      usedSelection: state.usedSelection,
    };
  };
}

// ---------- 워커 연결 ----------

if (typeof importScripts === "function") {
  self.onmessage = async (event) => {
    const port = event.ports[0];
    const waiting = new Map();
    let nextId = 0;
    const call = (method, ...args) => new Promise((resolve, reject) => {
      nextId += 1;
      waiting.set(nextId, { resolve, reject });
      port.postMessage({ type: "call", id: nextId, method, args });
    });
    port.onmessage = ({ data }) => {
      const pending = waiting.get(data.id);
      waiting.delete(data.id);
      if (data.error) pending?.reject(new Error(data.error));
      else pending?.resolve(data.value);
    };
    try {
      const result = await createTemplateRunner(self.moment, call)(event.data);
      port.postMessage({ type: "done", result });
    } catch (error) {
      port.postMessage({ type: "error", message: String(error?.message ?? error) });
    }
  };
}
