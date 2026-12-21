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
  operationLabels,
  type OperationOrder,
  type OperationSequence,
  operationSequences,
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

/**
 * The label an operation shows ("Op 20", "Op 8a" for one that runs with
 * others), by its place and grouping now; "" for no operation.
 */
export function useOperationNumber(key: RowKey | null): string {
  return useMethodEditor((s) =>
    key ? (operationLabels(s.model).get(key) ?? "") : ""
  );
}

/** An operation's place in the routing: its label, order and group. Null for no operation. */
export function useOperationSequence(
  key: RowKey | null
): OperationSequence | null {
  return useMethodEditor((s) =>
    key ? (operationSequences(s.model).get(key) ?? null) : null
  );
}

/** Opens the add-operation picker; the workspace provides it. */
export type AddOperation = (at?: {
  after: RowKey;
  operationOrder: OperationOrder;
}) => void;

const AddOperationContext = createContext<AddOperation | null>(null);
export const AddOperationProvider = AddOperationContext.Provider;

/**
 * What can be done to how an operation runs, each one undo step:
 * `runAlongside` runs it with the one before it, `runAfter` after it, and
 * `addAlongside` opens the picker for a new operation right after it that
 * runs with it. `runAlongside` is null for the first operation.
 */
export function useOperationSequenceActions(key: RowKey | null): {
  runAlongside: (() => void) | null;
  runAfter: () => void;
  addAlongside: () => void;
} {
  const store = useMethodEditorStore();
  const add = useContext(AddOperationContext);
  const isFirst = useMethodEditor((s) =>
    key ? (operationSequences(s.model).get(key)?.isFirst ?? true) : true
  );
  return useMemo(
    () => ({
      runAlongside:
        key && !isFirst
          ? () =>
              store
                .getState()
                .setFields(key, { operationOrder: "With Previous" })
          : null,
      runAfter: () => {
        if (key)
          store.getState().setFields(key, { operationOrder: "After Previous" });
      },
      addAlongside: () => {
        if (key) add?.({ after: key, operationOrder: "With Previous" });
      }
    }),
    [key, isFirst, store, add]
  );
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
