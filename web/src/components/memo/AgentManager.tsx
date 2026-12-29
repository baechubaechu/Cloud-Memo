"use client";

// 「AI 연결」 창: AI 마다 연결(토큰)을 만들고 끊는다, AI 가 쓴 기록을 보고 묶음 단위로 취소한다.
// AI 는 여기서 허용한 폴더(하위 폴더 포함) 안에서는 사용자와 같은 일을 한다. 밖은 보이지 않는다.

import { useCallback, useEffect, useRef, useState } from "react";
import { api, type AgentConnection, type AgentWrite, type Folder } from "@/lib/api";
import { IconPlus, IconX } from "./Icons";
import { formatDateTime } from "./utils";
import { folderLinkPath } from "./wikilinkPaths";

const fieldClass =
  "w-full min-w-0 rounded border border-ink-900/20 bg-white px-2.5 py-2 text-sm outline-none focus:border-emerald-600";

type Tab = "connections" | "writes";

const WRITE_KIND_LABELS: Record<string, string> = {
  create: "새 노트",
  append: "이어 쓰기",
  edit: "본문 고침",
  rename: "이름 변경",
  move: "노트 옮김",
  tags: "태그 바꿈",
  trash: "휴지통으로 보냄",
  folder_create: "폴더 만듦",
  folder_rename: "폴더 이름 변경",
  folder_move: "폴더 옮김",
  folder_delete: "폴더 지움",
};

