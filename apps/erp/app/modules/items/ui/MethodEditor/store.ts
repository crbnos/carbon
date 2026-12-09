// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { createStore } from "zustand";
import { path } from "~/utils/path";
import type { MethodChange, MethodRoot } from "../../items.models";
import type { MethodDocument } from "../../items.utils";
import {
  applyChanges,
  baseValuesFor,
  draftConflicts,
  type EditorConflict,
  type WorkingCopy
} from "./apply-changes";

export type DraftState = "idle" | "saving" | "saved" | "error";

export type MethodEditorState = {
  root: MethodRoot;
  /** The saved method the changes apply to. */
  head: MethodDocument;
  changes: MethodChange[];
  /** The number of changes before each action, so undo takes back one action. */
  history: number[];
  baseValues: Record<string, unknown>;
  working: WorkingCopy;
  /** Row keys (`"{entity}:{lineageId}"`); the first is the one the detail panel shows. */
  selection: string[];
  conflicts: EditorConflict[];
  draftState: DraftState;
  apply: (changes: MethodChange[]) => void;
  undo: () => void;
  discard: () => void;
  /** A newer saved method under the same changes, with what conflicts. */
  rebase: (head: MethodDocument, conflicts: EditorConflict[]) => void;
  /** A commit saved the changes: they are now the head. */
  committed: (head: MethodDocument) => void;
  select: (keys: string[]) => void;
  resolveConflict: (conflict: EditorConflict) => void;
};

type InitialDraft = {
  baseRevision: number;
  changes: MethodChange[];
  baseValues: Record<string, unknown>;
};

const DRAFT_DELAY_MS = 2000;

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
      const { changes, baseValues, head } = get();
      set({ draftState: "saving" });
      try {
        const response = await fetch(url, {
          method: changes.length === 0 ? "DELETE" : "PUT",
          headers: { "Content-Type": "application/json" },
          body:
            changes.length === 0
              ? undefined
              : JSON.stringify({
                  baseRevision: head.root.revision,
                  changes,
                  baseValues
                })
        });
        set({ draftState: response.ok ? "saved" : "error" });
      } catch {
        set({ draftState: "error" });
      }
    };
    const scheduleDraft = () => {
      clearTimeout(timer);
      timer = setTimeout(saveDraft, DRAFT_DELAY_MS);
    };
    const withChanges = (
      changes: MethodChange[],
      extra: Partial<MethodEditorState> = {}
    ) => {
      set({
        changes,
        working: applyChanges(extra.head ?? get().head, changes),
        ...extra
      });
    };

    const changes = draft?.changes ?? [];
    const baseValues = draft?.baseValues ?? {};
    return {
      root,
      head,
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

      apply: (next) => {
        if (next.length === 0) return;
        const { changes, history, head, baseValues } = get();
        withChanges([...changes, ...next], {
          history: [...history, changes.length],
          baseValues: baseValuesFor(head, baseValues, next)
        });
        scheduleDraft();
      },
      undo: () => {
        const { history, changes } = get();
        if (history.length === 0) return;
        withChanges(changes.slice(0, history.at(-1)), {
          history: history.slice(0, -1)
        });
        scheduleDraft();
      },
      discard: () => {
        withChanges([], { history: [], baseValues: {}, conflicts: [] });
        scheduleDraft();
      },
      rebase: (head, conflicts) => {
        withChanges(get().changes, { head, conflicts });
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
          draftState: "idle"
        });
      },
      select: (keys) => set({ selection: keys }),
      resolveConflict: (conflict) =>
        set({
          conflicts: get().conflicts.filter(
            (c) =>
              c.entity !== conflict.entity ||
              c.lineageId !== conflict.lineageId ||
              c.field !== conflict.field
          )
        })
    };
  });
}
