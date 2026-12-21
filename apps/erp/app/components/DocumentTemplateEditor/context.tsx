// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  BUILT_IN_SECTION_IDS,
  type CollectedValues,
  DEFAULT_HEADER_OPTIONS,
  type DocumentBlock,
  type DocumentBlockType,
  type DocumentEditType,
  type DocumentSettings,
  type DocumentTemplateType,
  type DocumentTheme,
  diffDocumentEdit,
  HEADER_TEXT_KEYS,
  type HeaderOptions,
  type HeaderParts,
  withFixedPlaces,
  type TextProblem,
  validateDocumentEdit,
  validateTemplateText
} from "@carbon/documents/template";
import {
  type DocumentFormats,
  isPartNumberDisplay,
  type PartNumberDisplay,
  type PartNumberDisplaySummary,
  type PartNumberParty
} from "@carbon/documents/utils";
import { useAction, useLoaderQuery } from "@carbon/query";
import type { JSONContent } from "@carbon/react";
import { toast } from "@carbon/react";
import { arrayMove } from "@dnd-kit/sortable";
import { useLingui } from "@lingui/react/macro";
import { nanoid } from "nanoid";
import {
  createContext,
  type PropsWithChildren,
  useCallback,
  useContext,
  useMemo,
  useRef
} from "react";
import type { StoreApi } from "zustand";
import { createStore, useStore } from "zustand";
import { useShallow } from "zustand/react/shallow";

export type AddableBlockType = Extract<
  DocumentBlockType,
  "richText" | "keyValue" | "spacer"
>;

/** A block the user adds: its type, and what that type needs. */
type NewBlock =
  | { type: AddableBlockType }
  | { type: "shared"; sectionId: string }
  | { type: "customField"; fieldId: string; label: string }
  /** `withLabel` seeds an empty label (key-value). */
  | { type: "field"; withLabel: boolean };

/** How `focusText` shows the text. */
interface FocusTextOptions {
  /** A click on the page chose it. */
  fromPage?: boolean;
  /** Put the caret in it; defaults to `fromPage`. */
  caret?: boolean;
}

export interface SectionRef {
  id: string;
  name: string;
  placement: "body" | "header" | "footer";
  /** Present for header/footer so the editor can open the edit dialog inline. */
  content?: JSONContent;
  config?: Partial<HeaderOptions>;
}

/**
 * Synthetic selection id for the page Footer. The footer is page chrome, not a
 * flow block, so it isn't in `blocks` — but it gets a row in the list and a
 * config panel keyed off this id.
 */
export const FOOTER_BLOCK_ID = "__footer__";

/** A custom field available to insert. */
export interface CustomFieldRef {
  id: string;
  name: string;
  table: string;
}

export interface TextFocus {
  scope: string;
  key: string;
  nonce: number;
  fromPage: boolean;
  caret: boolean;
}

/** A real record the preview can render against (id + readable label). */
export interface PreviewEntity {
  id: string;
  label: string;
}

/**
 * The editor opened on one record ("Edit document") instead of the company
 * template: saves go to that record's `documentEdit` row.
 */
export interface DocumentMode {
  /** The record id (a purchase order id, a shipment id for a packing slip...). */
  id: string;
  /** Its readable number, for the title bar. */
  label: string;
  /** The record is locked, so its document is read-only. */
  locked: boolean;
  /** The record's Notes column exists (some documents have no Notes block). */
  hasNotes: boolean;
  /** The company template, for "Reset to template". */
  template: { blocks: DocumentBlock[]; settings: DocumentSettings };
  /**
   * Whose part number "theirs" is on this document's lines; null when the
   * document has no part number choice.
   */
  partNumberParty: PartNumberParty | null;
  /** The lines' choice cannot change in the record's status. */
  partNumbersLocked?: boolean;
  /** The item lines a pick sets. */
  partNumberLineCount?: number;
  /** Which document's edit this is: what it may change (`editLockedTokens`)
   *  and how it is checked (`validateDocumentEdit`) follow from it. */
  editType: DocumentEditType;
}

