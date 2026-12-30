// `[[폴더/노트]]` 가 든 한 줄 글. 노트 이름만 보이고, 누르면 그 노트를 연다 (캘린더와 바탕화면 위젯의 할 일).

import type { ReactElement, SyntheticEvent } from "react";
import { linkParts } from "./wikilinkPaths";

export function LinkedText({ text, onOpen }: { text: string; onOpen: (target: string, newTab: boolean) => void }): ReactElement {
  return (
    <>
      {linkParts(text).map((part, i) => {
        const { target } = part;
        if (target === null) return part.text;
        const open = (event: SyntheticEvent, newTab: boolean) => {
          // 할 일 글은 체크박스의 이름표나 날짜 칸 안에 있다. 링크만 열고 체크나 날짜 고르기는 하지 않는다.
          event.preventDefault();
          event.stopPropagation();
          onOpen(target, newTab);
        };
        return (
          // 단추는 글 중간에서 잘리지 않아 좁은 칸에서 통째로 사라진다. 그래서 글자로 둔다.
          <span
            key={i}
            role="link"
            tabIndex={0}
            title={`${part.text} 열기`}
            onClick={(event) => open(event, event.ctrlKey || event.metaKey)}
            onAuxClick={(event) => {
              if (event.button === 1) open(event, true);
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter") open(event, event.ctrlKey || event.metaKey);
            }}
            className="pointer-events-auto cursor-pointer text-emerald-800 underline underline-offset-2 hover:text-emerald-700"
          >
            {part.text}
          </span>
        );
      })}
    </>
  );
}
