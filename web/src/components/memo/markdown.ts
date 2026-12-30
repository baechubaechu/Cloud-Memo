/**
 * 본문 안에서 사용하는 첨부 마커 포맷.
 *
 *   이미지:  `![${name}](attachment://${id})`
 *   오디오:  `![audio:${name}](attachment://${id})`     (alt 가 audio: 로 시작)
 *   파일:    `[${name}](attachment://${id})`
 *
 * id 는 attachments 테이블의 UUID. 본문에는 텍스트만 저장되고,
 * 렌더 시점에 editor 모듈이 인증 토큰을 사용해 실제 미디어로 교체한다.
 */
export type AttachmentMarkerKind = "image" | "audio" | "file";
export type AttachmentImageAlign = "left" | "center" | "right";
export type AttachmentMarker = {
  kind: AttachmentMarkerKind;
  id: string;
  /** 사용자에게 보여줄 라벨 (alt 또는 link text). */
  label: string;
  /** 이미지 블록 렌더 폭(px). 기존 마커에는 없을 수 있다. */
  width?: number;
  /** 이미지 블록 정렬. 기존 마커에는 없을 수 있다. */
  align?: AttachmentImageAlign;
};

const ATTACHMENT_URL = /attachment:\/\/([0-9a-fA-F-]{8,})/;
const IMAGE_LINE_RE = /^!\[([^\]]*)\]\(attachment:\/\/([0-9a-fA-F-]{8,})\)\s*$/;
const FILE_LINE_RE = /^\[([^\]]*)\]\(attachment:\/\/([0-9a-fA-F-]{8,})\)\s*$/;

function parseImageAlt(alt: string): Pick<AttachmentMarker, "label" | "width" | "align"> {
  const parts = alt.split("|");
  const labelParts = [parts[0] || ""];
  let width: number | undefined;
  let align: AttachmentImageAlign | undefined;
  for (const part of parts.slice(1)) {
    const trimmed = part.trim();
    const widthMatch = trimmed.match(/^w=(\d{2,4})$/);
    if (widthMatch) {
      const next = Number(widthMatch[1]);
      if (Number.isFinite(next)) width = Math.min(1200, Math.max(80, next));
      continue;
    }
    const alignMatch = trimmed.match(/^align=(left|center|right)$/);
    if (alignMatch) {
      align = alignMatch[1] as AttachmentImageAlign;
      continue;
    }
    labelParts.push(part);
  }
  return { label: labelParts.join("|").trim(), width, align };
}

export function serializeAttachmentMarker(m: AttachmentMarker): string {
  const safeLabel = m.label.replaceAll("]", "").replaceAll("[", "").replaceAll("\n", " ");
  if (m.kind === "image") {
    const meta: string[] = [];
    if (m.width) meta.push(`w=${Math.min(1200, Math.max(80, Math.round(m.width)))}`);
    if (m.align) meta.push(`align=${m.align}`);
    const alt = [safeLabel, ...meta].filter(Boolean).join("|");
    return `![${alt}](attachment://${m.id})`;
  }
  if (m.kind === "audio") return `![audio:${safeLabel}](attachment://${m.id})`;
  return `[${safeLabel || "첨부 파일"}](attachment://${m.id})`;
}

export function parseAttachmentLine(line: string): AttachmentMarker | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith("!") && !trimmed.startsWith("[")) return null;
  if (!ATTACHMENT_URL.test(trimmed)) return null;

  const img = trimmed.match(IMAGE_LINE_RE);
  if (img) {
    const alt = img[1] || "";
    const id = img[2];
    if (alt.startsWith("audio:")) {
      return { kind: "audio", id, label: alt.slice("audio:".length).trim() };
    }
    return { kind: "image", id, ...parseImageAlt(alt) };
  }
  const file = trimmed.match(FILE_LINE_RE);
  if (file) {
    return { kind: "file", id: file[2], label: file[1] || "첨부 파일" };
  }
  return null;
}

export type WikilinkRange = {
  from: number;
  to: number;
  title: string;
};

export function parseWikilinks(line: string): WikilinkRange[] {
  const out: WikilinkRange[] = [];
  const re = /\[\[([^\[\]\n]+)\]\]/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(line)) !== null) {
    out.push({
      from: m.index,
      to: m.index + m[0].length,
      title: m[1],
    });
  }
  return out;
}

export type ChecklistLine = {
  checked: boolean;
  text: string;
  /** `[ ]` / `[x]` 내부 상태 문자의 raw offset. */
  stateOffset: number;
  /** 리스트/체크박스 prefix 이후 본문 시작 raw offset. */
  textOffset: number;
};

export function parseChecklistLine(line: string): ChecklistLine | null {
  const m = line.match(/^(\s*[-*]\s+\[)( |x|X)(\]\s+)(.*)$/);
  if (!m) return null;
  return {
    checked: m[2].toLowerCase() === "x",
    text: m[4],
    stateOffset: m[1].length,
    textOffset: m[1].length + m[2].length + m[3].length,
  };
}

export type QuoteLine = {
  /** 줄 시작의 들여쓰기. */
  indent: string;
  /** `> ` 까지 합친 prefix 길이 (raw line 기준). */
  prefixLen: number;
  /** prefix 다음 본문. */
  text: string;
};

/** `> 본문` 또는 `   > 본문` 형태의 인용 줄을 인식한다. `>` 다음 공백 1개 이상 필수. */
export function parseQuoteLine(line: string): QuoteLine | null {
  const m = line.match(/^(\s*)>(\s+)(.*)$/);
  if (!m) return null;
  const indent = m[1] ?? "";
  const space = m[2] ?? " ";
  return {
    indent,
    prefixLen: indent.length + 1 + space.length,
    text: m[3] ?? "",
  };
}

export type ListLine = {
  /** 화면에 보이는 표시: 글머리표는 `•`, 번호는 그대로 `1.`. */
  marker: string;
  /** 들여쓴 단계. 0 이 맨 바깥. */
  depth: number;
  /** 들여쓰기·표시·공백까지 합친 prefix 길이 (raw line 기준). */
  prefixLen: number;
  text: string;
};

/** `- 본문`, `* 본문`, `1. 본문` 과 들여쓴 하위 목록. 체크리스트는 따로 처리한다. */
export function parseListLine(line: string): ListLine | null {
  if (parseChecklistLine(line)) return null;
  const m = line.match(/^([ \t]*)([-*]|\d{1,9}[.)])([ \t]+)(.*)$/);
  if (!m) return null;
  const columns = [...m[1]].reduce((n, ch) => n + (ch === "\t" ? 4 : 1), 0);
  return {
    marker: m[2] === "-" || m[2] === "*" ? "•" : m[2],
    depth: Math.min(8, Math.ceil(columns / 4)),
    prefixLen: m[1].length + m[2].length + m[3].length,
    text: m[4],
  };
}

/** 체크박스의 들여쓴 단계. */
export function checklistDepth(line: string): number {
  return parseListLine(line.replace(/\[[ xX]\]/, "___"))?.depth ?? 0;
}

/** 목록 본문이 시작하는 위치. */
export function listIndent(list: ListLine): string {
  return `${(list.depth + 1) * 1.5}em`;
}

export function headingLevelClass(line: string): string | null {
  const m = line.match(/^(#{1,6})\s+/);
  if (!m) return null;
  const level = Math.min(6, m[1].length);
  if (level === 1) return "cm-heading-l1";
  if (level === 2) return "cm-heading-l2";
  if (level === 3) return "cm-heading-l3";
  return "cm-heading-l4";
}
