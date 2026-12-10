// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { createStore } from "zustand";
import { path } from "~/utils/path";
import type { MethodChange, MethodRoot } from "../../items.models";
import {
  type MethodDocument,
  type MethodDocumentJson,
  methodDocumentFromJson
} from "../../items.utils";
import {
  applyChanges,
  baseValuesFor,
  draftConflicts,
  type EditorConflict,
  type WorkingCopy
} from "./apply-changes";

/** `pending`: changes wait for the draft save; `saved`: the server holds them. */
export type DraftState = "idle" | "pending" | "saving" | "saved" | "error";

export type MethodEditorState = {
  root: MethodRoot;
  /** The saved method the changes apply to. */
  head: MethodDocument;
  /**
   * The revision the changes were made on, sent with every draft save and the
   * commit: the server's conflict check. It moves only when the user is shown
   * the newer method (a rebase, a commit) or has no changes left.
   */
  baseRevision: number;
  changes: MethodChange[];
  /** The number of changes before each action, so undo takes back one action. */
  history: number[];
  baseValues: Record<string, unknown>;
  working: WorkingCopy;
  /** Row keys (`"{entity}:{lineageId}"`); the first is the one the detail panel shows. */
  selection: string[];
  conflicts: EditorConflict[];
  draftState: DraftState;
  /** Moves when changes are taken back (undo, discard, rebase, commit), so open forms show the new values. */
  resetKey: number;
  apply: (changes: MethodChange[]) => void;
  undo: () => void;
  discard: () => void;
  /** A newer saved method under the same changes, with what conflicts. */
  rebase: (head: MethodDocument, conflicts: EditorConflict[]) => void;
  /** A commit saved the changes: they are now the head. */
  committed: (head: MethodDocument) => void;
  /** Reads the saved method again after a change made outside the editor; a draft keeps its head, so its commit meets the change as a conflict. */
  reload: () => Promise<void>;
  select: (keys: string[]) => void;
  /** Saves a waiting draft now, before the page is left. */
  flushDraft: () => Promise<void>;
  /** Stops the draft save that waits and waits out the one under way, so no save lands after a commit that removes the draft. */
  holdDraft: () => Promise<void>;
  /** Keeps the user's value for a conflict. */
  resolveConflict: (conflict: EditorConflict) => void;
  /** Takes the saved value for a conflict: the user's change to that field (or, for a deleted row, to that row) is dropped. */
  takeTheirs: (conflict: EditorConflict) => void;
};

type InitialDraft = {
  baseRevision: number;
  changes: MethodChange[];
  baseValues: Record<string, unknown>;
};

const DRAFT_DELAY_MS = 2000;

const withoutConflict = (
  conflicts: EditorConflict[],
  conflict: EditorConflict
) =>
  conflicts.filter(
    (c) =>
      c.entity !== conflict.entity ||
      c.lineageId !== conflict.lineageId ||
      c.field !== conflict.field
  );

/**
 * One editor's state. The working copy is derived by the planner from the
 * head and the changes on every action, never edited directly. The draft is
 * saved to the server two seconds after the last change, from the action that
 * made it, so a closed tab loses at most those two seconds.
 */
