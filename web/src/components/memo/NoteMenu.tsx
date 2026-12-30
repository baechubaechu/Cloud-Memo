"use client";

// 노트의 ⋮ 메뉴. 넓은 화면에서는 도구 줄의 ⋮, 작은 화면에서는 위쪽 막대의 ⋯ 로 연다.
// 작은 화면에는 도구 줄이 없으므로 첨부와 읽기 전환도 이 안에 들어온다.

import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactElement } from "react";
import type { Folder } from "@/lib/api";
import {
  IconArchive, IconArrowLeft, IconBook, IconClock, IconFilePdf, IconFileSearch, IconFolder, IconFolderOpen, IconGraph, IconLink,
  IconList, IconOutline, IconPaperclip, IconPencil, IconSparkle, IconTrash,
} from "./Icons";
import type { RightPanelKind } from "./WorkbenchRightPanel";

/** 이 표시가 있는 단추는 메뉴를 스스로 여닫으므로, 바깥을 누른 것으로 보지 않는다. */
export const NOTE_MENU_TOGGLE = "data-note-menu-toggle";

export type AttachAction = { label: string; Icon: typeof IconList; run: () => void; active?: boolean; disabled?: boolean };

type Props = {
  onClose: () => void;
  attachActions: AttachAction[];
  reading: boolean;
  onToggleReading: () => void;
  onFind: () => void;
  /** 없으면 인쇄 창이 없는 기기다. */
  onPrint: (() => void) | undefined;
  rightPanel: RightPanelKind | null;
  onTogglePanel: (panel: RightPanelKind) => void;
  onRename: () => void;
  folders: Folder[];
  folderId: string | null;
  onMoveFolder: (folderId: string | null) => void;
  liveEditor: boolean;
  onToggleLiveEditor: () => void;
  archived: boolean;
  onToggleArchive: () => void;
  onDelete: () => void;
};

const PANELS: Array<{ kind: RightPanelKind; label: string; Icon: typeof IconList }> = [
  { kind: "outline", label: "목차", Icon: IconOutline },
  { kind: "files", label: "첨부 파일", Icon: IconPaperclip },
  { kind: "todos", label: "모든 할 일", Icon: IconList },
  { kind: "backlinks", label: "백링크", Icon: IconLink },
  { kind: "graph", label: "노트 주변 그래프", Icon: IconGraph },
  { kind: "versions", label: "버전 기록", Icon: IconClock },
];

const ITEM =
  "flex h-8 w-full shrink-0 items-center gap-2.5 rounded px-2.5 text-left hover:bg-black/5 focus-visible:bg-black/5 focus-visible:outline-none touch:h-11 touch:gap-3 touch:px-3";

/** 폴더마다 "바깥 / 안쪽" 이름. 이름순. */
function folderPaths(folders: Folder[]): Array<{ id: string; path: string }> {
  const byId = new Map(folders.map((folder) => [folder.id, folder]));
  return folders
    .map((folder) => {
      const names = [folder.name];
      const seen = new Set([folder.id]);
      for (let up = byId.get(folder.parent_id ?? ""); up && !seen.has(up.id); up = byId.get(up.parent_id ?? "")) {
        seen.add(up.id);
        names.unshift(up.name);
      }
      return { id: folder.id, path: names.join(" / ") };
    })
    .sort((a, b) => a.path.localeCompare(b.path, "ko", { numeric: true }));
}

