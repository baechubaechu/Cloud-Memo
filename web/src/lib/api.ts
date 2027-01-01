import { saveFile } from "@/lib/saveFile";
import type { SearchMatch } from "@/components/memo/searchText";
import { authHeaders, folderUnlockToken } from "./folderUnlock";

// 배포에서는 화면과 API 가 같은 주소다 (Caddy 가 `/api/*` 를 API 로 넘긴다) — 그래서 빌드에
// 주소를 넣지 않아도 되고, 같은 빌드가 어떤 주소로 접속하든 동작한다. 개발(next dev)에서는
// API 가 다른 포트에 떠 있으므로 NEXT_PUBLIC_API_URL 로 알려 준다.
const API_URL = (
  process.env.NEXT_PUBLIC_API_URL ?? (process.env.NODE_ENV === "development" ? "http://localhost:8000" : "")
).replace(/\/$/, "");

export type Me = { id: string; email: string; name: string | null; is_owner: boolean; encrypted: boolean };

export type Account = {
  id: string;
  name: string | null;
  is_owner: boolean;
  created_at: string;
  /** 비밀번호를 정해 들어온 적이 있는지. */
  joined: boolean;
  invite_expires_at: string | null;
  note_count: number;
  upload_bytes: number;
};
export type NewInvite = { account: Account; invite: string };

export type Folder = {
  id: string;
  parent_id: string | null;
  name: string;
  sort_order: number;
  created_at: string;
  updated_at: string;
  deleted_at?: string | null;
  updated_link_note_count?: number | null;
  /** 비밀번호로 잠근 폴더. */
  locked: boolean;
  /** 잠근 폴더이거나 그 하위 폴더. */
  in_locked: boolean;
  /** 폴더째 아카이브에 넣은 폴더. 이 항목이 생기기 전에 기기에 받아 둔 목록에는 없다. */
  archived?: boolean;
};

export type Tag = {
  id: string;
  name: string;
  created_at: string;
  deleted_at?: string | null;
};

export type NoteTemplate = {
  id: string;
  name: string;
  title: string;
  content: string;
  shortcut: string | null;
  target_folder_id: string | null;
  /** 이 폴더들과 하위 폴더에 새 노트를 만들면 이 템플릿을 적용한다. */
  auto_folder_ids: string[];
  /** "오늘 노트 열기" 가 쓰는 템플릿. 한 개만 켜진다. */
  daily: boolean;
  /** 날마다 daily_time 에 오늘 노트를 만들어 둔다. 서버가 만들고, 코드가 든 템플릿은 켜져 있는 앱이나 위젯이 만든다. */
  daily_auto: boolean;
  /** HH:MM */
  daily_time: string;
  /** 지난 데일리 노트에서 못 끝낸 할 일을 오늘 노트에 이어 넣는다. */
  daily_carry: boolean;
  /** 있으면 content 대신 이 노트의 지금 내용을 본문으로 쓴다 (templateSource.ts). */
  content_note_id: string | null;
};
/** 지난 데일리 노트(note_id)에서 이어 넣은 할 일. 거기서 체크하면 서버가 오늘 노트에서도 체크한다. */
export type CarriedTodos = { note_id: string; texts: string[] };
export type TemplateBody = Omit<NoteTemplate, "id">;
export type TemplateSettings = {
  templates: NoteTemplate[];
  /** 오늘 노트 템플릿을 한 번이라도 정했는지. */
  daily_configured?: boolean;
  /** 마지막으로 오늘 노트를 만든 날 (YYYY-MM-DD). */
  daily_created_on?: string | null;
};

/** 앱 명령이나 노트에 정한 단축키. 템플릿의 단축키는 NoteTemplate.shortcut. */
export type ShortcutBinding = { shortcut: string; command?: string | null; note_id?: string | null };
export type ShortcutSettings = { shortcuts: ShortcutBinding[] };

export type Attachment = {
  id: string;
  original_filename: string;
  mime_type: string;
  size_bytes: number;
  kind: "image" | "audio" | "canvas" | "attachment";
  has_thumbnail: boolean;
  created_at: string;
  deleted_at?: string | null;
};

export type NoteListItem = {
  id: string;
  title: string;
  folder_id: string | null;
  is_favorite: boolean;
  is_archived: boolean;
  created_at: string;
  updated_at: string;
  deleted_at?: string | null;
  tags: Tag[];
  /** 제목·본문이 바뀔 때마다 +1. 저장 시 병합 판단에 쓴다. */
  revision: number;
  /** 이 노트에 마지막으로 변경이 생긴 전역 seq. */
  change_seq: number;
  /** 잠근 폴더 안의 노트. 기기에 사본을 두지 않는다. */
  in_locked: boolean;
  /** 검색 결과에만 있다: 본문에서 찾은 줄들과 그 전체 개수. */
  matches?: SearchMatch[];
  match_count?: number;
};

