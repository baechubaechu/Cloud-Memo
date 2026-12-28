// 화면 크기 기준 (미디어 쿼리 문자열만). tailwind.config.ts 와 compactLayout.ts 가 같이 쓴다.

/** 손가락으로 쓰는 기기. */
export const TOUCH_QUERY = "(pointer: coarse)";

/** 사이드바를 서랍으로 넣는 화면: 폰, 세로로 든 태블릿, 아주 좁은 데스크톱 창. */
export const COMPACT_QUERY = "(max-width: 767.98px), (max-width: 1023.98px) and (pointer: coarse)";

/** 우측 패널을 본문 위에 띄우는 화면: 위의 화면 + 가로로 든 태블릿. */
export const PANEL_OVERLAY_QUERY = "(max-width: 767.98px), (max-width: 1279.98px) and (pointer: coarse)";
