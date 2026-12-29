// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { toast } from "@carbon/react";
import { useLingui } from "@lingui/react/macro";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { DrawerPlannedOrder } from "~/modules/production/production.utils";
import type { PlanningAction } from "~/modules/production/types";
import { path } from "~/utils/path";
import {
  applyDraftChanges,
  type DraftChanges,
  draftChangesOf,
  firmableStatusOf,
  plannedOrderChangeOf,
  plannedOrderEditOf,
  suggestedPlannedOrderIds
} from "./planned-order-firm";
import { purchaseUnitsFor } from "./planned-orders-from-actions";
import { actionForOrder } from "./planning-review";
import type { PlanningActionHandlers } from "./PlanningActionLines";
import { useHeldWhile } from "./useDrawerOrders";
import {
  type DrawerPlannedOrdersState,
  useDrawerPlannedOrders
} from "./useDrawerPlannedOrders";

/** A suggested job or order, as far as its planned order goes. */
type SuggestedRow = {
  plannedOrderId?: string | null;
  quantity: number;
  dueDate: string | null;
  startDate?: string | null;
};

/** What the drawer's suggested grid needs for Firm / Unfirm on its rows. */
export type SuggestedOrderFirm<O> = {
  /** The status of the planned order the row stands for, or null for a row
   *  that stands for none: no control. */
  statusOf: (order: O) => "Planned" | "Firm" | null;
  /** The row shows another quantity or due date than its planned order's
   *  (a draft edit): on a Firm order the control saves them. */
  isEditedOf: (order: O) => boolean;
  /** The planned order a Firm / Unfirm is in flight for. */
  changingId: string | null;
  /** False without Edit on the page's Material Planning: the status shows,
   *  the button does not. */
  canChange: boolean;
  isBusy: boolean;
  onToggle: (order: O) => void;
  /** The open (else dismissed) planning action on the row's planned order,
   *  with its quantity in the row's units: MRP's suggestion for it (an
   *  Expedite of a Firm order), shown on the row. */
  actionOf: (
    order: O
  ) => { action: PlanningAction; suggestedQuantity: number | null } | null;
  actionHandlers: PlanningActionHandlers;
  todayIso: string;
};

/**
 * A drawer's suggested orders with the planned orders they stand for: Firm,
 * Unfirm and Save on each suggested row (`SuggestedOrdersGrid`'s `firm`),
 * the planner's draft kept through the re-plan each change causes, and the
 * rows held while it settles. The production and purchasing drawers call it
 * once; `DrawerPlannedOrders` takes its `plannedOrders` and `suggestedIds` to
 * list the planned orders no suggested row stands for.
 */
export function useSuggestedPlannedOrders<
  R extends { id?: string | null; planningSegmentId?: string | null },
  O extends SuggestedRow
>(args: {
  isOpen: boolean;
  row: R;
  orderType: "Make" | "Buy";
  locationId: string;
  /** Today on the location's calendar. */
  todayIso: string;
  /** MRP's suggestions for the row, before any draft. */
  suggestedOrders: O[];
  /** The row's orders: its draft, else the suggestions. */
  orders: O[];
  hasDraft: boolean;
  setOrders: (row: R, orders: O[]) => void;
  /** Re-seeds the suggestions after a re-plan: it may change other rows'. */
  reseed: () => void;
  /** Bumped to read the planned orders again (`useDrawerPlannedOrders`). */
  refreshKey: number;
  onOrdersLoaded: (orders: DrawerPlannedOrder[]) => void;
  /** The row's planned orders the page holds, as the drawer read them. */
  reportedOrders: DrawerPlannedOrder[] | undefined;
  actions: PlanningAction[];
  actionHandlers: PlanningActionHandlers;
  /** The drawer's own Make or Order is in flight. */
  isOrdering: boolean;
  /** The inventory units in one row unit, for a purchase row. */
  conversionFactor?: number;
}) {
  const { row, setOrders, actionHandlers, actions, todayIso } = args;
  const setDraft = useCallback(
    (next: O[]) => setOrders(row, next),
    [setOrders, row]
  );
  const draft = useDraftThroughReplan<O>({
    seed: args.suggestedOrders,
    orders: args.orders,
    hasDraft: args.hasDraft,
    dropDraft: args.reseed,
    setDraft
  });

  const plannedOrders = useDrawerPlannedOrders({
    isOpen: args.isOpen,
    itemId: row.id ?? "",
    locationId: args.locationId,
    planningSegmentId: row.planningSegmentId,
    orderType: args.orderType,
    updatePath:
      args.orderType === "Make"
        ? path.to.bulkUpdateProductionPlanning
        : path.to.bulkUpdatePurchasingPlanning,
    refreshKey: args.refreshKey,
    onOrdersLoaded: args.onOrdersLoaded,
    reportedOrders: args.reportedOrders,
    isBusy: actionHandlers.isBusy,
    actions,
    onReplanned: draft.afterReplan
  });

  const firm = useSuggestedOrderFirm<O>(plannedOrders, {
    canChange: actionHandlers.canUpdate,
    isBusy: actionHandlers.isBusy || args.isOrdering,
    conversionFactor: args.conversionFactor,
    actions,
    actionHandlers,
    todayIso
  });

  const suggestedIds = useMemo(
    () => suggestedPlannedOrderIds(args.suggestedOrders),
    [args.suggestedOrders]
  );
  const shownOrders = useHeldWhile(draft.orders, plannedOrders.isViewHeld);

  return {
    plannedOrders,
    firm,
    suggestedIds,
    /** What to order: the draft carried through a re-plan, else the row's
     *  orders. */
    orders: draft.orders,
    /** What the grid shows: `orders`, held while a change settles. */
    shownOrders,
    /** The planner changed the rows or ordered: a later plan no longer
     *  rebuilds them. */
    stopDraft: draft.stop
  };
}

