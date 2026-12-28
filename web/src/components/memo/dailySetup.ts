// 오늘 노트 템플릿이 아직 없을 때, 쌓여 있는 날짜 노트를 보고 처음 설정을 채워 준다.
// 어느 폴더인지 분명할 때만(certain) 바로 쓰고, 아니면 관리창에 채워 두고 저장은 사용자가 한다.

import type { Folder, NoteListItem, NoteTemplate, TemplateBody } from "@/lib/api";
import { folderIds } from "./dailyNote";
import { EMPTY_TEMPLATE } from "./folderTemplates";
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
/** 이름 전체가 데일리인 폴더 ("00 Daily", "데일리 노트"). "Openclaw Daily Memories" 처럼 다른 기록을 모은 폴더와 구별한다. */
const DAILY_ONLY = /^[\d\s._-]*(데일리|일일|daily)\s*(노트|notes?)?$/i;
/** 요즘도 쓰는 폴더로 볼 기간과, 습관으로 볼 노트 수. */
const RECENT_MS = 14 * 24 * 60 * 60 * 1000;
const ENOUGH_NOTES = 3;

/** 데일리 폴더 안에 둔 양식 노트 ("Templates" 등). 새 템플릿의 본문으로 쓴다. */
const TEMPLATE_NOTE = /^(데일리 ?|daily ?)?(템플릿|templates?)$/i;

export function suggestDailySetup(
  templates: NoteTemplate[], folders: Folder[], notes: NoteListItem[],
): TemplateSetup & { templateNoteId: string | null; certain: boolean } {
  const nameRank = (id: string | null) => {
    const name = folders.find((folder) => folder.id === id)?.name.trim() ?? "";
    return DAILY_ONLY.test(name) ? 2 : DAILY_NAME.test(name) ? 1 : 0;
  };
  // 월별 하위 폴더에 정리한 노트도 이름이 데일리인 위쪽 폴더의 것으로 센다.
  const dailyFolder = (folderId: string | null) =>
    folderIds(folderId, folders).filter((id) => nameRank(id) > 0).reverse().sort((a, b) => nameRank(b) - nameRank(a))[0] ?? null;
  const groups = new Map<string, { folderId: string | null; rank: number; format: string; count: number; latest: string }>();
  for (const note of notes) {
    const format = TITLE_FORMATS.find(([pattern]) => pattern.test(note.title.trim()))?.[1];
    if (!format) continue;
    const daily = dailyFolder(note.folder_id);
    const folderId = daily ?? note.folder_id ?? null;
    const key = `${folderId ?? ""}|${format}`;
    const group = groups.get(key) ?? { folderId, rank: nameRank(daily), format, count: 0, latest: "" };
    group.count += 1;
    const day = note.title.replace(/\D/g, "");
    if (day > group.latest) group.latest = day;
    groups.set(key, group);
  }
  const now = Date.now();
  const recent = (group: { latest: string }) => {
    const [, year, month, date] = /^(\d{4})(\d{2})(\d{2})$/.exec(group.latest) ?? [];
    return now - new Date(Number(year), Number(month) - 1, Number(date)).getTime() < RECENT_MS;
  };
  // 이름이 데일리인 폴더, 요즘도 쓰는 폴더, 노트가 많은 폴더 순서.
  const [best] = [...groups.values()].sort((a, b) =>
    b.rank - a.rank || Number(recent(b)) - Number(recent(a)) || b.count - a.count);
  const [namedFolder] = folders.filter((folder) => nameRank(folder.id) > 0).sort((a, b) => nameRank(b.id) - nameRank(a.id));
  const found = best && best.rank >= nameRank(namedFolder?.id ?? null) ? best : { folderId: namedFolder?.id ?? null, format: "YYYY-MM-DD" };
  const certain = found === best && best.rank === 2 && recent(best) && best.count >= ENOUGH_NOTES
    && folders.filter((folder) => nameRank(folder.id) === 2).length === 1;

  const existing = templates.find((template) => DAILY_NAME.test(template.name));
  const example = dailyExample(found.format);
  if (!existing) {
    const note = found.folderId
      ? notes.find((item) => TEMPLATE_NOTE.test(item.title.trim()) && folderIds(item.folder_id, folders).includes(found.folderId!))
      : undefined;
    return {
      id: null, certain, templateNoteId: note?.id ?? null, notice: NOTICE,
      // 양식 노트가 있으면 복사하지 않고 그 노트를 본문으로 쓴다. 노트를 고치면 다음 날부터 반영된다.
      draft: {
        ...EMPTY_TEMPLATE, ...example, content: note ? "" : example.content, content_note_id: note?.id ?? null,
        target_folder_id: found.folderId,
      },
    };
  }
  const { id, ...body } = existing;
  return {
    id,
    certain: false,
    templateNoteId: null,
    notice: NOTICE,
    draft: { ...body, daily: true, title: body.title.trim() || example.title, target_folder_id: body.target_folder_id ?? found.folderId },
  };
}
