// `[[폴더/노트]]` 가 든 한 줄 글. 노트 이름만 보이고, 누르면 그 노트를 연다 (캘린더와 바탕화면 위젯의 할 일).

import type { ReactElement } from "react";
import { linkParts } from "./wikilinkPaths";

export function LinkedText({ text, onOpen }: { text: string; onOpen: (target: string, newTab: boolean) => void }): ReactElement {
  return (
    <>
      {linkParts(text).map((part, i) => {
        const { target } = part;
        if (target === null) return part.text;
        const open = (event: React.MouseEvent, newTab: boolean) => {
          // 할 일 글은 체크박스의 이름표나 날짜 칸 안에 있다. 링크만 열고 체크나 날짜 고르기는 하지 않는다.
          event.preventDefault();
          event.stopPropagation();
          onOpen(target, newTab);
        };
        return (
          <button
            key={i}
            type="button"
            title={`${part.text} 열기`}
            onClick={(event) => open(event, event.ctrlKey || event.metaKey)}
            onAuxClick={(event) => {
              if (event.button === 1) open(event, true);
            }}
            className="pointer-events-auto inline text-left text-emerald-800 underline underline-offset-2 hover:text-emerald-700"
          >
            {part.text}
          </button>
        );
      })}
    </>
  );
}