export type OverlayStrokeTool = "pen" | "highlighter";

export type OverlayStroke = {
  id: string;
  tool: OverlayStrokeTool;
  color: string;
  width: number;
  opacity?: number;
  captureWidth: number;
  points: [number, number][];
};

export type NoteDetail = {
  id: string;
  title: string;
  content: string;
  folder_id: string | null;
  note_type: string;
  is_favorite: boolean;
  is_archived: boolean;
  /** 아카이브에 넣은 때. 모르면 null, 이 항목이 생기기 전에 기기에 받아 둔 사본에는 없다. */
  archived_at?: string | null;
  created_at: string;
  updated_at: string;
  deleted_at?: string | null;
  tags: Tag[];
  attachments: Attachment[];
  overlay_strokes: OverlayStroke[];
  revision: number;
  change_seq: number;
  in_locked: boolean;
  updated_link_note_count?: number | null;
  /** 다른 기기의 변경과 합치지 못한 내 변경이 있어, 내 본문을 따로 남긴 노트의 제목. */
  conflict_copy_title?: string | null;
};

/** `GET /api/sync/changes` 응답 — `since` 이후 다른 곳에서 바뀐 것. */
export type SyncChanges = {
  seq: number;
  meta_changed: boolean;
  notes: NoteListItem[];
  deleted: string[];
};

export type NoteVersion = {
  id: string;
  version_index: number;
  title: string;
  content: string;
  reason: "manual" | "before_delete" | "before_ai_edit" | "restore" | "periodic_autosave" | "before_merge" | "before_link_update" | "before_import" | "ai_undo";
  created_at: string;
};

export type StorageUsage = {
  upload_root: string;
  total_bytes: number;
  by_kind: Record<string, number>;
  attachments_count: number;
};

/** AI 연결 하나 (AI 마다 따로 만든다). 토큰 원문은 만들 때 한 번만 받는다. */
export type AgentConnection = {
  id: string;
  name: string;
  folder_ids: string[];
  /** 켜져 있으면 잠긴 폴더를 뺀 모든 노트를 읽을 수 있다 (쓰기는 folder_ids 안에서만). */
  read_all: boolean;
  created_at: string | null;
  last_used_at: string | null;
  revoked_at: string | null;
};

/** AI 가 한 번에 쓴 묶음 — 기록과 취소의 단위. */
export type AgentWrite = {
  id: string;
  token_id: string;
  token_name: string;
  kind:
    | "create"
    | "append"
    | "edit"
    | "rename"
    | "move"
    | "tags"
    | "trash"
    | "folder_create"
    | "folder_rename"
    | "folder_move"
    | "folder_delete";
  note_id: string;
  note_title: string;
  excerpt: string;
  chars: number;
  created_at: string | null;
  undone_at: string | null;
};

export type DayTodo = {
  line_index: number;
  /** 줄에 적힌 글 그대로. 줄을 고칠 때 견준다. 화면에는 label 을 보인다. */
  text: string;
  checked: boolean;
  /** false 면 "Todos" 제목 아래의 일반 글머리표. */
  checkbox: boolean;
  /** 날짜와 반복 표시(`@1/10`)를 뺀 글. */
  label: string;
  /** label 에서 링크를 이름만 남긴 글. */
  plain: string;
  /** on: start 그날, until: end 까지, from: start 부터, range: start~end. */
  when: { kind: "on" | "until" | "from" | "range"; start: string | null; end: string | null } | null;
  /** "14:00" */
  time: string | null;
  /** "매주 월", "주 3회" */
  repeat: string | null;
  /** 옆에 작게 보일 남은 날, 며칠째, 반복, 시각. */
  badge: { text: string; tone: "late" | "soon" | "plain" } | null;
};

/** date 의 노트에는 없지만 그날의 할 일. 적힌 노트는 note_id. upcoming 이면 앞으로 돌아올 반복이라 체크할 수 없다. */
export type DueTodo = DayTodo & { date: string; note_id: string; upcoming: boolean };

/** 날짜나 반복을 정한 할 일. text 는 "예정된 할 일" 노트에 적힌 글, next 는 다음에 할 날(이미 오늘 할 일이면 오늘). */
export type PlannedTodo = DayTodo & { next: string };
/** configured 가 false 면 "오늘 노트" 템플릿이 아직 없어 정할 수 없다. */
export type PlannedTodos = { configured: boolean; note_id: string | null; todos: PlannedTodo[] };
/** 데일리 노트의 날 앞까지, 횟수로 정한 할 일을 이번 주나 달에 한 횟수. */
export type TodoCounts = { kind: "daily" | "planned" | "other"; counts: { key: string; period: "주" | "월"; times: number; done: number }[] };

