// 앱 바깥(바탕화면 위젯 등)에서 앱의 한 곳을 바로 여는 주소.
//   /memo?note=<노트 id>   그 노트를 연다
//   /memo?today=1          오늘 노트를 연다 (없으면 만든다)
//   /memo?new=1            새 노트를 만든다 (안드로이드 홈 화면 위젯)
// 로그인이 풀려 있으면 로그인 화면이 같은 뒷부분을 들고 있다가 넘겨준다.

export type MemoLink = { noteId: string | null; today: boolean; newNote: boolean };

const NOTE_ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export function parseMemoLink(search: string): MemoLink {
  const params = new URLSearchParams(search);
  const note = params.get("note");
  return { noteId: note && NOTE_ID.test(note) ? note : null, today: params.get("today") === "1", newNote: params.get("new") === "1" };
}

export const noteLink = (noteId: string) => `/memo?note=${noteId}`;
export const TODAY_LINK = "/memo?today=1";

const WIDGET_LOGIN = "?to=widget";

/** 로그인이 필요할 때 갈 주소. 로그인한 뒤 돌아올 곳을 뒤에 붙인다. */
export function loginPath(from: "widget" | "memo", search = ""): string {
  if (from === "widget") return `/login${WIDGET_LOGIN}`;
  const link = parseMemoLink(search);
  if (link.noteId) return `/login?note=${link.noteId}`;
  if (link.today) return "/login?today=1";
  return link.newNote ? "/login?new=1" : "/login";
}

/** 로그인한 뒤 갈 곳. 정해 둔 화면 밖으로는 보내지 않는다. */
export function afterLoginPath(search: string): string {
  if (search === WIDGET_LOGIN) return "/widget";
  const link = parseMemoLink(search);
  if (link.noteId) return noteLink(link.noteId);
  if (link.today) return TODAY_LINK;
  return link.newNote ? "/memo?new=1" : "/memo";
}
