"use client";

// 제목으로 노트를 찾아 하나 고르는 칸. 단축키 창과 템플릿 창이 같이 쓴다.

import { useState } from "react";

const SHOWN = 8;

export type PickableNote = { id: string; title: string; path: string };

export function NotePicker({ label, placeholder, notes, suggestions = [], disabled, onPick, className, autoFocus }: {
  label: string;
  placeholder: string;
  notes: PickableNote[];
  /** 아직 아무것도 적지 않았을 때 보여 줄 노트. */
  suggestions?: PickableNote[];
  disabled: boolean;
  onPick: (id: string) => void;
  className: string;
  autoFocus?: boolean;
}) {
  const [query, setQuery] = useState("");
  const wanted = query.trim().toLowerCase();
  const found = wanted ? notes.filter((note) => note.title.toLowerCase().includes(wanted)) : suggestions;
  return (
    <>
      <input type="search" aria-label={label} placeholder={placeholder} value={query} disabled={disabled} autoFocus={autoFocus} onChange={(event) => setQuery(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") event.preventDefault(); }} className={`${className} mt-1`} />
      {wanted || found.length ? <ul aria-label="찾은 노트" className="mt-1 rounded border border-ink-900/15">
        {found.slice(0, SHOWN).map((note) => <li key={note.id}>
          <button type="button" disabled={disabled} onClick={() => { onPick(note.id); setQuery(""); }} className="block w-full px-3 py-2 text-left text-sm hover:bg-black/5"><span className="break-words">{note.title}</span><span className="block text-xs text-ink-900/65">{note.path}</span></button>
        </li>)}
        {!found.length ? <li className="px-3 py-2 text-sm text-ink-900/65">제목이 맞는 노트가 없습니다.</li> : null}
        {found.length > SHOWN ? <li className="px-3 py-2 text-xs text-ink-900/65">{found.length}개 중 {SHOWN}개만 보입니다. 제목을 더 적어 주세요.</li> : null}
      </ul> : null}
    </>
  );
}
