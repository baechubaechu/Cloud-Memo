"use client";

// 단축키를 한곳에서 보고 정하는 창: 노트 열기, 앱 명령, 템플릿. 누르는 즉시 저장한다.
// 템플릿의 단축키는 템플릿에, 나머지는 단축키 설정에 저장된다.

import { useEffect, useRef, useState } from "react";
import { api, type NoteTemplate, type ShortcutBinding, type ShortcutSettings, type TemplateSettings } from "@/lib/api";
import { IconX } from "./Icons";
import { ShortcutField } from "./ShortcutField";
import { TODAY_COMMAND, shortcutLabel } from "./templateShortcuts";
import { useModalDialog } from "./useModalDialog";

const FIXED: Array<[string, string]> = [
  ["명령 찾기", "Ctrl/Cmd+K, Ctrl/Cmd+P"],
  ["되돌리기 / 다시 하기", "Ctrl/Cmd+Z / Ctrl/Cmd+Y"],
  ["앞뒤로 이동", "Ctrl/Cmd+Alt+←, →"],
  ["새 탭 / 탭 닫기 / 다음 탭 (설치한 앱에서만)", "Ctrl+T / Ctrl+W / Ctrl+Tab"],
];
const FIELD = "w-full min-w-0 rounded border border-ink-900/20 bg-white px-2.5 py-2 text-sm outline-none focus:border-emerald-600";
const SHOWN = 8;

type Row = { key: string; name: string; detail?: string; value: string | null; save: (shortcut: string | null) => Promise<void> };
export type ShortcutNote = { id: string; title: string; path: string };

