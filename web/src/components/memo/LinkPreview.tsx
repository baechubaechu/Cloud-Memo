// 본문의 노트 링크(`[[노트]]`)에 마우스를 올리면 뜨는 미리 보기 창. 두 에디터 모두 링크에 `data-link` 를
// 달아 두므로 여기서 한꺼번에 듣는다. 읽기만 한다: 창 안의 본문은 고칠 수 없는 에디터로 그린다.
// 받아 온 본문은 창이 떠 있는 동안만 들고 있는다 (docs/LOCKED_FOLDERS.md).

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { ApiError, type Folder, type NoteDetail } from "@/lib/api";
import { getNoteOrCopy, loadFile } from "@/lib/offlineApi";
import { cmEditorVisualTheme, editorBlockTheme, hybridMarkdownField, memoEditorContextExtension } from "./editor";
import { headingLine } from "./outline";
import type { EditorSession } from "./useEditorSession";
import { folderNames, isSameNoteLink, linkHeading, resolveLink, type LinkCandidate } from "./wikilinkPaths";

/** 지나가는 마우스에는 뜨지 않을 만큼, 기다린다고 느끼지 않을 만큼. */
const OPEN_MS = 350;
/** 링크에서 창으로 마우스를 옮길 시간. */
const CLOSE_MS = 250;
const WIDTH = 460;
const MAX_HEIGHT = 380;
const GAP = 6;
const EDGE = 8;

type Place = { left: number; width: number; maxHeight: number; top?: number; bottom?: number };
type Shown = { link: HTMLElement; place: Place } & (
  | { note: NoteDetail; heading: string; message?: undefined }
  | { message: string; paths?: string[]; note?: undefined }
);

type Props = {
  token: string;
  session: EditorSession;
  folders: Folder[];
  linkCandidates: LinkCandidate[];
  /** 다른 창이 떠 있을 때. */
  suspended: boolean;
  onOpenNote: (id: string) => void;
  onOpenLink: (target: string, newTab: boolean, sourceFolder: string | null) => void;
};

/** 링크 아래에, 자리가 모자라면 위에. 두 줄에 걸친 링크는 마우스가 있는 줄에 붙인다. */
function placeBeside(link: HTMLElement, y: number): Place {
  const rects = Array.from(link.getClientRects());
  const rect = rects.find((r) => y >= r.top - 2 && y <= r.bottom + 2) ?? rects[0] ?? link.getBoundingClientRect();
  const width = Math.min(WIDTH, window.innerWidth - EDGE * 2);
  const left = Math.max(EDGE, Math.min(rect.left, window.innerWidth - EDGE - width));
  const below = window.innerHeight - rect.bottom - GAP - EDGE;
  const above = rect.top - GAP - EDGE;
  return below >= MAX_HEIGHT || below >= above
    ? { left, width, maxHeight: Math.min(MAX_HEIGHT, below), top: rect.bottom + GAP }
    : { left, width, maxHeight: Math.min(MAX_HEIGHT, above), bottom: window.innerHeight - rect.top + GAP };
}

function failureMessage(error: unknown): string {
  if (error instanceof ApiError && error.status === 423) return "잠긴 폴더 안의 노트입니다.";
  if (error instanceof ApiError && error.status === 404) return "지워진 노트입니다.";
  return "노트를 불러오지 못했습니다. 연결을 확인해 주세요.";
}

