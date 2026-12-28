// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Pure helpers for Firm / Unfirm on the drawer's suggested orders. No JSX, no
// lingui — unit-tested by planned-order-firm.test.ts.
//
// A suggested row that stands for one planned order (`plannedOrderId`) holds
// its Firm / Unfirm control, so a planner keeps an order on the list they
// order from. The drawer's planned orders no suggestion stands for (held by a
// Cancel, or in a week whose suggestion was dismissed) keep theirs in the
// Not being ordered section below.

import { equals, round } from "@carbon/database/precision";
import { purchaseUnitsFor } from "./planned-orders-from-actions";
import { isInsideFence } from "./planning-fence";

/** The planned order a suggested row stands for, as the drawer read it: its
 *  quantity in inventory units. */
export type FirmablePlannedOrder = {
  id: string;
  status: string;
  quantity: number | string;
  dueDate: string;
};

/** What a Firm / Unfirm posts to the planning route's update action. */
export type PlannedOrderChange =
  | { action: "firmPlannedOrder"; id: string }
  | { action: "unfirmPlannedOrder"; id: string }
  | {
      action: "updatePlannedOrder";
      id: string;
      quantity?: number;
      dueDate?: string;
    };

/** The status a Firm / Unfirm control shows, or null for none: a Converted
 *  order is its job's or PO line's now. */
export function firmableStatusOf(
  order: Pick<FirmablePlannedOrder, "status"> | null | undefined
): "Planned" | "Firm" | null {
  if (order?.status === "Planned" || order?.status === "Firm") {
    return order.status;
  }
  return null;
}

/**
 * The row's quantity and due date where they differ from its planned order's
 * (a draft edit), in the planned order's units, or null when they match.
 *
 * `conversionFactor` is the inventory units in one row unit. A purchase row is
 * in purchase units, rounded up from the planned order (`purchaseUnitsFor`);
 * leave it out for a row in inventory units (a job).
 */
export function plannedOrderEditOf(
  row: { quantity: number; dueDate: string | null },
  order: FirmablePlannedOrder,
  conversionFactor?: number
): { quantity?: number; dueDate?: string } | null {
  const planned = Number(order.quantity);
  const shown =
    conversionFactor === undefined
      ? planned
      : purchaseUnitsFor(planned, conversionFactor);
  const quantityChanged = !equals(Number(row.quantity), shown);
  const dueDateChanged = row.dueDate !== null && row.dueDate !== order.dueDate;
  if (!quantityChanged && !dueDateChanged) return null;
  return {
    ...(quantityChanged && {
      quantity:
        conversionFactor === undefined || conversionFactor <= 0
          ? Number(row.quantity)
          : round(Number(row.quantity) * conversionFactor)
    }),
    ...(dueDateChanged && row.dueDate !== null && { dueDate: row.dueDate })
  };
}

/**
 * What the control on a suggested row posts. It keeps the numbers the planner
 * sees:
 *
 * - Planned, row as planned: Firm (`firmPlannedOrder`).
 * - Planned, row edited: Firm with the row's numbers (`updatePlannedOrder`,
 *   which firms the order).
 * - Firm, row edited: Save the row's numbers on the Firm order
 *   (`updatePlannedOrder`).
 * - Firm, row as saved: Unfirm, giving the order back to MRP.
 */
export function plannedOrderChangeOf(
  row: { quantity: number; dueDate: string | null },
  order: FirmablePlannedOrder,
  conversionFactor?: number
): PlannedOrderChange {
  const { id } = order;
  const edit = plannedOrderEditOf(row, order, conversionFactor);
  if (edit) return { action: "updatePlannedOrder", id, ...edit };
  return order.status === "Firm"
    ? { action: "unfirmPlannedOrder", id }
    : { action: "firmPlannedOrder", id };
}

/** The planned orders the suggested rows stand for. */
export function suggestedPlannedOrderIds(
  orders: { plannedOrderId?: string | null }[]
): Set<string> {
  return new Set(
    orders.flatMap((order) =>
      order.plannedOrderId ? [order.plannedOrderId] : []
    )
  );
}

/**
 * The planned orders the drawer's Not being ordered section lists: the ones
 * MRP's suggested rows do not stand for (`suggestedIds`, from the suggestions
 * before the planner's draft), due on or before the row's planning horizon.
 * One a suggested row stands for shows there only, with its action, so the
 * drawer lists each order once. One beyond the horizon stays hidden like its
 * suggestion: "N More After" moves the horizon, and its row then shows it.
 */
export function notOrderedPlannedOrderRows<
  R extends { id: string; dueDate: string | null }
>(rows: R[], suggestedIds: Set<string>, horizonDate: string | null): R[] {
  return rows.filter(
    (row) =>
      !suggestedIds.has(row.id) && isInsideFence(row.dueDate, horizonDate)
  );
}

