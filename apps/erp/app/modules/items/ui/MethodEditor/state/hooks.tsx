// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { PropsWithChildren, ReactNode } from "react";
import { createContext, useContext, useMemo, useState } from "react";
import type { StoreApi } from "zustand";
import { useStore } from "zustand";
import { useShallow } from "zustand/react/shallow";
import type { MethodLabels, WaitingRequest } from "~/modules/items/items.utils";
import {
  type ChangeCounts,
  correctionNumbers,
  countChanges,
  EMPTY_KEYS,
  EMPTY_LINKS,
  groupKey,
  isLocked,
  isOff,
  liveTriggers,
  type ModelEntity,
  operationLabel,
  type OperationOrder,
  type OperationSequence,
  operationSequence,
  type Trigger,
  triggersOf,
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

/** One store per editor, made on first render and kept for the mount. */
export function MethodEditorStoreProvider({
  children,
  ...props
}: PropsWithChildren<Parameters<typeof createMethodEditorStore>[0]>) {
  const [store] = useState(() => createMethodEditorStore(props));
  return (
    <StoreContext.Provider value={store}>{children}</StoreContext.Provider>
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
 * others), by its place and grouping now; "" for no operation. A
 * correction's operations count on their own, from 1.
 */
export function useOperationNumber(key: RowKey | null): string {
  return useMethodEditor((s) => (key ? operationLabel(s.model, key) : ""));
}

/** An operation's place on its level: its label, order and group. Null for no operation. */
export function useOperationSequence(
  key: RowKey | null
): OperationSequence | null {
  return useMethodEditor((s) => (key ? operationSequence(s.model, key) : null));
}

/** A correction's number ("C2"), by its place now; 0 for none. */
export function useCorrectionNumber(key: RowKey | null): number {
  return useMethodEditor((s) =>
    key ? (correctionNumbers(s.model).get(key) ?? 0) : 0
  );
}

/** The correction whose own rows hold a row; null on the routing. */
export function useLevel(key: RowKey | null): RowKey | null {
  return useMethodEditor((s) =>
    key ? (s.model.rows.get(key)?.level ?? null) : null
  );
}

/** A routing step's results that start a correction, without those of a deleted correction. */
export function useTriggers(step: RowKey): readonly Trigger[] {
  // Shallow: with a deleted correction the list is filtered, a new array each time.
  return useMethodEditor(useShallow((s) => liveTriggers(s.model, step)));
}

/** The routing steps whose results start a correction, in routing order. */
export function useCorrectionTriggers(
  correction: RowKey
): { step: RowKey; trigger: Trigger }[] {
  return useMethodEditor(
    useShallow((s) =>
      // Flattened, so a shallow compare sees a change in any of them.
      triggersOf(s.model, correction).flatMap((t) => [t.step, t.trigger])
    )
  ).reduce<{ step: RowKey; trigger: Trigger }[]>((out, value, i, all) => {
    if (i % 2 === 0)
      out.push({ step: value as RowKey, trigger: all[i + 1] as Trigger });
    return out;
  }, []);
}

/**
 * Opens the add-operation picker; the workspace provides it. `parent` is a
 * correction for one of its own operations; otherwise the operation `after`
 * is on decides, else the routing.
 */
export type AddOperation = (at?: {
  after?: RowKey;
  operationOrder?: OperationOrder;
  parent?: RowKey | null;
}) => void;

const AddOperationContext = createContext<AddOperation | null>(null);

export function AddOperationProvider({
  value,
  children
}: {
  value: AddOperation;
  children: ReactNode;
}) {
  return (
    <AddOperationContext.Provider value={value}>
      {children}
    </AddOperationContext.Provider>
  );
}

/** Opens the add-operation picker; null outside a workspace. */
export function useAddOperation(): AddOperation | null {
  return useContext(AddOperationContext);
}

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
  const add = useAddOperation();
  const isFirst = useMethodEditor((s) =>
    key ? (operationSequence(s.model, key)?.isFirst ?? true) : true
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
  entity: ModelEntity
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

const NO_WAITING: readonly WaitingRequest[] = [];
/** The waiting requests by the row they touch, built once per head. */
const waitingByRow = new WeakMap<
  readonly WaitingRequest[],
  ReadonlyMap<string, readonly WaitingRequest[]>
>();
function waitingRows(waiting: readonly WaitingRequest[]) {
  const known = waitingByRow.get(waiting);
  if (known) return known;
  const rows = new Map<string, WaitingRequest[]>();
  for (const request of waiting)
    for (const key of request.rows) {
      const list = rows.get(key);
      if (list) list.push(request);
      else rows.set(key, [request]);
    }
  waitingByRow.set(waiting, rows);
  return rows;
}

/** The user's requests that wait on an approver, oldest first. */
export function useWaitingRequests(): readonly WaitingRequest[] {
  return useMethodEditor((s) => s.head.waiting ?? NO_WAITING);
}

/** The user's waiting requests that touch a row, oldest first. */
export function useRowWaiting(key: RowKey): readonly WaitingRequest[] {
  return useMethodEditor(
    (s) => waitingRows(s.head.waiting ?? NO_WAITING).get(key) ?? NO_WAITING
  );
}

/** Whether a row is a waiting correction's: it takes no change until it is approved (`isLocked`). */
export function useIsLocked(key: RowKey): boolean {
  return useMethodEditor((s) => isLocked(s.model, key));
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
