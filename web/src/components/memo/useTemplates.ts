// 노트 템플릿: 템플릿으로 새 노트 만들기, 오늘 노트 열기, 현재 노트에 넣기, 미리보기,
// 명령 팔레트·슬래시 메뉴 항목. 템플릿 목록(templateSettings)과 창 열림 상태는 Workbench 가 들고
// 있다. 문법 해석과 코드 실행은 ./templateSandbox. Workbench 에서 분리.

import { useRef, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import type { CarriedTodos, Folder, NoteDetail, NoteTemplate, TemplateBody, TemplateSettings } from "@/lib/api";
import { ApiError } from "@/lib/api";
import { api, getNoteOrCopy } from "@/lib/offlineApi";
import { toDayKey } from "./calendarDates";
import { ensureFolder, listAllNotes } from "./dailyAuto";
import { dailyNoteTitle, dailyTemplate, findDailyNote, folderIds, nameKey, newNoteInput } from "./dailyNote";
import { carryUnfinished } from "./dailyCarry";
import { hasBody, withBody } from "./templateSource";
import { suggestDailySetup, type TemplateSetup } from "./dailySetup";
import { folderTemplate, noteTemplateSetup, suggestedFolder } from "./folderTemplates";
import { insertTemplateText, templateInsertRange } from "./editorInsert";
import type { TemplateAnswer, TemplatePromptState } from "./TemplatePrompt";
import {
  TemplateCancelled,
  TemplateError,
  renderTemplate,
  type TemplateHost,
  type TemplateResult,
} from "./templateSandbox";
import { shortcutLabel } from "./templateShortcuts";
import type { EditorSession } from "./useEditorSession";
import { folderLinkPath, folderNames, resolveLink, type LinkCandidate } from "./wikilinkPaths";
import { DEFAULT_NEW_NOTE_TITLE } from "./workbenchHelpers";
import type { AppCommand, SlashCommand } from "./workbenchTypes";

type Options = {
  token: string;
  session: EditorSession;
  templateSettings: TemplateSettings;
  /** 템플릿을 정하지 않은 폴더에 빈 노트를 만든다. */
  createBlankNote: (folderId: string | null) => Promise<void>;
  /** 태그를 골라 둔 목록에서 새 노트를 만들면 그 태그를 붙인다. */
  selectedTagId: string | undefined;
  folders: Folder[];
  linkCandidatesRef: MutableRefObject<LinkCandidate[]>;
  /** 오늘 노트 템플릿을 자동으로 정해 본다. 정하지 못하면 null. */
  setUpDaily: () => Promise<TemplateSettings | null>;
  setTemplateDialog: Dispatch<SetStateAction<true | TemplateSetup | null>>;
  setTemplatePrompt: Dispatch<SetStateAction<TemplatePromptState | null>>;
  loadNote: (id: string) => Promise<void>;
  activateFreshDraft: (draft: NoteDetail, opts?: { bodyCursor?: number }) => Promise<void>;
  flushDraftForNote: (noteId: string, note: NoteDetail, opts?: { commit?: boolean }) => Promise<boolean>;
  flushOverlayForNote: (noteId: string) => Promise<boolean>;
  /** 서버에 닿지 못했지만 편집한 글은 기기에 남아 있다. */
  draftKeptOnDeviceRef: MutableRefObject<boolean>;
  refreshMeta: () => Promise<void>;
  setExpandedFolders: Dispatch<SetStateAction<Set<string>>>;
  setSelectedFolderId: Dispatch<SetStateAction<string | undefined>>;
  setError: Dispatch<SetStateAction<string | null>>;
  handleApiError: (e: unknown) => void;
};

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
    createBlankNote,
    selectedTagId,
    folders,
    linkCandidatesRef,
    setUpDaily,
    setTemplateDialog,
    setTemplatePrompt,
    loadNote,
    activateFreshDraft,
    flushDraftForNote,
    flushOverlayForNote,
    draftKeptOnDeviceRef,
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
        if (template) return { kind: "template", content: (await withBody(token, template)).content };
        const found = findNote(link);
        if (!found) return null;
        if (found.id === activeNoteIdRef.current) return { kind: "note", content: draftContentRef.current };
        return { kind: "note", content: (await getNoteOrCopy(token, found.id)).content };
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

  /** daily 를 주면 제목 양식 대신 그 제목을 쓰고, 템플릿의 "오늘" 을 그 날짜로 둔다. */
  async function createFrom(
    template: NoteTemplate, { daily, tagIds }: { daily?: { title: string; date: Date }; tagIds?: string[] } = {},
  ): Promise<string | null> {
    const current = activeNoteRef.current;
    if (current && !current.deleted_at) {
      const kept = (await flushDraftForNote(current.id, current, { commit: true })) || draftKeptOnDeviceRef.current;
      if (!kept || !(await flushOverlayForNote(current.id))) {
        return "지금 열린 노트를 저장하지 못해 새 노트를 만들지 않았습니다.";
      }
    }
    const rows = await listAllNotes(token);
    const titlesIn = (folderId: string | null) =>
      new Set(rows.filter((note) => (note.folder_id ?? null) === folderId).map((note) => nameKey(note.title)));
    const input = newNoteInput(await withBody(token, template), folders, daily?.date);
    if (daily) Object.assign(input, { titleTemplate: null, title: daily.title });
    const result = await renderTemplate(
      input,
      buildHost(template.target_folder_id, (title) => numberedTitle(title, titlesIn(template.target_folder_id))),
    );

    const target = result.folder
      ? await ensureFolder(token, result.folder, folders)
      : { id: template.target_folder_id, path: folderIds(template.target_folder_id, folders), created: false };
    if (target.created) await refreshMeta();
    let draft: NoteDetail;
    let { content, cursor } = result;
    if (daily) {
      const day = toDayKey(daily.date);
      let carried: CarriedTodos | null = null;
      let later: boolean | "dated" | undefined;
      const today = toDayKey(new Date());
      if (day >= today) ({ content, cursor, carried, later } = await carryUnfinished(token, day, result, day === today && template.daily_carry));
      // 다른 기기나 위젯이 그 사이 만들었으면 또 만들지 않고 그 노트를 연다.
      const { created, note_id } = await api.createDailyNote(token, {
        date: day, template_id: template.id, title: result.title, content, carried,
        folder_id: target.id, auto: false,
      }, later);
      if (!created) return showDaily(note_id!, target.path);
      draft = await getNoteOrCopy(token, note_id!);
    } else {
      draft = await api.createNote(token, {
        title: numberedTitle(result.title, titlesIn(target.id)),
        content,
        folder_id: target.id,
        tag_ids: tagIds,
      });
    }
    // 제목이 이미 정해진 데일리 노트는 바로 본문을 쓰게 한다.
    const bodyCursor = cursor ?? (daily ? content.length : undefined);
    await activateFreshDraft(draft, { bodyCursor });
    setTemplateDialog(null);
    setSelectedFolderId(target.id ?? undefined);
    setExpandedFolders((previous) => new Set([...previous, ...target.path]));
    return null;
  }

  async function showDaily(noteId: string, path: string[]): Promise<null> {
    await loadNote(noteId);
    setTemplateDialog(null);
    setExpandedFolders((previous) => new Set([...previous, ...path]));
    return null;
  }

  /**
   * 그 날짜의 데일리 노트가 있으면 열고, 없으면 '오늘 노트' 템플릿으로 만든다. 그런 템플릿이 아직
   * 없으면 아무 폴더의 같은 날짜 노트를 여는 대신 설정부터 한다 (분명하면 자동으로, 아니면 관리창에서).
   */
  async function openDaily(date: Date): Promise<string | null> {
    const template = dailyTemplate(templateSettings) ?? dailyTemplate((await setUpDaily()) ?? { templates: [] });
    const notes = await listAllNotes(token);
    if (!template) {
      const { id, draft, notice } = suggestDailySetup(templateSettings.templates, folders, notes);
      setTemplateDialog({ id, notice, draft });
      return null;
    }
    const title = await dailyNoteTitle(template, folders, date);
    const existing = findDailyNote(template, title, folders, notes);
    if (!existing) return createFrom(template, { daily: { title, date } });
    return showDaily(existing.id, folderIds(existing.folder_id, folders));
  }

  const handleOpenDailyNote = (date: Date) => guarded(() => openDaily(date));
  const handleOpenTodayNote = () => handleOpenDailyNote(new Date());
  /** 오늘 노트 템플릿은 하루에 하나만 만든다: 이미 있으면 연다. */
  const handleTemplateNote = (template: NoteTemplate) =>
    guarded(() => (template.daily ? openDaily(new Date()) : createFrom(template)));

  // ---------- 폴더에 정한 템플릿 ----------

  /** 폴더에 새 노트. 정해 둔 템플릿이 있으면 적용하고, 템플릿이 고장 나 있으면 알리고 빈 노트를 만든다. */
  async function handleNewNoteIn(folderId: string | null): Promise<void> {
    const template = folderTemplate(templateSettings, folderId, folders);
    if (!template) return createBlankNote(folderId);
    await guarded(async () => {
      try {
        return await createFrom({ ...template, target_folder_id: folderId }, { tagIds: selectedTagId ? [selectedTagId] : [] });
      } catch (e) {
        if (e instanceof TemplateError) await createBlankNote(folderId);
        throw e;
      }
    });
  }

  /**
   * 링크에서 만드는 노트. 링크가 끊기지 않게 제목과 폴더는 링크대로 두고 본문에만 템플릿을 적용한다.
   * 템플릿을 그만두거나 실패하면 본문은 비운다.
   */
  async function createLinkedNote(title: string, folderId: string | null): Promise<{ note: NoteDetail; failure: string | null }> {
    const template = folderTemplate(templateSettings, folderId, folders);
    let content = "";
    let failure: string | null = null;
    if (template) {
      try {
        content = (await renderTemplate(
          { ...newNoteInput(await withBody(token, { ...template, target_folder_id: folderId }), folders), titleTemplate: null, title },
          buildHost(folderId, (value) => value),
        )).content;
      } catch (e) {
        if (e instanceof TemplateError) failure = `템플릿: ${e.message}`;
        else if (!(e instanceof TemplateCancelled)) throw e;
      }
    }
    return { note: await api.createNote(token, { title, content, folder_id: folderId }), failure };
  }

  /** 노트를 템플릿 양식으로 채워 관리창을 연다. 저장은 사용자가 한다. */
  function handleNoteToTemplate(noteId: string): Promise<string | null> {
    return guarded(async () => {
      const open = activeNoteRef.current?.id === noteId;
      const note = open ? null : await getNoteOrCopy(token, noteId);
      const folderId = suggestedFolder(note ?? activeNoteRef.current!, folders);
      const owned = templateSettings.templates.some((template) => template.auto_folder_ids?.includes(folderId ?? ""));
      setTemplateDialog(noteTemplateSetup(
        templateSettings.templates,
        note?.title ?? titleInputRef.current?.value ?? draftTitleRef.current,
        note?.content ?? draftContentRef.current,
        owned ? null : folderId,
      ));
    });
  }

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
        content: (await withBody(token, template)).content, folder: folderNames(note.folder_id, folders), noteContent: view.state.doc.toString(),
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
      const result = await renderTemplate(
        newNoteInput(await withBody(token, template), folders),
        buildHost(template.target_folder_id, (title) => title || DEFAULT_NEW_NOTE_TITLE),
      );
      if (!template.daily) return result;
      return { ...result, ...(await carryUnfinished(token, toDayKey(new Date()), result, template.daily_carry)) };
    } catch (e) {
      if (e instanceof TemplateCancelled) return null;
      throw e;
    }
  }

  // ---------- 메뉴 ----------

  const templateCommands: AppCommand[] = [
    { id: "manage-templates", title: "노트 템플릿 관리", description: "", keywords: "template 템플릿 양식", run: () => setTemplateDialog(true) },
    {
      id: "note-to-template", title: "이 노트를 템플릿으로 등록", description: "", keywords: "template 템플릿 등록 양식",
      disabled: !activeNote || !!activeNote.deleted_at, run: () => { if (activeNote) void handleNoteToTemplate(activeNote.id); },
    },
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
      disabled: !activeNote || !!activeNote.deleted_at || !hasBody(template),
      run: () => void handleTemplateInsert(template),
    })),
  ];

  /** 본문 `/` 메뉴 항목. clearToken 은 입력한 `/검색어` 를 지운다. */
  const templateSlashCommands = (clearToken: () => void): SlashCommand[] =>
    templateSettings.templates.filter(hasBody).map((template) => ({
      id: `template-${template.id}`, title: template.name, description: "템플릿 삽입",
      keywords: "template 템플릿 양식",
      run: () => { clearToken(); void handleTemplateInsert(template); },
    }));

  return { handleNewNoteIn, createLinkedNote, handleNoteToTemplate, handleOpenDailyNote, handleOpenTodayNote, handleTemplateNote, handleTemplateInsert, previewTemplate, templateCommands, templateSlashCommands };
}