export function AgentManager({
  token,
  folders,
  onClose,
  confirm,
  confirmationOpen,
  onNotesChanged,
}: {
  token: string;
  folders: Folder[];
  onClose: () => void;
  confirm: (opts: { title: string; message: string; confirmLabel: string }) => Promise<boolean>;
  confirmationOpen: boolean;
  /** 취소로 노트 본문이나 목록이 바뀌었을 때. */
  onNotesChanged: () => void;
}) {
  const [tab, setTab] = useState<Tab>("connections");
  const [connections, setConnections] = useState<AgentConnection[]>([]);
  const [writes, setWrites] = useState<AgentWrite[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const [name, setName] = useState("");
  const [folderIds, setFolderIds] = useState<Set<string>>(new Set());
  // 방금 만든 연결의 토큰. 서버에는 해시만 남으므로 이 창을 닫으면 다시 볼 수 없다.
  const [fresh, setFresh] = useState<{ name: string; token: string } | null>(null);
  // 허용 폴더를 바꾸는 중인 연결과, 고르는 중인 폴더들.
  const [editing, setEditing] = useState<{ id: string; folderIds: Set<string>; readAll: boolean } | null>(null);
  // 새 연결에 "모든 노트 읽기" 를 줄지.
  const [readAll, setReadAll] = useState(false);
  const dialogRef = useRef<HTMLDivElement>(null);
  const confirmationRef = useRef(confirmationOpen);
  confirmationRef.current = confirmationOpen;
  const busyRef = useRef(busy);
  busyRef.current = busy;

  const mcpUrl = `${api.API_URL || (typeof window !== "undefined" ? window.location.origin : "")}/mcp`;

  const reload = useCallback(async () => {
    try {
      const [c, w] = await Promise.all([api.listAgentConnections(token), api.listAgentWrites(token)]);
      setConnections(c);
      setWrites(w);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [token]);

  useEffect(() => {
    void reload();
  }, [reload]);

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    dialogRef.current?.focus();
    const keydown = (event: KeyboardEvent) => {
      if (confirmationRef.current || event.key !== "Escape" || busyRef.current) return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
    };
    document.addEventListener("keydown", keydown, true);
    return () => {
      document.removeEventListener("keydown", keydown, true);
      previous?.focus();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const folderName = (id: string) => {
    const folder = folders.find((f) => f.id === id);
    return folder ? (folderLinkPath(folder.id, folders) ?? folder.name) : "삭제된 폴더";
  };
  const folderRows = folders
    .map((folder) => ({ id: folder.id, path: folderLinkPath(folder.id, folders) ?? folder.name }))
    .sort((a, b) => a.path.localeCompare(b.path, "ko"));

  async function create() {
    setBusy(true);
    setError(null);
    setNotice("");
    try {
      const created = await api.createAgentConnection(token, {
        name: name.trim(),
        folder_ids: Array.from(folderIds),
        read_all: readAll,
      });
      setReadAll(false);
      setFresh({ name: created.name, token: created.token });
      setName("");
      setFolderIds(new Set());
      await reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function saveFolders() {
    if (!editing) return;
    setBusy(true);
    setError(null);
    setNotice("");
    try {
      await api.updateAgentConnection(token, editing.id, {
        folder_ids: Array.from(editing.folderIds),
        read_all: editing.readAll,
      });
      setEditing(null);
      setNotice("권한을 바꿨습니다. AI 앱에서 다시 연결할 필요는 없습니다.");
      await reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function revoke(connection: AgentConnection) {
    const ok = await confirm({
      title: "AI 연결 끊기",
      message: `'${connection.name}' 연결을 끊을까요? 이 연결의 토큰은 바로 쓸 수 없게 되고, 되살릴 수 없습니다. 이미 쓴 글은 그대로 남습니다.`,
      confirmLabel: "끊기",
    });
    if (!ok) return;
    setBusy(true);
    setError(null);
    try {
      await api.revokeAgentConnection(token, connection.id);
      setNotice("연결을 끊었습니다.");
      await reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function undo(write: AgentWrite) {
    const what = write.kind === "create" ? "AI 가 만든 이 노트를 휴지통으로 옮길까요?" : "AI 가 이어 쓴 이 부분을 노트에서 지울까요?";
    const ok = await confirm({
      title: "AI 기록 취소",
      message: `${what} 그 뒤에 직접 고친 내용이 있으면 건드리지 않고 알려 드립니다.`,
      confirmLabel: "취소하기",
    });
    if (!ok) return;
    setBusy(true);
    setError(null);
    setNotice("");
    try {
      await api.undoAgentWrite(token, write.id);
      setNotice("취소했습니다.");
      onNotesChanged();
      await reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setNotice("복사했습니다.");
    } catch {
      setError("복사하지 못했습니다. 직접 선택해서 복사해 주세요.");
    }
  }

  const tabClass = (key: Tab) =>
    `rounded px-3 py-1.5 text-sm ${tab === key ? "bg-black/10 text-ink-900" : "text-ink-900/60 hover:bg-black/5"}`;

  return (
    <div
      className="fixed inset-0 z-40 flex items-center justify-center bg-black/25 p-3"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !busy) onClose();
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="agent-dialog-title"
        inert={confirmationOpen}
        tabIndex={-1}
        className="flex max-h-[90dvh] w-full max-w-[820px] flex-col overflow-hidden rounded-md border border-ink-900/15 bg-white text-ink-900 shadow-xl outline-none"
      >
        <header className="flex items-center gap-2 border-b border-ink-900/10 px-4 py-3">
          <h2 id="agent-dialog-title" className="mr-2 text-base font-semibold">
            AI 연결
          </h2>
          <button type="button" className={tabClass("connections")} onClick={() => setTab("connections")}>
            연결
          </button>
          <button type="button" className={tabClass("writes")} onClick={() => setTab("writes")}>
            AI 가 쓴 기록
          </button>
          <button
            aria-label="AI 연결 창 닫기"
            title="닫기"
            disabled={busy}
            onClick={onClose}
            className="ml-auto grid h-8 w-8 place-items-center rounded hover:bg-black/5"
          >
            <IconX />
          </button>
        </header>

        <div className="min-h-0 flex-1 overflow-auto p-4">
          {tab === "connections" ? (
            <div className="space-y-5">
              <p className="text-[13px] leading-6 text-ink-900/65">
                AI 는 허용한 폴더와 그 하위 폴더 안에서는 직접 쓰는 것과 같은 일을 할 수 있습니다: 읽기, 새 노트, 이어
                쓰기, 고치기, 이름 변경, 옮기기, 휴지통으로 보내기, 폴더 관리. 그 밖의 폴더는 보이지 않고, 완전 삭제는
                못 합니다. 「모든 노트 읽기」 를 켠 연결은 다른 폴더도 읽을 수 있지만 바꾸지는 못합니다. AI 마다 연결을 따로 만들면 누가 썼는지 구분되고 하나만 끊을 수 있습니다.
              </p>

              {fresh ? (
                <div className="space-y-2 rounded border border-emerald-300 bg-emerald-50 p-3 text-[13px]">
                  <p className="font-semibold text-emerald-900">
                    &apos;{fresh.name}&apos; 연결을 만들었습니다. 토큰은 지금만 볼 수 있습니다.
                  </p>
                  <label className="block text-xs font-medium">
                    MCP 주소 (AI 앱의 커넥터 추가 화면에 넣습니다)
                    <span className="mt-1 flex gap-1">
                      <input readOnly value={mcpUrl} className={`${fieldClass} font-mono text-xs`} onFocus={(e) => e.currentTarget.select()} />
                      <button type="button" className="shrink-0 rounded border border-ink-900/20 bg-white px-2 text-xs" onClick={() => void copy(mcpUrl)}>
                        복사
                      </button>
                    </span>
                  </label>
                  <label className="block text-xs font-medium">
                    토큰 (인증 방식을 API 키 · Bearer 로 고르고 넣습니다)
                    <span className="mt-1 flex gap-1">
                      <input readOnly value={fresh.token} className={`${fieldClass} font-mono text-xs`} onFocus={(e) => e.currentTarget.select()} />
                      <button type="button" className="shrink-0 rounded border border-ink-900/20 bg-white px-2 text-xs" onClick={() => void copy(fresh.token)}>
                        복사
                      </button>
                    </span>
                  </label>
                  <button type="button" className="text-xs text-emerald-900 underline" onClick={() => setFresh(null)}>
                    옮겨 적었습니다 — 숨기기
                  </button>
                </div>
              ) : null}

              <section className="space-y-2">
                <h3 className="text-sm font-semibold">연결 목록</h3>
                {connections.length === 0 ? (
                  <p className="text-[13px] text-ink-900/45">아직 연결이 없습니다.</p>
                ) : (
                  connections.map((connection) => (
                    <article key={connection.id} className={`rounded border border-ink-900/12 p-3 text-[13px] ${connection.revoked_at ? "opacity-55" : ""}`}>
                      <div className="flex items-start gap-2">
                        <div className="min-w-0 flex-1">
                          <p className="font-semibold">
                            {connection.name}
                            {connection.revoked_at ? <span className="ml-2 rounded bg-ink-900/10 px-1.5 py-0.5 text-[11px] font-normal">끊음</span> : null}
                          </p>
                          <p className="mt-1 break-words text-ink-900/65">
                            쓸 수 있는 폴더: {connection.folder_ids.map(folderName).join(", ") || "없음"}
                          </p>
                          <p className="mt-1 text-ink-900/65">
                            읽기: {connection.read_all ? "모든 노트 (잠긴 폴더 제외)" : "쓸 수 있는 폴더만"}
                          </p>
                          <p className="mt-1 text-[12px] text-ink-900/45">
                            만든 날 {formatDateTime(connection.created_at)} · 마지막 사용{" "}
                            {connection.last_used_at ? formatDateTime(connection.last_used_at) : "없음"}
                          </p>
                        </div>
                        {connection.revoked_at ? null : (
                          <div className="flex shrink-0 gap-1">
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() =>
                                setEditing(
                                  editing?.id === connection.id
                                    ? null
                                    : { id: connection.id, folderIds: new Set(connection.folder_ids), readAll: connection.read_all },
                                )
                              }
                              className="rounded border border-ink-900/20 px-2 py-1 text-[12px] hover:bg-black/5 disabled:opacity-40"
                            >
                              폴더 바꾸기
                            </button>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void revoke(connection)}
                              className="rounded border border-red-200 px-2 py-1 text-[12px] text-red-700 hover:bg-red-50 disabled:opacity-40"
                            >
                              끊기
                            </button>
                          </div>
                        )}
                      </div>
                      {editing?.id === connection.id ? (
                        <div className="mt-3 space-y-2 border-t border-ink-900/10 pt-3">
                          <p className="text-xs font-medium">쓸 수 있는 폴더 (하위 폴더 포함)</p>
                          <div className="max-h-48 space-y-1 overflow-auto rounded border border-ink-900/15 p-2">
                            {folderRows.map((folder) => (
                              <label key={folder.id} className="flex items-center gap-2 text-[13px]">
                                <input
                                  type="checkbox"
                                  disabled={busy}
                                  checked={editing.folderIds.has(folder.id)}
                                  onChange={(event) => {
                                    const next = new Set(editing.folderIds);
                                    if (event.target.checked) next.add(folder.id);
                                    else next.delete(folder.id);
                                    setEditing({ ...editing, folderIds: next });
                                  }}
                                />
                                <span className="min-w-0 break-words">{folder.path}</span>
                              </label>
                            ))}
                          </div>
                          <label className="flex items-start gap-2 text-[13px]">
                            <input
                              type="checkbox"
                              className="mt-0.5"
                              disabled={busy}
                              checked={editing.readAll}
                              onChange={(event) => setEditing({ ...editing, readAll: event.target.checked })}
                            />
                            <span>
                              모든 노트 읽기
                              <span className="block text-[12px] text-ink-900/55">
                                위에서 고르지 않은 폴더와 최상위 노트도 읽을 수 있게 합니다. 고치거나 지울 수는 없습니다.
                                잠긴 폴더는 읽지 못합니다.
                              </span>
                            </span>
                          </label>
                          <p className="text-[12px] text-ink-900/55">
                            저장하면 바로 적용됩니다. AI 는 고른 폴더 안의 기존 노트도 읽고 고칠 수 있게 됩니다.
                          </p>
                          <div className="flex gap-2">
                            <button
                              type="button"
                              disabled={busy || editing.folderIds.size === 0}
                              onClick={() => void saveFolders()}
                              className="rounded bg-ink-900 px-3 py-1.5 text-[12px] font-semibold text-white disabled:opacity-40"
                            >
                              저장
                            </button>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => setEditing(null)}
                              className="rounded border border-ink-900/20 px-3 py-1.5 text-[12px] hover:bg-black/5"
                            >
                              그만두기
                            </button>
                          </div>
                        </div>
                      ) : null}
                    </article>
                  ))
                )}
              </section>

              <form
                className="space-y-3 border-t border-ink-900/10 pt-4"
                onSubmit={(event) => {
                  event.preventDefault();
                  void create();
                }}
              >
                <h3 className="flex items-center gap-2 text-sm font-semibold">
                  <IconPlus />새 연결
                </h3>
                <label className="block text-xs font-medium">
                  이름 (어떤 AI 인지)
                  <input
                    autoComplete="off"
                    required
                    maxLength={128}
                    disabled={busy}
                    value={name}
                    onChange={(event) => setName(event.target.value)}
                    placeholder="예: Claude 듀엣"
                    className={`${fieldClass} mt-1`}
                  />
                </label>
                <fieldset className="text-xs font-medium">
                  <legend>쓸 수 있는 폴더 (하위 폴더 포함)</legend>
                  {folderRows.length === 0 ? (
                    <p className="mt-1 font-normal text-ink-900/55">
                      폴더가 없습니다. AI 는 최상위에는 쓸 수 없으니, 먼저 AI 가 쓸 폴더를 만들어 주세요.
                    </p>
                  ) : (
                    <div className="mt-1 max-h-40 space-y-1 overflow-auto rounded border border-ink-900/15 p-2 font-normal">
                      {folderRows.map((folder) => (
                        <label key={folder.id} className="flex items-center gap-2 text-[13px]">
                          <input
                            type="checkbox"
                            disabled={busy}
                            checked={folderIds.has(folder.id)}
                            onChange={(event) => {
                              const next = new Set(folderIds);
                              if (event.target.checked) next.add(folder.id);
                              else next.delete(folder.id);
                              setFolderIds(next);
                            }}
                          />
                          {folder.path}
                        </label>
                      ))}
                    </div>
                  )}
                </fieldset>
                <label className="flex items-start gap-2 text-[13px]">
                  <input
                    type="checkbox"
                    className="mt-0.5"
                    disabled={busy}
                    checked={readAll}
                    onChange={(event) => setReadAll(event.target.checked)}
                  />
                  <span>
                    모든 노트 읽기
                    <span className="block text-[12px] text-ink-900/55">
                      위에서 고르지 않은 폴더와 최상위 노트도 읽을 수 있게 합니다. 고치거나 지울 수는 없습니다. 잠긴
                      폴더는 읽지 못합니다.
                    </span>
                  </span>
                </label>
                <button
                  type="submit"
                  disabled={busy || !name.trim() || folderIds.size === 0}
                  className="rounded bg-emerald-700 px-3 py-2 text-sm text-white disabled:opacity-40"
                >
                  연결 만들기
                </button>
              </form>
            </div>
          ) : (
            <div className="space-y-2">
              <p className="text-[13px] leading-6 text-ink-900/65">
                AI 가 한 일의 기록입니다. 새 노트와 이어 쓰기는 여기서 취소할 수 있습니다. AI 가 고친 글은 그
                노트의 버전 기록에서, 지운 노트는 휴지통에서 되돌립니다.
              </p>
              {writes.length === 0 ? (
                <p className="text-[13px] text-ink-900/45">아직 AI 가 쓴 글이 없습니다.</p>
              ) : (
                writes.map((write) => (
                  <article key={write.id} className={`rounded border border-ink-900/12 p-3 text-[13px] ${write.undone_at ? "opacity-55" : ""}`}>
                    <div className="flex items-start gap-2">
                      <div className="min-w-0 flex-1">
                        <p className="font-semibold">
                          {WRITE_KIND_LABELS[write.kind] ?? write.kind} · {write.note_title || "무제 노트"}
                        </p>
                        <p className="mt-0.5 text-[12px] text-ink-900/45">
                          {write.token_name || "끊긴 연결"} · {formatDateTime(write.created_at)} · {write.chars}자
                        </p>
                        <p className="mt-1 line-clamp-3 whitespace-pre-wrap break-words text-ink-900/70">{write.excerpt}</p>
                      </div>
                      {write.undone_at ? (
                        <span className="shrink-0 rounded bg-ink-900/10 px-1.5 py-0.5 text-[11px]">취소함</span>
                      ) : write.kind !== "create" && write.kind !== "append" ? null : (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void undo(write)}
                          className="shrink-0 rounded border border-ink-900/20 px-2 py-1 text-[12px] hover:bg-black/5 disabled:opacity-40"
                        >
                          취소
                        </button>
                      )}
                    </div>
                  </article>
                ))
              )}
            </div>
          )}
        </div>
        {error || notice ? (
          <div role={error ? "alert" : "status"} className={`border-t px-4 py-2 text-sm ${error ? "text-red-700" : "text-emerald-800"}`}>
            {error || notice}
          </div>
        ) : null}
      </div>
    </div>
  );
}