export function ShortcutManager({ token, startNoteId, commands, notes, settings, templates, onSettings, onTemplates, onClose }: {
  token: string;
  /** 단축키를 정하려고 고른 노트. */
  startNoteId: string | null;
  commands: Array<{ id: string; title: string }>;
  notes: ShortcutNote[];
  settings: ShortcutSettings;
  templates: NoteTemplate[];
  onSettings: (settings: ShortcutSettings) => void;
  onTemplates: (settings: TemplateSettings) => void;
  onClose: () => void;
}) {
  const [adding, setAdding] = useState<string | null>(
    settings.shortcuts.some((item) => item.note_id === startNoteId) ? null : startNoteId,
  );
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const addingRef = useRef<HTMLInputElement>(null);
  const dialogRef = useModalDialog(onClose, busy, addingRef);
  useEffect(() => { if (adding) addingRef.current?.focus(); }, [adding]);

  const daily = templates.find((template) => template.daily);
  const noteOf = (id: string) => notes.find((note) => note.id === id);
  const bindingOf = (match: (item: ShortcutBinding) => boolean) => settings.shortcuts.find(match)?.shortcut ?? null;

  /** match 에 걸리는 연결을 shortcut 으로 바꾼다. null 이면 뺀다. */
  async function saveBinding(match: (item: ShortcutBinding) => boolean, target: Omit<ShortcutBinding, "shortcut">, shortcut: string | null) {
    const rest = settings.shortcuts.filter((item) => !match(item));
    onSettings(await api.saveShortcuts(token, { shortcuts: shortcut ? [...rest, { ...target, shortcut }] : rest }));
  }
  async function saveTemplate({ id, ...body }: NoteTemplate, shortcut: string | null) {
    onTemplates(await api.saveTemplate(token, id, { ...body, shortcut }));
  }

  const noteRow = (id: string): Row => ({
    key: `note-${id}`, name: noteOf(id)?.title ?? "삭제된 노트", detail: noteOf(id)?.path,
    value: bindingOf((item) => item.note_id === id),
    save: async (shortcut) => {
      await saveBinding((item) => item.note_id === id, { note_id: id }, shortcut);
      setAdding(null);
    },
  });
  const noteRows = [...new Set([...settings.shortcuts.flatMap((item) => item.note_id ?? []), ...(adding ? [adding] : [])])].map(noteRow);
  const commandRows: Row[] = commands.map(({ id, title }) => {
    const isCommand = (item: ShortcutBinding) => item.command === id;
    const own = bindingOf(isCommand);
    if (id !== TODAY_COMMAND || !daily) return { key: id, name: title, value: own, save: (shortcut) => saveBinding(isCommand, { command: id }, shortcut) };
    // 오늘 노트의 단축키는 템플릿 창에서도 정하므로 템플릿에 둔다.
    return {
      key: id, name: title, value: daily.shortcut ?? own,
      save: async (shortcut) => {
        if (own) await saveBinding(isCommand, { command: id }, null);
        await saveTemplate(daily, shortcut);
      },
    };
  });
  const templateRows: Row[] = templates.filter((template) => !template.daily).map((template) => ({
    key: `template-${template.id}`, name: `${template.name} 새 노트`, value: template.shortcut,
    save: (shortcut) => saveTemplate(template, shortcut),
  }));
  const rows = [...noteRows, ...commandRows, ...templateRows];

  async function change(row: Row, shortcut: string | null) {
    // 저장하는 동안 칸을 잠그면 포커스가 빠지므로, 잠그지 않고 입력만 무시한다.
    if (busy) return;
    const owner = shortcut ? rows.find((item) => item.key !== row.key && item.value === shortcut) : undefined;
    if (owner) {
      setNotice("");
      setError(`${shortcutLabel(shortcut)}: ‘${owner.name}’에서 쓰고 있습니다. 먼저 그쪽을 해제해 주세요.`);
      return;
    }
    setBusy(true); setError(null); setNotice("");
    try {
      await row.save(shortcut);
      setNotice(shortcut ? `${row.name}: ${shortcutLabel(shortcut)} 저장됨` : `${row.name}: 단축키를 해제했습니다.`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  const wanted = query.trim().toLowerCase();
  const found = wanted ? notes.filter((note) => note.title.toLowerCase().includes(wanted) && !noteRows.some((row) => row.key === `note-${note.id}`)) : [];
  const renderRow = (row: Row) => (
    <li key={row.key} className="grid items-center gap-x-3 gap-y-1 py-1.5 sm:grid-cols-[minmax(0,1fr)_260px]">
      <span className="min-w-0 break-words text-sm">{row.name}{row.detail ? <span className="block text-xs text-ink-900/65">{row.detail}</span> : null}</span>
      <ShortcutField label={`${row.name} 단축키`} value={row.value} disabled={false} onChange={(shortcut) => void change(row, shortcut)} className={FIELD} inputRef={row.key === `note-${adding}` ? addingRef : undefined} />
    </li>
  );

  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/25 p-3" onMouseDown={(event) => { if (event.target === event.currentTarget && !busy) onClose(); }}>
      <div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="shortcut-dialog-title" tabIndex={-1} className="flex max-h-[90dvh] w-full max-w-[680px] flex-col overflow-hidden rounded-md border border-ink-900/15 bg-white text-ink-900 shadow-xl outline-none">
        <header className="flex items-center justify-between border-b border-ink-900/10 px-4 py-3">
          <h2 id="shortcut-dialog-title" className="text-base font-semibold">단축키</h2>
          <button type="button" aria-label="단축키 창 닫기" title="닫기" disabled={busy} onClick={onClose} className="grid h-8 w-8 place-items-center rounded hover:bg-black/5 touch:h-11 touch:w-11"><IconX /></button>
        </header>
        <div className="min-h-0 flex-1 space-y-5 overflow-auto p-4">
          <p className="text-xs leading-5 text-ink-900/65">칸을 누르고 원하는 키를 누르면 바로 저장됩니다. Shift·Ctrl·Alt와 Enter, 또는 Ctrl+Alt와 영문자·숫자를 쓸 수 있습니다. Shift+Enter를 정하면 본문에서도 줄바꿈 대신 실행됩니다.</p>
          <section aria-labelledby="shortcut-notes">
            <h3 id="shortcut-notes" className="text-sm font-semibold">노트 열기</h3>
            <ul className="mt-1">{noteRows.map(renderRow)}</ul>
            <input type="search" aria-label="단축키로 열 노트 찾기" placeholder="단축키로 열 노트를 제목으로 찾기" value={query} disabled={busy} onChange={(event) => setQuery(event.target.value)} className={`${FIELD} mt-1`} />
            {wanted ? <ul aria-label="찾은 노트" className="mt-1 rounded border border-ink-900/15">
              {found.slice(0, SHOWN).map((note) => <li key={note.id}>
                <button type="button" disabled={busy} onClick={() => { setAdding(note.id); setQuery(""); setError(null); setNotice(""); }} className="block w-full px-3 py-2 text-left text-sm hover:bg-black/5"><span className="break-words">{note.title}</span><span className="block text-xs text-ink-900/65">{note.path}</span></button>
              </li>)}
              {!found.length ? <li className="px-3 py-2 text-sm text-ink-900/65">제목이 맞는 노트가 없습니다.</li> : null}
              {found.length > SHOWN ? <li className="px-3 py-2 text-xs text-ink-900/65">{found.length}개 중 {SHOWN}개만 보입니다. 제목을 더 적어 주세요.</li> : null}
            </ul> : null}
          </section>
          <section aria-labelledby="shortcut-commands">
            <h3 id="shortcut-commands" className="text-sm font-semibold">명령</h3>
            <ul className="mt-1">{commandRows.map(renderRow)}</ul>
          </section>
          {templateRows.length ? <section aria-labelledby="shortcut-templates">
            <h3 id="shortcut-templates" className="text-sm font-semibold">템플릿</h3>
            <ul className="mt-1">{templateRows.map(renderRow)}</ul>
          </section> : null}
          <section aria-labelledby="shortcut-fixed">
            <h3 id="shortcut-fixed" className="text-sm font-semibold">바꿀 수 없는 단축키</h3>
            <dl className="mt-1">{FIXED.map(([name, keys]) => <div key={name} className="grid gap-x-3 py-1.5 text-sm sm:grid-cols-[minmax(0,1fr)_260px]"><dt>{name}</dt><dd className="text-ink-900/65">{keys}</dd></div>)}</dl>
          </section>
        </div>
        {error || notice ? <div role={error ? "alert" : "status"} className={`border-t px-4 py-2 text-sm ${error ? "text-red-700" : "text-emerald-800"}`}>{error || notice}</div> : null}
      </div>
    </div>
  );
}
