// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { ComponentType } from "react";
import { createContext, useContext } from "react";
import { isWaitingId } from "~/modules/items/items.utils";
import type { RowView } from "./hooks";

/** A row the method has saved: it has a database id, not one a waiting request holds for it. */
export type SavedRow = RowView & { id: string };

export const isSaved = (row: RowView): row is SavedRow =>
  row.id !== null && !isWaitingId(row.id);

/**
 * Panels a root type adds to a saved row's inspector: a job's activity and
 * records. Each renders its own `Section`, or nothing.
 */
export type MethodEditorPanels = {
  /** Under a saved operation's header. */
  operationSummary?: ComponentType<{ row: SavedRow }>;
  /** The last section of a saved operation. */
  operation?: ComponentType<{ row: SavedRow }>;
  /** The last section of a saved step. */
  step?: ComponentType<{ row: SavedRow }>;
};

const PanelsContext = createContext<MethodEditorPanels>({});

export const MethodEditorPanelsProvider = PanelsContext.Provider;

export function useMethodEditorPanels(): MethodEditorPanels {
  return useContext(PanelsContext);
}
