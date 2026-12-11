// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { createStore } from "zustand";
import { valuesEqual } from "~/modules/shared/shared.utils";
import { path } from "~/utils/path";
import type { MethodChange, MethodRoot } from "../../../items.models";
import type {
  MethodConflict,
  MethodDocument,
  MethodLabels,
  MethodRefusal
} from "../../../items.utils";
import {
  type After,
  buildModel,
  type Command,
  type CreateInput,
  createRow,
  deleteRows,
  issueKey,
  linkStep,
  loadModel,
  type MethodModel,
  moveRows,
  placeRow,
  type RowKey,
  type RowPlace,
  redoCommand,
  rowKey,
  type StepLink,
  setFields,
  toChangeset,
  undoCommand,
  unlinkStep
} from "./model";

/** `pending`: changes wait for the draft save; `saved`: the server holds them. */
export type DraftState = "idle" | "pending" | "saving" | "saved" | "error";

/** The server's dry run of the changeset. `diff` stays opaque until the review reads it. */
export type MethodPreview<TDiff = unknown> = {
  diff: TDiff;
  refusals: MethodRefusal[];
  conflicts: MethodConflict[];
};

export type RowIssues = {
  refusals: readonly MethodRefusal[];
  conflicts: readonly MethodConflict[];
};

export type MethodChangeset = {
  baseRevision: number;
  changes: MethodChange[];
  baseValues: Record<string, unknown>;
};

export type MethodEditorState = {
  root: MethodRoot;
  /** The saved method the changes apply to. */
  head: MethodDocument;
  /**
   * Display names by id: the head's, plus those of values picked in the
   * editor. Kept apart from the model, so a label is not a change.
   */
  labels: MethodLabels;
  /** Mutated in place by commands; `version` moves with each change so selectors run again. */
  model: MethodModel;
  version: number;
  /**
   * Moves when values change under the user rather than by their typing
   * (undo, redo, discard, rebase, commit), so an open form shows the new values.
   */
  resetKey: number;
  /**
   * The revision the changes were made on: the server's conflict check. It
   * moves only when the user is shown a newer method (a rebase, a commit) or
   * has no changes left.
   */
  baseRevision: number;
  canUndo: boolean;
  canRedo: boolean;
  draftState: DraftState;
  preview: MethodPreview | null;
  /** The preview's refusals and conflicts by `"{entity}:{lineageId}"`: a row's `RowKey`. */
  issues: ReadonlyMap<string, RowIssues>;

  /** One undo step: one or more fields of one row. A value equal to the saved one drops the edit. */
  setFields: (key: RowKey, fields: Record<string, unknown>) => void;
  /** Adds a row with a new lineage; returns its key, or null when its parent cannot hold it. */
  create: (input: CreateInput) => RowKey | null;
  /**
   * One undo step for all `keys`. `to`: an operation, null for none, undefined
   * to keep the parent. A step takes its tools and parts with it (`moveRows`).
   */
  move: (
    keys: readonly RowKey[],
    to: { to?: RowKey | null; after?: After }
  ) => void;
  /** One undo step: a part or tool onto an operation, and under one of its steps or none. */
  place: (key: RowKey, place: RowPlace) => void;
  /** One undo step for all `keys`. */
  remove: (keys: readonly RowKey[]) => void;
  /** One undo step: links a step to a tool or part of its operation, or sets a part link's quantity. */
  link: (step: RowKey, link: StepLink) => void;
  /** One undo step: takes a link off a step. */
  unlink: (step: RowKey, link: Pick<StepLink, "entity" | "target">) => void;
  undo: () => void;
  redo: () => void;
  /** Drops every change and the server draft. Not undoable. */
  discard: () => void;
  /** Drops the changes a rebase could not place: their rows were removed by another commit. Not undoable. */
  dropUnapplied: () => void;
  /** The changeset for a draft save, a preview or a commit, built from the model now. */
  changeset: () => MethodChangeset;
  /** Adds display names for picked values. Merges each map, never deletes; not an undo step. */
  addLabels: (labels: Partial<MethodLabels>) => void;
  setPreview: (preview: MethodPreview | null) => void;
  /** A newer saved method under the same changes; the user has been shown what changed. */
  rebase: (head: MethodDocument) => void;
  /** A commit saved the changes: they are now the head. */
  committed: (head: MethodDocument) => void;
  /** Saves a waiting draft now, before the page is left. */
  flush: () => Promise<void>;
  /** Stops the waiting draft save and waits out the one under way, so no save lands after a commit removes the draft. */
  hold: () => Promise<void>;
};

