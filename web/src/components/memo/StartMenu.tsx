"use client";

// 빈 탭 가운데의 버튼 목록. 단축키 글자는 실제로 듣는 기기에서만 보인다.

import { IconCalendarMonth, IconChecklist, IconGraph, IconPlus, IconSearch } from "./Icons";
import type { Screen } from "./noteTabs";
import { newNoteShortcut } from "./workbenchHelpers";

type Props = {
  onNewNote: () => void;
  onOpenQuick: () => void;
  onOpenScreen: (screen: Screen) => void;
};

export function StartMenu({ onNewNote, onOpenQuick, onOpenScreen }: Props) {
  const items = [
    { label: "새 노트", shortcut: newNoteShortcut(), Icon: IconPlus, run: onNewNote },
    { label: "파일로 이동하기", shortcut: "Ctrl+O", Icon: IconSearch, run: onOpenQuick },
    { label: "그래프 뷰", Icon: IconGraph, run: () => onOpenScreen("view:graph") },
    { label: "달력", Icon: IconCalendarMonth, run: () => onOpenScreen("view:calendar") },
    { label: "할 일", Icon: IconChecklist, run: () => onOpenScreen("view:todos") },
  ];
  return (
    <div className="m-auto flex w-[260px] max-w-[calc(100%-32px)] flex-col gap-2 py-4">
      {items.map(({ label, shortcut, Icon, run }) => (
        <button
          key={label}
          type="button"
          onClick={run}
          className="flex h-10 items-center gap-3 rounded-lg bg-card px-3.5 text-[14px] text-ink-900/85 transition-colors hover:bg-card-hover hover:text-ink-900 touch:h-12 touch:text-[15px]"
        >
          <Icon size={16} />
          <span>{label}</span>
          {shortcut ? <kbd className="ml-auto font-sans text-[12px] text-ink-900/55 touch:hidden">{shortcut}</kbd> : null}
        </button>
      ))}
    </div>
  );
}
