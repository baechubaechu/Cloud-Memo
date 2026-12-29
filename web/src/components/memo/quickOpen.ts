// 이름으로 노트 찾기 (React·DOM 없음): 최근에 연 노트, 찾는 규칙과 순서.

export type QuickNote = { id: string; title: string; path: string; updated_at: string };

const RECENT_KEY = "cloud_memo_recent";
const MAX_RECENT = 50;
const MAX_SHOWN = 50;

/** 이 기기에서 최근에 연 노트 id. 제목은 기기에 남기지 않는다. */
export function readRecent(): string[] {
  try {
    const value: unknown = JSON.parse(window.localStorage.getItem(RECENT_KEY) ?? "[]");
    return Array.isArray(value) ? value.filter((id): id is string => typeof id === "string") : [];
  } catch {
    return [];
  }
}

export function rememberRecent(id: string): void {
  try {
    window.localStorage.setItem(RECENT_KEY, JSON.stringify([id, ...readRecent().filter((item) => item !== id)].slice(0, MAX_RECENT)));
  } catch {
    /* 저장소를 못 쓰면 고친 순서로만 보인다 */
  }
}

export function clearRecent(): void {
  try {
    window.localStorage.removeItem(RECENT_KEY);
  } catch {
    /* noop */
  }
}

const INITIALS = "ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ";

function normal(text: string): string {
  return text.normalize("NFC").toLowerCase().trim();
}

/** 띄어쓰기와 문장부호를 뺀 글. `1228` 로 `2026-12-28` 을 찾는다. */
function compact(text: string): string {
  return text.replace(/[^\p{L}\p{N}]/gu, "");
}

/** 한글을 첫 자음으로 바꾼 글. */
function initials(text: string): string {
  return Array.from(text, (ch) => {
    const at = ch.charCodeAt(0) - 0xac00;
    return at >= 0 && at < 11172 ? INITIALS[Math.floor(at / 588)] : ch;
  }).join("");
}

/** 잘 맞을수록 작은 수. 맞지 않으면 null. */
function rank(note: QuickNote, wanted: string): number | null {
  const title = normal(note.title);
  if (title === wanted) return 0;
  if (title.startsWith(wanted)) return 1;
  if (title.includes(wanted)) return 2;
  const short = compact(wanted);
  if (short && compact(title).includes(short)) return 3;
  if (/^[ㄱ-ㅎ]+$/.test(short) && initials(compact(title)).includes(short)) return 3;
  const words = wanted.split(/\s+/);
  if (words.every((word) => title.includes(word))) return 4;
  const whole = `${normal(note.path)}/${title}`;
  return words.every((word) => whole.includes(word)) ? 5 : null;
}

/**
 * 찾은 노트와, 새로 만들 이름(같은 제목의 노트가 있으면 null). 아무것도 적지 않으면 최근에 연 노트부터
 * 보이고 지금 보고 있는 노트는 뺀다.
 */
export function quickOpenResults(
  notes: QuickNote[], query: string, recent: string[], currentId: string | undefined,
): { found: QuickNote[]; create: string | null } {
  const wanted = normal(query);
  const order = new Map(recent.map((id, i) => [id, i]));
  const byRecent = (a: QuickNote, b: QuickNote) =>
    (order.get(a.id) ?? Infinity) - (order.get(b.id) ?? Infinity) || b.updated_at.localeCompare(a.updated_at);
  // Infinity - Infinity 는 NaN 이라 거짓으로 넘어가 수정 시각으로 정한다.
  if (!wanted) return { found: notes.filter((note) => note.id !== currentId).sort(byRecent).slice(0, MAX_SHOWN), create: null };
  const ranked = notes.flatMap((note) => {
    const score = rank(note, wanted);
    return score === null ? [] : [{ note, score }];
  });
  ranked.sort((a, b) => a.score - b.score || byRecent(a.note, b.note));
  return {
    found: ranked.slice(0, MAX_SHOWN).map((item) => item.note),
    create: ranked.some((item) => item.score === 0) ? null : query.normalize("NFC").trim(),
  };
}
