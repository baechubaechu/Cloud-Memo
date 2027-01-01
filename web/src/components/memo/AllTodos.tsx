"use client";

// 모든 노트의 체크박스를 모아 보이는 목록 (할 일 화면의 "모든 노트"). 데이터는 ./useTodoPanel.

import type { ReactElement } from "react";
import { textWithLinkNames } from "./wikilinkPaths";
import type { TodoPanelItem } from "./workbenchTypes";

export type AllTodosProps = {
  todoItems: TodoPanelItem[];
  todoLoading: boolean;
  refreshTodoItems: () => Promise<void> | void;
  toggleTodoFromPanel: (item: TodoPanelItem) => Promise<void> | void;
  openNoteAtLine: (noteId: string, lineIndex: number) => Promise<void> | void;
};

export function AllTodos(props: AllTodosProps): ReactElement {
  const { todoItems, todoLoading, toggleTodoFromPanel, openNoteAtLine } = props;
  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <div>
          <p className="text-[12px] text-ink-900/60">
            미완료 {todoItems.filter((x) => !x.checked).length}개 · 완료{" "}
            {todoItems.filter((x) => x.checked).length}개
          </p>
        </div>
      </div>
      {todoLoading ? (
        <p className="rounded border border-ink-900/10 bg-white px-3 py-4 text-center text-[12px] text-ink-900/45">
          할 일을 불러오는 중…
        </p>
      ) : todoItems.length === 0 ? (
        <p className="rounded border border-ink-900/10 bg-white px-3 py-4 text-center text-[12px] text-ink-900/45">
          아직 체크리스트가 없습니다. 본문의 줄 앞에 <span className="font-mono">[]</span> 를 적고 스페이스를 눌러 보세요.
        </p>
      ) : (
        <div className="space-y-2">
          {todoItems
            .slice()
            .sort(
              (a, b) =>
                Number(a.checked) - Number(b.checked) || a.noteTitle.localeCompare(b.noteTitle),
            )
            .map((item) => (
              <article
                key={item.id}
                className={`rounded border border-ink-900/10 bg-white p-2 ${
                  item.checked ? "opacity-60" : ""
                }`}
              >
                <div className="flex items-start gap-2">
                  <button
                    type="button"
                    aria-label={item.checked ? "할 일 미완료로 바꾸기" : "할 일 완료로 바꾸기"}
                    aria-pressed={item.checked}
                    onClick={() => {
                      void toggleTodoFromPanel(item);
                    }}
                    className={`relative mt-0.5 grid h-4 w-4 shrink-0 touch:h-5 touch:w-5 touch:after:absolute touch:after:-inset-3 touch:after:content-[''] place-items-center rounded border text-[11px] leading-none ${
                      item.checked
                        ? "border-check bg-check text-white"
                        : "border-ink-900/25 bg-white text-transparent hover:border-check"
                    }`}
                  >
                    ✓
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      void openNoteAtLine(item.noteId, item.lineIndex);
                    }}
                    className="min-w-0 flex-1 text-left"
                  >
                    <p
                      className={`break-words text-[13px] ${
                        item.checked ? "line-through text-ink-900/45" : "text-ink-900"
                      }`}
                    >
                      {textWithLinkNames(item.text)}
                    </p>
                    <p className="mt-1 truncate text-[11px] text-ink-900/40">
                      {item.noteTitle} · {item.lineIndex + 1}번째 줄
                    </p>
                  </button>
                </div>
              </article>
            ))}
        </div>
      )}
    </div>
  );
}