/** The persisted shape — what `isDirty` compares and what `save` writes. */
interface EditorSnapshot {
  blocks: DocumentBlock[];
  theme: DocumentTheme;
  settings: DocumentSettings;
  headerSectionId: string | null;
  footerSectionId: string | null;
  /**
   * Live header layout config (logo variant/crop/height, which fields show).
   * Backed by the company-global header section, but edited inline here and
   * persisted on Save — not autosaved — so it participates in `isDirty`.
   */
  headerConfig: HeaderOptions;
  /** Document mode only: the record's notes, edited in the Notes block. */
  notes: JSONContent | null;
  /**
   * Document mode only: the lines' display choice, "mixed" when they differ,
   * null when every line is legacy. A pick sets every line on save.
   */
  partNumberDisplay: PartNumberDisplaySummary;
}

/**
 * What the route loaded for the editor. It stays out of the store, so a
 * revalidated loader reaches every reader (a section saved in its own modal).
 */
interface EditorData {
  /** All shared sections available to reference (id, name, placement). */
  sections: SectionRef[];
  /** Custom fields available to insert as blocks. */
  customFields: CustomFieldRef[];
  /** Item custom fields a text can print as a variable. */
  itemCustomFields: CustomFieldRef[];
  /** Real records the preview can render against. */
  previewEntities: PreviewEntity[];
  /** Company terms setting — seeds the Terms block when it has no content. */
  termsSeed?: JSONContent;
  /** Whether the company has a watermark logo set (gates the watermark toggle). */
  hasWatermark: boolean;
  /** What prints until the template or the document sets its own. */
  companyFormats: DocumentFormats;
  /** Where the values the preview prints are read (`usePrintedValues`). */
  valuesPath: string;
}

interface EditorState extends EditorSnapshot {
  // immutable context, read by the actions and selectors below
  documentType: DocumentTemplateType;
  // ui state
  selectedId: string | null;
  /** Selected record id for live-data preview (null = sample data). */
  previewId: string | null;
  /** Bumped to force the preview to re-render on demand (manual refresh). */
  previewNonce: number;
  /**
   * Label stock to preview against (tracking-label only). Preview-only — the
   * layout is size-agnostic and scaled by the renderer, so this isn't persisted
   * with the template.
   */
  labelSizeId: string;
  /**
   * The text the panel shows: `scope` is a block id, or "document" for the
   * template's own texts. `fromPage` when a click on the page chose it; `caret`
   * puts the caret in it; `nonce` makes a second click on the same text count.
   */
  textFocus: TextFocus | null;
  /** Set when the editor edits one record's document, not the template. */
  document: DocumentMode | null;
  /** Snapshot of the last-saved state; drives `isDirty` and `reset`. */
  baseline: EditorSnapshot;
  // actions
  select: (id: string | null) => void;
  setPreviewId: (id: string | null) => void;
  /** Force a fresh preview render without changing any template state. */
  refreshPreview: () => void;
  setLabelSizeId: (id: string) => void;
  /** Select the panel that edits this text and show the text in it. */
  focusText: (scope: string, key: string, options?: FocusTextOptions) => void;
  setNotes: (notes: JSONContent | null) => void;
  setPartNumberDisplay: (value: PartNumberDisplay) => void;
  /** Document mode: drop this document's edits, back to the company template. */
  resetToTemplate: () => void;
  /** Add a block at the end of the body and select it. */
  addBlock: (block: NewBlock) => void;
  removeBlock: (id: string) => void;
  toggleVisible: (id: string) => void;
  reorder: (activeId: string, overId: string) => void;
  updateBlock: (id: string, patch: Partial<DocumentBlock>) => void;
  setThemeColor: (key: keyof DocumentTheme, value: string) => void;
  setSetting: <K extends keyof DocumentSettings>(
    key: K,
    value: DocumentSettings[K]
  ) => void;
  setHeaderSection: (sectionId: string | null) => void;
  setFooterSection: (sectionId: string | null) => void;
  setHeaderConfig: (patch: Partial<HeaderOptions>) => void;
  reset: () => void;
  /** Marks what was saved as clean; what was typed since stays a change. */
  rebaseline: (saved: EditorSnapshot) => void;
}

