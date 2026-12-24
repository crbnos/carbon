// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { path } from "~/utils/path";

type ChangeType = "Created" | "Updated" | "Deleted";
/** `plannedOrderType`. MRP plans Make and Buy; the enum also holds Transfer. */
type OrderType = "Make" | "Buy" | "Transfer";

/** The fields of a run's change the grouping reads. */
export type RunChangeLike = {
  change: ChangeType;
  itemId: string;
  locationId: string;
  orderType: OrderType;
  quantity: number;
  previousQuantity: number | null;
  dueDate: string;
  item: { readableIdWithRevision: string | null; name: string } | null;
};

/** The planned orders one run changed for one item at one location, of one type. */
export type RunItemGroup<T extends RunChangeLike> = {
  key: string;
  itemId: string;
  locationId: string;
  orderType: OrderType;
  changes: T[];
  counts: Record<ChangeType, number>;
  /**
   * What the run changed the item's planned quantity by: a created order
   * adds, a deleted one takes away, an update adds its difference.
   */
  netQuantity: number;
  /** The earliest due date of an order the run left planned; null if it only deleted. */
  firstDueDate: string | null;
};

/** The item number a planner reads, else the id. */
export function itemNumberOf(
  change: Pick<RunChangeLike, "itemId" | "item">
): string {
  return change.item?.readableIdWithRevision ?? change.itemId;
}

/** Whether a change's item number or name holds `search`, case blind. */
export function matchesItemSearch(
  change: Pick<RunChangeLike, "itemId" | "item">,
  search: string
) {
  const needle = search.trim().toLowerCase();
  if (!needle) return true;
  return (
    itemNumberOf(change).toLowerCase().includes(needle) ||
    (change.item?.name ?? "").toLowerCase().includes(needle)
  );
}

/** What one change moved the planned quantity by. */
export function quantityDelta(change: RunChangeLike): number {
  switch (change.change) {
    case "Created":
      return change.quantity;
    case "Deleted":
      return -change.quantity;
    case "Updated":
      return change.quantity - (change.previousQuantity ?? change.quantity);
  }
}

/**
 * The changes by item, location and order type, sorted by item number. An
 * item made and bought is two groups: each opens a different planning page.
 */
export function groupChangesByItem<T extends RunChangeLike>(
  changes: T[]
): RunItemGroup<T>[] {
  const groups = new Map<string, RunItemGroup<T>>();
  for (const change of changes) {
    const key = `${change.itemId}|${change.locationId}|${change.orderType}`;
    let group = groups.get(key);
    if (!group) {
      group = {
        key,
        itemId: change.itemId,
        locationId: change.locationId,
        orderType: change.orderType,
        changes: [],
        counts: { Created: 0, Updated: 0, Deleted: 0 },
        netQuantity: 0,
        firstDueDate: null
      };
      groups.set(key, group);
    }
    group.changes.push(change);
    group.counts[change.change] += 1;
    group.netQuantity += quantityDelta(change);
    if (
      change.change !== "Deleted" &&
      (group.firstDueDate === null || change.dueDate < group.firstDueDate)
    ) {
      group.firstDueDate = change.dueDate;
    }
  }
  return [...groups.values()]
    .map((group) => ({
      ...group,
      changes: group.changes.toSorted((a, b) =>
        a.dueDate.localeCompare(b.dueDate)
      )
    }))
    .toSorted(
      (a, b) =>
        itemNumberOf(a.changes[0]!).localeCompare(
          itemNumberOf(b.changes[0]!)
        ) ||
        a.locationId.localeCompare(b.locationId) ||
        a.orderType.localeCompare(b.orderType)
    );
}

/**
 * Material Planning at the order's location with the item's order drawer
 * open (`?item=`): Production for a Make order, Purchasing for a Buy. A
 * Transfer has no planning grid: null.
 */
export function planningLinkOf(change: {
  itemId: string;
  locationId: string;
  orderType: OrderType;
}): string | null {
  if (change.orderType === "Transfer") return null;
  const page =
    change.orderType === "Make"
      ? path.to.productionPlanning
      : path.to.purchasingPlanning;
  const params = new URLSearchParams({
    location: change.locationId,
    item: change.itemId
  });
  return `${page}?${params.toString()}`;
}

/**
 * The planning page an action's item opens on: Production for a Make, or an
 * action on a job; Purchasing for an Order, or an action on a purchase order
 * line; an action on a planned order by how the item is replenished. A
 * Transfer or Borrow moves project stock and has no grid: "Transfer".
 */
export function actionOrderType(action: {
  type: string;
  jobId: string | null;
  purchaseOrderLineId: string | null;
  item: { replenishmentSystem: string | null } | null;
}): "Make" | "Buy" | "Transfer" {
  if (action.type === "Transfer" || action.type === "Borrow") return "Transfer";
  if (action.type === "Make" || action.jobId) return "Make";
  if (action.type === "Order" || action.purchaseOrderLineId) return "Buy";
  return action.item?.replenishmentSystem === "Make" ? "Make" : "Buy";
}
