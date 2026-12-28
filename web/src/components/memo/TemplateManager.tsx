"use client";

import { useEffect, useRef, useState } from "react";
import { api, type Folder, type NoteTemplate, type TemplateBody, type TemplateSettings } from "@/lib/api";
import { IconFilePlus, IconPlus, IconSave, IconTrash, IconX } from "./Icons";
import { folderLinkPath } from "./wikilinkPaths";
import type { TemplateSetup } from "./dailySetup";
import { TEMPLATE_SNIPPETS, dailyExample } from "./templateExamples";
import { EMPTY_TEMPLATE } from "./folderTemplates";
import { NotePicker, type PickableNote } from "./NotePicker";
import { hasBody } from "./templateSource";
import { ShortcutField } from "./ShortcutField";
import { TemplateImport } from "./TemplateImport";
import type { TemplateResult } from "./templateSandbox";

const fieldClass = "w-full min-w-0 rounded border border-ink-900/20 bg-white px-2.5 py-2 text-sm outline-none focus:border-emerald-600";

export function TemplateManager({ token, setup, settings, folders, notes, onSettings, onClose, onCreate, onInsert, onPreview, canInsert, confirm, confirmationOpen }: {
  token: string;
  /** 열 때 채워 둘 양식 (오늘 노트 첫 설정, 노트를 템플릿으로 등록). */
  setup: TemplateSetup | null;
  settings: TemplateSettings;
  folders: Folder[];
  notes: PickableNote[];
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
  const [draft, setDraft] = useState<TemplateBody>(setup?.draft ?? settings.templates[0] ?? EMPTY_TEMPLATE);
  const [savedDraft, setSavedDraft] = useState<TemplateBody>((setup ? settings.templates.find((item) => item.id === setup.id) : settings.templates[0]) ?? EMPTY_TEMPLATE);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState(setup?.notice ?? "");
  const [preview, setPreview] = useState<TemplateResult | null>(null);
  const [pickingNote, setPickingNote] = useState(false);
  const [importing, setImporting] = useState(false);
  const [importedIds, setImportedIds] = useState<string[]>([]);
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
    show(template);
  }
  function show(template: NoteTemplate | null) {
    setImporting(false);
    setPickingNote(false);
    setSelected(template?.id ?? null);
    setDraft(template ?? { ...EMPTY_TEMPLATE });
    setSavedDraft(template ?? { ...EMPTY_TEMPLATE });
    setError(null); setNotice(""); setPreview(null);
  }
  function imported(ids: string[]) {
    setImportedIds(ids);
    setImporting(false);
  }
  // 등록한 목록은 부모가 다시 내려준 뒤에야 보이므로 그때 첫 번째 것을 연다.
  useEffect(() => {
    const first = settings.templates.find((template) => template.id === importedIds[0]);
    if (!first) return;
    show(first);
    setNotice(`${importedIds.length}개를 등록했습니다. 자동 적용 폴더는 템플릿마다 이 창에서 바꿀 수 있습니다.`);
    setImportedIds([]);
  }, [importedIds, settings]);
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
      setSelected(null); setDraft({ ...EMPTY_TEMPLATE }); setSavedDraft({ ...EMPTY_TEMPLATE }); setNotice("삭제되었습니다.");
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  }
  const bodyNote = notes.find((note) => note.id === draft.content_note_id);
  // 이름이 양식 같은 노트를 먼저 권한다. 대상 폴더에 있는 것이 위로.
  const targetPath = folderLinkPath(draft.target_folder_id, folders);
  const formNotes = notes.filter((note) => /템플릿|template/i.test(note.title))
    .sort((a, b) => Number(b.path === targetPath) - Number(a.path === targetPath));
  const autoFolders = draft.auto_folder_ids ?? [];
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
              <button disabled={busy} aria-pressed={importing} onClick={() => void (async () => { if (!dirty || await confirm("저장하지 않은 템플릿 변경을 버리시겠어요?")) { show(settings.templates.find((item) => item.id === selected) ?? null); setImporting(true); } })()} className="mb-2 flex items-center gap-2 px-2 py-2 text-sm font-medium"><IconFilePlus />노트에서 가져오기</button>
              <div className="max-h-36 overflow-y-auto sm:max-h-[55dvh]">
                {settings.templates.map((template) => <button key={template.id} disabled={busy} onClick={() => void choose(template)} className={`block w-full break-words rounded px-2 py-2 text-left text-sm ${selected === template.id ? "bg-emerald-50 text-emerald-900" : "hover:bg-black/5"}`}>{template.name}</button>)}
              </div>
            </aside>
            {importing ? <TemplateImport token={token} settings={settings} folders={folders} onSettings={onSettings} onCancel={() => setImporting(false)} onDone={imported} /> : <form className="min-w-0 space-y-3 p-4" onSubmit={(event) => { event.preventDefault(); void save(); }}>
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="block text-xs font-medium">이름<input autoComplete="off" required maxLength={128} disabled={busy} value={draft.name} onChange={(event) => setDraft({ ...draft, name: event.target.value })} className={`${fieldClass} mt-1`} /></label>
                <label className="block text-xs font-medium">기본 제목<input maxLength={512} disabled={busy} value={draft.title} onChange={(event) => setDraft({ ...draft, title: event.target.value })} placeholder="무제 노트" className={`${fieldClass} mt-1`} /></label>
              </div>
              {draft.content_note_id ? <div className="rounded border border-ink-900/15 bg-[#f8f8f7] px-3 py-2.5 text-sm">
                <div className="text-xs font-medium">본문으로 쓰는 노트</div>
                <div className="mt-1 break-words">{bodyNote ? bodyNote.title : "지워진 노트"}{bodyNote ? <span className="block text-xs text-ink-900/65">{bodyNote.path}</span> : null}</div>
                <p className="mt-1 text-xs leading-5 text-ink-900/65">노트를 만들 때마다 이 노트의 그때 내용을 그대로 가져옵니다. 양식을 바꾸려면 이 노트를 고치세요.</p>
                <div className="mt-2 flex flex-wrap gap-2">
                  <button type="button" disabled={busy} onClick={() => setPickingNote(!pickingNote)} className="rounded border border-ink-900/20 bg-white px-3 py-1.5 text-sm">다른 노트 고르기</button>
                  <button type="button" disabled={busy} onClick={() => { setPickingNote(false); setDraft({ ...draft, content_note_id: null }); }} className="rounded border border-ink-900/20 bg-white px-3 py-1.5 text-sm">본문 직접 쓰기</button>
                </div>
              </div> : <>
              <label className="block text-xs font-medium">Markdown 본문<textarea ref={bodyRef} disabled={busy} value={draft.content} onChange={(event) => setDraft({ ...draft, content: event.target.value })} className={`${fieldClass} mt-1 min-h-44 resize-y font-mono text-[13px] leading-6 sm:min-h-60`} /></label>
              </>}
              {pickingNote ? <NotePicker autoFocus label="본문으로 쓸 노트 찾기" placeholder="본문으로 쓸 노트를 제목으로 찾기" notes={notes} suggestions={formNotes} disabled={busy} className={fieldClass} onPick={(id) => { setPickingNote(false); setPreview(null); setDraft({ ...draft, content_note_id: id }); }} /> : null}
              <div className="flex flex-wrap items-center gap-2">
                {draft.content_note_id ? null : <select aria-label="넣을 항목 고르기" disabled={busy} value="" className={`${fieldClass} max-w-64`} onChange={(event) => { if (event.target.value) insertSnippet(event.target.value); }}>
                  <option value="">항목 넣기…</option>
                  {TEMPLATE_SNIPPETS.map((group) => <optgroup key={group.group} label={group.group}>
                    {group.items.map((item) => <option key={item.label} value={item.text}>{item.label}</option>)}
                  </optgroup>)}
                </select>}
                {draft.content_note_id ? null : <button type="button" disabled={busy} aria-expanded={pickingNote} onClick={() => setPickingNote(!pickingNote)} className="rounded border border-ink-900/20 px-3 py-2 text-sm">노트를 본문으로 쓰기</button>}
                <button type="button" disabled={busy || (!draft.title && !hasBody(draft))} onClick={() => void run(async () => { setPreview(await onPreview(draft)); return null; })} className="rounded border border-ink-900/20 px-3 py-2 text-sm disabled:opacity-40">미리보기</button>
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
                  <div className="mt-1"><ShortcutField label="생성 단축키" value={draft.shortcut} disabled={busy} onChange={(shortcut) => setDraft({ ...draft, shortcut })} className={fieldClass} /></div>
                </label>
                <label className="block text-xs font-medium">생성 대상 폴더<select disabled={busy} value={draft.target_folder_id ?? "root"} onChange={(event) => setDraft({ ...draft, target_folder_id: event.target.value === "root" ? null : event.target.value })} className={`${fieldClass} mt-1`}>
                  {draft.target_folder_id && !folders.some((f) => f.id === draft.target_folder_id) ? <option value={draft.target_folder_id}>삭제된 폴더</option> : null}
                  {locations.map((folder) => <option key={folder.id} value={folder.id}>{folder.name}</option>)}
                </select></label>
              </div>
              <div>
                <label className="block text-xs font-medium">자동 적용 폴더<select aria-label="자동 적용 폴더" disabled={busy} value="" onChange={(event) => { if (event.target.value) setDraft({ ...draft, auto_folder_ids: [...autoFolders, event.target.value] }); }} className={`${fieldClass} mt-1`}>
                  <option value="">폴더 추가…</option>
                  {locations.filter((folder) => folder.id !== "root" && !autoFolders.includes(folder.id)).map((folder) => {
                    const owner = settings.templates.find((item) => item.id !== selected && item.auto_folder_ids?.includes(folder.id));
                    return <option key={folder.id} value={folder.id}>{folder.name}{owner ? ` (지금은 ${owner.name})` : ""}</option>;
                  })}
                </select></label>
                {autoFolders.length ? <ul aria-label="자동 적용 폴더 목록" className="mt-2 flex flex-wrap gap-1.5">
                  {autoFolders.map((id) => {
                    const name = locations.find((folder) => folder.id === id)?.name ?? "삭제된 폴더";
                    return <li key={id} className="flex min-w-0 items-center gap-1 rounded border border-ink-900/15 bg-[#f8f8f7] py-0.5 pl-2 pr-0.5 text-sm">
                      <span className="min-w-0 break-words">{name}</span>
                      <button type="button" disabled={busy} aria-label={`${name} 자동 적용 해제`} title="자동 적용 해제" onClick={() => setDraft({ ...draft, auto_folder_ids: autoFolders.filter((item) => item !== id) })} className="grid h-7 w-7 shrink-0 place-items-center rounded hover:bg-black/5"><IconX size={14} /></button>
                    </li>;
                  })}
                </ul> : null}
                <p className="mt-1 text-xs leading-5 text-ink-900/65">이 폴더와 하위 폴더에서 새 노트를 만들면 이 템플릿이 적용됩니다. 하위 폴더에 따로 정한 템플릿이 있으면 그 템플릿을 씁니다.</p>
              </div>
              <label className="flex items-start gap-2 text-sm">
                <input type="checkbox" disabled={busy} checked={draft.daily} onChange={(event) => setDraft({ ...draft, daily: event.target.checked })} className="mt-1 accent-emerald-700" />
                <span>오늘 노트로 사용<span className="block text-xs leading-5 text-ink-900/65">“오늘 노트 열기”가 이 템플릿과 폴더로 하루에 한 개씩 만들고, 이미 있으면 그 노트를 엽니다.</span></span>
              </label>
              {draft.daily ? <label className="ml-6 flex items-start gap-2 text-sm">
                <input type="checkbox" disabled={busy} checked={draft.daily_auto} onChange={(event) => setDraft({ ...draft, daily_auto: event.target.checked })} className="mt-1 accent-emerald-700" />
                <span>매일 자동으로 만들기<span className="block text-xs leading-5 text-ink-900/65">앱이 꺼져 있어도 정한 시각에 만듭니다. 그 전에는 “오늘 노트 열기”를 누르면 바로 만듭니다. 코드(<code>{"<% %>"}</code>)가 든 템플릿은 그 시각 뒤에 앱이나 바탕화면 위젯이 켜져 있을 때 만들고, 입력창이나 클립보드를 쓰면 “오늘 노트 열기”를 누를 때만 만듭니다.</span></span>
              </label> : null}
              {draft.daily && draft.daily_auto ? <label className="ml-12 flex items-center gap-2 text-sm">만드는 시각
                <input type="time" required disabled={busy} value={draft.daily_time} onChange={(event) => setDraft({ ...draft, daily_time: event.target.value })} className="rounded border border-ink-900/20 bg-white px-2 py-1.5 text-sm outline-none focus:border-emerald-600" />
              </label> : null}
              {draft.daily ? <label className="ml-6 flex items-start gap-2 text-sm">
                <input type="checkbox" disabled={busy} checked={draft.daily_carry} onChange={(event) => setDraft({ ...draft, daily_carry: event.target.checked })} className="mt-1 accent-emerald-700" />
                <span>못 끝낸 할 일 이어 가져오기<span className="block text-xs leading-5 text-ink-900/65">가장 최근 데일리 노트에서 체크하지 않은 할 일을 오늘 노트의 할 일에 더합니다. 본문에 이미 있는 할 일은 한 번만 나옵니다. 나중에 지난 노트에서 체크하면 오늘 노트에도 체크됩니다.</span></span>
              </label> : null}
              <div className="flex flex-wrap items-center gap-2 border-t border-ink-900/10 pt-3">
                <button disabled={busy || !draft.name.trim()} type="submit" className="flex items-center gap-2 rounded bg-emerald-700 px-3 py-2 text-sm text-white disabled:opacity-40"><IconSave />저장</button>
                <button type="button" disabled={busy || !selected || dirty || (!!draft.target_folder_id && !folders.some((folder) => folder.id === draft.target_folder_id))} onClick={() => {
                  const template = settings.templates.find((t) => t.id === selected);
                  if (template) void run(() => onCreate(template));
                }} className="flex items-center gap-2 rounded border border-ink-900/20 px-3 py-2 text-sm disabled:opacity-40"><IconFilePlus />{draft.daily ? "오늘 노트 열기" : "새 노트 만들기"}</button>
                <button type="button" disabled={busy || !selected || dirty || !canInsert || !hasBody(draft)} onClick={() => {
                  const template = settings.templates.find((t) => t.id === selected);
                  if (template) void run(() => onInsert(template));
                }} className="flex items-center gap-2 rounded border border-ink-900/20 px-3 py-2 text-sm disabled:opacity-40"><IconPlus />현재 노트에 삽입</button>
                <button type="button" disabled={busy || !selected} title="템플릿 삭제" aria-label="템플릿 삭제" onClick={() => void remove()} className="ml-auto grid h-9 w-9 place-items-center rounded text-red-700 hover:bg-red-50 disabled:opacity-30"><IconTrash /></button>
              </div>
            </form>}
          </div>
        {error || notice ? <div role={error ? "alert" : "status"} className={`border-t px-4 py-2 text-sm ${error ? "text-red-700" : "text-emerald-800"}`}>{error || notice}</div> : null}
      </div>
    </div>
  );
}