export interface DocumentTemplateProps {
  documentType: DocumentTemplateType;
  actionPath: string;
  /** Where the values the preview prints are read. */
  valuesPath: string;
  initialBlocks: DocumentBlock[];
  initialTheme: DocumentTheme;
  initialSettings: DocumentSettings;
  initialHeaderSectionId: string | null;
  initialFooterSectionId: string | null;
  sections: SectionRef[];
  customFields: CustomFieldRef[];
  itemCustomFields?: CustomFieldRef[];
  previewEntities: PreviewEntity[];
  termsSeed?: JSONContent;
  hasWatermark: boolean;
  companyFormats: DocumentFormats;
  /** Company's configured label stock (tracking-label only); seeds the picker. */
  initialLabelSizeId?: string;
  /** Edit one record's document instead of the company template. */
  document?: DocumentMode;
  initialNotes?: JSONContent | null;
  initialPartNumberDisplay?: PartNumberDisplaySummary;
  /** Called after a successful save of one document, saying what it changed. */
  onSaved?: (saved: {
    notesChanged: boolean;
    partNumbersChanged: boolean;
    stillEditing: boolean;
  }) => void;
}

function snapshot(s: EditorSnapshot): EditorSnapshot {
  return {
    blocks: s.blocks,
    theme: s.theme,
    settings: s.settings,
    headerSectionId: s.headerSectionId,
    footerSectionId: s.footerSectionId,
    headerConfig: s.headerConfig,
    notes: s.notes,
    partNumberDisplay: s.partNumberDisplay
  };
}

/** Live header config seeded from the referenced header section's stored config. */
function seedHeaderConfig(
  sections: SectionRef[],
  headerSectionId: string | null
): HeaderOptions {
  const id = headerSectionId ?? BUILT_IN_SECTION_IDS.header;
  const stored = sections.find((s) => s.id === id)?.config;
  return { ...DEFAULT_HEADER_OPTIONS, ...(stored ?? {}) };
}

function createBlock(block: NewBlock): DocumentBlock {
  const id = nanoid();
  switch (block.type) {
    case "richText":
      return {
        id,
        type: "richText",
        visible: true,
        content: { type: "doc", content: [] }
      };
    case "keyValue":
      return { id, type: "keyValue", visible: true, rows: [] };
    case "spacer":
      return { id, type: "spacer", visible: true, variant: "space" };
    case "shared":
      return { id, type: "shared", visible: true, sectionId: block.sectionId };
    case "customField":
      return {
        id,
        type: "customField",
        visible: true,
        fieldId: block.fieldId,
        label: block.label
      };
    case "field":
      return {
        id,
        type: "field",
        visible: true,
        value: "",
        ...(block.withLabel ? { label: "" } : {})
      };
  }
}

/**
 * Which panel edits a text: its block's, or for the document's own texts the
 * header's (`HEADER_TEXT_KEYS`) or the footer's.
 */
function panelFor(blocks: DocumentBlock[], scope: string, key: string) {
  if (scope !== "document") return scope;
  return HEADER_TEXT_KEYS.includes(key)
    ? (blocks.find((b) => b.type === "header")?.id ?? null)
    : FOOTER_BLOCK_ID;
}

/**
 * The notes to post, only when the user changed them: the record's page can change
 * them while the modal is open, and an untouched draft must not overwrite that.
 */
export function changedNotes(
  s: Pick<EditorState, "document" | "notes" | "baseline">
): string | undefined {
  const notes = JSON.stringify(s.notes);
  return s.document?.hasNotes && notes !== JSON.stringify(s.baseline.notes)
    ? notes
    : undefined;
}

