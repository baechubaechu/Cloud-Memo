// 사이드바 목록의 빈 곳에서 끌면 상자에 걸친 폴더와 노트를 고른다. 항목 위에서 끌면 옮기기(DnD)다.
// 상자는 마우스를 움직일 때마다 바뀌므로 state 대신 DOM 에 바로 그린다 (트리를 매번 다시 그리지 않게).

import { useEffect, useRef, type PointerEvent as ReactPointerEvent, type RefObject } from "react";

type Options = {
  listRef: RefObject<HTMLUListElement | null>;
  boxRef: RefObject<HTMLElement | null>;
  enabled: boolean;
  selectedNoteIds: Set<string>;
  selectedFolderIds: Set<string>;
  onSelect: (noteIds: Set<string>, folderIds: Set<string>) => void;
  onStart: () => void;
};

/** 이만큼 움직여야 끌기로 본다. 그 전에 떼면 빈 곳을 누른 것이다. */
const THRESHOLD = 4;
/** 목록 위아래 끝에서 이 안쪽이면 스크롤한다. */
const EDGE = 28;

export function useMarqueeSelect(options: Options) {
  const latest = useRef(options);
  latest.current = options;
  const stopRef = useRef<(() => void) | null>(null);
  useEffect(() => () => stopRef.current?.(), []);

  return (ev: ReactPointerEvent<HTMLUListElement>) => {
    const list = latest.current.listRef.current;
    // 손가락으로 끄는 것은 스크롤이다.
    if (!list || !latest.current.enabled || ev.button !== 0 || ev.pointerType === "touch") return;
    if ((ev.target as HTMLElement).closest("[data-tree-row], button, input, a")) return;
    const frame = list.getBoundingClientRect();
    if (ev.clientX >= frame.left + list.clientLeft + list.clientWidth) return; // 스크롤바
    stopRef.current?.();

    const additive = ev.ctrlKey || ev.metaKey || ev.shiftKey;
    const before = { notes: latest.current.selectedNoteIds, folders: latest.current.selectedFolderIds };
    const base = additive ? before : { notes: new Set<string>(), folders: new Set<string>() };
    const pointerId = ev.pointerId;
    // 스크롤해도 시작한 자리가 그대로이게 목록 내용 기준 좌표로 적는다.
    const startX = ev.clientX - frame.left;
    const startY = ev.clientY - frame.top + list.scrollTop;
    const contentHeight = list.scrollHeight;
    let x = ev.clientX;
    let y = ev.clientY;
    let dragging = false;
    let timer = 0;
    let lastKey: string | null = null;

    const draw = () => {
      const box = latest.current.boxRef.current;
      const rect = list.getBoundingClientRect();
      const toX = Math.max(0, Math.min(x - rect.left, list.clientWidth));
      const toY = Math.max(0, Math.min(y - rect.top + list.scrollTop, contentHeight));
      const top = Math.min(startY, toY);
      const bottom = Math.max(startY, toY);
      if (box) {
        box.style.display = "block";
        box.style.left = `${Math.min(startX, toX)}px`;
        box.style.width = `${Math.abs(toX - startX)}px`;
        box.style.top = `${top}px`;
        box.style.height = `${bottom - top}px`;
      }
      // 줄이 목록 폭을 다 쓰므로 위아래만 본다. 오른쪽 여백에서 곧게 내려도 골라진다.
      const notes = new Set(base.notes);
      const folders = new Set(base.folders);
      const offset = rect.top - list.scrollTop;
      for (const row of list.querySelectorAll<HTMLElement>("[data-tree-row]")) {
        if (row.closest("[data-tree-collapsed]")) continue;
        const r = row.getBoundingClientRect();
        if (r.bottom - offset <= top || r.top - offset >= bottom) continue;
        (row.dataset.treeRow === "folder" ? folders : notes).add(row.dataset.treeId!);
      }
      const key = [...folders, "/", ...notes].join();
      if (key === lastKey) return;
      lastKey = key;
      latest.current.onSelect(notes, folders);
    };
    const scroll = () => {
      const rect = list.getBoundingClientRect();
      const over = y < rect.top + EDGE ? y - rect.top - EDGE : y > rect.bottom - EDGE ? y - rect.bottom + EDGE : 0;
      if (over === 0) return;
      const was = list.scrollTop;
      list.scrollTop += Math.max(-24, Math.min(24, over / 2));
      if (list.scrollTop !== was) draw();
    };
    const stop = () => {
      window.clearInterval(timer);
      list.removeEventListener("pointermove", onMove);
      list.removeEventListener("pointerup", onUp);
      list.removeEventListener("pointercancel", stop);
      list.removeEventListener("lostpointercapture", stop);
      document.removeEventListener("keydown", onKey, true);
      const box = latest.current.boxRef.current;
      if (box) box.style.display = "none";
      stopRef.current = null;
      if (list.hasPointerCapture(pointerId)) list.releasePointerCapture(pointerId);
    };
    const onMove = (move: PointerEvent) => {
      if (move.pointerId !== pointerId) return;
      x = move.clientX;
      y = move.clientY;
      if (!dragging) {
        if (Math.hypot(x - ev.clientX, y - ev.clientY) < THRESHOLD) return;
        dragging = true;
        latest.current.onStart();
        timer = window.setInterval(scroll, 16);
      }
      draw();
    };
    const onUp = (up: PointerEvent) => {
      if (up.pointerId !== pointerId) return;
      stop();
      if (!dragging && !additive) latest.current.onSelect(new Set(), new Set());
    };
    const onKey = (key: KeyboardEvent) => {
      if (key.key !== "Escape") return;
      key.preventDefault();
      key.stopPropagation();
      stop();
      latest.current.onSelect(before.notes, before.folders);
    };
    list.addEventListener("pointermove", onMove);
    list.addEventListener("pointerup", onUp);
    list.addEventListener("pointercancel", stop);
    list.addEventListener("lostpointercapture", stop);
    document.addEventListener("keydown", onKey, true);
    stopRef.current = stop;
    // 끄는 동안 줄의 호버 표시와 설명이 뜨지 않게 하고, 목록 밖으로 나가도 이어진다.
    list.setPointerCapture(pointerId);
    // 본문에 커서가 남아 있으면 Delete 키가 고른 항목이 아니라 본문의 글자를 지운다.
    list.focus({ preventScroll: true });
  };
}
