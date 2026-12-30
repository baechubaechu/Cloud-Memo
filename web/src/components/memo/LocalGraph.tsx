// 오른쪽 패널의 작은 그래프: 지금 노트와, 거기서 한두 번 건너 닿는 노트.

import { useMemo, useState, type ReactElement } from "react";
import { GraphCanvas, newGraphMemory } from "./GraphCanvas";
import { around, neighborsOf, visibleLinks, type GraphNote } from "./noteGraph";
import type { NoteLinks } from "./useNoteLinks";

const DEPTH_KEY = "cloud_memo_graph_depth";
const DEPTHS = [
  { depth: 1, label: "바로 이어진 노트" },
  { depth: 2, label: "한 번 더 건너서" },
];

function readDepth(): number {
  try {
    return window.localStorage.getItem(DEPTH_KEY) === "2" ? 2 : 1;
  } catch {
    return 1;
  }
}

type Props = {
  noteId: string;
  notes: GraphNote[];
  links: NoteLinks;
  onOpen: (id: string, newTab: boolean) => void;
};

export function LocalGraph({ noteId, notes, links: { links, failed, retry }, onOpen }: Props): ReactElement {
  const [depth, setDepth] = useState(readDepth);
  // 노트나 거리를 바꾸면 자리를 처음부터 잡는다.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const memory = useMemo(newGraphMemory, [noteId, depth]);
  const { nodes, shown } = useMemo(() => {
    const live = visibleLinks(links ?? [], new Set(notes.map((note) => note.id)));
    const ids = around(noteId, live, depth);
    const kept = visibleLinks(live, ids);
    const neighbors = neighborsOf(kept);
    return {
      nodes: notes.filter((note) => ids.has(note.id)).map((note) => ({ id: note.id, title: note.title, degree: neighbors.get(note.id)?.size ?? 0 })),
      shown: kept,
    };
  }, [notes, links, noteId, depth]);

  const pickDepth = (next: number) => {
    setDepth(next);
    try {
      window.localStorage.setItem(DEPTH_KEY, String(next));
    } catch {
      /* 기억하지 못할 뿐이다 */
    }
  };

  if (!links) return <GraphMessage failed={failed} retry={retry} />;
  return (
    <div className="flex h-full min-h-[240px] flex-col gap-2">
      <div className="flex shrink-0 gap-1" role="group" aria-label="보여 줄 거리">
        {DEPTHS.map((item) => (
          <button
            key={item.depth}
            type="button"
            aria-pressed={depth === item.depth}
            onClick={() => pickDepth(item.depth)}
            className={`rounded px-2 py-1 text-[12px] touch:min-h-11 touch:px-3 touch:text-[14px] ${
              depth === item.depth ? "bg-black/10 text-ink-900" : "text-ink-900/60 hover:bg-black/5"
            }`}
          >
            {item.label}
          </button>
        ))}
      </div>
      {shown.length === 0 ? (
        <p className="text-[12px] leading-5 text-ink-900/55">
          이 노트와 이어진 노트가 없습니다. 본문에 <span className="font-mono">[[노트 이름]]</span> 을 적으면 이어집니다.
        </p>
      ) : (
        <div className="relative min-h-0 flex-1 overflow-hidden rounded border border-ink-900/10 bg-white">
          <GraphCanvas
            label={`이어진 노트 ${nodes.length - 1}개의 그래프`}
            nodes={nodes}
            links={shown}
            memory={memory}
            centerId={noteId}
            allLabels
            tapOpens
            onOpen={(id, newTab) => {
              if (id !== noteId) onOpen(id, newTab);
            }}
          />
        </div>
      )}
    </div>
  );
}

export function GraphMessage({ failed, retry }: { failed: boolean; retry: () => void }): ReactElement {
  if (!failed) return <p className="text-[12px] text-ink-900/55">노트 사이의 링크를 찾는 중…</p>;
  return (
    <div className="space-y-2 text-[12px] text-ink-900/70">
      <p>링크를 불러오지 못했습니다.</p>
      <button type="button" onClick={retry} className="rounded border border-ink-900/10 bg-white px-2 py-1 hover:bg-black/5 touch:min-h-11 touch:px-3">
        다시 불러오기
      </button>
    </div>
  );
}
