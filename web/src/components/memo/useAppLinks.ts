// 앱 바깥에서 온 부탁을 받는다.
// - 주소(/memo?note=, ?today=1, ?new=1, ?day=, ?link=): 처음 열 때 한 번. 노트는 탭 상태가 이미 골라 놓았고(./useNoteTabs), 오늘
//   노트는 폴더와 템플릿 설정을 읽은 뒤에 연다. 새로고침할 때 또 열지 않게 주소는 지운다.
// - window.cloudMemoHost: Windows 앱(desktop/), 맥 앱(mac/), 안드로이드 앱(android/)이 떠 있는 화면을 새로 열지 않고 노트를 옮기거나
//   저장시킨다. 안드로이드 앱은 뒤로 가기 단추를 눌렀을 때 back() 으로 열린 창부터 닫게 한다.

import { useEffect, useRef } from "react";
import { parseMemoLink, type MemoLink, type WrittenLink } from "@/lib/appLinks";
import { useStableHandlers } from "./useStableHandlers";

type Options = {
  /** 폴더와 템플릿 설정을 읽었는지. 그 전에는 어느 노트가 오늘 노트인지 알 수 없다. */
  ready: boolean;
  /** 노트 목록까지 읽었는지. 그 전에는 링크가 가리키는 노트를 찾을 수 없다. */
  notesReady: boolean;
  openNote: (id: string) => void;
  openToday: () => void;
  newNote: () => void;
  /** 캘린더를 그날로 연다. */
  openDay: (day: string) => void;
  openLink: (link: WrittenLink) => void;
  saveNow: () => void;
  /** 녹음 중이거나 아직 저장되지 않은 글이 있는지. 앱은 이때 자기를 업데이트하지 않는다. */
  isBusy: () => boolean;
  /** 맨 위에 열린 것(창, 메뉴, 서랍)을 하나 닫는다. 닫을 것이 없었으면 false. */
  closeTop: () => boolean;
};

type AppHost = { open: (search: string) => boolean; save: () => boolean; back: () => boolean; busy: () => boolean };

declare global {
  interface Window {
    cloudMemoHost?: AppHost;
  }
}

export function useAppLinks({ ready, notesReady, ...options }: Options) {
  const handlers = useStableHandlers(options);
  // 준비되기 전에 온 부탁. 필요한 것을 읽은 뒤에 한다.
  const pendingRef = useRef<MemoLink | null>(null);
  const run = useStableHandlers({
    pending: () => {
      const link = pendingRef.current;
      if (!link || !ready || (link.link && !notesReady)) return;
      pendingRef.current = null;
      if (link.today) options.openToday();
      else if (link.newNote) options.newNote();
      else if (link.day) options.openDay(link.day);
      else if (link.link) options.openLink(link.link);
    },
  });

  useEffect(() => {
    if (!window.location.search) return;
    pendingRef.current = parseMemoLink(window.location.search);
    window.history.replaceState(window.history.state, "", window.location.pathname);
  }, []);

  useEffect(() => {
    run.pending();
  }, [run, ready, notesReady]);

  useEffect(() => {
    window.cloudMemoHost = {
      open: (search) => {
        const link = parseMemoLink(search);
        if (link.noteId) handlers.openNote(link.noteId);
        else {
          pendingRef.current = link;
          run.pending();
        }
        return true;
      },
      save: () => {
        handlers.saveNow();
        return true;
      },
      back: () => handlers.closeTop(),
      busy: () => handlers.isBusy(),
    };
    return () => {
      delete window.cloudMemoHost;
    };
  }, [handlers, run]);
}
