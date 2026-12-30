// 저장 상태 표시: 넓은 화면은 도구 줄, 작은 화면은 위쪽 막대에 나온다.

export type SaveState = "saved" | "saving" | "dirty" | "offline";

export function SaveBadge({ saveState }: { saveState: SaveState }) {
  return (
    <span
      className={`whitespace-nowrap rounded px-1.5 py-0.5 text-[10px] font-semibold ${
        saveState === "offline"
          ? "bg-rose-100 text-rose-800"
          : saveState === "dirty"
          ? "bg-amber-100 text-amber-800"
          : saveState === "saving"
            ? "bg-sky-100 text-sky-900"
            : "bg-emerald-100 text-emerald-800"
      }`}
    >
      {saveState === "offline"
        ? "오프라인 · 연결되면 저장"
        : saveState === "dirty"
          ? "편집 중"
          : saveState === "saving"
            ? "저장 중"
            : "저장됨"}
    </span>
  );
}