/** A suggested row, as far as a draft's changes read it. */
type SuggestedRow = {
  plannedOrderId?: string | null;
  quantity: number;
  dueDate: string | null;
  startDate?: string | null;
};

/**
 * What a planner changed in a row's suggestions: removed and edited rows by
 * the planned order they stand for, removed rows that stand for none by
 * their values, and rows the planner added. An edit holds only what the
 * planner changed: the quantity, the dates (due and order-by move together),
 * or both. A new plan's value of the other stays.
 */
export type DraftChanges<O> = {
  removedIds: Set<string>;
  editsById: Map<
    string,
    Partial<Pick<O & SuggestedRow, "quantity" | "dueDate" | "startDate">>
  >;
  removedKeys: string[];
  added: O[];
};

const valueKey = (order: SuggestedRow) =>
  `${Number(order.quantity)}|${order.dueDate ?? ""}|${order.startDate ?? ""}`;

function countKeys(keys: string[]) {
  const counts = new Map<string, number>();
  for (const key of keys) counts.set(key, (counts.get(key) ?? 0) + 1);
  return counts;
}

/**
 * The planner's changes to a row's suggestions (`draft`) against what MRP
 * suggested (`seed`), so they can be applied again to the suggestions of a
 * new plan (`applyDraftChanges`). Null when the draft changes nothing.
 *
 * A draft row whose planned order is not among the suggestions (gone since)
 * counts as one the planner added, and names no planned order: its id may
 * no longer exist.
 */
export function draftChangesOf<O extends SuggestedRow>(
  seed: O[],
  draft: O[]
): DraftChanges<O> | null {
  const seedIds = new Set(
    seed.flatMap((order) =>
      order.plannedOrderId ? [order.plannedOrderId] : []
    )
  );
  const draftById = new Map(
    draft.flatMap((order) =>
      order.plannedOrderId && seedIds.has(order.plannedOrderId)
        ? [[order.plannedOrderId, order] as const]
        : []
    )
  );

  const removedIds = new Set<string>();
  const editsById: DraftChanges<O>["editsById"] = new Map();
  for (const order of seed) {
    const id = order.plannedOrderId;
    if (!id) continue;
    const drafted = draftById.get(id);
    if (!drafted) {
      removedIds.add(id);
    } else {
      const isQuantityEdited =
        Number(drafted.quantity) !== Number(order.quantity);
      const areDatesEdited =
        (drafted.dueDate ?? null) !== (order.dueDate ?? null) ||
        (drafted.startDate ?? null) !== (order.startDate ?? null);
      if (isQuantityEdited || areDatesEdited) {
        // Only what the planner changed: a moved date must not carry the
        // old plan's quantity onto the new one (MRP may have resized it).
        editsById.set(id, {
          ...(isQuantityEdited && { quantity: drafted.quantity }),
          ...(areDatesEdited && {
            dueDate: drafted.dueDate,
            startDate: drafted.startDate
          })
        });
      }
    }
  }

  // Rows that stand for no planned order are matched by their values.
  const unmatched = countKeys(
    seed.filter((order) => !order.plannedOrderId).map(valueKey)
  );
  const added: O[] = [];
  for (const order of draft) {
    if (order.plannedOrderId && seedIds.has(order.plannedOrderId)) continue;
    const key = valueKey(order);
    const left = unmatched.get(key) ?? 0;
    if (!order.plannedOrderId && left > 0) {
      unmatched.set(key, left - 1);
      continue;
    }
    added.push(
      order.plannedOrderId ? { ...order, plannedOrderId: undefined } : order
    );
  }
  const removedKeys = [...unmatched].flatMap(([key, count]) =>
    Array.from({ length: count }, () => key)
  );

  const isUnchanged =
    removedIds.size === 0 &&
    editsById.size === 0 &&
    removedKeys.length === 0 &&
    added.length === 0;
  return isUnchanged ? null : { removedIds, editsById, removedKeys, added };
}

/**
 * The suggestions of a new plan with the planner's changes applied: a
 * removed or edited row follows its planned order while the plan still has
 * it, and the rows the planner added stay at the end.
 */
export function applyDraftChanges<O extends SuggestedRow>(
  seed: O[],
  changes: DraftChanges<O>
): O[] {
  const removedKeys = countKeys(changes.removedKeys);
  const kept = seed.flatMap((order) => {
    const id = order.plannedOrderId;
    if (id) {
      if (changes.removedIds.has(id)) return [];
      const edit = changes.editsById.get(id);
      return [edit ? { ...order, ...edit } : order];
    }
    const key = valueKey(order);
    const left = removedKeys.get(key) ?? 0;
    if (left > 0) {
      removedKeys.set(key, left - 1);
      return [];
    }
    return [order];
  });
  return [...kept, ...changes.added];
}
