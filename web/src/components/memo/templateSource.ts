// 템플릿의 본문을 정한다: 템플릿에 적어 둔 글이거나, 본문으로 지정한 노트의 지금 내용.

import { ApiError, type TemplateBody } from "@/lib/api";
import { getNoteOrCopy } from "@/lib/offlineApi";
import { TemplateError } from "./templateSandbox";

export const hasBody = (template: TemplateBody) => !!template.content || !!template.content_note_id;

/** 본문을 채운 템플릿. 지정한 노트는 쓸 때마다 새로 읽으므로, 노트를 고치면 다음 노트부터 반영된다. */
export async function withBody<T extends TemplateBody>(token: string, template: T): Promise<T> {
  if (!template.content_note_id) return template;
  try {
    const note = await getNoteOrCopy(token, template.content_note_id);
    if (!note.deleted_at) return { ...template, content: note.content };
  } catch (error) {
    if (!(error instanceof ApiError) || error.status !== 404) throw error;
  }
  throw new TemplateError(`'${template.name || "이 템플릿"}'의 본문으로 정한 노트가 지워졌습니다. 노트 템플릿 창에서 다시 골라 주세요.`);
}
