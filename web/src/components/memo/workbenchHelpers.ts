// Workbench 안에서 쓰던 순수 함수들. 외부 상태 / hook / DOM 의존이 없는 것만
// 이쪽으로 옮겨서 MemoWorkbench 본체의 줄 수를 줄인다.

import { parseChecklistLine } from "./markdown";
import type { Folder, NoteDetail, NoteListItem, OverlayStroke } from "@/lib/api";
import { findMatches, searchText } from "./searchText";
import type { ListMode, TodoPanelItem } from "./workbenchTypes";

/**
 * 그림 레이어 stroke 배열이 변했는지 가볍게 비교하기 위한 시그니처.
 * 길이 + 마지막 stroke id + 마지막 점 개수만 보면 일반 편집 흐름에서 충돌은
 * 없다. (서버 응답이 들어와도 동일 길이 + 동일 last id 면 같다고 본다.)
 */
export function overlaySignature(strokes: OverlayStroke[]): string {
  if (!strokes || strokes.length === 0) return "0:";
  const last = strokes[strokes.length - 1];
  return `${strokes.length}:${last?.id ?? ""}:${last?.points?.length ?? 0}`;
}

/** 새 노트를 만들 때 API 에 넣는 기본 제목(빈 제목 대신). 사이드바 표시 문구와 맞춘다. */
export const DEFAULT_NEW_NOTE_TITLE = "무제 노트";

/** 오늘 날짜를 `YYYY-MM-DD` 형식으로 돌려준다. 데일리 노트 제목용. */
export function todayNoteTitle(): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

/** 글이 없는 체크박스 줄을 목록에 보일 때 쓰는 문구. */
export const EMPTY_TODO_TEXT = "(빈 할 일)";

/**
 * 노트 한 개의 본문에서 체크리스트 줄들을 뽑아 할 일 화면이 보여줄
 * 항목 배열로 변환한다. 빈 텍스트는 placeholder 로 대체.
 */
export function extractTodoItems(
  note: { id: string; title: string },
  content: string,
): TodoPanelItem[] {
  return content.split("\n").flatMap((line, index) => {
    const item = parseChecklistLine(line);
    if (!item) return [];
    return [
      {
        id: `${note.id}:${index}`,
        noteId: note.id,
        noteTitle: note.title || "제목 없음",
        lineIndex: index,
        checked: item.checked,
        text: item.text.trim() || EMPTY_TODO_TEXT,
      },
    ];
  });
}

/** 폴더 트리로 보이는 목록인지. 즐겨찾기와 휴지통은 한 줄로 늘어놓는다. */
export function isTreeMode(mode: ListMode): boolean {
  return mode === "active" || mode === "archive";
}

/**
 * 트리에 보일 폴더의 id. 전체 목록에서는 아카이브에 넣은 폴더를, 아카이브에서는 넣지 않은 폴더를 뺀다.
 * 다만 그 안에 보일 노트나 폴더가 있으면 거기까지 가는 길이므로 남긴다. 그래서 아카이브에 넣은 폴더에
 * 나중에 새 노트가 생겨도 숨지 않는다.
 */
export function visibleFolderIds(
  folders: Folder[],
  notes: Array<Pick<NoteListItem, "folder_id">>,
  archive: boolean,
): Set<string> {
  const parents = new Map(folders.map((f) => [f.id, f.parent_id]));
  const visible = new Set<string>();
  const show = (id: string | null) => {
    for (let at = id; at && parents.has(at) && !visible.has(at); at = parents.get(at) ?? null) visible.add(at);
  };
  for (const f of folders) if (!!f.archived === archive) show(f.id);
  for (const n of notes) show(n.folder_id ?? null);
  return visible;
}

/**
 * 오프라인일 때 기기에 내려받은 사본으로 사이드바 목록을 만든다. 온라인의 reloadNotes 와
 * 같은 규칙: 어느 목록이든 폴더로는 거르지 않는다.
 */
export function buildOfflineNoteList(
  cached: NoteDetail[],
  opts: { mode: ListMode; query: string; selectedTagId: string | undefined },
): NoteListItem[] {
  const { mode, selectedTagId } = opts;
  const q = opts.query.trim().toLowerCase();
  const needle = searchText(opts.query);
  // 휴지통은 서버에만 있다 (기기 사본은 휴지통으로 간 노트를 지운다).
  if (mode === "trash") return [];
  return cached
    .filter((n) => !n.deleted_at)
    .filter((n) => (mode === "archive" ? n.is_archived : !n.is_archived))
    .filter((n) => mode !== "favorite" || n.is_favorite)
    .filter((n) => !selectedTagId || n.tags.some((t) => t.id === selectedTagId))
    .filter(
      (n) =>
        !q ||
        n.title.toLowerCase().includes(q) ||
        n.content.toLowerCase().includes(q) ||
        n.tags.some((t) => `#${t.name.toLowerCase()}`.includes(q)),
    )
    .map((n) => ({
      id: n.id,
      title: n.title,
      folder_id: n.folder_id,
      in_locked: n.in_locked,
      is_favorite: n.is_favorite,
      is_archived: n.is_archived,
      created_at: n.created_at,
      updated_at: n.updated_at,
      deleted_at: n.deleted_at,
      tags: n.tags,
      revision: n.revision,
      change_seq: n.change_seq,
      ...(needle ? findMatches(n.content, needle) : {}),
    }));
}

/** Ctrl+N 은 설치한 앱 창에서만 페이지까지 온다. 브라우저 탭에서는 브라우저가 새 창을 연다. 맥 앱에서는 ⌘N. */
export function newNoteShortcut(): string | undefined {
  if (typeof window === "undefined") return undefined;
  // 맥 앱인지는 @/lib/desktopApp 의 inMacApp 과 같게 본다 (이 파일은 화면 없이 도는 시험이 읽어서 가져다 쓰지 않는다).
  if (window.chrome?.webview) return /Macintosh/.test(navigator.userAgent) ? "⌘N" : "Ctrl+N";
  return window.matchMedia("(display-mode: standalone)").matches ? "Ctrl+N" : undefined;
}
