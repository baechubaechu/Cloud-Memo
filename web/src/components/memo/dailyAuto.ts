// 오늘 노트를 누르지 않아도 준비해 둔다: 처음 한 번의 템플릿 설정과, 날마다의 노트 만들기.
// 날마다의 노트는 보통 서버가 만든다 (api/app/services/daily_auto.py). 템플릿의 코드는 브라우저에서만 실행할
// 수 있어, 그런 템플릿은 켜져 있는 앱이나 바탕화면 위젯이 만든다. 겹쳐도 하루에 하나만 생기게 하는 일은
// 서버(POST /api/notes/daily)가 맡는다. 화면은 건드리지 않는다.

import { ApiError, api, type Folder, type NoteListItem, type NoteTemplate, type TemplateSettings } from "@/lib/api";
import { toDayKey } from "./calendarDates";
import { dailyNoteTitle, dailyTemplate, findDailyNote, nameKey, newNoteInput } from "./dailyNote";
import { carryUnfinished } from "./dailyCarry";
import { suggestDailySetup } from "./dailySetup";
import { withBody } from "./templateSource";
import { TemplateError, renderTemplate, type TemplateHost } from "./templateSandbox";
import { buildLinkCandidates, folderNames, resolveLink } from "./wikilinkPaths";

/** 입력창이나 클립보드를 쓰는 템플릿. 사람이 있어야 하므로 오늘 노트를 직접 열 때 만든다. */
class NeedsPerson extends Error {}

export async function listAllNotes(token: string): Promise<NoteListItem[]> {
  const [live, archived] = await Promise.all([
    api.listNotes(token, { archived: false }),
    api.listNotes(token, { archived: true }),
  ]);
  return [...live, ...archived];
}

export async function listLiveFolders(token: string): Promise<Folder[]> {
  return (await api.listFolders(token)).filter((folder) => !folder.deleted_at);
}

/** tp.file.move 로 적은 폴더를 찾고, 없으면 만든다. path 는 위쪽부터의 폴더 id. */
export async function ensureFolder(token: string, names: string[], folders: Folder[]): Promise<{ id: string | null; path: string[]; created: boolean }> {
  let parentId: string | null = null;
  let created = false;
  const path: string[] = [];
  for (const name of names) {
    const found = folders.find((folder) => (folder.parent_id ?? null) === parentId && nameKey(folder.name) === nameKey(name));
    parentId = found ? found.id : (await api.createFolder(token, name, parentId)).id;
    created ||= !found;
    path.push(parentId);
  }
  return { id: parentId, path, created };
}

type DailySetup = { settings: TemplateSettings; created: boolean };

let settingUp: Promise<DailySetup | null> | null = null;

/**
 * 오늘 노트 템플릿을 정한 적이 없고, 어느 폴더가 데일리인지와 그 양식이 분명하면 대신 저장한다.
 * 다른 기기가 먼저 정했으면 그것을 돌려준다. 조금이라도 애매하면 null — 그때는 관리창에서 사용자가 정한다.
 */
export function autoSetupDaily(token: string): Promise<DailySetup | null> {
  settingUp ??= (async () => {
    const settings = await api.listTemplates(token);
    if (dailyTemplate(settings)) return { settings, created: false };
    if (settings.daily_configured) return null;
    const [folders, notes] = await Promise.all([listLiveFolders(token), listAllNotes(token)]);
    const setup = suggestDailySetup(settings.templates, folders, notes);
    if (!setup.certain || !setup.templateNoteId) return null;
    const { content } = await api.getNote(token, setup.templateNoteId);
    if (!content.trim()) return null;
    try {
      return { settings: await api.saveTemplate(token, null, setup.draft), created: true };
    } catch (error) {
      // 두 기기가 동시에 정하면 이름이 겹쳐 한쪽만 저장된다.
      if (!(error instanceof ApiError) || error.status !== 409) throw error;
      const latest = await api.listTemplates(token);
      return dailyTemplate(latest) ? { settings: latest, created: false } : null;
    }
  })().finally(() => { settingUp = null; });
  return settingUp;
}

function unattendedHost(token: string, template: NoteTemplate, settings: TemplateSettings, folders: Folder[], notes: NoteListItem[]): TemplateHost {
  const candidates = buildLinkCandidates(notes, folders);
  const findNote = (link: string) => resolveLink(link.split("#")[0], candidates, template.target_folder_id)[0];
  const needsPerson = async (): Promise<never> => { throw new NeedsPerson(); };
  return {
    uniqueTitle: (title) => title,
    exists: (link) => !!findNote(link),
    include: async (link) => {
      const other = settings.templates.find((item) => nameKey(item.name) === nameKey(link));
      if (other) return { kind: "template", content: (await withBody(token, other)).content };
      const note = findNote(link);
      return note ? { kind: "note", content: (await api.getNote(token, note.id)).content } : null;
    },
    prompt: needsPerson,
    pick: needsPerson,
    clipboard: needsPerson,
  };
}

/**
 * 오늘 노트가 없으면 만들어 둔다. 더 할 일이 없으면 끝난다 — 이미 있음, 꺼 둠, 템플릿이 사람이나
 * 고침을 기다림. 아직 만들 시각이 아니면 그 시각을 돌려준다. 서버에 닿지 못한 오류만 던진다.
 */
export async function createTodayNote(token: string): Promise<Date | null> {
  const settings = await api.listTemplates(token);
  const template = dailyTemplate(settings);
  const date = new Date();
  const today = toDayKey(date);
  if (!template?.daily_auto || (settings.daily_created_on ?? "") >= today) return null;
  const [hour, minute] = template.daily_time.split(":").map(Number);
  const due = new Date(date.getFullYear(), date.getMonth(), date.getDate(), hour, minute);
  if (date < due) return due;
  const [folders, notes] = await Promise.all([listLiveFolders(token), listAllNotes(token)]);
  // 폴더가 지워졌으면 엉뚱한 곳에 만들지 않고, 오늘 노트를 열 때 알린다.
  if (template.target_folder_id && !folders.some((folder) => folder.id === template.target_folder_id)) return null;
  try {
    const title = await dailyNoteTitle(template, folders, date);
    if (findDailyNote(template, title, folders, notes)) return null;
    const result = await renderTemplate(
      { ...newNoteInput(await withBody(token, template), folders, date), titleTemplate: null, title },
      unattendedHost(token, template, settings, folders, notes),
    );
    const moved = result.folder && result.folder.join("/") !== folderNames(template.target_folder_id, folders).join("/");
    const { content, carried } = template.daily_carry
      ? await carryUnfinished(token, today, result)
      : { content: result.content, carried: null };
    await api.createDailyNote(token, {
      date: today, template_id: template.id, title: result.title, content, carried, auto: true,
      folder_id: moved ? (await ensureFolder(token, result.folder!, folders)).id : template.target_folder_id,
    });
  } catch (error) {
    if (error instanceof NeedsPerson || error instanceof TemplateError) return null;
    throw error;
  }
  return null;
}
