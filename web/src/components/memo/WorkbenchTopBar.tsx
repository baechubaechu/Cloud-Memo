// 작은 화면(폰, 세로로 든 태블릿)에서만 보이는 위쪽 막대: 노트 목록 열기, 저장 상태,
// 오늘 노트, 새 노트, 노트 메뉴. 데스크톱에서는 숨는다. props 만 받는 표시용.

import type { ReactElement } from "react";
import { IconCalendar, IconFilePlus, IconMenu, IconMoreHorizontal, IconStop } from "./Icons";
import { NOTE_MENU_TOGGLE } from "./NoteMenu";
import { SaveBadge, type SaveState } from "./SaveBadge";

type Props = {
  drawerOpen: boolean;
  onOpenDrawer: () => void;
  /** 열린 노트가 있을 때만 저장 상태와 노트 메뉴를 보인다. */
  hasNote: boolean;
  saveState: SaveState;
  /** 녹음 버튼은 노트 메뉴 안에 있으므로, 녹음 중에는 멈춤 버튼을 여기에 띄운다. */
  isRecording: boolean;
  onStopRecording: () => void;
  onOpenToday: () => void;
  onNewNote: () => void;
  noteMenuOpen: boolean;
  onToggleNoteMenu: () => void;
};

const BUTTON = "grid h-11 w-11 shrink-0 place-items-center rounded-md active:bg-black/10";

export function WorkbenchTopBar(props: Props): ReactElement {
  return (
    <div className="hidden h-12 shrink-0 items-center border-b border-ink-900/10 bg-panel px-1 text-ink-900/70 compact:flex">
      <button type="button" aria-label="노트 목록 열기" aria-expanded={props.drawerOpen} onClick={props.onOpenDrawer} className={BUTTON}>
        <IconMenu size={20} />
      </button>
      {props.hasNote ? <SaveBadge saveState={props.saveState} /> : null}
      <div className="ml-auto flex items-center">
        {props.isRecording ? (
          <button type="button" aria-label="녹음 종료" onClick={props.onStopRecording} className={`${BUTTON} text-red-600`}>
            <IconStop size={20} />
          </button>
        ) : null}
        <button type="button" aria-label="오늘 노트 열기" onClick={props.onOpenToday} className={BUTTON}>
          <IconCalendar size={20} />
        </button>
        <button type="button" aria-label="새 노트" onClick={props.onNewNote} className={BUTTON}>
          <IconFilePlus size={20} />
        </button>
        {props.hasNote ? (
          <button type="button" aria-label="노트 메뉴" aria-expanded={props.noteMenuOpen} onClick={props.onToggleNoteMenu} {...{ [NOTE_MENU_TOGGLE]: "" }} className={BUTTON}>
            <IconMoreHorizontal size={20} />
          </button>
        ) : null}
      </div>
    </div>
  );
}