/**
 * The display choice to post, only when the user picked one: an untouched
 * select must not overwrite the lines' own choices.
 */
export function changedPartNumberDisplay(
  s: Pick<EditorState, "document" | "partNumberDisplay" | "baseline">
): PartNumberDisplay | undefined {
  return s.document?.partNumberParty &&
    isPartNumberDisplay(s.partNumberDisplay) &&
    s.partNumberDisplay !== s.baseline.partNumberDisplay
    ? s.partNumberDisplay
    : undefined;
}

/** Whether one document added this block: the company template has no such id. */
export function isAddedBlock(
  document: Pick<DocumentMode, "template"> | null,
  id: string
): boolean {
  return (
    document !== null && !document.template.blocks.some((b) => b.id === id)
  );
}

/** The header parts after one switch; a part equal to the company's header leaves no key. */
export function withHeaderPart(
  parts: HeaderParts | undefined,
  company: HeaderOptions,
  key: keyof HeaderParts,
  value: boolean
): HeaderParts | undefined {
  const { [key]: _, ...rest } = parts ?? {};
  const next = value === company[key] ? rest : { ...rest, [key]: value };
  return Object.keys(next).length > 0 ? next : undefined;
}

/** What is wrong with the draft: all of a template; only the edit, on one document. */
export function draftProblems(
  s: Pick<EditorState, "documentType" | "document" | "blocks" | "settings"> &
    Partial<Pick<EditorData, "itemCustomFields">>
): TextProblem[] {
  const draft = { blocks: s.blocks, settings: s.settings };
  return s.document
    ? validateDocumentEdit(
        s.document.editType,
        s.document.template,
        diffDocumentEdit(s.documentType, s.document.template, draft)
      )
    : validateTemplateText(
        { documentType: s.documentType, ...draft },
        {
          customFieldIds:
            s.itemCustomFields && new Set(s.itemCustomFields.map((f) => f.id))
        }
      );
}

function useDescribeProblem() {
  const { t } = useLingui();
  return useCallback(
    (problem: TextProblem) => {
      if (problem.code === "unknownVariable") {
        const variable = `{${problem.token}}`;
        return t`Unknown variable ${variable}`;
      }
      if (problem.code === "notHideable") return t`This text can't be hidden`;
      if (problem.code === "valueLocked") {
        return t`Amounts and quantities can't be changed on one document.`;
      }
      if (problem.code === "amountRemoved") {
        return t`This figure must stay. Add it back with Insert value.`;
      }
      if (problem.code === "amountChanged") {
        return t`A number or sign next to a figure changes what it says. Put a word between them.`;
      }
      if (problem.code === "invalidLayout") {
        return t`This document cannot print this layout.`;
      }
      return t`This text is not part of this document`;
    },
    [t]
  );
}

/** What is wrong with the draft now, keyed `${blockId}:${field}`, worded. */
export function useTextErrors(): Record<string, string> {
  const describeProblem = useDescribeProblem();
  const { itemCustomFields } = useEditorData();
  const draft = useEditorStore(
    useShallow((s) => ({
      documentType: s.documentType,
      document: s.document,
      blocks: s.blocks,
      settings: s.settings
    }))
  );
  return useMemo(
    () =>
      Object.fromEntries(
        draftProblems({ ...draft, itemCustomFields }).map((problem) => [
          `${problem.blockId}:${problem.field}`,
          describeProblem(problem)
        ])
      ),
    [draft, itemCustomFields, describeProblem]
  );
}

