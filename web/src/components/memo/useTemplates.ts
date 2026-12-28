// 노트 템플릿: 템플릿으로 새 노트 만들기, 오늘 노트 열기, 현재 노트에 넣기, 미리보기, 생성 단축키,
// 명령 팔레트·슬래시 메뉴 항목. 템플릿 목록(templateSettings)과 창 열림 상태는 Workbench 가 들고
// 있다. 문법 해석과 코드 실행은 ./templateSandbox. Workbench 에서 분리.

import { useEffect, useRef, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import type { Folder, NoteDetail, NoteListItem, NoteTemplate, TemplateBody, TemplateSettings } from "@/lib/api";
import { ApiError, api } from "@/lib/api";
import { offlineStore } from "@/lib/offlineStore";
import { insertTemplateText, templateInsertRange } from "./editorInsert";
import type { TemplateAnswer, TemplatePromptState } from "./TemplatePrompt";
import {
  TemplateCancelled,
  TemplateError,
  renderTemplate,
  type TemplateHost,
  type TemplateInput,
  type TemplateResult,
} from "./templateSandbox";
import { shortcutLabel, templateShortcut } from "./templateShortcuts";
import type { EditorSession } from "./useEditorSession";
import { folderLinkPath, folderNames, resolveLink, type LinkCandidate } from "./wikilinkPaths";
import { DEFAULT_NEW_NOTE_TITLE, todayNoteTitle } from "./workbenchHelpers";
import type { AppCommand, SlashCommand } from "./workbenchTypes";

type Options = {
  token: string;
  session: EditorSession;
  templateSettings: TemplateSettings;
  folders: Folder[];
  linkCandidatesRef: MutableRefObject<LinkCandidate[]>;
  setTemplateDialog: Dispatch<SetStateAction<boolean | null>>;
  setTemplatePrompt: Dispatch<SetStateAction<TemplatePromptState | null>>;
  /** 다른 창이 떠 있으면 생성 단축키를 받지 않는다. */
  suspended: boolean;
  loadNote: (id: string) => Promise<void>;
  activateFreshDraft: (draft: NoteDetail, opts?: { bodyCursor?: number }) => Promise<void>;
  flushDraftForNote: (noteId: string, note: NoteDetail, opts?: { commit?: boolean }) => Promise<boolean>;
  flushOverlayForNote: (noteId: string) => Promise<boolean>;
  refreshMeta: () => Promise<void>;
  setExpandedFolders: Dispatch<SetStateAction<Set<string>>>;
  setSelectedFolderId: Dispatch<SetStateAction<string | undefined>>;
  setError: Dispatch<SetStateAction<string | null>>;
  handleApiError: (e: unknown) => void;
};

const nameKey = (value: string) => value.trim().toLowerCase();

/** 살아 있는 노트 전부. 이름 중복은 아카이브한 노트까지 따진다. */
async function listAllNotes(token: string): Promise<NoteListItem[]> {
  const [live, archived] = await Promise.all([
    api.listNotes(token, { archived: false }),
    api.listNotes(token, { archived: true }),
  ]);
  return [...live, ...archived];
}

function numberedTitle(title: string, taken: Set<string>): string {
  const base = title || DEFAULT_NEW_NOTE_TITLE;
  let candidate = base;
  for (let number = 2; taken.has(nameKey(candidate)); number += 1) candidate = `${base} ${number}`;
  return candidate;
}

export function useTemplates(options: Options) {
  const {
    token,
    session,
    templateSettings,
    folders,
    linkCandidatesRef,
    setTemplateDialog,
    setTemplatePrompt,
    suspended,
    loadNote,
    activateFreshDraft,
    flushDraftForNote,
    flushOverlayForNote,
    refreshMeta,
    setExpandedFolders,
    setSelectedFolderId,
    setError,
    handleApiError,
  } = options;
  const { activeNote, activeNoteRef, activeNoteIdRef, editorViewRef, titleInputRef, draftTitleRef, draftContentRef, composingRef } = session;
  const busyRef = useRef(false);
  const promptCounter = useRef(0);
  const promptQueue = useRef<Promise<unknown>>(Promise.resolve());

  // ---------- 템플릿 실행 ----------

  /** 창을 하나씩 차례로 띄운다. */
  function ask(make: (id: number, resolve: (answer: TemplateAnswer) => void) => TemplatePromptState): Promise<string | number[] | null> {
    const next = promptQueue.current.then(async () => {
      promptCounter.current += 1;
      const answer = await new Promise<TemplateAnswer>((resolve) => setTemplatePrompt(make(promptCounter.current, resolve)));
      setTemplatePrompt(null);
      if (answer.action === "cancel") throw new TemplateCancelled();
      return answer.action === "answer" ? answer.value : null;
    });
    promptQueue.current = next.catch(() => undefined);
    return next;
  }

  function buildHost(folderId: string | null, uniqueTitle: TemplateHost["uniqueTitle"]): TemplateHost {
    const findNote = (link: string) => resolveLink(link.split("#")[0], linkCandidatesRef.current, folderId)[0];
    return {
      uniqueTitle,
      exists: (link) => !!findNote(link),
      include: async (link) => {
        const template = templateSettings.templates.find((item) => nameKey(item.name) === nameKey(link));
        if (template) return { kind: "template", content: template.content };
        const found = findNote(link);
        if (!found) return null;
        if (found.id === activeNoteIdRef.current) return { kind: "note", content: draftContentRef.current };
        try {
          return { kind: "note", content: (await api.getNote(token, found.id)).content };
        } catch (e) {
          const cached = e instanceof ApiError ? undefined : await offlineStore.getNote(found.id);
          if (!cached) throw e;
          return { kind: "note", content: cached.content };
        }
      },
      prompt: (request) => ask((id, resolve) => ({ id, kind: "text", request, resolve })) as Promise<string | null>,
      pick: (request) => ask((id, resolve) => ({ id, kind: "pick", request, resolve })) as Promise<number[] | null>,
      clipboard: async () => {
        try {
          return await navigator.clipboard.readText();
        } catch {
          throw new TemplateError("클립보드를 읽을 수 없습니다. 브라우저에서 클립보드 읽기를 허용했는지 확인해 주세요.");
        }
      },
    };
  }

  function newNoteInput(template: TemplateBody): TemplateInput {
    const now = Date.now();
    return {
      mode: "create", titleTemplate: template.title, title: DEFAULT_NEW_NOTE_TITLE, content: template.content,
      folder: folderNames(template.target_folder_id, folders), noteContent: "", selection: "", tags: [],
      createdAt: now, updatedAt: now, now,
    };
  }

  /** 실행 결과를 사용자에게 보일 문장으로. 성공이나 스스로 그만둔 것은 null. */
  async function guarded(work: () => Promise<string | null | void>): Promise<string | null> {
    if (busyRef.current) return null;
    busyRef.current = true;
    try {
      setError(null);
      return (await work()) ?? null;
    } catch (e) {
      if (e instanceof TemplateCancelled) return null;
      if (e instanceof TemplateError) {
        setError(`템플릿: ${e.message}`);
        return e.message;
      }
      handleApiError(e);
      return e instanceof ApiError ? e.message : "서버에 연결할 수 없습니다. 연결을 확인하고 다시 시도해 주세요.";
    } finally {
      busyRef.current = false;
    }
  }

  // ---------- 새 노트 ----------

  /** tp.file.move 로 적은 폴더를 찾고, 없으면 만든다. */
  async function ensureFolder(names: string[]): Promise<{ id: string | null; path: string[] }> {
    let parentId: string | null = null;
    let created = false;
    const path: string[] = [];
    for (const name of names) {
      const found = folders.find((folder) => (folder.parent_id ?? null) === parentId && nameKey(folder.name) === nameKey(name));
      parentId = found ? found.id : (await api.createFolder(token, name, parentId)).id;
      created ||= !found;
      path.push(parentId);
    }
    if (created) await refreshMeta();
    return { id: parentId, path };
  }

  function folderIds(folderId: string | null): string[] {
    const ids: string[] = [];
    for (let id = folderId; id && !ids.includes(id); id = folders.find((folder) => folder.id === id)?.parent_id ?? null) ids.push(id);
    return ids;
  }

  /** fixedTitle 이 있으면 제목 양식 대신 그 제목을 쓴다 (오늘 노트). */
  async function createFrom(template: NoteTemplate, fixedTitle?: string): Promise<string | null> {
    const current = activeNoteRef.current;
    if (current && !current.deleted_at) {
      if (!(await flushDraftForNote(current.id, current, { commit: true })) || !(await flushOverlayForNote(current.id))) {
        return "지금 열린 노트를 저장하지 못해 새 노트를 만들지 않았습니다.";
      }
    }
    const rows = await listAllNotes(token);
    const titlesIn = (folderId: string | null) =>
      new Set(rows.filter((note) => (note.folder_id ?? null) === folderId).map((note) => nameKey(note.title)));
    const input = newNoteInput(template);
    if (fixedTitle !== undefined) Object.assign(input, { titleTemplate: null, title: fixedTitle });
    const result = await renderTemplate(
      input,
      buildHost(template.target_folder_id, (title) => numberedTitle(title, titlesIn(template.target_folder_id))),
    );

    const target = result.folder
      ? await ensureFolder(result.folder)
      : { id: template.target_folder_id, path: folderIds(template.target_folder_id) };
    const draft = await api.createNote(token, {
      title: numberedTitle(result.title, titlesIn(target.id)),
      content: result.content,
      folder_id: target.id,
    });
    // 제목이 이미 정해진 오늘 노트는 바로 본문을 쓰게 한다.
    const bodyCursor = result.cursor ?? (fixedTitle !== undefined ? result.content.length : undefined);
    await activateFreshDraft(draft, { bodyCursor });
    setTemplateDialog(null);
    setSelectedFolderId(target.id ?? undefined);
    setExpandedFolders((previous) => new Set([...previous, ...target.path]));
    return null;
  }

  /** 오늘 노트가 있으면 열고, 없으면 '오늘 노트' 템플릿으로 만든다. */
  async function openToday(): Promise<string | null> {
    const template = templateSettings.templates.find((item) => item.daily);
    let title = todayNoteTitle();
    if (template?.title.trim()) {
      const blocked = async (): Promise<never> => {
        throw new TemplateError("오늘 노트 템플릿의 제목에는 날짜만 쓸 수 있습니다. 입력창과 클립보드는 본문에서 써 주세요.");
      };
      const result = await renderTemplate(
        { ...newNoteInput(template), titleTemplate: null, content: template.title },
        { uniqueTitle: (value) => value, exists: () => false, include: blocked, prompt: blocked, pick: blocked, clipboard: blocked },
      );
      title = result.content.replace(/\s+/g, " ").trim() || title;
    }
    const folderId = template?.target_folder_id ?? null;
    // 템플릿에 폴더가 있으면 그 폴더와 하위 폴더에서만 찾는다 — 다른 폴더의 같은 날짜 노트(AI 가 쓴
    // 기록 등)를 오늘 노트로 착각하지 않게.
    const rows = (await listAllNotes(token)).filter(
      (note) => nameKey(note.title) === nameKey(title) && (!folderId || folderIds(note.folder_id).includes(folderId)),
    );
    const existing = rows.find((note) => (note.folder_id ?? null) === folderId) ?? rows[0];
    if (existing) {
      await loadNote(existing.id);
      setTemplateDialog(null);
      const path = folderIds(existing.folder_id);
      setExpandedFolders((previous) => new Set([...previous, ...path]));
      return null;
    }
    if (template) return createFrom(template, title);
    const draft = await api.createNote(token, { title, content: `# ${title}\n\n`, folder_id: null, tag_ids: [] });
    await activateFreshDraft(draft);
    return null;
  }

  const handleOpenTodayNote = () => guarded(openToday);
  /** 오늘 노트 템플릿은 하루에 하나만 만든다: 이미 있으면 연다. */
  const handleTemplateNote = (template: NoteTemplate) =>
    guarded(() => (template.daily ? openToday() : createFrom(template)));

  // ---------- 현재 노트에 넣기 ----------

  function handleTemplateInsert(template: NoteTemplate): Promise<string | null> {
    const note = activeNoteRef.current;
    const view = editorViewRef.current;
    if (!note || note.deleted_at || !view || composingRef.current || view.composing) {
      return Promise.resolve("본문을 편집할 수 있는 노트를 선택해 주세요.");
    }
    const at = templateInsertRange(view);
    return guarded(async () => {
      const result: TemplateResult = await renderTemplate({
        mode: "insert", titleTemplate: null, title: titleInputRef.current?.value ?? draftTitleRef.current,
        content: template.content, folder: folderNames(note.folder_id, folders), noteContent: view.state.doc.toString(),
        selection: view.state.sliceDoc(at.from, at.to), tags: note.tags.map((tag) => tag.name),
        createdAt: Date.parse(note.created_at), updatedAt: Date.parse(note.updated_at), now: Date.now(),
      }, buildHost(note.folder_id, (title) => title));
      if (activeNoteIdRef.current !== note.id || editorViewRef.current !== view) {
        return "그 사이 다른 노트가 열려 템플릿을 넣지 않았습니다.";
      }
      // 고른 글을 템플릿이 가져다 썼을 때만 그 자리를 바꾼다. 아니면 고른 글 앞에 넣는다.
      insertTemplateText(view, at.from, result.usedSelection ? at.to : at.from, result.content, result.cursor);
      setTemplateDialog(null);
      window.setTimeout(() => {
        if (activeNoteIdRef.current === note.id && editorViewRef.current === view) view.focus();
      }, 0);
    });
  }

  /** 저장하지 않은 양식을 실행만 해 본다. 노트는 만들지 않는다. */
  async function previewTemplate(template: TemplateBody): Promise<TemplateResult | null> {
    try {
      return await renderTemplate(newNoteInput(template), buildHost(template.target_folder_id, (title) => title || DEFAULT_NEW_NOTE_TITLE));
    } catch (e) {
      if (e instanceof TemplateCancelled) return null;
      throw e;
    }
  }

  // ---------- 단축키·메뉴 ----------

  const templateCreateRef = useRef(handleTemplateNote);
  templateCreateRef.current = handleTemplateNote;
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (suspended || event.repeat || event.getModifierState("AltGraph")) return;
      const shortcut = templateShortcut(event);
      if (!shortcut) return;
      const template = templateSettings.templates.find((item) => item.shortcut === shortcut);
      if (!template) return;
      event.preventDefault(); event.stopPropagation();
      void templateCreateRef.current(template);
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, [templateSettings, suspended]);

  const templateCommands: AppCommand[] = [
    { id: "manage-templates", title: "노트 템플릿 관리", description: "", keywords: "template 템플릿 양식", run: () => setTemplateDialog(true) },
    ...templateSettings.templates.map((template) => ({
      id: `template-${template.id}`, title: template.daily ? `${template.name} 오늘 노트` : `${template.name} 새 노트`,
      description: folderLinkPath(template.target_folder_id, folders) || "루트",
      shortcut: shortcutLabel(template.shortcut), keywords: `template 템플릿 ${template.name}`,
      disabled: !!template.target_folder_id && !folders.some((folder) => folder.id === template.target_folder_id),
      run: () => void handleTemplateNote(template),
    })),
    ...templateSettings.templates.map((template) => ({
      id: `insert-template-${template.id}`, title: `${template.name} 현재 노트에 삽입`,
      description: "", keywords: `template 템플릿 삽입 ${template.name}`,
      disabled: !activeNote || !!activeNote.deleted_at || !template.content,
      run: () => void handleTemplateInsert(template),
    })),
  ];

  /** 본문 `/` 메뉴 항목. clearToken 은 입력한 `/검색어` 를 지운다. */
  const templateSlashCommands = (clearToken: () => void): SlashCommand[] =>
    templateSettings.templates.filter((template) => template.content).map((template) => ({
      id: `template-${template.id}`, title: template.name, description: "템플릿 삽입",
      keywords: "template 템플릿 양식",
      run: () => { clearToken(); void handleTemplateInsert(template); },
    }));

  return { handleOpenTodayNote, handleTemplateNote, handleTemplateInsert, previewTemplate, templateCommands, templateSlashCommands };
}