const DRAFT_DELAY_MS = 2000;
const NO_ISSUES = new Map<string, RowIssues>();

/** The newer names win; names only the older set holds stay. */
const mergeLabels = (
  older: MethodLabels,
  newer: MethodLabels
): MethodLabels => ({
  items: { ...older.items, ...newer.items },
  processes: { ...older.processes, ...newer.processes },
  workCenters: { ...older.workCenters, ...newer.workCenters },
  procedures: { ...older.procedures, ...newer.procedures },
  supplierProcesses: {
    ...older.supplierProcesses,
    ...newer.supplierProcesses
  }
});

const newLineage = () => `lin_${crypto.randomUUID().replaceAll("-", "")}`;

function issuesOf(preview: MethodPreview | null) {
  if (!preview) return NO_ISSUES;
  const issues = new Map<
    string,
    { refusals: MethodRefusal[]; conflicts: MethodConflict[] }
  >();
  const at = (key: string) => {
    let entry = issues.get(key);
    if (!entry) issues.set(key, (entry = { refusals: [], conflicts: [] }));
    return entry;
  };
  for (const r of preview.refusals)
    at(issueKey(r.entity, r.key)).refusals.push(r);
  for (const c of preview.conflicts)
    at(issueKey(c.entity, c.lineageId)).conflicts.push(c);
  return issues;
}

/**
 * One editor's state. Commands write the model and record their inverse; the
 * changeset is built from the model only when a save, preview or commit asks.
 * The draft is saved two seconds after the last change, from the action that
 * made it.
 */
