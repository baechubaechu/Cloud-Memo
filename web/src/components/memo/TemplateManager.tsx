"use client";

import { useEffect, useRef, useState } from "react";
import { api, type Folder, type NoteTemplate, type TemplateBody, type TemplateSettings } from "@/lib/api";
import { IconFilePlus, IconPlus, IconSave, IconTrash, IconX } from "./Icons";
import { folderLinkPath } from "./wikilinkPaths";
import type { TemplateSetup } from "./dailySetup";
import { TEMPLATE_SNIPPETS, dailyExample } from "./templateExamples";
import type { TemplateResult } from "./templateSandbox";
import { shortcutLabel, templateShortcut } from "./templateShortcuts";

const emptyDraft: TemplateBody = { name: "", title: "", content: "", shortcut: null, target_folder_id: null, daily: false };
const fieldClass = "w-full min-w-0 rounded border border-ink-900/20 bg-white px-2.5 py-2 text-sm outline-none focus:border-emerald-600";

export function TemplateManager({ token, setup, settings, folders, onSettings, onClose, onCreate, onInsert, onPreview, canInsert, confirm, confirmationOpen }: {
  token: string;
  /** 오늘 노트를 처음 설정할 때 채워 둘 양식. */
  setup: TemplateSetup | null;
  settings: TemplateSettings;
  folders: Folder[];
  onSettings: (settings: TemplateSettings) => void;
  onClose: () => void;
  /** 둘 다 실패하면 보여 줄 문장을, 성공하거나 사용자가 그만두면 null 을 돌려준다. */
  onCreate: (template: NoteTemplate) => Promise<string | null>;
  onInsert: (template: NoteTemplate) => Promise<string | null>;
  onPreview: (template: TemplateBody) => Promise<TemplateResult | null>;
  canInsert: boolean;
  confirm: (message: string) => Promise<boolean>;
  confirmationOpen: boolean;
}) {
  const [selected, setSelected] = useState<string | null>(setup ? setup.id : settings.templates[0]?.id ?? null);
  const [draft, setDraft] = useState<TemplateBody>(setup?.draft ?? settings.templates[0] ?? emptyDraft);
  const [savedDraft, setSavedDraft] = useState<TemplateBody>((setup ? settings.templates.find((item) => item.id === setup.id) : settings.templates[0]) ?? emptyDraft);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState(setup ? "오늘 노트로 쓸 템플릿이 아직 없어 짐작한 값으로 채웠습니다. 제목 형식, 본문, 대상 폴더를 확인하고 저장해 주세요." : "");
  const [preview, setPreview] = useState<TemplateResult | null>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  const dirty = JSON.stringify(draft) !== JSON.stringify(savedDraft);
  const closeRef = useRef<() => void>(() => {});
  const confirmationRef = useRef(confirmationOpen);
  confirmationRef.current = confirmationOpen;
  closeRef.current = () => { if (!busy) void (async () => { if (!dirty || await confirm("저장하지 않은 템플릿 변경을 버리시겠어요?")) onClose(); })(); };
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    dialogRef.current?.focus();
    const keydown = (event: KeyboardEvent) => {
      if (confirmationRef.current) return;
      if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); closeRef.current(); }
      if (event.key !== "Tab") return;
      const elements = Array.from(dialogRef.current?.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled),select:not(:disabled),textarea:not(:disabled)') ?? []);
      const first = elements[0], last = elements[elements.length - 1];
      if (!first) return;
      if (event.shiftKey && (document.activeElement === first || document.activeElement === dialogRef.current)) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && (document.activeElement === last || document.activeElement === dialogRef.current)) { event.preventDefault(); first.focus(); }
    };
    document.addEventListener("keydown", keydown, true);
    return () => { document.removeEventListener("keydown", keydown, true); previous?.focus(); };
  }, []);

  async function choose(template: NoteTemplate | null) {
    if (dirty && !(await confirm("저장하지 않은 템플릿 변경을 버리시겠어요?"))) return;
    setSelected(template?.id ?? null);
    setDraft(template ?? { ...emptyDraft });
    setSavedDraft(template ?? { ...emptyDraft });
    setError(null); setNotice(""); setPreview(null);
  }
  function insertSnippet(text: string) {
    const body = bodyRef.current;
    const from = body?.selectionStart ?? draft.content.length;
    const to = body?.selectionEnd ?? from;
    setDraft({ ...draft, content: draft.content.slice(0, from) + text + draft.content.slice(to) });
    window.requestAnimationFrame(() => { body?.focus(); body?.setSelectionRange(from + text.length, from + text.length); });
  }
  async function run(work: () => Promise<string | null>) {
    setBusy(true); setError(null); setNotice("");
    try { setError(await work()); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  }
  async function save() {
    setBusy(true); setError(null); setNotice("");
    try {
      const result = await api.saveTemplate(token, selected, draft);
      const saved = selected ? result.templates.find((t) => t.id === selected) : result.templates.find((t) => !settings.templates.some((old) => old.id === t.id));
      onSettings(result);
      if (saved) { setSelected(saved.id); setDraft(saved); setSavedDraft(saved); }
      setNotice("저장되었습니다.");
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  }
  async function remove() {
    if (!selected || !(await confirm("이 템플릿을 삭제하시겠어요? 단축키도 해제됩니다. 기존 노트는 유지됩니다."))) return;
    setBusy(true); setError(null);
    try {
      onSettings(await api.deleteTemplate(token, selected));
      setSelected(null); setDraft({ ...emptyDraft }); setSavedDraft({ ...emptyDraft }); setNotice("삭제되었습니다.");
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  }
  const locations = [{ id: "root", name: "최상위" }, ...folders.map((folder) => ({ id: folder.id, name: folderLinkPath(folder.id, folders) ?? folder.name }))].sort((a, b) => a.id === "root" ? -1 : b.id === "root" ? 1 : a.name.localeCompare(b.name, "ko"));

  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/25 p-3" onMouseDown={(event) => { if (event.target === event.currentTarget) closeRef.current(); }}>
      <div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="template-dialog-title" inert={confirmationOpen} tabIndex={-1} className="flex max-h-[90dvh] w-full max-w-[900px] flex-col overflow-hidden rounded-md border border-ink-900/15 bg-white text-ink-900 shadow-xl outline-none">
        <header className="flex items-center justify-between border-b border-ink-900/10 px-4 py-3">
          <h2 id="template-dialog-title" className="text-base font-semibold">노트 템플릿</h2>
          <button aria-label="템플릿 창 닫기" title="닫기" disabled={busy} onClick={() => closeRef.current()} className="grid h-8 w-8 place-items-center rounded hover:bg-black/5"><IconX /></button>
        </header>
          <div className="grid min-h-0 flex-1 grid-cols-1 overflow-auto sm:grid-cols-[210px_minmax(0,1fr)]">
            <aside className="border-b border-ink-900/10 p-3 sm:border-b-0 sm:border-r">
              <button disabled={busy} onClick={() => void choose(null)} className="mb-2 flex items-center gap-2 px-2 py-2 text-sm font-medium"><IconPlus />새 템플릿</button>
              <div className="max-h-36 overflow-y-auto sm:max-h-[55dvh]">
                {settings.templates.map((template) => <button key={template.id} disabled={busy} onClick={() => void choose(template)} className={`block w-full break-words rounded px-2 py-2 text-left text-sm ${selected === template.id ? "bg-emerald-50 text-emerald-900" : "hover:bg-black/5"}`}>{template.name}</button>)}
              </div>
            </aside>
            <form className="min-w-0 space-y-3 p-4" onSubmit={(event) => { event.preventDefault(); void save(); }}>
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="block text-xs font-medium">이름<input autoComplete="off" required maxLength={128} disabled={busy} value={draft.name} onChange={(event) => setDraft({ ...draft, name: event.target.value })} className={`${fieldClass} mt-1`} /></label>
                <label className="block text-xs font-medium">기본 제목<input maxLength={512} disabled={busy} value={draft.title} onChange={(event) => setDraft({ ...draft, title: event.target.value })} placeholder="무제 노트" className={`${fieldClass} mt-1`} /></label>
              </div>
              <label className="block text-xs font-medium">Markdown 본문<textarea ref={bodyRef} disabled={busy} value={draft.content} onChange={(event) => setDraft({ ...draft, content: event.target.value })} className={`${fieldClass} mt-1 min-h-44 resize-y font-mono text-[13px] leading-6 sm:min-h-60`} /></label>
              <div className="flex flex-wrap items-center gap-2">
                <select aria-label="넣을 항목 고르기" disabled={busy} value="" className={`${fieldClass} max-w-64`} onChange={(event) => { if (event.target.value) insertSnippet(event.target.value); }}>
                  <option value="">항목 넣기…</option>
                  {TEMPLATE_SNIPPETS.map((group) => <optgroup key={group.group} label={group.group}>
                    {group.items.map((item) => <option key={item.label} value={item.text}>{item.label}</option>)}
                  </optgroup>)}
                </select>
                <button type="button" disabled={busy || (!draft.title && !draft.content)} onClick={() => void run(async () => { setPreview(await onPreview(draft)); return null; })} className="rounded border border-ink-900/20 px-3 py-2 text-sm disabled:opacity-40">미리보기</button>
                {!selected && !dirty ? <button type="button" disabled={busy} onClick={() => setDraft({ ...draft, ...dailyExample() })} className="rounded border border-ink-900/20 px-3 py-2 text-sm">데일리 예시로 채우기</button> : null}
              </div>
              <p className="text-xs leading-5 text-ink-900/65">옵시디언 Templater 문법(<code>{"<% tp.… %>"}</code>, <code>{"<%* 코드 %>"}</code>)과 <code>{"{{date:YYYY-MM-DD}}"}</code> 형식을 제목과 본문에 쓸 수 있습니다.</p>
              {preview ? <section aria-label="미리보기 결과" className="rounded border border-ink-900/15 bg-[#f8f8f7]">
                <div className="flex items-center justify-between border-b border-ink-900/10 px-3 py-1.5">
                  <h3 className="min-w-0 break-words text-xs font-semibold">{preview.title}</h3>
                  <button type="button" aria-label="미리보기 닫기" title="미리보기 닫기" onClick={() => setPreview(null)} className="grid h-7 w-7 shrink-0 place-items-center rounded hover:bg-black/5"><IconX size={14} /></button>
                </div>
                <pre className="max-h-60 overflow-auto whitespace-pre-wrap break-words px-3 py-2 font-[inherit] text-sm leading-6">{preview.content}</pre>
              </section> : null}
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="block text-xs font-medium">{draft.daily ? "오늘 노트 열기 단축키" : "생성 단축키"}
                  <div className="mt-1 flex gap-1">
                    <input readOnly disabled={busy} aria-label="생성 단축키" title="Shift·Ctrl·Alt + Enter, 또는 Ctrl/Cmd + Alt + 영문자나 숫자" value={shortcutLabel(draft.shortcut)} placeholder="누르면 정해집니다 (예: Shift+Enter)" onKeyDown={(event) => {
                      if (event.nativeEvent.isComposing || event.nativeEvent.getModifierState("AltGraph")) return;
                      if (event.key === "Backspace" || event.key === "Delete") { event.preventDefault(); setDraft({ ...draft, shortcut: null }); return; }
                      const shortcut = templateShortcut(event.nativeEvent);
                      if (shortcut) { event.preventDefault(); event.stopPropagation(); setDraft({ ...draft, shortcut }); }
                    }} className={fieldClass} />
                    <button type="button" disabled={busy} title="단축키 해제" aria-label="단축키 해제" onClick={() => setDraft({ ...draft, shortcut: null })} className="grid w-8 shrink-0 place-items-center rounded hover:bg-black/5"><IconX size={14} /></button>
                  </div>
                </label>
                <label className="block text-xs font-medium">생성 대상 폴더<select disabled={busy} value={draft.target_folder_id ?? "root"} onChange={(event) => setDraft({ ...draft, target_folder_id: event.target.value === "root" ? null : event.target.value })} className={`${fieldClass} mt-1`}>
                  {draft.target_folder_id && !folders.some((f) => f.id === draft.target_folder_id) ? <option value={draft.target_folder_id}>삭제된 폴더</option> : null}
                  {locations.map((folder) => <option key={folder.id} value={folder.id}>{folder.name}</option>)}
                </select></label>
              </div>
              <label className="flex items-start gap-2 text-sm">
                <input type="checkbox" disabled={busy} checked={draft.daily} onChange={(event) => setDraft({ ...draft, daily: event.target.checked })} className="mt-1 accent-emerald-700" />
                <span>오늘 노트로 사용<span className="block text-xs leading-5 text-ink-900/65">“오늘 노트 열기”가 이 템플릿과 폴더로 하루에 한 개씩 만들고, 이미 있으면 그 노트를 엽니다.</span></span>
              </label>
              <div className="flex flex-wrap items-center gap-2 border-t border-ink-900/10 pt-3">
                <button disabled={busy || !draft.name.trim()} type="submit" className="flex items-center gap-2 rounded bg-emerald-700 px-3 py-2 text-sm text-white disabled:opacity-40"><IconSave />저장</button>
                <button type="button" disabled={busy || !selected || dirty || (!!draft.target_folder_id && !folders.some((folder) => folder.id === draft.target_folder_id))} onClick={() => {
                  const template = settings.templates.find((t) => t.id === selected);
                  if (template) void run(() => onCreate(template));
                }} className="flex items-center gap-2 rounded border border-ink-900/20 px-3 py-2 text-sm disabled:opacity-40"><IconFilePlus />{draft.daily ? "오늘 노트 열기" : "새 노트 만들기"}</button>
                <button type="button" disabled={busy || !selected || dirty || !canInsert || !draft.content} onClick={() => {
                  const template = settings.templates.find((t) => t.id === selected);
                  if (template) void run(() => onInsert(template));
                }} className="flex items-center gap-2 rounded border border-ink-900/20 px-3 py-2 text-sm disabled:opacity-40"><IconPlus />현재 노트에 삽입</button>
                <button type="button" disabled={busy || !selected} title="템플릿 삭제" aria-label="템플릿 삭제" onClick={() => void remove()} className="ml-auto grid h-9 w-9 place-items-center rounded text-red-700 hover:bg-red-50 disabled:opacity-30"><IconTrash /></button>
              </div>
            </form>
          </div>
        {error || notice ? <div role={error ? "alert" : "status"} className={`border-t px-4 py-2 text-sm ${error ? "text-red-700" : "text-emerald-800"}`}>{error || notice}</div> : null}
      </div>
    </div>
  );
}
