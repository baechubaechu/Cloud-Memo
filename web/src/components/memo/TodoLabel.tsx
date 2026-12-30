// 할 일의 글과, 옆에 작게 붙는 남은 날·반복·시각. 캘린더와 바탕화면 위젯이 같이 쓴다.

import type { ReactElement } from "react";
import type { DayTodo } from "@/lib/api";
import { LinkedText } from "./LinkedText";

const TONE = { late: "text-red-700", soon: "text-amber-800", plain: "text-ink-900/60" };

export function TodoLabel({ todo, doneClass, onOpenLink }: {
  todo: DayTodo;
  doneClass: string;
  onOpenLink: (target: string, newTab: boolean) => void;
}): ReactElement {
  return (
    <span className="min-w-0 break-words">
      <span className={todo.checked ? `${doneClass} line-through` : ""}><LinkedText text={todo.label} onOpen={onOpenLink} /></span>
      {todo.badge ? <span className={`ml-1.5 whitespace-nowrap text-[12px] tabular-nums ${TONE[todo.badge.tone]}`}>{todo.badge.text}</span> : null}
    </span>
  );
}
