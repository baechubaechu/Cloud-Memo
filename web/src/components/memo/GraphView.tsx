// 탭 하나를 차지하는 전체 그래프: 모든 노트가 점, [[링크]] 가 선. 그리기는 ./GraphCanvas.

import { useEffect, useMemo, useState, type ReactElement, type ReactNode } from "react";
import type { Folder } from "@/lib/api";
import { GraphCanvas, newGraphMemory } from "./GraphCanvas";
import { IconSearch, IconX } from "./Icons";
import { GraphMessage } from "./LocalGraph";
import { GROUP_COLORS, groupByFolder, neighborsOf, visibleLinks, type GraphNote } from "./noteGraph";
import type { NoteLinks } from "./useNoteLinks";
import { folderNames } from "./wikilinkPaths";

// 노트를 열었다가 뒤로 돌아왔을 때 보던 그대로이게, 창이 떠 있는 동안 기억한다. id 와 좌표뿐이다.
const memory = newGraphMemory();

const SETTINGS_KEY = "cloud_memo_graph";
/** 처음에는 수수하게: 폴더 색은 켜야 나온다. */
type Settings = { alone: boolean; archived: boolean; colors: boolean; hidden: string[] };
const DEFAULTS: Settings = { alone: true, archived: false, colors: false, hidden: [] };

function readSettings(): Settings {
  try {
    const saved = JSON.parse(window.localStorage.getItem(SETTINGS_KEY) ?? "{}") as Partial<Settings>;
    return {
      alone: saved.alone ?? DEFAULTS.alone,
      archived: saved.archived ?? DEFAULTS.archived,
      colors: saved.colors ?? DEFAULTS.colors,
      hidden: Array.isArray(saved.hidden) ? saved.hidden : [],
    };
  } catch {
    return DEFAULTS;
  }
}

const PANEL_WIDTH = 232;

type Props = {
  notes: GraphNote[];
  folders: Folder[];
  links: NoteLinks;
  historyButtons: ReactNode;
  /** 작은 화면에서는 설정을 접어 둔다. */
  compact: boolean;
  onOpen: (id: string, newTab: boolean) => void;
};

