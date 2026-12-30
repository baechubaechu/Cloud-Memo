import type { Reminder } from "./api";

/** Windows 앱이 읽는 모양: 첫 줄 "reminders:", 그다음 줄마다 시각(1970년부터의 밀리초), 노트, 할 일을 탭으로 나눈다. */
export function reminderMessage(reminders: Pick<Reminder, "at" | "note_id" | "label">[]): string {
  return ["reminders:", ...reminders.map((row) => [row.at, row.note_id, row.label.replace(/\s+/g, " ")].join("\t"))].join("\n");
}
