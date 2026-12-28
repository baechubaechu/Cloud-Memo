// 작은 화면(폰, 세로로 든 태블릿) 배치의 기준. tailwind.config.ts 의 화면 이름과 같은 값을 쓴다.
//
// 폭만 보지 않고 터치 기기인지도 본다. 데스크톱 창을 절반(약 960px)으로 줄여 쓸 때는
// 3단 화면을 그대로 두기 위해서다.

import { useSyncExternalStore } from "react";
import { COMPACT_QUERY, PANEL_OVERLAY_QUERY } from "./screenQueries";

function useMediaQuery(query: string): boolean {
  return useSyncExternalStore(
    (onChange) => {
      const media = window.matchMedia(query);
      media.addEventListener("change", onChange);
      return () => media.removeEventListener("change", onChange);
    },
    () => window.matchMedia(query).matches,
    () => false,
  );
}

/** 사이드바를 서랍으로 넣고 위쪽 막대를 쓰는 배치인지. */
export function useCompactLayout(): boolean {
  return useMediaQuery(COMPACT_QUERY);
}

/** 우측 패널이 본문 옆이 아니라 본문 위에 뜨는지. */
export function usePanelOverlay(): boolean {
  return useMediaQuery(PANEL_OVERLAY_QUERY);
}