export function createMethodEditorStore({
  root,
  head,
  draft
}: {
  root: MethodRoot;
  head: MethodDocument;
  draft: InitialDraft | null;
}) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const url = path.to.api.methodDraft(root.type, root.id);

  return createStore<MethodEditorState>()((set, get) => {
    const saveDraft = async () => {
      const { changes, baseValues, baseRevision } = get();
      set({ draftState: "saving" });
      try {
        const response = await fetch(url, {
          method: changes.length === 0 ? "DELETE" : "PUT",
          headers: { "Content-Type": "application/json" },
          body:
            changes.length === 0
              ? undefined
              : JSON.stringify({
                  baseRevision,
                  changes,
                  baseValues
                })
        });
        set({ draftState: response.ok ? "saved" : "error" });
      } catch {
        set({ draftState: "error" });
      }
    };
    // One save at a time, each reading the latest changes, so an older PUT
    // never lands after a newer save or DELETE.
    let saving = Promise.resolve();
    const saveNow = () => {
      clearTimeout(timer);
      saving = saving.then(saveDraft);
      return saving;
    };
    const scheduleDraft = () => {
      clearTimeout(timer);
      set({ draftState: "pending" });
      timer = setTimeout(saveNow, DRAFT_DELAY_MS);
    };
    const withChanges = (
      changes: MethodChange[],
      extra: Partial<MethodEditorState> = {}
    ) => {
      const head = extra.head ?? get().head;
      set({
        changes,
        working: applyChanges(head, changes),
        // With no changes left there is nothing to merge: the draft starts on the head.
        ...(changes.length === 0 && { baseRevision: head.root.revision }),
        ...extra
      });
    };

    const changes = draft?.changes ?? [];
    const baseValues = draft?.baseValues ?? {};
    return {
      root,
      head,
      baseRevision: draft?.baseRevision ?? head.root.revision,
      changes,
      history: [],
      baseValues,
      working: applyChanges(head, changes),
      selection: [],
      conflicts:
        draft && draft.baseRevision !== head.root.revision
          ? draftConflicts(head, baseValues)
          : [],
      draftState: "idle",
      resetKey: 0,

      apply: (next) => {
        if (next.length === 0) return;
        const { changes, history, head, baseValues } = get();
        const last = changes.at(-1);
        const edit = next.length === 1 ? next[0]! : undefined;
        // Typing in one row's fields is one edit, not one per field.
        const merged =
          edit?.op === "update" &&
          last?.op === "update" &&
          last.entity === edit.entity &&
          last.lineageId === edit.lineageId
            ? { ...last, fields: { ...last.fields, ...edit.fields } }
            : undefined;
        withChanges(
          merged ? [...changes.slice(0, -1), merged] : [...changes, ...next],
          {
            history: merged ? history : [...history, changes.length],
            baseValues: baseValuesFor(head, baseValues, next)
          }
        );
        scheduleDraft();
      },
      undo: () => {
        const { history, changes } = get();
        if (history.length === 0) return;
        withChanges(changes.slice(0, history.at(-1)), {
          history: history.slice(0, -1),
          resetKey: get().resetKey + 1
        });
        scheduleDraft();
      },
      discard: () => {
        withChanges([], {
          history: [],
          baseValues: {},
          conflicts: [],
          resetKey: get().resetKey + 1
        });
        // Discarding is deliberate: drop the server draft before the user leaves.
        void saveNow();
      },
      rebase: (head, conflicts) => {
        withChanges(get().changes, {
          head,
          baseRevision: head.root.revision,
          conflicts,
          resetKey: get().resetKey + 1
        });
        scheduleDraft();
      },
      committed: (head) => {
        // The commit removed the draft on the server.
        clearTimeout(timer);
        withChanges([], {
          head,
          history: [],
          baseValues: {},
          conflicts: [],
          draftState: "idle",
          resetKey: get().resetKey + 1
        });
      },
      reload: async () => {
        const { root } = get();
        const response = await fetch(
          path.to.api.methodDocument(root.type, root.id)
        );
        if (!response.ok) throw new Error("The method could not be read");
        const head = methodDocumentFromJson(
          (await response.json()) as MethodDocumentJson
        );
        if (get().changes.length === 0) get().committed(head);
      },
      select: (keys) => set({ selection: keys }),
      holdDraft: () => {
        clearTimeout(timer);
        return saving;
      },
      flushDraft: async () => {
        if (get().draftState !== "pending") return;
        await saveNow();
      },
      resolveConflict: (conflict) =>
        set({ conflicts: withoutConflict(get().conflicts, conflict) }),
      takeTheirs: (conflict) => {
        const same = (c: MethodChange) =>
          c.entity === conflict.entity &&
          "lineageId" in c &&
          c.lineageId === conflict.lineageId;
        const changes = get().changes.flatMap((c): MethodChange[] => {
          if (!same(c)) return [c];
          if (!conflict.field) return [];
          if (c.op !== "update") return [c];
          const { [conflict.field]: _dropped, ...fields } = c.fields;
          return Object.keys(fields).length > 0 ? [{ ...c, fields }] : [];
        });
        withChanges(changes, {
          // Positions in the history no longer line up with the changes.
          history: [],
          conflicts: withoutConflict(get().conflicts, conflict),
          resetKey: get().resetKey + 1
        });
        scheduleDraft();
      }
    };
  });
}