function createEditorStore(props: DocumentTemplateProps) {
  const initial: EditorSnapshot = {
    blocks: props.initialBlocks,
    theme: props.initialTheme,
    settings: props.initialSettings,
    headerSectionId: props.initialHeaderSectionId,
    footerSectionId: props.initialFooterSectionId,
    headerConfig: seedHeaderConfig(
      props.sections,
      props.initialHeaderSectionId
    ),
    notes: props.initialNotes ?? null,
    partNumberDisplay: props.initialPartNumberDisplay ?? null
  };

  return createStore<EditorState>((set, get) => ({
    ...initial,
    baseline: snapshot(initial),
    documentType: props.documentType,
    selectedId: null,
    previewId: null,
    previewNonce: 0,
    labelSizeId: props.initialLabelSizeId ?? "label4x2",
    textFocus: null,
    document: props.document ?? null,

    select: (id) => set({ selectedId: id, textFocus: null }),
    setPreviewId: (id) => set({ previewId: id }),
    refreshPreview: () => set((s) => ({ previewNonce: s.previewNonce + 1 })),
    setLabelSizeId: (id) => set({ labelSizeId: id }),
    setNotes: (notes) => set({ notes }),
    setPartNumberDisplay: (partNumberDisplay) => set({ partNumberDisplay }),
    resetToTemplate: () =>
      set((s) =>
        s.document
          ? {
              blocks: s.document.template.blocks,
              settings: s.document.template.settings,
              // The Terms editor reads its text once, so it must remount.
              selectedId: null,
              textFocus: null
            }
          : {}
      ),
    focusText: (scope, key, { fromPage = false, caret = fromPage } = {}) =>
      set((s) => ({
        selectedId: panelFor(s.blocks, scope, key),
        textFocus: {
          scope,
          key,
          fromPage,
          caret,
          nonce: (s.textFocus?.nonce ?? 0) + 1
        }
      })),

    addBlock: (newBlock) => {
      const block = createBlock(newBlock);
      set((s) => ({ blocks: [...s.blocks, block], selectedId: block.id }));
    },
    removeBlock: (id) =>
      set((s) => ({
        blocks: s.blocks.filter((b) => b.id !== id),
        selectedId: s.selectedId === id ? null : s.selectedId
      })),
    toggleVisible: (id) =>
      set((s) => ({
        blocks: s.blocks.map((b) =>
          b.id === id ? { ...b, visible: !b.visible } : b
        )
      })),
    reorder: (activeId, overId) =>
      set((s) => {
        const from = s.blocks.findIndex((b) => b.id === activeId);
        const to = s.blocks.findIndex((b) => b.id === overId);
        if (from === -1 || to === -1) return {};
        return {
          blocks: withFixedPlaces(arrayMove(s.blocks, from, to))
        };
      }),
    updateBlock: (id, patch) =>
      set((s) => ({
        blocks: s.blocks.map((b) =>
          b.id === id ? ({ ...b, ...patch } as DocumentBlock) : b
        )
      })),
    setThemeColor: (key, value) =>
      set((s) => ({ theme: { ...s.theme, [key]: value } })),
    setSetting: (key, value) =>
      set((s) => ({
        settings: { ...s.settings, [key]: value }
      })),
    setHeaderSection: (sectionId) => set({ headerSectionId: sectionId }),
    setFooterSection: (sectionId) => set({ footerSectionId: sectionId }),
    setHeaderConfig: (patch) =>
      set((s) => ({ headerConfig: { ...s.headerConfig, ...patch } })),

    reset: () => {
      const { baseline } = get();
      set({ ...baseline, selectedId: null });
    },
    rebaseline: (saved) => set({ baseline: saved })
  }));
}

const SNAPSHOT_FIELDS = [
  "blocks",
  "theme",
  "settings",
  "headerSectionId",
  "footerSectionId",
  "headerConfig",
  "notes",
  "partNumberDisplay"
] as const satisfies readonly (keyof EditorSnapshot)[];

// The store replaces a field's object on each change, never mutates it, so an
// object's JSON is computed once. Comparing JSON, not references, keeps a
// change undone by hand (a character typed, then deleted) clean.
const jsonOf = new WeakMap<object, string>();