/** 시각을 적은 안 끝낸 할 일. at 은 1970년부터의 밀리초. */
export type Reminder = { at: number; time: string; label: string; note_id: string; line_index: number; text: string; can_check: boolean };

/** 데일리 노트가 있는 날 하루. */
export type CalendarDay = { date: string; note: { id: string; title: string }; todos: DayTodo[] };

/** configured 가 false 면 "오늘 노트" 템플릿이 아직 없어 데일리 노트를 알 수 없다. */
export type CalendarDays = { configured: boolean; days: CalendarDay[]; due: DueTodo[] };

export type CalendarEvent = {
  id: string;
  source_id: string;
  title: string;
  /** 종일 일정은 날짜(end 포함), 나머지는 요청한 시간대의 ISO 시각. */
  start: string;
  end: string;
  /** 달력에서 차지하는 첫날과 마지막 날 (둘 다 포함). */
  first_day: string;
  last_day: string;
  all_day: boolean;
  location: string;
  color: string;
  /** 아래는 구글 계정으로 연결한 캘린더의 일정에만 있다. */
  description: string;
  calendar_id: string | null;
  etag: string;
  editable: boolean;
  /** 반복 일정 중 하나. 고치면 그날 것만 바뀐다. */
  recurring: boolean;
  link: string;
};

export type GoogleCalendar = { id: string; name: string; color: string; writable: boolean; primary: boolean };

/** 구글 계정 연결. 클라이언트 비밀번호와 토큰은 서버에만 있다. */
export type GoogleStatus = {
  connected: boolean;
  client_id: string;
  has_secret: boolean;
  redirect_uri: string;
  calendars: GoogleCalendar[];
  error: string | null;
};

/** 종일이면 날짜(end 포함), 아니면 tz 의 `YYYY-MM-DDTHH:MM`. */
export type EventWhen = { all_day: boolean; start: string; end: string; tz: string };
export type EventFields = { title?: string; when?: EventWhen; location?: string; description?: string };

export type CalendarEvents = {
  events: CalendarEvent[];
  errors: { source_id: string; name: string; message: string }[];
};

/** 연결한 구글 캘린더. 비공개 주소는 서버에만 있다. */
export type CalendarSource = { id: string; name: string; color: string };

export type ListNotesQuery = {
  folderId?: string;
  tagId?: string;
  trash?: boolean;
  archived?: boolean;
  favorite?: boolean;
  q?: string;
};

export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
    public payload?: unknown,
  ) {
    super(message);
  }
}

/** 잠금을 푼 동안 보낸 요청의 답이 다시 잠근 뒤에 왔다. 사용자에게 알릴 일이 아니다. */
export class StaleUnlockError extends ApiError {
  constructor() {
    super("폴더를 다시 잠갔습니다.", 423);
  }
}

function authHeader(token?: string): HeadersInit {
  return { Accept: "application/json", ...(token ? authHeaders(token) : {}) };
}

async function parseJson(resp: Response) {
  const text = await resp.text();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

// 노트를 읽고 쓰는 요청은 이만큼 기다려도 답이 없으면 연결이 끊긴 것으로 본다. 신호가 약한 곳에서
// 요청이 몇 분씩 매달려 있지 않고 기기 사본으로 넘어가게 한다. 파일 전송과 외부 캘린더는 빼 둔다.
const NOTE_PATHS = /^\/api\/(notes|folders|tags|templates|sync)\b/;
const NOTE_TIMEOUT_MS = 20_000;
const SYNC_TIMEOUT_MS = 8_000;

function timeoutSignal(path: string): AbortSignal | undefined {
  if (!NOTE_PATHS.test(path) || typeof AbortSignal === "undefined" || !AbortSignal.timeout) return undefined;
  return AbortSignal.timeout(path.startsWith("/api/sync/changes") ? SYNC_TIMEOUT_MS : NOTE_TIMEOUT_MS);
}

/** 앞단(Caddy)만 답하고 API 는 꺼져 있다 (배포로 다시 켜는 중 등). 닿지 않은 것과 같게 다룬다. */
function unreachable(resp: Response, data: { detail?: unknown } | null): boolean {
  return [502, 503, 504].includes(resp.status) && !data?.detail;
}

async function fetchJson(path: string, init: RequestInit = {}, token?: string) {
  const unlock = folderUnlockToken();
  const resp = await fetch(`${API_URL}${path}`, {
    signal: timeoutSignal(path),
    ...init,
    headers: { ...authHeader(token), ...(init.headers || {}) },
  });
  const data = await parseJson(resp);
  if (unreachable(resp, data)) throw new TypeError("서버에 닿지 않음");
  if (!resp.ok) throw new ApiError(String(data?.detail || resp.statusText), resp.status, data);
  // 기다리는 사이 다시 잠갔으면 열려 있을 때의 응답을 화면에 되살리지 않는다.
  if (unlock && !folderUnlockToken()) throw new StaleUnlockError();
  return data;
}

/** 아직 유효한 토큰을 새 토큰으로 바꾼다 (로그인 기간이 다시 시작된다). */
async function renewToken(token: string): Promise<{ access_token: string }> {
  return fetchJson("/api/auth/renew", { method: "POST", headers: { Accept: "application/json" } }, token);
}

/** 이름을 비우면 서버 주인의 계정이다. */
async function login(name: string, password: string) {
  const body = new URLSearchParams({ username: name.trim() || "local", password, grant_type: "password" });
  return fetchJson("/api/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body,
  }) as Promise<{ access_token: string }>;
}