/**
 * Firm / Unfirm on the drawer's suggested rows. A row that stands for a
 * planned order (`plannedOrderId`) gets the control. Firm keeps the row's
 * numbers: a draft edit of its quantity or due date is saved with it
 * (`plannedOrderChangeOf`). `conversionFactor` is the inventory units in one
 * row unit, for a purchase row; leave it out for a job row.
 */
function useSuggestedOrderFirm<O extends SuggestedRow>(
  plannedOrders: DrawerPlannedOrdersState,
  options: {
    canChange: boolean;
    isBusy: boolean;
    conversionFactor?: number;
    /** The item's change actions: one on a planned order shows on its row. */
    actions: PlanningAction[];
    actionHandlers: PlanningActionHandlers;
    todayIso: string;
  }
): SuggestedOrderFirm<O> {
  const { t } = useLingui();
  const { changingId, change, isViewHeld } = plannedOrders;
  const { canChange, isBusy, conversionFactor, actionHandlers, todayIso } =
    options;
  // held with the rows they describe (`useHeldWhile`)
  const byId = useHeldWhile(plannedOrders.byId, isViewHeld);
  const actions = useHeldWhile(options.actions, isViewHeld);
  return useMemo(() => {
    const plannedOf = (order: O) =>
      order.plannedOrderId ? byId.get(order.plannedOrderId) : undefined;
    return {
      actionHandlers,
      todayIso,
      actionOf: (order) => {
        const id = order.plannedOrderId;
        if (!id || !byId.has(id)) return null;
        const action = actionForOrder(actions, (a) => a.plannedOrderId === id);
        if (!action) return null;
        const quantity = Number(action.suggestedQuantity);
        return {
          action,
          // the action is in inventory units; a purchase row in purchase
          // units
          suggestedQuantity:
            conversionFactor === undefined
              ? quantity
              : purchaseUnitsFor(quantity, conversionFactor)
        };
      },
      statusOf: (order) => firmableStatusOf(plannedOf(order)),
      isEditedOf: (order) => {
        const planned = plannedOf(order);
        return (
          !!planned &&
          plannedOrderEditOf(order, planned, conversionFactor) !== null
        );
      },
      changingId,
      canChange,
      isBusy,
      onToggle: (order) => {
        const planned = plannedOf(order);
        const status = firmableStatusOf(planned);
        if (!planned || !status) return;
        // a planned order holds something: the server refuses 0 with no
        // reason the planner can act on
        if (status === "Planned" && !(Number(order.quantity) > 0)) {
          toast.error(t`Enter a quantity above zero to firm this order`);
          return;
        }
        const request = plannedOrderChangeOf(order, planned, conversionFactor);
        void change(
          request,
          status === "Firm" && request.action === "updatePlannedOrder"
            ? t`Firm order saved`
            : undefined
        );
      }
    };
  }, [
    byId,
    changingId,
    change,
    canChange,
    isBusy,
    conversionFactor,
    actions,
    actionHandlers,
    todayIso,
    t
  ]);
}

/**
 * Keeps the planner's changes to a row's suggestions through a re-plan
 * (Firm, Unfirm, an edit of a planned order). MRP may resize, add or replace
 * planned orders when it plans again, so the suggestions are built again
 * from the new plan and the planner's removals, edits and added rows are
 * applied to them (`draftChangesOf`, `applyDraftChanges`). They follow each
 * new answer of the suggestions until the planner changes the rows again, or
 * orders.
 *
 * Call `afterReplan` once the server re-planned, `stop` when the planner
 * edits the rows or orders. `dropDraft` re-seeds the row from the
 * suggestions; `setDraft` holds a draft for it.
 */
function useDraftThroughReplan<O extends SuggestedRow>(args: {
  /** MRP's suggestions for the row, before any draft. */
  seed: O[];
  /** What the drawer shows: the draft, else the suggestions. */
  orders: O[];
  hasDraft: boolean;
  dropDraft: () => void;
  setDraft: (orders: O[]) => void;
}) {
  const { seed, dropDraft, setDraft } = args;
  const [changes, setChanges] = useState<DraftChanges<O> | null>(null);
  // Read when the server answers, after the click: the latest values.
  const latest = useRef(args);
  useEffect(() => {
    latest.current = args;
  });

  const afterReplan = useCallback(() => {
    const { seed, orders, hasDraft } = latest.current;
    setChanges(hasDraft ? draftChangesOf(seed, orders) : null);
    dropDraft();
  }, [dropDraft]);

  // Each new answer of the suggestions (the planned orders, then the
  // actions) builds the rows again.
  useEffect(() => {
    if (changes) setDraft(applyDraftChanges(seed, changes));
  }, [seed, changes, setDraft]);

  const stop = useCallback(() => setChanges(null), []);
  // The rows to show and order now, not after the effect: the render that
  // reads the new plan never shows the draft of an older one.
  const { orders } = args;
  const shown = useMemo(
    () => (changes ? applyDraftChanges(seed, changes) : orders),
    [changes, seed, orders]
  );
  return { afterReplan, stop, orders: shown };
}