export function createMethodEditorStore({
  root,
  head,
  draft,
  newLineageId = newLineage,
  persist = true
}: {
  root: MethodRoot;
  head: MethodDocument;
  draft: {
    baseRevision: number;
    changes: MethodChange[];
    baseValues: Record<string, unknown>;
  } | null;
  newLineageId?: () => string;
  /** False for a copy no one saves (a change request under review): its edits never reach the user's draft. */
  persist?: boolean;
}) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let past: Command[] = [];
  let future: Command[] = [];
  const url = path.to.api.methodDraft(root.type, root.id);

  return createStore<MethodEditorState>()((set, get) => {
    const changeset = (): MethodChangeset => {
      const { changes, baseValues } = toChangeset(get().model);
      // With no changes there is nothing to merge: the draft starts on the head.
      if (
        changes.length === 0 &&
        get().baseRevision !== get().head.root.revision
      )
        set({ baseRevision: get().head.root.revision });
      return { baseRevision: get().baseRevision, changes, baseValues };
    };

    const saveDraft = async () => {
      const { changes, baseValues, baseRevision } = changeset();
      set({ draftState: "saving" });
      try {
        const response = await fetch(url, {
          method: changes.length === 0 ? "DELETE" : "PUT",
          headers: { "Content-Type": "application/json" },
          body:
            changes.length === 0
              ? undefined
              : JSON.stringify({ baseRevision, changes, baseValues })
        });
        set({ draftState: response.ok ? "saved" : "error" });
      } catch {
        set({ draftState: "error" });
      }
    };
    // One save at a time, each reading the latest model, so an older PUT
    // never lands after a newer save or DELETE.
    let saving = Promise.resolve();
    const saveNow = () => {
      clearTimeout(timer);
      if (!persist) return saving;
      saving = saving.then(saveDraft);
      return saving;
    };

    const changed = (extra: Partial<MethodEditorState> = {}) =>
      set({
        version: get().version + 1,
        canUndo: past.length > 0,
        canRedo: future.length > 0,
        ...extra
      });
    const schedule = (extra: Partial<MethodEditorState> = {}) => {
      if (!persist) return changed(extra);
      clearTimeout(timer);
      timer = setTimeout(saveNow, DRAFT_DELAY_MS);
      changed({ draftState: "pending", ...extra });
    };
    const bumped = () => ({ resetKey: get().resetKey + 1 });
    const run = (command: Command | null) => {
      if (!command) return false;
      past.push(command);
      future = [];
      schedule();
      return true;
    };
    /** A new model: the old commands point into the old one. */
    const reset = (model: MethodModel, extra: Partial<MethodEditorState>) => {
      past = [];
      future = [];
      changed({
        model,
        preview: null,
        issues: NO_ISSUES,
        ...bumped(),
        ...extra
      });
    };

    return {
      root,
      head,
      labels: head.labels,
      model: loadModel(head, draft, newLineageId),
      version: 0,
      resetKey: 0,
      baseRevision: draft?.baseRevision ?? head.root.revision,
      canUndo: false,
      canRedo: false,
      draftState: "idle",
      preview: null,
      issues: NO_ISSUES,

      setFields: (key, fields) => {
        run(setFields(get().model, key, fields));
      },
      create: (input) => {
        const lineageId = newLineageId();
        return run(createRow(get().model, input, lineageId))
          ? rowKey(input.entity, lineageId)
          : null;
      },
      move: (keys, to) => {
        run(moveRows(get().model, keys, to, { newLineageId }));
      },
      place: (key, place) => {
        run(placeRow(get().model, key, place));
      },
      remove: (keys) => {
        run(deleteRows(get().model, keys));
      },
      link: (step, link) => {
        run(linkStep(get().model, step, link));
      },
      unlink: (step, link) => {
        run(unlinkStep(get().model, step, link));
      },
      undo: () => {
        const command = past.pop();
        if (!command) return;
        undoCommand(command);
        future.push(command);
        schedule(bumped());
      },
      redo: () => {
        const command = future.pop();
        if (!command) return;
        redoCommand(command);
        past.push(command);
        schedule(bumped());
      },
      discard: () => {
        reset(buildModel(get().head), {
          baseRevision: get().head.root.revision
        });
        // Discarding is deliberate: drop the server draft before the user leaves.
        void saveNow();
      },
      dropUnapplied: () => {
        const { model } = get();
        if (model.extra.length === 0) return;
        model.extra = [];
        schedule();
      },
      changeset,
      addLabels: (partial) => {
        const labels = get().labels;
        let next: MethodLabels | null = null;
        for (const name of Object.keys(partial) as (keyof MethodLabels)[]) {
          const entries = partial[name];
          if (!entries) continue;
          const current = labels[name] as Record<string, unknown>;
          const fresh = Object.entries(entries).filter(
            ([id, label]) => !valuesEqual(current[id], label)
          );
          if (fresh.length === 0) continue;
          next ??= { ...labels };
          (next as Record<string, unknown>)[name] = {
            ...current,
            ...Object.fromEntries(fresh)
          };
        }
        if (next) set({ labels: next });
      },
      setPreview: (preview) => set({ preview, issues: issuesOf(preview) }),
      rebase: (head) => {
        const { changes } = toChangeset(get().model);
        // The user has seen the newer method, so its values are the new base.
        reset(loadModel(head, { changes, baseValues: {} }, newLineageId), {
          head,
          // Picked values may still be on the rows: keep their names.
          labels: mergeLabels(get().labels, head.labels),
          baseRevision: head.root.revision
        });
        schedule();
      },
      committed: (head) => {
        // The commit removed the draft on the server.
        clearTimeout(timer);
        reset(buildModel(head), {
          head,
          labels: head.labels,
          baseRevision: head.root.revision,
          draftState: "idle"
        });
      },
      flush: async () => {
        if (get().draftState === "pending") await saveNow();
      },
      hold: () => {
        clearTimeout(timer);
        return saving;
      }
    };
  });
}