async function logout(token: string) {
  return fetchJson("/api/auth/logout", { method: "POST" }, token) as Promise<{ ok: boolean }>;
}

async function me(token: string) {
  return fetchJson("/api/auth/me", {}, token) as Promise<Me>;
}

const jsonBody = (method: string, body: unknown): RequestInit => ({
  method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
});

/** 초대 링크가 누구의 것인지. 끝난 링크면 실패한다. */
async function readInvite(invite: string) {
  return fetchJson("/api/auth/invite", jsonBody("POST", { invite })) as Promise<{ name: string; needs_recovery_code: boolean }>;
}

/** 처음이면 복구 코드가 함께 온다 (다시 볼 수 없다). 쓰던 계정의 비밀번호를 다시 정할 때는 복구 코드를 보내야 한다. */
async function acceptInvite(invite: string, password: string, recoveryCode = "") {
  return fetchJson("/api/auth/invite/accept", jsonBody("POST", { invite, password, recovery_code: recoveryCode })) as Promise<{ access_token: string; recovery_code?: string }>;
}

/** 다른 기기는 모두 로그아웃된다. 이 기기는 돌려받은 토큰을 쓴다. */
async function changePassword(token: string, current: string, password: string) {
  return fetchJson("/api/auth/password", jsonBody("POST", { current, password }), token) as Promise<{ access_token: string }>;
}

// 노트 암호화 (docs/ENCRYPTION.md). 켜거나 끄면 다른 기기는 모두 로그아웃되고, 이 기기는 돌려받은 토큰을 쓴다.
async function encryptionStatus(token: string) {
  return fetchJson("/api/auth/encryption", {}, token) as Promise<{ on: boolean; must_reconnect: string[] }>;
}
async function turnEncryptionOn(token: string, current: string) {
  return fetchJson("/api/auth/encryption", jsonBody("POST", { current }), token) as Promise<{ access_token: string; recovery_code: string }>;
}
async function turnEncryptionOff(token: string, current: string) {
  return fetchJson("/api/auth/encryption/off", jsonBody("POST", { current }), token) as Promise<{ access_token: string }>;
}
async function renewRecoveryCode(token: string, current: string) {
  return fetchJson("/api/auth/recovery-code", jsonBody("POST", { current }), token) as Promise<{ recovery_code: string }>;
}

// 계정 관리: 주인만 쓸 수 있다.
async function listAccounts(token: string) {
  return fetchJson("/api/accounts", {}, token) as Promise<Account[]>;
}

async function createAccount(token: string, name: string) {
  return fetchJson("/api/accounts", jsonBody("POST", { name }), token) as Promise<NewInvite>;
}

async function renameAccount(token: string, id: string, name: string) {
  return fetchJson(`/api/accounts/${id}`, jsonBody("PATCH", { name }), token) as Promise<Account>;
}

async function renewInvite(token: string, id: string) {
  return fetchJson(`/api/accounts/${id}/invite`, { method: "POST" }, token) as Promise<NewInvite>;
}

async function deleteAccount(token: string, id: string, name: string) {
  return fetchJson(`/api/accounts/${id}`, jsonBody("DELETE", { name }), token) as Promise<{ ok: boolean }>;
}

async function listFolders(token: string, trash?: boolean) {
  const qs = trash ? "?trash=true" : "";
  return fetchJson(`/api/folders${qs}`, {}, token) as Promise<Folder[]>;
}

/** id 를 정해 보내면 같은 요청을 다시 보내도 하나만 생긴다 (createTag, createNote 도 같다). */
async function createFolder(token: string, name: string, parent_id?: string | null, id?: string) {
  return fetchJson(
    "/api/folders",
    { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name, parent_id, id }) },
    token,
  ) as Promise<Folder>;
}