function cachedJson(value: object): string {
  let json = jsonOf.get(value);
  if (json === undefined) {
    json = JSON.stringify(value);
    jsonOf.set(value, json);
  }
  return json;
}

function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || !a || !b) return false;
  return cachedJson(a) === cachedJson(b);
}

/** True when the editable state diverges from the last-saved baseline. */
function selectIsDirty(s: EditorState): boolean {
  return SNAPSHOT_FIELDS.some(
    (field) => !sameValue(s[field], s.baseline[field])
  );
}

interface EditorContextValue {
  store: StoreApi<EditorState>;
  save: () => void;
  /** Whether the draft has a problem. If so, shows it next to its text. */
  refuseDraft: () => boolean;
  isSaving: boolean;
}

const EditorContext = createContext<EditorContextValue | null>(null);
const EditorDataContext = createContext<EditorData | null>(null);

function useEditorContext(): EditorContextValue {
  const ctx = useContext(EditorContext);
  if (!ctx) {
    throw new Error(
      "Document template hooks must be used within a DocumentTemplateProvider"
    );
  }
  return ctx;
}

/** Subscribe to a slice of the editor store. */
export function useEditorStore<T>(selector: (s: EditorState) => T): T {
  return useStore(useEditorContext().store, selector);
}

/** What the route loaded for the editor. */
export function useEditorData(): EditorData {
  const data = useContext(EditorDataContext);
  if (!data) {
    throw new Error(
      "Document template hooks must be used within a DocumentTemplateProvider"
    );
  }
  return data;
}

/** Save the draft, refuse a draft with a problem, and whether a save is in flight. */
export function useEditorSave() {
  const { save, refuseDraft, isSaving } = useEditorContext();
  return { save, refuseDraft, isSaving };
}

const PickBlockContext = createContext<((id: string) => void) | null>(null);

/** Overrides what tapping a block row does (the compact editor's panes). */
export const PickBlockProvider = PickBlockContext.Provider;

/** Tapping a block row: toggles its selection unless a provider overrides it. */
export function usePickBlock() {
  const selectedId = useEditorStore((s) => s.selectedId);
  const select = useEditorStore((s) => s.select);
  const onPick = useContext(PickBlockContext);
  return (id: string) =>
    onPick ? onPick(id) : select(selectedId === id ? null : id);
}