export function LinkPreview(props: Props) {
  const [shown, setShown] = useState<Shown | null>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const latest = useRef(props);
  latest.current = props;
  const closeRef = useRef<() => void>(() => {});

  useEffect(() => {
    let current: HTMLElement | null = null;
    let openTimer = 0;
    let closeTimer = 0;
    let pointer = { x: -1, y: -1 };

    const close = () => {
      window.clearTimeout(openTimer);
      window.clearTimeout(closeTimer);
      closeTimer = 0;
      current = null;
      setShown(null);
    };
    closeRef.current = close;

    const open = async (link: HTMLElement) => {
      const { token, session, folders, linkCandidates } = latest.current;
      const target = (link.dataset.link ?? "").trim();
      const active = session.activeNoteRef.current;
      const show = (what: { note: NoteDetail; heading: string } | { message: string; paths?: string[] }) => {
        // 기다리는 사이 마우스가 떠났거나, 본문이 다시 그려져 링크가 사라졌다.
        if (current === link && link.isConnected) setShown({ ...what, link, place: placeBeside(link, pointer.y) });
      };
      if (isSameNoteLink(target)) {
        if (active) {
          const note = { ...active, title: session.draftTitleRef.current, content: session.draftContentRef.current };
          show({ note, heading: linkHeading(target, linkCandidates, active.folder_id) });
        }
        return;
      }
      const matches = resolveLink(target, linkCandidates, active?.folder_id ?? null);
      if (matches.length > 1) {
        show({
          message: "이 이름의 노트가 여러 개입니다.",
          paths: matches.map((note) => [...folderNames(note.folder_id, folders), note.title].join(" / ")),
        });
      } else if (matches.length === 0) {
        show({
          message: folders.some((folder) => folder.locked)
            ? "노트를 찾지 못했습니다. 아직 없거나 잠긴 폴더 안에 있습니다."
            : "아직 없는 노트입니다. 누르면 새로 만듭니다.",
        });
      } else {
        try {
          const note = await getNoteOrCopy(token, matches[0].id);
          show({ note, heading: linkHeading(target, linkCandidates, active?.folder_id ?? null) });
        } catch (error) {
          show({ message: failureMessage(error) });
        }
      }
    };

    const onMove = (ev: PointerEvent) => {
      if (ev.pointerType !== "mouse") return;
      // 글이 밀려 가만히 있는 마우스 밑으로 링크가 들어온 것은 올린 것이 아니다.
      if (ev.clientX === pointer.x && ev.clientY === pointer.y) return;
      pointer = { x: ev.clientX, y: ev.clientY };
      const target = ev.target instanceof Element ? ev.target : null;
      const inBox = !!target && !!boxRef.current?.contains(target);
      const link = inBox ? null : target?.closest<HTMLElement>(".cm-editor [data-link]") ?? null;
      if (inBox || (link && link === current)) {
        window.clearTimeout(closeTimer);
        closeTimer = 0;
        return;
      }
      if (link && ev.buttons === 0 && !latest.current.suspended) {
        close();
        current = link;
        openTimer = window.setTimeout(() => void open(link), OPEN_MS);
      } else if (current && !closeTimer) {
        window.clearTimeout(openTimer);
        closeTimer = window.setTimeout(close, CLOSE_MS);
      }
    };
    const onLeaveWindow = () => {
      if (current && !closeTimer) closeTimer = window.setTimeout(close, CLOSE_MS);
    };
    const outside = (ev: Event) => {
      if (!(ev.target instanceof Node && boxRef.current?.contains(ev.target))) close();
    };
    const onKey = (ev: KeyboardEvent) => {
      if (!["Control", "Shift", "Alt", "Meta"].includes(ev.key)) close();
    };

    document.addEventListener("pointermove", onMove, true);
    document.documentElement.addEventListener("pointerleave", onLeaveWindow);
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("scroll", outside, true);
    document.addEventListener("keydown", onKey, true);
    window.addEventListener("resize", close);
    return () => {
      close();
      document.removeEventListener("pointermove", onMove, true);
      document.documentElement.removeEventListener("pointerleave", onLeaveWindow);
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("scroll", outside, true);
      document.removeEventListener("keydown", onKey, true);
      window.removeEventListener("resize", close);
    };
  }, []);

  const { session, suspended } = props;
  useEffect(() => closeRef.current(), [session.activeNoteId, suspended]);

  if (!shown) return null;
  const { note, place } = shown;
  const folderPath = note ? folderNames(note.folder_id, props.folders).join(" / ") : "";
  return createPortal(
    <div
      ref={boxRef}
      role="dialog"
      aria-label={note ? `${note.title} 미리 보기` : "링크 미리 보기"}
      className="memo-link-preview fixed z-[40] flex flex-col overflow-hidden rounded-xl border border-ink-900/12 bg-white shadow-xl"
      style={place}
    >
      {note ? (
        <>
          <button
            type="button"
            title="노트 열기"
            className="shrink-0 border-b border-ink-900/8 px-4 py-2 text-left hover:bg-ink-900/5"
            onClick={() => {
              closeRef.current();
              props.onOpenNote(note.id);
            }}
          >
            <span className="block truncate text-[14px] font-semibold text-ink-900">{note.title || "(무제 노트)"}</span>
            {folderPath ? <span className="block truncate text-[12px] text-ink-900/55">{folderPath}</span> : null}
          </button>
          {note.content.trim() ? (
            <PreviewBody
              token={props.token}
              note={note}
              heading={shown.heading}
              onOpenLink={(target, newTab) => {
                closeRef.current();
                props.onOpenLink(target, newTab, note.folder_id);
              }}
            />
          ) : (
            <p className="px-4 py-3 text-[13px] text-ink-900/55">
              {note.overlay_strokes.length > 0 ? "손그림만 있는 노트입니다." : "빈 노트입니다."}
            </p>
          )}
        </>
      ) : (
        <div className="overflow-y-auto px-4 py-3 text-[13px] text-ink-900/70">
          <p>{shown.message}</p>
          {shown.paths?.map((path) => <p key={path} className="mt-1 text-[12px] text-ink-900/55">{path}</p>)}
        </div>
      )}
    </div>,
    document.body,
  );
}

type BodyProps = { token: string; note: NoteDetail; heading: string; onOpenLink: (target: string, newTab: boolean) => void };

function PreviewBody({ token, note, heading, onOpenLink }: BodyProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const openLinkRef = useRef(onOpenLink);
  openLinkRef.current = onOpenLink;

  useEffect(() => {
    const content = note.content.trimEnd();
    const showHeading = (wanted: string) => {
      const line = wanted ? headingLine(content, wanted) : null;
      if (line !== null) view.dispatch({ effects: EditorView.scrollIntoView(view.state.doc.line(line).from, { y: "start" }) });
    };
    // 이 에디터는 커서가 있는 줄을 원문으로 보인다. 끝에 빈 줄을 두고 커서를 거기 묶어 둔다.
    const doc = `${content}\n`;
    const view: EditorView = new EditorView({
      parent: hostRef.current!,
      state: EditorState.create({
        doc,
        selection: { anchor: doc.length },
        extensions: [
          EditorView.editable.of(false),
          EditorState.transactionFilter.of((tr) => (tr.docChanged || tr.selection ? [] : tr)),
          EditorView.lineWrapping,
          hybridMarkdownField,
          cmEditorVisualTheme,
          editorBlockTheme,
          memoEditorContextExtension({
            token,
            loadFile: (id) => loadFile(token, note.id, id),
            insertFile: () => {},
            navigateLink: (target, newTab) =>
              isSameNoteLink(target) ? showHeading(linkHeading(target, [], null)) : openLinkRef.current(target, newTab),
          }),
        ],
      }),
    });
    showHeading(heading);
    return () => view.destroy();
  }, [token, note, heading]);

  return (
    <div
      ref={hostRef}
      className="scrollbar-subtle min-h-0 flex-1 overflow-y-auto overflow-x-hidden overscroll-contain px-4 pt-2 [&_.cm-scroller]:text-[16px] [&_.cm-scroller]:leading-[26px]"
    />
  );
}
