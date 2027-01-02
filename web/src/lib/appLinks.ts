// 앱 바깥(바탕화면 위젯 등)에서 앱의 한 곳을 바로 여는 주소.
//   /memo?note=<노트 id>   그 노트를 연다
//   /memo?today=1          오늘 노트를 연다 (없으면 만든다)
//   /memo?new=1            새 노트를 만든다 (안드로이드 홈 화면 위젯)
//   /memo?day=2027-01-05    캘린더를 그날로 연다 (안드로이드 캘린더 위젯)
//   /memo?link=<대상>&from=<노트 id>   그 노트에 적힌 [[대상]] 링크를 누른 것과 같다
// 로그인이 풀려 있으면 로그인 화면이 같은 뒷부분을 들고 있다가 넘겨준다.

/** 노트에 적힌 [[target]] 링크. 이름만 적힌 링크는 적힌 노트의 폴더부터 찾는다. */
export type WrittenLink = { target: string; from: string };
export type MemoLink = { noteId: string | null; today: boolean; newNote: boolean; day: string | null; link: WrittenLink | null };

/** 달력에 있는 날만. 2월 30일 같은 것은 받지 않는다. */
function realDay(value: string | null): string | null {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value) ? value : null;
}

const NOTE_ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export function parseMemoLink(search: string): MemoLink {
  const params = new URLSearchParams(search);
  const id = (name: string) => {
    const value = params.get(name);
    return value && NOTE_ID.test(value) ? value : null;
  };
  const [target, from] = [params.get("link")?.trim(), id("from")];
  return {
    noteId: id("note"),
    today: params.get("today") === "1",
    newNote: params.get("new") === "1",
    day: realDay(params.get("day")),
    link: target && from ? { target, from } : null,
  };
}

export const noteLink = (noteId: string) => `/memo?note=${noteId}`;
export const writtenLink = ({ target, from }: WrittenLink) => `/memo?${new URLSearchParams({ link: target, from })}`;
export const TODAY_LINK = "/memo?today=1";

const WIDGET_LOGIN = "?to=widget";

export const isWidgetLogin = (search: string): boolean => search === WIDGET_LOGIN;

/** 로그인이 필요할 때 갈 주소. 로그인한 뒤 돌아올 곳을 뒤에 붙인다. */
export function loginPath(from: "widget" | "memo", search = ""): string {
  if (from === "widget") return `/login${WIDGET_LOGIN}`;
  const link = parseMemoLink(search);
  if (link.noteId) return `/login?note=${link.noteId}`;
  if (link.today) return "/login?today=1";
  if (link.day) return `/login?day=${link.day}`;
  if (link.link) return writtenLink(link.link).replace("/memo", "/login");
  return link.newNote ? "/login?new=1" : "/login";
}

/** 로그인한 뒤 갈 곳. 정해 둔 화면 밖으로는 보내지 않는다. */
export function afterLoginPath(search: string): string {
  if (isWidgetLogin(search)) return "/widget";
  const link = parseMemoLink(search);
  if (link.noteId) return noteLink(link.noteId);
  if (link.today) return TODAY_LINK;
  if (link.day) return `/memo?day=${link.day}`;
  if (link.link) return writtenLink(link.link);
  return link.newNote ? "/memo?new=1" : "/memo";
}