async function patchFolder(
  token: string,
  id: string,
  body: Partial<{ name: string; parent_id: string | null; sort_order: number }>,
) {
  return fetchJson(
    `/api/folders/${id}`,
    { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) },
    token,
  ) as Promise<Folder>;
}

async function deleteFolder(token: string, id: string) {
  return fetchJson(`/api/folders/${id}`, { method: "DELETE" }, token) as Promise<Folder>;
}

/** 잠금 비밀번호를 정했는지, 이 요청이 잠금을 푼 상태인지. */
async function lockStatus(token: string) {
  return fetchJson("/api/lock", {}, token) as Promise<{ has_password: boolean; unlocked: boolean }>;
}

async function unlockFolders(token: string, password: string) {
  return fetchJson(
    "/api/lock/unlock",
    { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ password }) },
    token,
  ) as Promise<{ token: string }>;
}

/** 처음이 아니면 지금 비밀번호(current)나 로그인 비밀번호가 필요하다. */
async function setLockPassword(token: string, body: { password: string; current?: string; login_password?: string }) {
  return fetchJson(
    "/api/lock/password",
    { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) },
    token,
  ) as Promise<{ token: string }>;
}

async function setFolderLock(token: string, id: string, locked: boolean) {
  return fetchJson(
    `/api/folders/${id}/lock`,
    { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ locked }) },
    token,
  ) as Promise<Folder>;
}

/** 하위 폴더와 안의 노트까지 한 번에 아카이브에 넣거나 꺼낸다. */
async function setFolderArchive(token: string, id: string, archived: boolean) {
  return fetchJson(
    `/api/folders/${id}/archive`,
    { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ archived }) },
    token,
  ) as Promise<{ folder_count: number; note_count: number }>;
}

async function listTemplates(token: string) {
  return fetchJson("/api/templates", {}, token) as Promise<TemplateSettings>;
}

async function saveTemplate(token: string, id: string | null, body: TemplateBody) {
  return fetchJson(id ? `/api/templates/${id}` : "/api/templates", {
    method: id ? "PUT" : "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  }, token) as Promise<TemplateSettings>;
}

async function deleteTemplate(token: string, id: string) {
  return fetchJson(`/api/templates/${id}`, { method: "DELETE" }, token) as Promise<TemplateSettings>;
}


async function listShortcuts(token: string) {
  return fetchJson("/api/shortcuts", {}, token) as Promise<ShortcutSettings>;
}

async function saveShortcuts(token: string, settings: ShortcutSettings) {
  return fetchJson("/api/shortcuts", {
    method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(settings),
  }, token) as Promise<ShortcutSettings>;
}

async function listTags(token: string, trash?: boolean) {
  const qs = trash ? "?trash=true" : "";
  return fetchJson(`/api/tags${qs}`, {}, token) as Promise<Tag[]>;
}

async function createTag(token: string, name: string, id?: string) {
  return fetchJson(
    "/api/tags",
    { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name, id }) },
    token,
  ) as Promise<Tag>;
}

async function listNotes(token: string, params: ListNotesQuery = {}) {
  const sp = new URLSearchParams();
  if (params.folderId) sp.set("folder_id", params.folderId);
  if (params.tagId) sp.set("tag_id", params.tagId);
  if (params.trash) sp.set("trash", "true");
  if (params.favorite) sp.set("favorite", "true");
  if (params.archived !== undefined) sp.set("archived", params.archived ? "true" : "false");
  if (params.q) sp.set("q", params.q);
  const qs = sp.toString() ? `?${sp}` : "";
  return fetchJson(`/api/notes${qs}`, {}, token) as Promise<NoteListItem[]>;
}

async function searchNotes(token: string, q: string, opts: { trash?: boolean; archived?: boolean; limit?: number } = {}) {
  const sp = new URLSearchParams({ q });
  if (opts.limit) sp.set("limit", String(opts.limit));
  if (opts.trash) sp.set("trash", "true");
  if (opts.archived !== undefined) sp.set("archived", opts.archived ? "true" : "false");
  return fetchJson(`/api/search?${sp}`, {}, token) as Promise<NoteListItem[]>;
}

/** 지난 데일리 노트의 못 끝낸 할 일과 날짜·반복을 적은 그날의 할 일을 더한 본문. carry 가 false 면 뒤의 것만. 저장하지 않는다. */
async function carryDailyTodos(token: string, payload: { date: string; content: string; carry?: boolean }) {
  return fetchJson(
    "/api/notes/daily/carry",
    { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) },
    token,
  ) as Promise<{ content: string; carried: CarriedTodos | null }>;
}

