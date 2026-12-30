"use client";

// 노트 위쪽 도구 줄 (넓은 화면): 앞뒤 이동, 폴더 경로, 즐겨찾기, 첨부와 그리기, 읽기 전환, ⋮ 메뉴 단추.
// 작은 화면에서는 숨지만, 파일 고르는 칸은 메뉴와 명령이 같이 쓰므로 늘 붙어 있다.

import { useRef, type ReactNode, type RefObject } from "react";
import type { Folder } from "@/lib/api";
import { IconBook, IconBrush, IconFile, IconImage, IconMic, IconMoreVertical, IconMusic, IconPencil, IconStar, IconStop } from "./Icons";
import { NOTE_MENU_TOGGLE, type AttachAction } from "./NoteMenu";
import { SaveBadge, type SaveState } from "./SaveBadge";

type Props = {
  historyButtons: ReactNode;
  folders: Folder[];
  folderId: string | null;
  onMoveFolder: (folderId: string | null) => void;
  favorite: boolean;
  onToggleFavorite: () => void;
  saveState: SaveState;
  attachActions: AttachAction[];
  reading: boolean;
  onToggleReading: () => void;
  menuOpen: boolean;
  onToggleMenu: () => void;
  children: ReactNode;
};

const TOOL = "grid h-7 w-7 shrink-0 place-items-center rounded touch:h-11 touch:w-11 disabled:opacity-35";
const IDLE = "enabled:hover:bg-black/5 enabled:hover:text-ink-900";

export function useAttachActions(options: {
  imageInputRef: RefObject<HTMLInputElement | null>;
  onPickFile: (file: File) => void | Promise<void>;
  drawingMode: boolean;
  onToggleDrawing: () => void;
  isRecording: boolean;
  onToggleRecording: () => void;
  reading: boolean;
}): { attachActions: AttachAction[]; fileInputs: ReactNode } {
  const { imageInputRef, onPickFile, drawingMode, isRecording, reading } = options;
  const audioInputRef = useRef<HTMLInputElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const input = (ref: RefObject<HTMLInputElement | null>, accept?: string) => (
    <input
      ref={ref}
      type="file"
      accept={accept}
      className="hidden"
      onChange={(ev) => {
        const file = ev.target.files?.[0];
        ev.target.value = "";
        if (file) void onPickFile(file);
      }}
    />
  );
  return {
    attachActions: [
      { label: drawingMode ? "그리기 끄기" : "그리기", Icon: IconBrush, run: options.onToggleDrawing, active: drawingMode, disabled: reading },
      { label: "이미지", Icon: IconImage, run: () => imageInputRef.current?.click(), disabled: reading },
      // 녹음 중에는 읽기 화면에서도 멈출 수 있어야 한다.
      { label: isRecording ? "녹음 종료" : "녹음", Icon: isRecording ? IconStop : IconMic, run: options.onToggleRecording, active: isRecording, disabled: reading && !isRecording },
      { label: "오디오", Icon: IconMusic, run: () => audioInputRef.current?.click(), disabled: reading },
      { label: "파일", Icon: IconFile, run: () => fileInputRef.current?.click(), disabled: reading },
    ],
    fileInputs: (
      <>
        {input(imageInputRef, "image/*")}
        {input(audioInputRef, "audio/*")}
        {input(fileInputRef)}
      </>
    ),
  };
}

const HINTS: Record<string, string> = {
  그리기: "본문 위에 자유 그리기",
  이미지: "이미지 본문에 삽입",
  녹음: "음성 녹음 시작",
  오디오: "오디오 파일 본문에 삽입",
  파일: "일반 파일 본문에 삽입",
};

export function NoteToolbar(props: Props) {
  const { folders, folderId, attachActions, reading, menuOpen } = props;
  // 옵시디언처럼 "바깥 폴더 / 안쪽 폴더" 로 보인다. 마지막 폴더는 옮기기 선택칸이 맡는다.
  const parentNames: string[] = [];
  const seen = new Set<string>();
  let folder = folders.find((f) => f.id === folderId);
  while (folder?.parent_id && !seen.has(folder.parent_id)) {
    seen.add(folder.parent_id);
    folder = folders.find((f) => f.id === folder?.parent_id);
    if (folder) parentNames.unshift(folder.name);
  }
  const folderParents = parentNames.join(" / ");

  return (
    <div className="flex h-9 shrink-0 items-center gap-1 bg-white px-3 text-[12px] text-ink-900/65 touch:h-12 compact:hidden">
      {props.historyButtons}
      {folderParents ? (
        <span className="min-w-0 shrink-[4] truncate text-[13px] text-ink-900/55" title={folderParents}>
          {folderParents} /
        </span>
      ) : null}
      <select
        value={folderId ?? ""}
        onChange={(ev) => props.onMoveFolder(ev.target.value || null)}
        aria-label="폴더 배치"
        title="폴더 옮기기"
        className="h-6 max-w-[180px] cursor-pointer appearance-none truncate [field-sizing:content] rounded border border-transparent bg-transparent px-1 text-[13px] text-ink-900/80 hover:bg-black/5 touch:h-9"
      >
        <option value="">루트</option>
        {folders.map((f) => (
          <option key={f.id} value={f.id}>
            {f.name}
          </option>
        ))}
      </select>
      <button
        type="button"
        onClick={props.onToggleFavorite}
        title={props.favorite ? "즐겨찾기에서 빼기" : "즐겨찾기에 넣기"}
        aria-label="즐겨찾기 토글"
        aria-pressed={props.favorite}
        className={`${TOOL} ${props.favorite ? "text-ink-900 hover:bg-black/5" : IDLE}`}
      >
        <IconStar size={15} filled={props.favorite} />
      </button>
      {/* 저장이 끝난 평소에는 비워 둔다. */}
      {props.saveState === "saved" ? null : <SaveBadge saveState={props.saveState} />}

      <div className="ml-auto flex shrink-0 items-center gap-0.5 pl-2">
        {attachActions.map(({ label, Icon, run, active, disabled }) => (
          <button
            key={label}
            type="button"
            onClick={run}
            disabled={disabled}
            title={disabled ? `${HINTS[label] ?? label} (읽기 화면에서는 쓸 수 없음)` : HINTS[label] ?? label}
            aria-label={HINTS[label] ?? label}
            aria-pressed={active}
            className={`${TOOL} ${active ? (label === "녹음 종료" ? "animate-pulse bg-red-500 text-white" : "bg-indigo-500 text-white") : IDLE}`}
          >
            <Icon size={15} />
          </button>
        ))}
        <span className="mx-1 h-4 w-px bg-ink-900/10" aria-hidden="true" />
        <button
          type="button"
          onClick={props.onToggleReading}
          title={reading ? "지금은 읽기 화면입니다. 누르면 편집" : "읽기 화면으로 보기"}
          aria-label="읽기 화면"
          aria-pressed={reading}
          className={`${TOOL} ${reading ? "bg-black/10 text-ink-900" : IDLE}`}
        >
          {reading ? <IconPencil size={15} /> : <IconBook size={15} />}
        </button>
        <button
          type="button"
          onClick={props.onToggleMenu}
          title="더 보기"
          aria-label="노트 메뉴 열기"
          aria-expanded={menuOpen}
          {...{ [NOTE_MENU_TOGGLE]: "" }}
          className={`${TOOL} ${menuOpen ? "bg-black/10 text-ink-900" : IDLE}`}
        >
          <IconMoreVertical size={15} />
        </button>
      </div>
      {props.children}
    </div>
  );
}
