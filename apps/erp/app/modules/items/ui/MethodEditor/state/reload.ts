// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { StoreApi } from "zustand";
import { path } from "~/utils/path";
import type { MethodRoot } from "../../../items.models";
import {
  type MethodDocument,
  type MethodDocumentJson,
  methodDocumentFromJson
} from "../../../items.utils";
import { countChanges } from "./model";
import type { MethodEditorState } from "./store";

/** The saved method as the server has it now, or null when it cannot be read. */
export async function fetchHead(
  root: MethodRoot
): Promise<MethodDocument | null> {
  const response = await fetch(path.to.api.methodDocument(root.type, root.id));
  if (!response.ok) return null;
  return methodDocumentFromJson((await response.json()) as MethodDocumentJson);
}

/**
 * Shows the method a server-side write saved: the new head, with the user's
 * unsaved changes rebased onto it when there are any.
 */
export async function reloadHead(
  store: StoreApi<MethodEditorState>
): Promise<MethodDocument | null> {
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
