// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { createStore } from "zustand";
import type { MethodChange, MethodRoot } from "~/modules/items/items.models";
import type {
  MethodConflict,
  MethodDocument,
  MethodLabels,
  MethodRefusal,
  WaitingRequest
} from "~/modules/items/items.utils";
import { conflictField } from "~/modules/items/items.utils";
import { valuesEqual } from "~/modules/shared/shared.utils";
import { path } from "~/utils/path";
import {
  type After,
  addKitUse,
  buildModel,
  type Command,
  type CreateInput,
  createRow,
  deleteRows,
  duplicateRow,
  type KitUse,
  linkStep,
  listedOrderAt,
  loadModel,
  type MethodModel,
  moveRows,
  newRowKey,
  placeRow,
  refusalRowKey,
  type RowKey,
  type RowPlace,
  redoCommand,
  removeKitUse,
  type ReplaceParts,
  replaceMethod,
  type StepLink,
  type StepResult,
  setFields,
  setKitUseQuantity,
  setTrigger,
  toChangeset,
  undoCommand,
  unlinkStep
} from "./model";

/**
 * The saved method, and on an item method's routing each correction's own
 * document by correction id: what the editor's model is built from.
 */
export type MethodHead = MethodDocument & {
  levels?: ReadonlyMap<string, MethodDocument>;
  /**
   * The user's own requests that wait on an approver, oldest first. Their
   * changes are in place in the document, so the next ones are made on them.
   */
  waiting?: readonly WaitingRequest[];
};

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
  /** The head holds the user's waiting requests: read it, and dry-run the changes, with them in place. */
  onWaiting: boolean;
  /** The saved method the changes apply to. */
  head: MethodHead;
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
  /**
   * The rows the user's last create, move, place or copy put somewhere, so
   * the tree can show where they landed. UI only: never saved, cleared soon after.
   */
  landed: { keys: ReadonlySet<RowKey>; at: number } | null;

  /** One undo step: one or more fields of one row. A value equal to the saved one drops the edit. */
  setFields: (key: RowKey, fields: Record<string, unknown>) => void;
  /**
   * Adds a row with a new lineage; returns its key, or null when its parent
   * cannot hold it. A tool or part made for a step (`linkTo`) is linked to
   * it in the same undo step.
   */
  create: (input: CreateInput, linkTo?: RowKey) => RowKey | null;
  /**
   * One undo step: adds a correction and sends a routing step's result to
   * it. Returns its key, or null when either cannot be done.
   */
  createCorrectionFor: (
    step: RowKey,
    result: StepResult,
    fields: Record<string, unknown>
  ) => RowKey | null;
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
  /**
   * One undo step: a part or tool put at a place in an operation's list of
   * parts and tools (under `step`, or the operation's own), moving it there
   * first when `place` says so. Its new `order` is the change.
   */
  arrange: (
    key: RowKey,
    to: { operation: RowKey; step: RowKey | null },
    at: { side: "before" | "after"; of: RowKey } | "last",
    place: RowPlace | null
  ) => void;
  /** One undo step for all `keys`. */
  remove: (keys: readonly RowKey[]) => void;
  /**
   * One undo step: a copy of the row right after it, with its children, and
   * under the step it is listed under. A correction's copy is named by
   * `copyName`. Returns the copy's key.
   */
  duplicate: (
    key: RowKey,
    listedUnder?: RowKey | null,
    copyName?: (name: string) => string
  ) => RowKey | null;
  /**
   * One undo step: the method's parts, operations or both replaced by a copy
   * of another method's (`replaceMethod`). False when nothing changed.
   */
  replace: (source: MethodHead, parts: ReplaceParts) => boolean;
  /** One undo step: links a step to a tool or part of its operation, or sets a part link's quantity. */
  link: (step: RowKey, link: StepLink) => void;
  /** One undo step: takes a link off a step. */
  unlink: (step: RowKey, link: Pick<StepLink, "entity" | "target">) => void;
  /** One undo step: uses a part of a kit line at a step. */
  addKitUse: (step: RowKey, use: KitUse) => void;
  /** One undo step: takes a point of use off a step. */
  removeKitUse: (step: RowKey, kit: RowKey, itemId: string) => void;
  /** One undo step: a routing step's result starts `correction`, or none (`null`). */
  setTrigger: (
    step: RowKey,
    result: StepResult,
    correction: RowKey | null
  ) => void;
  /** One undo step: sets a point of use's quantity. */
  setKitUseQuantity: (
    step: RowKey,
    kit: RowKey,
    itemId: string,
    quantity: number
  ) => void;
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
  /**
   * Builds the changes on a newer method. `keepTheirs` names rows whose place
   * the newer method keeps: this draft's move of each is dropped.
   */
  rebase: (
    head: MethodHead,
    keepTheirs?: readonly { entity: string; lineageId: string }[]
  ) => void;
  /**
   * The same changes on a head read again in the background. The base revision
   * stays, so the review still tells what someone else changed since.
   */
  refresh: (head: MethodHead) => void;
  /** A commit saved the changes: they are now the head. */
  committed: (head: MethodHead) => void;
  /** Saves a waiting draft now, before the page is left. */
  flush: () => Promise<void>;
  /** Stops the waiting draft save and waits out the one under way, so no save lands after a commit removes the draft. */
  hold: () => Promise<void>;
};

