// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { PropsWithChildren } from "react";
import { createContext, useContext, useMemo, useRef } from "react";
import type { StoreApi } from "zustand";
import { useStore } from "zustand";
import { useShallow } from "zustand/react/shallow";
import type { MethodLabels, MethodRowEntity } from "../../../items.utils";
import {
  type ChangeCounts,
  countChanges,
  EMPTY_KEYS,
  EMPTY_LINKS,
  groupKey,
  isOff,
  operationNumbers,
  type Row,
  type RowChange,
  type RowKey,
  rowChange,
  listedRows,
  rowsListedUnder,
  type StepLink,
  rowValues
} from "./model";
import {
  createMethodEditorStore,
  type MethodEditorState,
  type RowIssues
} from "./store";

const StoreContext = createContext<StoreApi<MethodEditorState> | null>(null);

/** One store per editor, made on first render and kept in a ref. */
export function MethodEditorStoreProvider({
  children,
  ...props
}: PropsWithChildren<Parameters<typeof createMethodEditorStore>[0]>) {
  const ref = useRef<StoreApi<MethodEditorState> | null>(null);
  if (!ref.current) ref.current = createMethodEditorStore(props);
  return (
    <StoreContext.Provider value={ref.current}>
      {children}
    </StoreContext.Provider>
  );
}

/** The store itself, for a handler that reads state when it runs. */
export function useMethodEditorStore(): StoreApi<MethodEditorState> {
  const store = useContext(StoreContext);
  if (!store)
    throw new Error("Method editor hooks need a MethodEditorStoreProvider");
  return store;
}

export function useMethodEditor<T>(selector: (s: MethodEditorState) => T): T {
  return useStore(useMethodEditorStore(), selector);
}

/** Display names by id: the saved method's and those of values picked since. */
export function useLabels(): MethodLabels {
  return useMethodEditor((s) => s.labels);
}

export type RowView = Row & { values: Readonly<Record<string, unknown>> };

/** The number an operation shows ("Op 20"), as the server will save it; "" for no operation. */
export function useOperationNumber(key: RowKey | null): string {
  return useMethodEditor((s) => {
    const number = key ? operationNumbers(s.model).get(key) : undefined;
    return number === undefined ? "" : String(number);
  });
}

/** One row with its edits laid over it. Its identity changes only when that row or its edits do. */
export function useRow(key: RowKey): RowView | undefined {
  const row = useMethodEditor((s) => s.model.rows.get(key));
  const edits = useMethodEditor((s) => s.model.edits.get(key));
  return useMemo(
    () => row && { ...row, values: rowValues(row, edits) },
    [row, edits]
  );
}

/** The keys of one entity under a parent (`null`: the method), in order, without deleted rows. */
export function useChildren(
  parent: RowKey | null,
  entity: MethodRowEntity
): readonly RowKey[] {
  return useMethodEditor(
    (s) => s.model.children.get(groupKey(parent, entity)) ?? EMPTY_KEYS
  );
}

/** A step's links to tools and parts, in the order they were made. */
export function useStepLinks(step: RowKey): readonly StepLink[] {
  return useMethodEditor((s) => s.model.links.get(step) ?? EMPTY_LINKS);
}

export function useParent(key: RowKey): RowKey | null {
  return useMethodEditor((s) => s.model.parent.get(key) ?? null);
}

/** Off, itself or by its operation: see `isOff`. */
export function useIsOff(key: RowKey | null): boolean {
  return useMethodEditor((s) => (key ? isOff(s.model, key) : false));
}

export function useRowChange(key: RowKey): RowChange {
  return useMethodEditor((s) => rowChange(s.model, key));
}

const NO_ISSUES: RowIssues = { refusals: [], conflicts: [] };

/** The last preview's refusals and conflicts for one row. */
export function useRowIssues(key: RowKey): RowIssues {
  return useMethodEditor((s) => s.issues.get(key) ?? NO_ISSUES);
}

export function useChangeCounts(): ChangeCounts {
  return useMethodEditor(useShallow((s) => countChanges(s.model)));
}

/** An operation's parts or tools listed under one of its steps, or under the operation (`null`). */
export function useListedRows(
  operation: RowKey,
  step: RowKey | null,
  entity: "material" | "tool"
): readonly RowKey[] {
  return useMethodEditor(
    useShallow((s) => rowsListedUnder(s.model, operation, step, entity))
  );
}

/** An operation's parts and tools listed together under a step or the operation, in their order. */
export function useListedAll(
  operation: RowKey,
  step: RowKey | null
): readonly RowKey[] {
  return useMethodEditor(
    useShallow((s) => listedRows(s.model, operation, step))
  );
}

/** A part link's own quantity, null for the line's whole quantity or no link. */
export function useLinkQuantity(step: RowKey | null, target: RowKey) {
  return useMethodEditor((s) =>
    step
      ? ((s.model.links.get(step) ?? EMPTY_LINKS).find(
          (l) => l.target === target
        )?.quantity ?? null)
      : null
  );
}
