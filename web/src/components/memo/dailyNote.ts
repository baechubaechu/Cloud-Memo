// 어떤 노트가 "그날의 데일리 노트" 인지 정하는 규칙. 오늘 노트 열기와 그 밖의 화면이 같은 노트를
// 고르도록 여기 한 곳에만 둔다. React 와 화면 상태에 기대지 않는다.

import type { Folder, NoteTemplate, TemplateBody, TemplateSettings } from "@/lib/api";
import { TemplateError, renderTemplate, type TemplateInput } from "./templateSandbox";
import { folderNames } from "./wikilinkPaths";
import { DEFAULT_NEW_NOTE_TITLE } from "./workbenchHelpers";

export const nameKey = (value: string) => value.trim().toLowerCase();

/** 그 폴더와 위쪽 폴더의 id, 안쪽부터. */
export function folderIds(folderId: string | null, folders: Folder[]): string[] {
  const ids: string[] = [];
  for (let id = folderId; id && !ids.includes(id); id = folders.find((folder) => folder.id === id)?.parent_id ?? null) ids.push(id);
  return ids;
}

/** 오늘 노트로 쓰는 템플릿. 아직 정하지 않았으면 undefined — 이때는 데일리 노트가 무엇인지 알 수 없다. */
export function dailyTemplate(settings: TemplateSettings): NoteTemplate | undefined {
  return settings.templates.find((item) => item.daily);
}

/** 새 노트를 만들 때 템플릿에 넘기는 값. date 가 템플릿 안의 "오늘" 이 된다. */
export function newNoteInput(template: TemplateBody, folders: Folder[], date = new Date()): TemplateInput {
  const now = date.getTime();
  return {
    mode: "create", titleTemplate: template.title, title: DEFAULT_NEW_NOTE_TITLE, content: template.content,
    folder: folderNames(template.target_folder_id, folders), noteContent: "", selection: "", tags: [],
    createdAt: now, updatedAt: now, now,
  };
}

/** 그 날짜의 데일리 노트 제목. 제목 양식이 비어 있으면 YYYY-MM-DD. */
export async function dailyNoteTitle(template: NoteTemplate, folders: Folder[], date = new Date()): Promise<string> {
  const blocked = async (): Promise<never> => {
    throw new TemplateError("오늘 노트 템플릿의 제목에는 날짜만 쓸 수 있습니다. 입력창과 클립보드는 본문에서 써 주세요.");
  };
  const render = async (content: string) => (await renderTemplate(
    { ...newNoteInput(template, folders, date), titleTemplate: null, content },
    { uniqueTitle: (value) => value, exists: () => false, include: blocked, prompt: blocked, pick: blocked, clipboard: blocked },
  )).content.replace(/\s+/g, " ").trim();
  return (await render(template.title)) || render("{{date}}");
}

/**
 * 제목이 title 인 데일리 노트. 다른 폴더에 있는 같은 날짜 노트(AI 가 쓴 기록 등)를 착각하지 않게
 * 템플릿의 폴더와 그 하위 폴더에서만 찾는다. 폴더가 없으면 최상위만 보되, 본문에서 노트를 옮기는
 * 템플릿은 어디로 갔는지 알 수 없어 전부 본다.
 */
export function findDailyNote<T extends { title: string; folder_id: string | null }>(
  template: NoteTemplate, title: string, folders: Folder[], notes: T[],
): T | undefined {
  const folderId = template.target_folder_id;
  const anywhere = !folderId && template.content.includes("tp.file.move");
  const inPlace = (note: T) =>
    folderId ? folderIds(note.folder_id, folders).includes(folderId) : anywhere || !note.folder_id;
  const rows = notes.filter((note) => nameKey(note.title) === nameKey(title) && inPlace(note));
  return rows.find((note) => (note.folder_id ?? null) === folderId) ?? rows[0];
}