const DRAFT_DELAY_MS = 2000;
/** How long a landed row keeps its mark: as long as the tree's flash. */
const LANDED_MS = 1000;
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
  },
  storageUnits: { ...older.storageUnits, ...newer.storageUnits }
});

/** The names a head's rows name: the routing's and each correction's own. */
const headLabels = (head: MethodHead): MethodLabels =>
  [...(head.levels?.values() ?? [])].reduce(
    (labels, level) => mergeLabels(level.labels, labels),
    head.labels
  );

const newLineage = () => `lin_${crypto.randomUUID().replaceAll("-", "")}`;

function issuesOf(model: MethodModel, preview: MethodPreview | null) {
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
    at(refusalRowKey(model, r)).refusals.push(r);
  for (const c of preview.conflicts)
    at(
      refusalRowKey(model, { entity: c.entity, key: c.lineageId })
    ).conflicts.push(c);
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
  persist = true,
  onWaiting = false
}: {
  root: MethodRoot;
  head: MethodHead;
  draft: {
    baseRevision: number;
    changes: MethodChange[];
    baseValues: Record<string, unknown>;
    labels?: MethodLabels;
  } | null;
  newLineageId?: () => string;
  /** False for a copy no one saves (a change request under review): its edits never reach the user's draft. */
  persist?: boolean;
  /** `head` holds the user's waiting requests, when they have any (`MethodHead.waiting`). */
  onWaiting?: boolean;
}) {
  // The draft may hold base values a waiting request gave that was rejected
  // since. With no save after the draft's base, the head has the true ones.
  const restored =
    draft && onWaiting && draft.baseRevision === head.root.revision
      ? { ...draft, baseValues: {} }
      : draft;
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
    let landedTimer: ReturnType<typeof setTimeout> | undefined;
    /** Marks where rows landed; the mark clears once the tree has shown it. */
    const land = (keys: readonly (RowKey | null)[]) => {
      const marked = keys.filter((key): key is RowKey => key !== null);
      if (marked.length === 0) return;
      const landed = { keys: new Set(marked), at: Date.now() };
      set({ landed });
      clearTimeout(landedTimer);
      landedTimer = setTimeout(() => {
        if (get().landed === landed) set({ landed: null });
      }, LANDED_MS);
    };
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
      onWaiting,
      head,
      labels: draft?.labels
        ? mergeLabels(headLabels(head), draft.labels)
        : headLabels(head),
      model: loadModel(head, restored, newLineageId, head.levels),
      version: 0,
      resetKey: 0,
      baseRevision: draft?.baseRevision ?? head.root.revision,
      canUndo: false,
      canRedo: false,
      draftState: "idle",
      preview: null,
      issues: NO_ISSUES,
      landed: null,

      setFields: (key, fields) => {
        run(setFields(get().model, key, fields));
      },
      create: (input, linkTo) => {
        const m = get().model;
        const lineageId = newLineageId();
        const key = newRowKey(m, input.entity, input.parent, lineageId);
        const created = createRow(m, input, lineageId);
        if (!created) return null;
        // The command has written the row, so the link can name it.
        const linked =
          linkTo && (input.entity === "tool" || input.entity === "material")
            ? linkStep(m, linkTo, {
                entity: input.entity === "tool" ? "toolStep" : "materialStep",
                target: key,
                quantity: null
              })
            : null;
        run([...created, ...(linked ?? [])]);
        land([key]);
        return key;
      },
      createCorrectionFor: (step, result, fields) => {
        const m = get().model;
        const input = { entity: "correction" as const, parent: null, fields };
        const lineageId = newLineageId();
        const key = newRowKey(m, input.entity, null, lineageId);
        const created = createRow(m, input, lineageId);
        if (!created) return null;
        // The command has written the correction, so the trigger can name it.
        const triggered = setTrigger(m, step, result, key);
        if (!triggered) {
          undoCommand(created);
          return null;
        }
        run([...created, ...triggered]);
        land([key]);
        return key;
      },
      move: (keys, to) => {
        if (run(moveRows(get().model, keys, to, { newLineageId }))) land(keys);
      },
      arrange: (key, to, at, place) => {
        const m = get().model;
        const moved = place ? placeRow(m, key, place) : null;
        const order = listedOrderAt(m, key, to.operation, to.step, at);
        const ordered = order === null ? null : setFields(m, key, { order });
        if (!moved && !ordered) return;
        if (run([...(moved ?? []), ...(ordered ?? [])])) land([key]);
      },
      place: (key, place) => {
        if (run(placeRow(get().model, key, place))) land([key]);
      },
      remove: (keys) => {
        run(deleteRows(get().model, keys));
      },
      duplicate: (key, listedUnder, copyName) => {
        const m = get().model;
        let first: RowKey | null = null;
        const lineage = () => {
          const id = newLineageId();
          const row = m.rows.get(key)!;
          first ??= newRowKey(m, row.entity, m.parent.get(key) ?? null, id);
          return id;
        };
        const copy =
          run(duplicateRow(m, key, lineage, listedUnder, copyName)) && first
            ? first
            : null;
        land([copy]);
        return copy;
      },
      replace: (source, parts) => {
        const copied = run(
          replaceMethod(
            get().model,
            buildModel(source, source.levels),
            newLineageId,
            parts
          )
        );
        // The copied rows name the source's items, processes and work
        // centers; an open form shows a kept correction's new values.
        if (copied)
          set({
            labels: mergeLabels(get().labels, headLabels(source)),
            ...bumped()
          });
        return copied;
      },
      link: (step, link) => {
        run(linkStep(get().model, step, link));
      },
      unlink: (step, link) => {
        run(unlinkStep(get().model, step, link));
      },
      addKitUse: (step, use) => {
        run(addKitUse(get().model, step, use));
      },
      removeKitUse: (step, kit, itemId) => {
        run(removeKitUse(get().model, step, kit, itemId));
      },
      setTrigger: (step, result, correction) => {
        run(setTrigger(get().model, step, result, correction));
      },
      setKitUseQuantity: (step, kit, itemId, quantity) => {
        run(setKitUseQuantity(get().model, step, kit, itemId, quantity));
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
        reset(buildModel(get().head, get().head.levels), {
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
      setPreview: (preview) =>
        set({ preview, issues: issuesOf(get().model, preview) }),
      rebase: (head, keepTheirs = []) => {
        const theirs = new Set(
          keepTheirs.map((row) => `${row.entity}:${row.lineageId}`)
        );
        const changes = toChangeset(get().model).changes.flatMap(
          (change): MethodChange[] => {
            if (
              !("lineageId" in change) ||
              !theirs.has(`${change.entity}:${change.lineageId}`)
            )
              return [change];
            if (change.op === "move") return [];
            if (change.op !== "update") return [change];
            // A reorder of a part or tool is its order field.
            const fields = Object.fromEntries(
              Object.entries(change.fields).filter(
                ([field]) => conflictField(change.entity, field) !== "position"
              )
            );
            return Object.keys(fields).length > 0
              ? [{ ...change, fields }]
              : [];
          }
        );
        // The user has seen the newer method, so its values are the new base.
        reset(
          loadModel(
            head,
            { changes, baseValues: {} },
            newLineageId,
            head.levels
          ),
          {
            head,
            // Picked values may still be on the rows: keep their names.
            labels: mergeLabels(get().labels, headLabels(head)),
            baseRevision: head.root.revision
          }
        );
        schedule();
      },
      refresh: (head) => {
        const { changes } = toChangeset(get().model);
        reset(
          loadModel(
            head,
            { changes, baseValues: {} },
            newLineageId,
            head.levels
          ),
          {
            head,
            labels: mergeLabels(get().labels, headLabels(head)),
            ...(changes.length === 0 && { baseRevision: head.root.revision })
          }
        );
      },
      committed: (head) => {
        // The commit removed the draft on the server.
        clearTimeout(timer);
        reset(buildModel(head, head.levels), {
          head,
          labels: headLabels(head),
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
