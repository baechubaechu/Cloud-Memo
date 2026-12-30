// 그래프가 쓰는 링크 목록. 서버에 한 번에 묻고, 닿지 않으면 기기 사본에서 찾는다.

import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, api, type Folder } from "@/lib/api";
import { localNotes } from "@/lib/offlineApi";
import { findNoteLinks, type NoteLink } from "./noteGraph";

type Options = {
  token: string;
  /** 그래프가 보일 때만 찾는다. */
  enabled: boolean;
  /** 노트를 저장하거나 다른 기기의 변경을 받으면 바뀐다 — 다시 찾는 신호. */
  notes: unknown;
  folders: Folder[];
  handleApiError: (e: unknown) => void;
};

export type NoteLinks = { links: NoteLink[] | null; failed: boolean; retry: () => void };

/** 글을 쓰는 동안 저장할 때마다 묻지 않게 모은다. */
const SETTLE_MS = 1000;

export function useNoteLinks({ token, enabled, notes, folders, handleApiError }: Options): NoteLinks {
  const [links, setLinks] = useState<NoteLink[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const loadedRef = useRef(false);
  const foldersRef = useRef(folders);
  foldersRef.current = folders;

  useEffect(() => {
    if (!enabled) {
      loadedRef.current = false;
      return;
    }
    let cancelled = false;
    const load = async () => {
      let found: NoteLink[] | null = null;
      try {
        found = (await api.noteGraph(token)).links;
      } catch (e) {
        if (cancelled) return;
        if (e instanceof ApiError) {
          if (e.status === 401 || e.status === 423) handleApiError(e);
        } else {
          const copies = (await localNotes()).filter((note) => !note.deleted_at);
          if (copies.length > 0) found = findNoteLinks(copies, foldersRef.current);
        }
      }
      if (cancelled) return;
      if (found) {
        loadedRef.current = true;
        setLinks(found);
      }
      setFailed(!found);
    };
    const timer = window.setTimeout(() => void load(), loadedRef.current ? SETTLE_MS : 0);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [enabled, notes, attempt, token, handleApiError]);

  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  return { links, failed, retry };
}
