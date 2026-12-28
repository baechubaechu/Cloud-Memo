// 오늘 노트 템플릿이 아직 없을 때, 쌓여 있는 날짜 노트를 보고 처음 설정을 채워 준다.
// 어느 폴더가 데일리인지 확실하지 않으므로 바로 쓰지 않고, 관리창에 채워 두고 저장은 사용자가 한다.

import type { Folder, NoteListItem, NoteTemplate, TemplateBody } from "@/lib/api";
import { folderIds } from "./dailyNote";
import { dailyExample } from "./templateExamples";

/** 관리창을 열 때 채워 둘 양식과 안내. id 가 null 이면 새 템플릿. */
export type TemplateSetup = { id: string | null; draft: TemplateBody; notice: string };

const NOTICE = "오늘 노트로 쓸 템플릿이 아직 없어 짐작한 값으로 채웠습니다. 제목 형식, 본문, 대상 폴더를 확인하고 저장해 주세요.";

/** 알아보는 날짜 제목과 그 moment 형식. */
const TITLE_FORMATS: Array<[RegExp, string]> = [
  [/^\d{4}-\d{2}-\d{2} [일월화수목금토]$/, "YYYY-MM-DD ddd"],
  [/^\d{4}-\d{2}-\d{2} [일월화수목금토]요일$/, "YYYY-MM-DD dddd"],
  [/^\d{4}-\d{2}-\d{2} ?\([일월화수목금토]\)$/, "YYYY-MM-DD (ddd)"],
  [/^\d{4}-\d{2}-\d{2}$/, "YYYY-MM-DD"],
  [/^\d{4}\.\d{2}\.\d{2}$/, "YYYY.MM.DD"],
  [/^\d{8}$/, "YYYYMMDD"],
];
const DAILY_NAME = /데일리|일일|daily/i;

/** 데일리 폴더 안에 둔 양식 노트 ("Templates" 등). 새 템플릿의 본문으로 쓴다. */
const TEMPLATE_NOTE = /^(데일리 ?|daily ?)?(템플릿|templates?)$/i;

export function suggestDailySetup(
  templates: NoteTemplate[], folders: Folder[], notes: NoteListItem[],
): TemplateSetup & { templateNoteId: string | null } {
  // 월별 하위 폴더에 정리한 노트도 이름이 데일리인 위쪽 폴더의 것으로 센다.
  const dailyFolder = (folderId: string | null) =>
    folderIds(folderId, folders).filter((id) => DAILY_NAME.test(folders.find((folder) => folder.id === id)?.name ?? "")).pop() ?? null;
  const groups = new Map<string, { folderId: string | null; named: boolean; format: string; count: number }>();
  for (const note of notes) {
    const format = TITLE_FORMATS.find(([pattern]) => pattern.test(note.title.trim()))?.[1];
    if (!format) continue;
    const daily = dailyFolder(note.folder_id);
    const folderId = daily ?? note.folder_id ?? null;
    const key = `${folderId ?? ""}|${format}`;
    const group = groups.get(key) ?? { folderId, named: !!daily, format, count: 0 };
    group.count += 1;
    groups.set(key, group);
  }
  const best = [...groups.values()].sort((a, b) => Number(b.named) - Number(a.named) || b.count - a.count)[0];
  const namedFolder = folders.find((folder) => DAILY_NAME.test(folder.name))?.id ?? null;
  const found = best && (best.named || !namedFolder) ? best : { folderId: namedFolder, format: "YYYY-MM-DD" };

  const existing = templates.find((template) => DAILY_NAME.test(template.name));
  const example = dailyExample(found.format);
  if (!existing) {
    const note = found.folderId
      ? notes.find((item) => TEMPLATE_NOTE.test(item.title.trim()) && folderIds(item.folder_id, folders).includes(found.folderId!))
      : undefined;
    return {
      id: null, templateNoteId: note?.id ?? null, notice: NOTICE,
      draft: { ...example, shortcut: null, target_folder_id: found.folderId, auto_folder_ids: [] },
    };
  }
  const { id, ...body } = existing;
  return {
    id,
    templateNoteId: null,
    notice: NOTICE,
    draft: { ...body, daily: true, title: body.title.trim() || example.title, target_folder_id: body.target_folder_id ?? found.folderId },
  };
}