export function NoteMenu(props: Props): ReactElement {
  const { onClose, reading, rightPanel, archived } = props;
  const menuRef = useRef<HTMLDivElement>(null);
  const [moving, setMoving] = useState(false);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    menuRef.current?.focus();
    const onDown = (ev: PointerEvent) => {
      const target = ev.target as Element;
      if (menuRef.current?.contains(target) || target.closest(`[${NOTE_MENU_TOGGLE}]`)) return;
      closeRef.current();
    };
    document.addEventListener("pointerdown", onDown, true);
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
      // 메뉴 안에 있던 포커스가 갈 곳이 없을 때만 돌려준다. 이름 변경처럼 옮겨 간 뒤에는 그대로 둔다.
      if (document.activeElement === document.body) previous?.focus();
    };
  }, []);
  useEffect(() => {
    if (moving) menuRef.current?.querySelector<HTMLElement>("input")?.focus();
  }, [moving]);

  const pick = (run: () => void) => () => {
    onClose();
    run();
  };
  const onKeyDown = (ev: KeyboardEvent) => {
    if (ev.key !== "ArrowDown" && ev.key !== "ArrowUp") return;
    ev.preventDefault();
    const items = Array.from(menuRef.current?.querySelectorAll<HTMLElement>("button:not(:disabled)") ?? []).filter((el) => el.offsetParent);
    const at = items.indexOf(document.activeElement as HTMLElement);
    const step = ev.key === "ArrowDown" ? 1 : -1;
    items[at < 0 ? (step > 0 ? 0 : items.length - 1) : (at + step + items.length) % items.length]?.focus();
  };

  const item = (label: string, Icon: typeof IconList, run: () => void, extra: { hint?: string; on?: boolean; danger?: boolean } = {}) => (
    <button
      key={label}
      type="button"
      aria-pressed={extra.on}
      onClick={pick(run)}
      className={`${ITEM} ${extra.danger ? "text-red-600 hover:bg-red-50" : ""} ${extra.on ? "bg-black/10 text-ink-900" : ""}`}
    >
      <Icon size={15} />
      <span className="truncate">{label}</span>
      {extra.hint ? <kbd className="ml-auto font-sans text-[11px] text-ink-900/45 touch:hidden">{extra.hint}</kbd> : null}
    </button>
  );
  const line = <div className="mx-1 my-1 h-px shrink-0 bg-ink-900/10" />;

  return (
    <div
      ref={menuRef}
      id="note-menu"
      role="group"
      aria-label="노트 메뉴"
      tabIndex={-1}
      onKeyDown={onKeyDown}
      className="scrollbar-subtle absolute right-2 top-9 z-[32] flex max-h-[calc(100%-44px)] w-[232px] flex-col overflow-y-auto rounded-lg border border-ink-900/12 bg-white p-1 text-[13px] text-ink-900/85 shadow-xl outline-none touch:top-12 touch:w-[272px] touch:text-[15px] compact:top-2 compact:max-h-[calc(100%-16px)] compact:w-[min(300px,calc(100%-16px))]"
    >
      {moving ? (
        <FolderPicker
          folders={props.folders}
          folderId={props.folderId}
          onBack={() => setMoving(false)}
          onPick={(id) => pick(() => props.onMoveFolder(id))()}
        />
      ) : (
        <>
          <div className="hidden shrink-0 compact:block">
            <div className="grid grid-cols-5">
              {props.attachActions.map(({ label, Icon, run, active, disabled }) => (
                <button
                  key={label}
                  type="button"
                  disabled={disabled}
                  onClick={pick(run)}
                  className={`flex h-14 flex-col items-center justify-center gap-1.5 rounded text-[11px] hover:bg-black/5 disabled:opacity-35 ${active ? "bg-black/10" : ""}`}
                >
                  <Icon size={18} />
                  {label}
                </button>
              ))}
            </div>
            {line}
            {item(reading ? "편집하기" : "읽기 화면으로 보기", reading ? IconPencil : IconBook, props.onToggleReading)}
          </div>
          {item("노트에서 찾기", IconFileSearch, props.onFind, { hint: "Ctrl+F" })}
          {props.onPrint ? item("PDF로 내보내기", IconFilePdf, props.onPrint) : null}
          {line}
          <p className="shrink-0 px-2.5 pb-1 pt-0.5 text-[11px] text-ink-900/50 touch:px-3 touch:text-[13px]">오른쪽에 열기</p>
          {PANELS.map(({ kind, label, Icon }) => item(label, Icon, () => props.onTogglePanel(kind), { on: rightPanel === kind }))}
          {line}
          {item("이름 변경", IconPencil, props.onRename)}
          <button type="button" onClick={() => setMoving(true)} className={ITEM}>
            <IconFolderOpen size={15} />
            <span>폴더 옮기기</span>
          </button>
          {item(props.liveEditor ? "새 에디터 끄기" : "새 에디터 켜기 (시험)", IconSparkle, props.onToggleLiveEditor)}
          {line}
          {item(archived ? "아카이브에서 꺼내기" : "아카이브", IconArchive, props.onToggleArchive)}
          {item("노트 삭제", IconTrash, props.onDelete, { danger: true })}
        </>
      )}
    </div>
  );
}

function FolderPicker({ folders, folderId, onBack, onPick }: {
  folders: Folder[];
  folderId: string | null;
  onBack: () => void;
  onPick: (id: string | null) => void;
}) {
  const [query, setQuery] = useState("");
  const paths = useMemo(() => folderPaths(folders), [folders]);
  const words = query.trim().toLowerCase();
  const shown = [{ id: null as string | null, path: "루트" }, ...paths].filter(({ path }) => path.toLowerCase().includes(words));
  return (
    <>
      <div className="mb-1 flex shrink-0 items-center gap-1">
        <button type="button" aria-label="메뉴로 돌아가기" title="메뉴로 돌아가기" onClick={onBack} className="grid h-8 w-8 shrink-0 place-items-center rounded hover:bg-black/5 touch:h-11 touch:w-11">
          <IconArrowLeft size={15} />
        </button>
        <input
          type="text"
          value={query}
          onChange={(ev) => setQuery(ev.target.value)}
          placeholder="옮길 폴더 찾기"
          aria-label="옮길 폴더 찾기"
          className="h-7 w-full min-w-0 rounded border border-ink-900/15 bg-white px-2 text-[13px] text-ink-900 outline-none focus:border-sky-500 touch:h-10"
        />
      </div>
      {shown.map(({ id, path }) => (
        <button
          key={id ?? "root"}
          type="button"
          title={path}
          aria-current={id === folderId || undefined}
          onClick={() => onPick(id)}
          className={`${ITEM} ${id === folderId ? "bg-black/10 text-ink-900" : ""}`}
        >
          <IconFolder size={15} className="shrink-0" />
          {/* 길면 앞쪽(바깥 폴더)을 줄인다. */}
          <span className="truncate [direction:rtl]"><bdi>{path}</bdi></span>
        </button>
      ))}
      {shown.length === 0 ? <p className="px-2.5 py-2 text-ink-900/55">찾는 폴더가 없습니다.</p> : null}
    </>
  );
}