/** 그날의 노트를 하나만 만든다. 이미 있으면 created 가 false 이고 그 노트의 id 가 온다. */
async function createDailyNote(
  token: string,
  payload: { date: string; template_id: string; title: string; content: string; folder_id: string | null; auto: boolean; carried: CarriedTodos | null },
) {
  return fetchJson(
    "/api/notes/daily",
    { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) },
    token,
  ) as Promise<{ created: boolean; note_id: string | null }>;
}

async function createNote(
  token: string,
  payload: { id?: string; title?: string; content?: string; folder_id?: string | null; tag_ids?: string[] },
) {
  return fetchJson(
    "/api/notes",
    { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) },
    token,
  ) as Promise<NoteDetail>;
}

async function getNote(token: string, id: string) {
  return fetchJson(`/api/notes/${id}`, {}, token) as Promise<NoteDetail>;
}

async function patchNote(
  token: string,
  id: string,
  body: Partial<{
    title: string;
    resolve_title_conflict: boolean;
    update_links: boolean;
    content: string;
    folder_id: string | null;
    tag_ids: string[];
    is_favorite: boolean;
    is_archived: boolean;
    overlay_strokes: OverlayStroke[];
    /** 마지막으로 서버와 맞췄던 상태. revision 이 어긋나면 서버가 3-way 병합한다. */
    base_revision: number;
    base_title: string;
    base_content: string;
  }>,
) {
  return fetchJson(
    `/api/notes/${id}`,
    { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) },
    token,
  ) as Promise<NoteDetail>;
}

export type MoveResult = {
  moved: string[];
  failed: Array<{ id: string; title: string; detail: string }>;
  updated_link_note_count?: number | null;
};

/** 여러 노트를 요청 하나로 옮긴다. folderId 가 null 이면 루트. */
async function moveNotes(token: string, ids: string[], folderId: string | null) {
  return fetchJson("/api/notes/move", jsonBody("POST", { note_ids: ids, folder_id: folderId }), token) as Promise<MoveResult>;
}

/** 노트를 휴지통으로 옮긴다. `permanent` 면 바로 완전히 지운다 (휴지통에 있는 노트는 이쪽만 가능). */
async function deleteNote(token: string, id: string, opts: { permanent?: boolean } = {}) {
  const qs = opts.permanent ? "?permanent=true" : "";
  return fetchJson(`/api/notes/${id}${qs}`, { method: "DELETE" }, token) as Promise<NoteDetail>;
}

async function restoreNote(token: string, id: string) {
  return fetchJson(`/api/notes/${id}/restore`, { method: "POST" }, token) as Promise<NoteDetail>;
}

async function emptyTrash(token: string) {
  return fetchJson("/api/notes/trash", { method: "DELETE" }, token) as Promise<{ deleted: number }>;
}

async function listBacklinks(token: string, id: string) {
  return fetchJson(`/api/notes/${id}/backlinks`, {}, token) as Promise<
    { note_id: string; note_title: string; line_index: number; text: string }[]
  >;
}

/** 노트 사이의 링크 전부: [가리키는 노트, 가리켜지는 노트]. */
async function noteGraph(token: string) {
  return fetchJson("/api/graph", {}, token) as Promise<{ links: [string, string][] }>;
}

async function listVersions(token: string, id: string) {
  return fetchJson(`/api/notes/${id}/versions`, {}, token) as Promise<NoteVersion[]>;
}

async function restoreVersion(token: string, id: string, versionId: string) {
  return fetchJson(`/api/notes/${id}/restore-version/${versionId}`, { method: "POST" }, token) as Promise<NoteDetail>;
}

async function setNoteTags(token: string, id: string, tag_ids: string[]) {
  return fetchJson(
    `/api/notes/${id}/tags`,
    { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ tag_ids }) },
    token,
  ) as Promise<NoteDetail>;
}

async function uploadAttachment(token: string, noteId: string, file: File, id?: string) {
  const fd = new FormData();
  if (id) fd.append("id", id);
  fd.append("file", file);
  const resp = await fetch(`${API_URL}/api/notes/${noteId}/attachments`, {
    method: "POST",
    headers: { ...authHeaders(token), Accept: "application/json" },
    body: fd,
  });
  const data = await parseJson(resp);
  if (unreachable(resp, data)) throw new TypeError("서버에 닿지 않음");
  if (!resp.ok) throw new ApiError(String(data?.detail || resp.statusText), resp.status, data);
  return data as { id: string; original_filename: string; kind: string; has_thumbnail: boolean };
}

async function deleteAttachment(token: string, attachmentId: string) {
  return fetchJson(`/api/attachments/${attachmentId}`, { method: "DELETE" }, token) as Promise<{ ok: boolean }>;
}

function attachmentUrl(id: string) {
  return `${API_URL}/api/attachments/${id}/download`;
}