export function GraphView({ notes, folders, links: { links, failed, retry }, historyButtons, compact, onOpen }: Props): ReactElement {
  const [settings, setSettings] = useState(readSettings);
  const [panelOpen, setPanelOpen] = useState(!compact);
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [focusTick, setFocusTick] = useState(0);
  const [pointedGroup, setPointedGroup] = useState<string | null>(null);

  useEffect(() => {
    try {
      window.localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    } catch {
      /* 이번 창에서만 유지된다 */
    }
  }, [settings]);

  // 숨긴 폴더가 있어도 색과 목록이 바뀌지 않게, 묶음은 숨기기 전의 노트로 정한다.
  const { pool, groups, groupOf } = useMemo(() => {
    const kept = settings.archived ? notes : notes.filter((note) => !note.is_archived);
    return { pool: kept, ...groupByFolder(kept, folders) };
  }, [notes, folders, settings.archived]);

  const { nodes, shown, neighbors } = useMemo(() => {
    const hidden = new Set(settings.hidden);
    const visible = pool.filter((note) => !hidden.has(groupOf.get(note.id)!));
    const kept = visibleLinks(links ?? [], new Set(visible.map((note) => note.id)));
    const linked = neighborsOf(kept);
    const colors = new Map(groups.slice(0, settings.colors ? GROUP_COLORS.length : 0).map((group, i) => [group.id, GROUP_COLORS[i]]));
    return {
      nodes: visible
        .filter((note) => settings.alone || linked.has(note.id))
        .map((note) => ({ id: note.id, title: note.title, degree: linked.get(note.id)?.size ?? 0, color: colors.get(groupOf.get(note.id)!) })),
      shown: kept,
      neighbors: linked,
    };
  }, [pool, groups, groupOf, links, settings.hidden, settings.alone, settings.colors]);

  const needle = query.trim().normalize("NFC").toLowerCase();
  const matches = useMemo(
    () => (needle ? nodes.filter((node) => node.title.normalize("NFC").toLowerCase().includes(needle)).sort((a, b) => b.degree - a.degree) : []),
    [nodes, needle],
  );
  const found = useMemo(() => {
    if (pointedGroup) return new Set(nodes.filter((node) => groupOf.get(node.id) === pointedGroup).map((node) => node.id));
    return needle ? new Set(matches.map((node) => node.id)) : null;
  }, [pointedGroup, nodes, groupOf, needle, matches]);

  const selected = selectedId ? notes.find((note) => note.id === selectedId && nodes.some((node) => node.id === note.id)) : undefined;

  const goToNextMatch = () => {
    if (matches.length === 0) return;
    const at = matches.findIndex((node) => node.id === selectedId);
    setSelectedId(matches[(at + 1) % matches.length].id);
    setFocusTick((n) => n + 1);
  };
  const toggleGroup = (id: string) =>
    setSettings((prev) => ({ ...prev, hidden: prev.hidden.includes(id) ? prev.hidden.filter((other) => other !== id) : [...prev.hidden, id] }));

  return (
    <section aria-label="그래프" className="flex h-full min-h-0 flex-col">
      <div className="flex h-9 shrink-0 items-center gap-2 bg-white px-3 text-[12px] text-ink-900/65 touch:h-12 touch:text-[14px]">
        <span className="compact:hidden">{historyButtons}</span>
        <span className="truncate">{links ? `노트 ${nodes.length}개, 링크 ${shown.length}개` : "그래프"}</span>
        <button
          type="button"
          aria-expanded={panelOpen}
          onClick={() => setPanelOpen((open) => !open)}
          className={`ml-auto shrink-0 rounded px-2 py-1 touch:min-h-11 touch:px-3 ${panelOpen ? "bg-black/10 text-ink-900" : "hover:bg-black/5 hover:text-ink-900"}`}
        >
          찾기와 보기 설정
        </button>
      </div>
      <div className="relative min-h-0 flex-1 overflow-hidden">
        {links ? (
          <GraphCanvas
            label={`노트 ${nodes.length}개와 링크 ${shown.length}개의 그래프`}
            nodes={nodes}
            links={shown}
            memory={memory}
            selectedId={selected?.id ?? null}
            found={found}
            focusTick={focusTick}
            coveredRight={panelOpen && !compact ? PANEL_WIDTH + 12 : 0}
            onSelect={setSelectedId}
            onOpen={onOpen}
          />
        ) : (
          <div className="grid h-full place-items-center"><GraphMessage failed={failed} retry={retry} /></div>
        )}
        {links && nodes.length === 0 ? (
          <p className="pointer-events-none absolute inset-0 grid place-items-center text-[13px] text-ink-900/55">
            {pool.length === 0 ? "아직 노트가 없습니다." : "지금 설정으로는 보일 노트가 없습니다."}
          </p>
        ) : null}

        {panelOpen ? (
          <div
            className="scrollbar-subtle absolute right-3 top-1 flex max-h-[calc(100%-16px)] flex-col gap-3 overflow-y-auto rounded-lg border border-ink-900/10 bg-panel p-3 text-[12px] text-ink-900/75 shadow-pane touch:text-[14px] compact:max-h-[60%]"
            style={{ width: PANEL_WIDTH }}
          >
            <div>
              <label htmlFor="graph-find" className="mb-1 block font-semibold text-ink-900">노트 찾기</label>
              <div className="flex items-center gap-1.5 rounded border border-ink-900/15 bg-white px-2 focus-within:border-ink-900/40">
                <IconSearch size={13} />
                <input
                  id="graph-find"
                  type="text"
                  value={query}
                  autoComplete="off"
                  onChange={(ev) => setQuery(ev.target.value)}
                  onKeyDown={(ev) => {
                    if (ev.nativeEvent.isComposing) return;
                    if (ev.key === "Enter") goToNextMatch();
                    else if (ev.key === "Escape" && query) {
                      ev.stopPropagation();
                      setQuery("");
                    }
                  }}
                  className="h-7 min-w-0 flex-1 bg-transparent outline-none focus-visible:outline-none touch:h-11"
                />
                {query ? (
                  <button type="button" aria-label="찾기 지우기" onClick={() => setQuery("")} className="grid h-5 w-5 place-items-center rounded hover:bg-black/10 touch:h-11 touch:w-11">
                    <IconX size={12} />
                  </button>
                ) : null}
              </div>
              {needle ? (
                <p role="status" className="mt-1 text-ink-900/55">
                  {matches.length ? `${matches.length}개 찾음. Enter 로 하나씩 봅니다.` : "찾은 노트가 없습니다."}
                </p>
              ) : null}
            </div>
            <div className="space-y-0.5">
              <Check label="연결 없는 노트" checked={settings.alone} onChange={(alone) => setSettings((prev) => ({ ...prev, alone }))} />
              <Check label="아카이브한 노트" checked={settings.archived} onChange={(archived) => setSettings((prev) => ({ ...prev, archived }))} />
              <Check label="큰 폴더 셋에 색 넣기" checked={settings.colors} onChange={(colors) => setSettings((prev) => ({ ...prev, colors }))} />
            </div>
            {groups.length > 1 ? (
              <fieldset onMouseLeave={() => setPointedGroup(null)}>
                <legend className="mb-1 font-semibold text-ink-900">폴더</legend>
                {groups.map((group, i) => (
                  <div key={group.id} title={group.path} onMouseEnter={() => setPointedGroup(group.id)} onMouseLeave={() => setPointedGroup(null)}>
                    <Check
                      label={group.name}
                      count={group.count}
                      dot={settings.colors ? (GROUP_COLORS[i] ?? "rgb(var(--ink-900, 16 23 39) / 0.45)") : undefined}
                      checked={!settings.hidden.includes(group.id)}
                      onChange={() => toggleGroup(group.id)}
                    />
                  </div>
                ))}
              </fieldset>
            ) : null}
          </div>
        ) : null}

        {selected ? (
          <div
            className="absolute bottom-3 left-3 flex max-w-[min(420px,calc(100%-24px))] items-center gap-3 rounded-lg border border-ink-900/10 bg-panel py-2 pl-3 pr-2 shadow-pane"
          >
            <div className="min-w-0">
              <p className="truncate text-[13px] font-semibold text-ink-900 touch:text-[15px]">{selected.title || "무제 노트"}</p>
              <p className="truncate text-[11px] text-ink-900/60 touch:text-[13px]">
                {folderNames(selected.folder_id, folders).join(" / ") || "최상위"} · 이어진 노트 {neighbors.get(selected.id)?.size ?? 0}개
              </p>
            </div>
            <button
              type="button"
              onClick={() => onOpen(selected.id, false)}
              className="shrink-0 rounded bg-ink-900 px-3 py-1.5 text-[12px] font-semibold text-white hover:bg-black touch:min-h-11 touch:text-[14px]"
            >
              노트 열기
            </button>
          </div>
        ) : null}
      </div>
    </section>
  );
}

function Check({ label, count, dot, checked, onChange }: {
  label: string;
  count?: number;
  dot?: string;
  checked: boolean;
  onChange: (next: boolean) => void;
}): ReactElement {
  return (
    <label className="flex cursor-pointer items-center gap-2 rounded px-1 py-0.5 hover:bg-black/5 touch:min-h-11">
      <input type="checkbox" checked={checked} onChange={(ev) => onChange(ev.target.checked)} className="shrink-0 accent-ink-900" />
      {dot ? <span aria-hidden="true" className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: dot }} /> : null}
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {count !== undefined ? <span className="shrink-0 tabular-nums text-ink-900/50">{count}</span> : null}
    </label>
  );
}
