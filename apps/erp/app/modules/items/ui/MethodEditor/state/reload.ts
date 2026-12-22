// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { StoreApi } from "zustand";
import type { MethodRoot } from "~/modules/items/items.models";
import {
  type MethodDocument,
  type MethodDocumentJson,
  methodDocumentFromJson
} from "~/modules/items/items.utils";
import { path } from "~/utils/path";
import { countChanges } from "./model";
import type { MethodEditorState, MethodHead } from "./store";

/**
 * The saved method as the server has it now, with each correction's own
 * rows on an item method, or null when it cannot be read.
 */
export async function fetchHead(root: MethodRoot): Promise<MethodHead | null> {
  const response = await fetch(path.to.api.methodDocument(root.type, root.id));
  if (!response.ok) return null;
  const head = methodDocumentFromJson(
    (await response.json()) as MethodDocumentJson
  );
  const ids = (head.correctionRows?.correction ?? []).map((c) => c.id);
  if (root.type !== "make" || ids.length === 0) return head;
  const levels = await fetch(
    path.to.api.methodCorrectionDocuments(root.id, ids)
  );
  if (!levels.ok) return null;
  return {
    ...head,
    levels: correctionLevels(
      (await levels.json()) as Record<string, MethodDocumentJson>
    )
  };
}

/** Each correction's own document, read back from its JSON. */
export function correctionLevels(
  json: Record<string, MethodDocumentJson>
): ReadonlyMap<string, MethodDocument> {
  return new Map(
    Object.entries(json).map(([id, doc]) => [id, methodDocumentFromJson(doc)])
  );
}

/**
 * Shows the method a server-side write saved: the new head, with the user's
 * unsaved changes rebased onto it when there are any.
 */
export async function reloadHead(
  store: StoreApi<MethodEditorState>
): Promise<MethodHead | null> {
  const head = await fetchHead(store.getState().root);
  if (!head) return null;
  const state = store.getState();
  const counts = countChanges(state.model);
  const dirty =
    counts.edited + counts.created + counts.moved + counts.deleted > 0;
  if (dirty) state.rebase(head);
  else state.committed(head);
  return head;
}