function attachmentThumbnailUrl(id: string) {
  return `${API_URL}/api/attachments/${id}/thumbnail`;
}

/** 첨부 원본. 서버에 없으면 ApiError. */
async function downloadAttachment(token: string, id: string): Promise<Blob> {
  const resp = await fetch(attachmentUrl(id), { headers: authHeaders(token) });
  if (unreachable(resp, null)) throw new TypeError("서버에 닿지 않음");
  if (!resp.ok) throw new ApiError(resp.statusText, resp.status, null);
  return resp.blob();
}

/** 기기 사본용으로 여러 노트를 한 번에 받는다 (100개까지). 지워졌거나 잠긴 노트는 빠진다. */
async function syncNotes(token: string, ids: string[]) {
  return fetchJson(
    "/api/sync/notes",
    { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ids }) },
    token,
  ) as Promise<NoteDetail[]>;
}

async function syncChanges(token: string, since?: number) {
  const qs = since === undefined ? "" : `?since=${since}`;
  return fetchJson(`/api/sync/changes${qs}`, {}, token) as Promise<SyncChanges>;
}

async function storageUsage(token: string) {
  return fetchJson("/api/storage/usage", {}, token) as Promise<StorageUsage>;
}

async function listAgentConnections(token: string) {
  return fetchJson("/api/agent-tokens", {}, token) as Promise<AgentConnection[]>;
}

async function createAgentConnection(token: string, body: { name: string; folder_ids: string[]; read_all?: boolean }) {
  return fetchJson(
    "/api/agent-tokens",
    { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) },
    token,
  ) as Promise<AgentConnection & { token: string }>;
}

async function updateAgentConnection(
  token: string,
  id: string,
  body: { name?: string; folder_ids?: string[]; read_all?: boolean },
) {
  return fetchJson(
    `/api/agent-tokens/${id}`,
    { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) },
    token,
  ) as Promise<AgentConnection>;
}

async function revokeAgentConnection(token: string, id: string) {
  return fetchJson(`/api/agent-tokens/${id}`, { method: "DELETE" }, token) as Promise<AgentConnection>;
}

async function listAgentWrites(token: string) {
  return fetchJson("/api/agent-writes", {}, token) as Promise<AgentWrite[]>;
}

async function undoAgentWrite(token: string, id: string) {
  return fetchJson(`/api/agent-writes/${id}/undo`, { method: "POST" }, token) as Promise<AgentWrite>;
}

/** start, end 는 `YYYY-MM-DD` 이고 둘 다 포함한다. */
async function calendarDays(token: string, start: string, end: string) {
  return fetchJson(`/api/calendar/days?${new URLSearchParams({ start, end })}`, {}, token) as Promise<CalendarDays>;
}

async function todoCounts(token: string, noteId: string) {
  return fetchJson(`/api/calendar/counts?${new URLSearchParams({ note_id: noteId })}`, {}, token) as Promise<TodoCounts>;
}

async function plannedTodos(token: string) {
  return fetchJson("/api/calendar/todos", {}, token) as Promise<PlannedTodos>;
}

function planRequest(path: string, method: string) {
  return async <T extends object>(token: string, body: T) =>
    fetchJson(path, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }, token) as Promise<PlannedTodos>;
}

/** note_id 를 주면 그 데일리 노트에 적힌 줄을 옮긴다. */
const addPlannedTodo = (token: string, body: { text: string; note_id?: string }) => planRequest("/api/calendar/todos", "POST")(token, body);
const editPlannedTodo = (token: string, body: { text: string; new_text: string }) => planRequest("/api/calendar/todos", "PATCH")(token, body);
const removePlannedTodo = (token: string, body: { text: string }) => planRequest("/api/calendar/todos/remove", "POST")(token, body);
/** 오늘 할 일을 to 로 미룬다. */
const postponeTodo = (token: string, body: { text: string; to: string }) => planRequest("/api/calendar/todos/postpone", "POST")(token, body);

async function reminders(token: string) {
  return fetchJson("/api/calendar/reminders", {}, token) as Promise<{ reminders: Reminder[] }>;
}

async function pushKey(token: string) {
  return fetchJson("/api/push/key", {}, token) as Promise<{ key: string }>;
}

async function pushOn(token: string, device: { endpoint: string; p256dh: string; auth: string }) {
  return fetchJson("/api/push/device", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(device) }, token) as Promise<{ ok: boolean }>;
}

async function pushOff(token: string, endpoint: string) {
  return fetchJson("/api/push/device/remove", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ endpoint }) }, token) as Promise<{ ok: boolean }>;
}

async function pushTest(token: string, endpoint: string) {
  return fetchJson("/api/push/device/test", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ endpoint }) }, token) as Promise<{ ok: boolean }>;
}