export function DocumentTemplateProvider({
  children,
  ...props
}: PropsWithChildren<DocumentTemplateProps>) {
  const storeRef = useRef<StoreApi<EditorState> | null>(null);
  if (!storeRef.current) storeRef.current = createEditorStore(props);
  const store = storeRef.current;

  const data = useMemo<EditorData>(
    () => ({
      sections: props.sections,
      customFields: props.customFields,
      itemCustomFields: props.itemCustomFields ?? [],
      previewEntities: props.previewEntities,
      termsSeed: props.termsSeed,
      hasWatermark: props.hasWatermark,
      companyFormats: props.companyFormats,
      valuesPath: props.valuesPath
    }),
    [
      props.sections,
      props.customFields,
      props.itemCustomFields,
      props.previewEntities,
      props.termsSeed,
      props.hasWatermark,
      props.companyFormats,
      props.valuesPath
    ]
  );

  const { t } = useLingui();
  const describeProblem = useDescribeProblem();
  // What the save in flight holds: words typed after it are not saved by it.
  const submitted = useRef<EditorSnapshot | null>(null);
  const fetcher = useAction({
    onSuccess: () => {
      const sent = submitted.current;
      const state = store.getState();
      const notesChanged =
        changedNotes(sent ? { ...state, notes: sent.notes } : state) !==
        undefined;
      const partNumbersChanged =
        changedPartNumberDisplay(
          sent ? { ...state, partNumberDisplay: sent.partNumberDisplay } : state
        ) !== undefined;
      if (sent) state.rebaseline(sent);
      if (store.getState().document) {
        toast.success(t`Saved this document`);
        props.onSaved?.({
          notesChanged,
          partNumbersChanged,
          // Words typed while it saved stay open, to be saved or cancelled.
          stillEditing: selectIsDirty(store.getState())
        });
      } else {
        toast.success(t`Saved document layout`);
      }
    }
  });
  const isSaving = fetcher.state !== "idle";

  // Refused here first, so the error sits next to the text that caused it; the
  // server runs the same check.
  const refuseDraft = useCallback(() => {
    const s = store.getState();
    const first = draftProblems({
      ...s,
      itemCustomFields: data.itemCustomFields
    })[0];
    if (!first) return false;
    if (first.code !== "valueLocked" && first.code !== "invalidLayout") {
      s.focusText(first.blockId, first.field);
    }
    toast.error(describeProblem(first));
    return true;
  }, [store, data.itemCustomFields, describeProblem]);

  const save = useCallback(() => {
    if (refuseDraft()) return;
    const s = store.getState();
    submitted.current = snapshot(s);
    const formData = new FormData();
    if (s.document) {
      if (s.document.locked) return;
      // One record's document: its words and blocks, plus the record's notes.
      formData.append("blocks", JSON.stringify(s.blocks));
      formData.append("settings", JSON.stringify(s.settings));
      const notes = changedNotes(s);
      if (notes !== undefined) formData.append("notes", notes);
      const partNumberDisplay = changedPartNumberDisplay(s);
      if (partNumberDisplay !== undefined) {
        formData.append("partNumberDisplay", partNumberDisplay);
      }
      fetcher.submit(formData, { method: "post", action: props.actionPath });
      return;
    }
    formData.append("documentType", s.documentType);
    formData.append("blocks", JSON.stringify(s.blocks));
    formData.append("theme", JSON.stringify(s.theme));
    formData.append("settings", JSON.stringify(s.settings));
    formData.append("headerSectionId", s.headerSectionId ?? "");
    formData.append("footerSectionId", s.footerSectionId ?? "");
    formData.append("headerConfig", JSON.stringify(s.headerConfig));
    fetcher.submit(formData, { method: "post", action: props.actionPath });
  }, [store, fetcher, props.actionPath, refuseDraft]);

  const value = useMemo(
    () => ({ store, save, refuseDraft, isSaving }),
    [store, save, refuseDraft, isSaving]
  );

  return (
    <EditorContext.Provider value={value}>
      <EditorDataContext.Provider value={data}>
        {children}
      </EditorDataContext.Provider>
    </EditorContext.Provider>
  );
}

export function useIsDirty() {
  return useEditorStore(selectIsDirty);
}

/** The query of the values URL: the picked record and the draft's formats. */
function selectValuesSearch(s: EditorState): string {
  const params = new URLSearchParams(
    s.previewId ? { previewId: s.previewId } : {}
  );
  for (const [key, value] of Object.entries(s.settings.formats ?? {})) {
    if (value) params.set(key, value);
  }
  return params.toString();
}

/**
 * The values the preview prints, for its clicks and a document's pencils, read
 * again when the draft's formats change how they print. Null until they arrive,
 * and when they cannot be read: a click then reads only the words, and there
 * are no pencils.
 */
export function usePrintedValues(): CollectedValues | null {
  const { valuesPath } = useEditorData();
  const isDocument = useEditorStore((s) => s.document !== null);
  const search = useEditorStore(selectValuesSearch);
  const values = useLoaderQuery<{ data: CollectedValues }>(
    search ? `${valuesPath}?${search}` : valuesPath,
    // Each attempt renders the whole PDF on the server.
    { keepPreviousData: true, retry: false }
  );
  // One document's editor is keyed by its record, so the values it keeps are
  // its own in the last formats, and the pencils stay. A template's preview
  // can switch records, and another record's values never show.
  if (values.isPlaceholderData && !isDocument) return null;
  return values.data?.data ?? null;
}
