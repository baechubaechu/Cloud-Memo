"use client";

// 템플릿 관리창 안에서 쌓여 있는 노트를 골라 한꺼번에 템플릿으로 등록한다. 노트는 그대로 둔다.

import { useEffect, useMemo, useState } from "react";
import { api, type Folder, type NoteListItem, type TemplateSettings } from "@/lib/api";
import { nameKey } from "./dailyNote";
import { EMPTY_TEMPLATE, suggestedFolder, templateName, templateNoteCandidates } from "./folderTemplates";
import { folderLinkPath } from "./wikilinkPaths";

const SHOWN = 200;

export function TemplateImport({ token, settings, folders, onSettings, onDone, onCancel }: {
  token: string;
  settings: TemplateSettings;
  folders: Folder[];
  onSettings: (settings: TemplateSettings) => void;
  /** 새로 등록한 템플릿 id 들. */
  onDone: (ids: string[]) => void;
  onCancel: () => void;
}) {
  const [notes, setNotes] = useState<NoteListItem[] | null>(null);
  const [withSyntax, setWithSyntax] = useState<Set<string>>(new Set());
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  /** 등록하면서 자동 적용할 폴더: 폴더 id → 노트 id. 한 폴더에는 하나만. */
  const [applied, setApplied] = useState<Map<string, string>>(new Map());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    Promise.all([api.listNotes(token, { archived: false }), api.searchNotes(token, "<% tp.")])
      .then(([rows, found]) => {
        if (!live) return;
        setNotes(rows);
        setWithSyntax(new Set(found.map((note) => note.id)));
      })
      .catch((e) => { if (live) setError(e instanceof Error ? e.message : String(e)); });
    return () => { live = false; };
  }, [token]);

  const taken = useMemo(() => new Set(settings.templates.map((template) => nameKey(template.name))), [settings]);
  const candidates = useMemo(() => templateNoteCandidates(notes ?? [], withSyntax, folders), [notes, withSyntax, folders]);
  const wanted = query.trim().toLowerCase();
  const matches = (notes ?? []).filter((note) => picked.has(note.id) || (wanted ? note.title.toLowerCase().includes(wanted) : candidates.has(note.id)));
  const rows = matches.sort((a, b) => a.title.localeCompare(b.title, "ko")).slice(0, SHOWN);

  const ownerOf = (folderId: string) => settings.templates.find((template) => template.auto_folder_ids?.includes(folderId));
  function apply(folderId: string, noteId: string | null) {
    setApplied((previous) => {
      const next = new Map(previous);
      if (noteId) next.set(folderId, noteId);
      else next.delete(folderId);
      return next;
    });
  }
  function toggle(note: NoteListItem) {
    const next = new Set(picked);
    const added = !next.delete(note.id);
    if (added) next.add(note.id);
    setPicked(next);
    const folderId = suggestedFolder(note, folders);
    if (!folderId) return;
    if (!added) { if (applied.get(folderId) === note.id) apply(folderId, null); }
    else if (!applied.has(folderId) && !ownerOf(folderId)) apply(folderId, note.id);
  }

  async function importPicked() {
    setBusy(true); setError(null);
    const known = new Set(settings.templates.map((template) => template.id));
    const names = new Set(taken);
    let latest = settings;
    let failure: string | null = null;
    for (const row of (notes ?? []).filter((note) => picked.has(note.id))) {
      try {
        const note = await api.getNote(token, row.id);
        const base = templateName(note.title) || "템플릿";
        let name = base;
        for (let number = 2; names.has(nameKey(name)); number += 1) name = `${base.slice(0, 120)} ${number}`;
        latest = await api.saveTemplate(token, null, {
          ...EMPTY_TEMPLATE, name, content: note.content,
          auto_folder_ids: [...applied].filter(([, id]) => id === row.id).map(([folderId]) => folderId),
        });
        names.add(nameKey(name));
        setPicked((previous) => { const next = new Set(previous); next.delete(row.id); return next; });
      } catch (e) {
        failure = `'${row.title}' 등록 실패: ${e instanceof Error ? e.message : String(e)}`;
        break;
      }
    }
    const added = latest.templates.filter((template) => !known.has(template.id)).map((template) => template.id);
    if (added.length) onSettings(latest);
    setBusy(false);
    if (failure) setError(added.length ? `${added.length}개를 등록한 뒤 멈췄습니다. ${failure}` : failure);
    else onDone(added);
  }

  return (
    <section aria-label="노트에서 가져오기" className="flex min-w-0 flex-col gap-3 p-4">
      <div>
        <h3 className="text-sm font-semibold">노트에서 가져오기</h3>
        <p className="mt-1 text-xs leading-5 text-ink-900/65">고른 노트의 본문을 복사해 템플릿으로 등록합니다. 노트는 그대로 남고, 나중에 노트를 고쳐도 템플릿은 바뀌지 않습니다.</p>
      </div>
      <input type="search" aria-label="노트 제목으로 찾기" placeholder="다른 노트는 제목으로 찾기" value={query} disabled={busy} onChange={(event) => setQuery(event.target.value)} className="w-full rounded border border-ink-900/20 bg-white px-2.5 py-2 text-sm outline-none focus:border-emerald-600" />
      <div className="max-h-[45dvh] min-h-24 overflow-y-auto rounded border border-ink-900/15">
        {rows.map((note) => {
          const folderId = picked.has(note.id) ? suggestedFolder(note, folders) : null;
          const owner = folderId ? ownerOf(folderId) : undefined;
          return <div key={note.id}><label className="flex cursor-pointer items-start gap-2 px-3 py-2 text-sm hover:bg-black/5">
            <input type="checkbox" disabled={busy} checked={picked.has(note.id)} onChange={() => toggle(note)} className="mt-1 accent-emerald-700" />
            <span className="min-w-0 break-words">{note.title}
              <span className="block text-xs text-ink-900/65">{folderLinkPath(note.folder_id, folders) || "최상위"}{taken.has(nameKey(templateName(note.title))) ? " · 같은 이름의 템플릿이 있음" : ""}</span>
            </span>
          </label>
          {folderId ? <label className="flex cursor-pointer items-start gap-2 pb-2 pl-9 pr-3 text-xs leading-5">
            <input type="checkbox" disabled={busy} checked={applied.get(folderId) === note.id} onChange={(event) => apply(folderId, event.target.checked ? note.id : null)} className="mt-1 accent-emerald-700" />
            <span className="min-w-0 break-words">“{folderLinkPath(folderId, folders)}”의 새 노트에 자동 적용{owner ? ` (지금은 ${owner.name})` : ""}</span>
          </label> : null}</div>;
        })}
        {!rows.length ? <p className="px-3 py-4 text-sm text-ink-900/65">{notes ? (wanted ? "제목이 맞는 노트가 없습니다." : "템플릿으로 보이는 노트가 없습니다. 제목으로 찾아 주세요.") : error ? "노트를 불러오지 못했습니다." : "노트를 살펴보는 중입니다."}</p> : null}
        {matches.length > SHOWN ? <p className="px-3 py-2 text-xs text-ink-900/65">{matches.length}개 중 {SHOWN}개만 보입니다. 제목을 더 적어 주세요.</p> : null}
      </div>
      {error ? <p role="alert" className="text-sm text-red-700">{error}</p> : null}
      <div className="flex gap-2">
        <button type="button" disabled={busy || !picked.size} onClick={() => void importPicked()} className="rounded bg-emerald-700 px-3 py-2 text-sm text-white disabled:opacity-40">{picked.size ? `${picked.size}개 등록` : "등록"}</button>
        <button type="button" disabled={busy} onClick={onCancel} className="rounded border border-ink-900/20 px-3 py-2 text-sm">취소</button>
      </div>
    </section>
  );
}
