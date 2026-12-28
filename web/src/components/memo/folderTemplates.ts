// 폴더마다 정해 둔 템플릿(Templater 의 Folder Templates)과, 노트를 템플릿으로 옮겨 오는 규칙.

import type { Folder, NoteListItem, NoteTemplate, TemplateBody, TemplateSettings } from "@/lib/api";
import { folderIds, nameKey } from "./dailyNote";
import type { TemplateSetup } from "./dailySetup";

export const EMPTY_TEMPLATE: TemplateBody = {
  name: "", title: "", content: "", shortcut: null, target_folder_id: null, auto_folder_ids: [], daily: false, daily_auto: true, daily_time: "03:00", daily_carry: false, content_note_id: null,
};
const NAME_LIMIT = 128;
const TEMPLATE_FOLDER = /^(템플릿|templates?)$/i;
const TEMPLATE_WORD = /템플릿|templates?/i;

/** 그 폴더의 새 노트에 적용할 템플릿. 가장 가까운 위쪽 폴더에 정한 것이 이긴다. */
export function folderTemplate(settings: TemplateSettings, folderId: string | null, folders: Folder[]): NoteTemplate | undefined {
  for (const id of folderIds(folderId, folders)) {
    // 이 기능 전에 기기에 보관한 템플릿에는 auto_folder_ids 가 없다.
    const template = settings.templates.find((item) => item.auto_folder_ids?.includes(id));
    if (template) return template;
  }
  return undefined;
}

/** 노트 제목으로 정하는 템플릿 이름. */
export const templateName = (title: string) => title.trim().slice(0, NAME_LIMIT).trim();

/** "폴더/Templates/양식" 처럼 정리한 노트가 어느 폴더의 양식인지. 그런 구조가 아니면 null. */
export function suggestedFolder(note: { folder_id: string | null }, folders: Folder[]): string | null {
  const folder = folders.find((item) => item.id === note.folder_id);
  return folder && TEMPLATE_FOLDER.test(folder.name.trim()) ? folder.parent_id ?? null : null;
}

/** 노트 하나로 채운 관리창. 같은 이름의 템플릿이 있으면 그 템플릿의 본문만 바꾼다. */
export function noteTemplateSetup(templates: NoteTemplate[], title: string, content: string, autoFolderId: string | null = null): TemplateSetup {
  const name = templateName(title);
  const existing = templates.find((template) => nameKey(template.name) === nameKey(name));
  if (!existing) {
    return {
      id: null, draft: { ...EMPTY_TEMPLATE, name, content, auto_folder_ids: autoFolderId ? [autoFolderId] : [] },
      notice: "노트 내용으로 채웠습니다. 자동 적용 폴더를 확인하고 저장해 주세요.",
    };
  }
  const { id, ...body } = existing;
  return { id, draft: { ...body, content, content_note_id: null }, notice: "같은 이름의 템플릿이 있어 본문을 노트 내용으로 바꿔 두었습니다. 저장하면 반영됩니다." };
}

/** 템플릿으로 보이는 노트: Templater 문법이 있거나, 제목 또는 위쪽 폴더 이름에 "템플릿" 이 들어간 것. */
export function templateNoteCandidates(notes: NoteListItem[], withSyntax: Set<string>, folders: Folder[]): Set<string> {
  const templateFolders = new Set(folders.filter((folder) => TEMPLATE_WORD.test(folder.name)).map((folder) => folder.id));
  return new Set(notes.filter((note) =>
    withSyntax.has(note.id) || TEMPLATE_WORD.test(note.title) || folderIds(note.folder_id, folders).some((id) => templateFolders.has(id)),
  ).map((note) => note.id));
}