async function calendarEvents(token: string, opts: { start: string; end: string; tz: string; refresh?: boolean }) {
  const sp = new URLSearchParams({ start: opts.start, end: opts.end, tz: opts.tz });
  if (opts.refresh) sp.set("refresh", "true");
  return fetchJson(`/api/calendar/events?${sp}`, {}, token) as Promise<CalendarEvents>;
}

async function listCalendarSources(token: string) {
  return fetchJson("/api/calendar/sources", {}, token) as Promise<CalendarSource[]>;
}

async function addCalendarSource(token: string, url: string) {
  return fetchJson(
    "/api/calendar/sources",
    { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ url }) },
    token,
  ) as Promise<CalendarSource[]>;
}

async function updateCalendarSource(token: string, id: string, body: { name?: string; color?: string }) {
  return fetchJson(
    `/api/calendar/sources/${id}`,
    { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) },
    token,
  ) as Promise<CalendarSource[]>;
}

async function removeCalendarSource(token: string, id: string) {
  return fetchJson(`/api/calendar/sources/${id}`, { method: "DELETE" }, token) as Promise<CalendarSource[]>;
}

async function googleStatus(token: string) {
  return fetchJson("/api/calendar/google", {}, token) as Promise<GoogleStatus>;
}

/** 구글 로그인 화면의 주소를 받는다. client_secret 이 비면 저장해 둔 것을 쓴다. */
async function connectGoogle(token: string, body: { client_id: string; client_secret: string; return_to: string }) {
  return fetchJson(
    "/api/calendar/google/connect",
    { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) },
    token,
  ) as Promise<{ url: string }>;
}

async function disconnectGoogle(token: string) {
  await fetchJson("/api/calendar/google", { method: "DELETE" }, token);
}

async function createGoogleEvent(token: string, body: { calendar_id: string; event_id: string } & EventFields) {
  await fetchJson(
    "/api/calendar/google/events",
    { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) },
    token,
  );
}

async function updateGoogleEvent(token: string, body: { calendar_id: string; event_id: string; etag: string } & EventFields) {
  await fetchJson(
    "/api/calendar/google/events",
    { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) },
    token,
  );
}

async function deleteGoogleEvent(token: string, event: { calendar_id: string; event_id: string; etag: string }) {
  await fetchJson(`/api/calendar/google/events?${new URLSearchParams(event)}`, { method: "DELETE" }, token);
}

async function downloadMarkdownExport(token: string) {
  const resp = await fetch(`${API_URL}/api/export/markdown`, {
    headers: authHeaders(token),
  });
  if (!resp.ok) throw new ApiError("export failed", resp.status);
  await saveFile(await resp.blob(), "cloud-memo-export.zip");
}

export const api = {
  API_URL,
  login,
  renewToken,
  logout,
  me,
  readInvite,
  acceptInvite,
  changePassword,
  encryptionStatus,
  turnEncryptionOn,
  turnEncryptionOff,
  renewRecoveryCode,
  listAccounts,
  createAccount,
  renameAccount,
  renewInvite,
  deleteAccount,
  listFolders,
  createFolder,
  patchFolder,
  lockStatus,
  unlockFolders,
  setLockPassword,
  setFolderLock,
  setFolderArchive,
  listTemplates,
  saveTemplate,
  deleteTemplate,
  listShortcuts,
  saveShortcuts,
  deleteFolder,
  listTags,
  createTag,
  listNotes,
  searchNotes,
  createNote,
  createDailyNote,
  carryDailyTodos,
  getNote,
  patchNote,
  moveNotes,
  deleteNote,
  restoreNote,
  emptyTrash,
  listBacklinks,
  noteGraph,
  listVersions,
  restoreVersion,
  setNoteTags,
  uploadAttachment,
  deleteAttachment,
  attachmentUrl,
  attachmentThumbnailUrl,
  downloadAttachment,
  syncNotes,
  storageUsage,
  syncChanges,
  listAgentConnections,
  createAgentConnection,
  updateAgentConnection,
  revokeAgentConnection,
  listAgentWrites,
  undoAgentWrite,
  calendarDays,
  plannedTodos,
  addPlannedTodo,
  editPlannedTodo,
  removePlannedTodo,
  postponeTodo,
  todoCounts,
  calendarEvents,
  reminders,
  pushKey,
  pushOn,
  pushOff,
  pushTest,
  listCalendarSources,
  addCalendarSource,
  updateCalendarSource,
  removeCalendarSource,
  googleStatus,
  connectGoogle,
  disconnectGoogle,
  createGoogleEvent,
  updateGoogleEvent,
  deleteGoogleEvent,
  downloadMarkdownExport,
};
