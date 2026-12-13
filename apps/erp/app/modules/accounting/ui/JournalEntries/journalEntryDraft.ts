// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { create } from "zustand";
import type { ClientJournalLine } from "./types";

/** The header's Post button submits this form, lines and all. */
export const journalEntryFormId = "journal-entry-form";

export type SavedFields = {
  description: string;
  postingDate: string;
  lines: string;
};

// The entry being edited, for the header: whether it can be posted (balanced,
// with at least one debit) and the fields as last saved, to tell unsaved edits.
const useDraftStore = create<{
  draft: {
    journalEntryId: string;
    canPost: boolean;
    saved: SavedFields;
  } | null;
}>()(() => ({ draft: null }));

/** The form reports the entry it shows; the header reads it. */
export function publishJournalEntryDraft(draft: {
  journalEntryId: string;
  canPost: boolean;
  saved: SavedFields;
}) {
  useDraftStore.setState({ draft });
}

export function useJournalEntryCanPost(journalEntryId: string) {
  const draft = useDraftStore((state) => state.draft);
  return draft?.journalEntryId === journalEntryId && draft.canPost;
}

/** Whether the form holds edits the entry has not saved. Read on demand. */
export function hasUnsavedJournalEntryChanges(journalEntryId: string) {
  const { draft } = useDraftStore.getState();
  const form = document.getElementById(journalEntryFormId);
  if (draft?.journalEntryId !== journalEntryId) return false;
  if (!(form instanceof HTMLFormElement)) return false;
  const current = new FormData(form);
  return (Object.keys(draft.saved) as (keyof SavedFields)[]).some(
    (field) => (current.get(field) ?? "") !== draft.saved[field]
  );
}

export function serializeLines(lines: ClientJournalLine[]) {
  return JSON.stringify(
    lines.map((l) => ({
      // A stored line's id, so the save edits it in place; a new line's
      // client id matches nothing and is inserted.
      id: l.id,
      accountId: l.accountId,
      description: l.description,
      debit: l.debit ?? 0,
      credit: l.credit ?? 0,
      dimensions: (l.dimensions ?? []).map((d) => ({
        dimensionId: d.dimensionId,
        valueId: d.valueId
      }))
    }))
  );
}
