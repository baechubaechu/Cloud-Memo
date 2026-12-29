"use client";

// 이름으로 노트 열기 (Ctrl+O): 최근에 연 노트를 띄우고, 몇 글자로 찾아 열거나 그 이름으로 새로 만든다.

import { useEffect, useMemo, useRef, useState } from "react";
import { IconPlus } from "./Icons";
import { SearchHighlight } from "./SearchHighlight";
import { quickOpenResults, readRecent, type QuickNote } from "./quickOpen";
import { isComposingKey } from "./templateShortcuts";

type Props = {
  notes: QuickNote[];
  currentId: string | undefined;
  onOpen: (id: string, newTab: boolean) => void;
  onCreate: (name: string) => void;
  onClose: () => void;
};

export function QuickOpen({ notes, currentId, onOpen, onCreate, onClose }: Props) {
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState(0);
  const [recent] = useState(readRecent);
  const inputRef = useRef<HTMLInputElement>(null);
  const { found, create } = useMemo(() => quickOpenResults(notes, query, recent, currentId), [notes, query, recent, currentId]);
  const count = found.length + (create ? 1 : 0);
  const current = Math.min(selected, Math.max(0, count - 1));

  const choose = (index: number, newTab: boolean) => {
    if (index < found.length) onOpen(found[index].id, newTab);
    else if (create) onCreate(create);
  };
  const press = (code: string, newTab: boolean) => {
    if (code === "ArrowDown") setSelected(count ? (current + 1) % count : 0);
    else if (code === "ArrowUp") setSelected(count ? (current - 1 + count) % count : 0);
    else choose(current, newTab);
  };
  const latest = useRef({ press, onClose });
  latest.current = { press, onClose };

  // 한글을 조합하는 중에 누른 Enter·화살표는 글자를 확정하는 데 쓰이므로, 확정된 뒤에 한 번만 실행한다.
  const armed = useRef<{ code: string; newTab: boolean; timer: number } | null>(null);
  const disarm = () => {
    if (armed.current) window.clearTimeout(armed.current.timer);
    armed.current = null;
  };

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    inputRef.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      latest.current.onClose();
      // 그만둘 때만 쓰던 자리로 돌아간다. 노트를 고른 뒤에 돌아가면 이어 친 글자가 앞 노트에 들어간다.
      previous?.focus();
    };
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      disarm();
    };
  }, []);

  return (
    <div className="fixed inset-0 z-[90] bg-black/20 p-4 backdrop-blur-[1px]" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <div role="dialog" aria-modal="true" aria-label="이름으로 노트 열기" className="mx-auto mt-[10vh] w-full max-w-xl overflow-hidden rounded-2xl border border-ink-900/12 bg-white shadow-2xl compact:mt-2">
        <div className="border-b border-ink-900/10 p-3">
          <input
            ref={inputRef}
            type="text"
            role="combobox"
            aria-label="노트 이름"
            aria-expanded="true"
            aria-controls="quick-open-list"
            aria-activedescendant={count ? `quick-open-${current}` : undefined}
            autoComplete="off"
            spellCheck={false}
            maxLength={200}
            value={query}
            placeholder="노트 이름으로 찾거나 새로 만들기"
            onChange={(event) => {
              setQuery(event.target.value);
              setSelected(0);
            }}
            onKeyDown={(event) => {
              const code = event.code === "NumpadEnter" ? "Enter" : event.code || event.key;
              if (code !== "Enter" && code !== "ArrowDown" && code !== "ArrowUp") return;
              const newTab = event.ctrlKey || event.metaKey;
              if (isComposingKey(event.nativeEvent)) {
                disarm();
                armed.current = { code, newTab, timer: window.setTimeout(disarm, 1000) };
                return;
              }
              event.preventDefault();
              if (event.repeat && code === "Enter") return;
              disarm();
              press(code, newTab);
            }}
            onCompositionEnd={() => {
              const key = armed.current;
              if (!key) return;
              window.clearTimeout(key.timer);
              key.timer = window.setTimeout(() => {
                armed.current = null;
                latest.current.press(key.code, key.newTab);
              }, 60);
            }}
            className="h-11 w-full rounded-xl border border-ink-900/10 bg-ink-900/[0.02] px-3 text-[15px] text-ink-900 outline-none focus:border-indigo-300 focus:ring-2 focus:ring-indigo-100"
          />
        </div>
        <ul id="quick-open-list" role="listbox" aria-label="찾은 노트" className="scrollbar-subtle max-h-[50vh] overflow-y-auto p-2">
          {found.map((note, index) => (
            <Row key={note.id} index={index} selected={index === current} onHover={setSelected} onChoose={choose}>
              <span className="block truncate text-[14px] font-semibold text-ink-900"><SearchHighlight text={note.title || "무제 노트"} needle={query.trim()} /></span>
              <span className="block truncate text-[12px] text-ink-900/55">{note.path}</span>
            </Row>
          ))}
          {create ? (
            <Row index={found.length} selected={current === found.length} onHover={setSelected} onChoose={choose}>
              <span className="flex min-w-0 items-center gap-2 text-[14px] text-ink-900">
                <IconPlus size={14} className="shrink-0" />
                <span className="min-w-0 truncate"><span className="font-semibold">{create}</span> 새 노트 만들기</span>
              </span>
            </Row>
          ) : null}
          {count === 0 ? <li role="presentation" className="px-3 py-6 text-center text-[13px] text-ink-900/55">아직 다른 노트가 없습니다.</li> : null}
        </ul>
        <div className="border-t border-ink-900/8 px-3 py-2 text-[11px] text-ink-900/55 touch:hidden">
          ↑↓ 고르기 · Enter 열기 · Ctrl+Enter 새 탭에서 열기 · Esc 닫기
        </div>
      </div>
    </div>
  );
}

function Row({ index, selected, onHover, onChoose, children }: {
  index: number;
  selected: boolean;
  onHover: (index: number) => void;
  onChoose: (index: number, newTab: boolean) => void;
  children: React.ReactNode;
}) {
  return (
    <li
      id={`quick-open-${index}`}
      role="option"
      aria-selected={selected}
      ref={selected ? (el) => el?.scrollIntoView({ block: "nearest" }) : undefined}
      // 목록이 바뀌며 마우스 밑으로 들어온 줄이 저절로 골라지지 않게, 움직였을 때만 고른다.
      onMouseMove={() => { if (!selected) onHover(index); }}
      onMouseDown={(event) => event.preventDefault()}
      onClick={(event) => onChoose(index, event.ctrlKey || event.metaKey)}
      onAuxClick={(event) => { if (event.button === 1) onChoose(index, true); }}
      className={`cursor-pointer rounded-xl px-3 py-2 touch:min-h-11 ${selected ? "bg-ink-900/[0.08]" : ""}`}
    >
      {children}
    </li>
  );
}
