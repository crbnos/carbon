// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  Button,
  Modal,
  ModalBody,
  ModalContent,
  ModalFooter,
  ModalHeader,
  ModalOverlay,
  ModalTitle,
  toast
} from "@carbon/react";
import { isPlannedOrderHeld } from "@carbon/utils/planning-time-fence";
import { Trans } from "@lingui/react/macro";
import type { ReactNode } from "react";
import { useCallback, useMemo, useRef, useState } from "react";
import type { DrawerPlannedOrder } from "~/modules/production/production.utils";
import type { PlanningAction } from "~/modules/production/types";
import { notOrderedPlannedOrderRows } from "./planned-order-firm";
import {
  type PlannedOrderField,
  type PlannedOrderRow,
  PlannedOrdersGrid
} from "./PlannedOrdersGrid";
import { actionForOrder } from "./planning-review";
import type { PlanningActionHandlers } from "./PlanningActionLines";
import {
  useAnswerOverlay,
  useHeldWhile,
  withEdits,
  withOrphanActionRows
} from "./useDrawerOrders";
import type { DrawerPlannedOrdersState } from "./useDrawerPlannedOrders";

type DrawerPlannedOrdersProps = {
  title: ReactNode;
  /** The drawer's planned orders (`useDrawerPlannedOrders`). */
  plannedOrders: DrawerPlannedOrdersState;
  /** The planned orders the drawer's suggested rows stand for: each one's
   *  Firm / Unfirm is on its suggested row, so this section leaves it out. */
  suggestedIds: Set<string>;
  /** The row's planning horizon (ISO date), or null when it has none: an
   *  order due after it stays hidden, as its suggestion does. */
  horizonDate: string | null;
  /** Today on the location's calendar. */
  todayIso: string;
  /** The item's change actions inside the fence. The ones on a planned order
   *  are shown on its row. */
  actions: PlanningAction[];
  actionHandlers: PlanningActionHandlers;
};

/** The edit a Not being ordered row holds: both cells, or none. */
const plannedOrderEdit = (row: PlannedOrderRow) =>
  row.quantity === null || row.dueDate === null
    ? null
    : ([row.id, { quantity: row.quantity, dueDate: row.dueDate }] as const);

/**
 * The drawer's Not being ordered section: the planned orders inside the
 * horizon that MRP's suggestions do not stand for (a held one MRP is
 * cancelling, one whose week's suggestion was dismissed), each with its
 * action. A cell edit saves and firms the order, so the drawer asks first on
 * a Planned one.
 */
export function DrawerPlannedOrders({
  title,
  plannedOrders,
  suggestedIds,
  horizonDate,
  todayIso,
  actions,
  actionHandlers
}: DrawerPlannedOrdersProps) {
  const {
    query,
    isCommonSegment,
    post,
    afterReplan,
    changingId,
    change,
    isViewHeld
  } = plannedOrders;
  const fenceDays = query.data?.fenceDays ?? 0;

  // A cell's saved edit, shown until the read that follows it lands.
  const overlay = useAnswerOverlay(query, plannedOrderEdit);

  const orders = useMemo<DrawerPlannedOrder[] | null | Error>(() => {
    if (overlay.error) return overlay.error;
    if (!overlay.answer) return null;
    return withEdits(
      overlay.answer.orders,
      overlay.editsById,
      (order) => order.id
    );
  }, [overlay.answer, overlay.error, overlay.editsById]);

  const plannedOrderActions = useMemo(
    () => actions.filter((action) => action.plannedOrderId),
    [actions]
  );

  const rows = useMemo<PlannedOrderRow[] | null | Error>(() => {
    if (!Array.isArray(orders)) return orders;
    const listed: PlannedOrderRow[] = orders.map((order) => {
      const action = actionForOrder(
        plannedOrderActions,
        (a) => a.plannedOrderId === order.id
      );
      return {
        id: order.id,
        status: order.status,
        quantity: Number(order.quantity),
        dueDate: order.dueDate,
        releaseDate: order.releaseDate,
        quantityTrace: order.quantityTrace,
        // held by the fence alone: a Firm order shows its own status
        isFenceHeld:
          order.status === "Planned" &&
          isPlannedOrderHeld(order, fenceDays, todayIso),
        isEditable: actionHandlers.canUpdate,
        canToggleFirm: true,
        action,
        suggestedQuantity: action ? Number(action.suggestedQuantity) : null
      };
    });

    // An action whose planned order is not in the list (converted or
    // deleted since MRP ran) still shows, read-only, as the open orders do.
    const withOrphans = withOrphanActionRows(
      listed,
      plannedOrderActions,
      (action) => ({
        id: action.id,
        status: action.plannedOrderStatus ?? null,
        quantity: null,
        dueDate: null,
        releaseDate: null,
        quantityTrace: null,
        isFenceHeld: false,
        isEditable: false,
        canToggleFirm: false,
        action,
        suggestedQuantity: Number(action.suggestedQuantity)
      })
    );
    return notOrderedPlannedOrderRows(withOrphans, suggestedIds, horizonDate);
  }, [
    orders,
    fenceDays,
    todayIso,
    plannedOrderActions,
    actionHandlers.canUpdate,
    suggestedIds,
    horizonDate
  ]);

  // held while a change settles: in between, no suggestion names a planned
  // order, and every one would flash in here
  const shownRows = useHeldWhile(rows, isViewHeld);

  const onRowsChange = overlay.keepEdits;

  // ── The question an edit of a Planned order asks first ───────────────────
  const [isConfirmOpen, setIsConfirmOpen] = useState(false);
  // Bumped when the planner declines: the grid remounts on the unchanged
  // rows, so the cell neither keeps the typed value nor reads as failed.
  const [gridResetKey, setGridResetKey] = useState(0);
  const confirmAnswer = useRef<((keep: boolean) => void) | null>(null);
  const askToKeepNumbers = useCallback(
    () =>
      new Promise<boolean>((resolve) => {
        confirmAnswer.current = resolve;
        setIsConfirmOpen(true);
      }),
    []
  );
  const answer = useCallback((keep: boolean) => {
    confirmAnswer.current?.(keep);
    confirmAnswer.current = null;
    setIsConfirmOpen(false);
  }, []);

  const onSave = useCallback(
    async (
      row: PlannedOrderRow,
      field: PlannedOrderField,
      value: number | string
    ) => {
      // the edit firms the order: say so once, before a Planned one changes
      if (row.status === "Planned" && !(await askToKeepNumbers())) {
        setGridResetKey((key) => key + 1);
        return false;
      }
      const failure = await post({
        action: "updatePlannedOrder",
        id: row.id,
        [field]: value
      });
      if (failure) {
        toast.error(failure);
        return false;
      }
      // the order is Firm now, and a new due date moved its release date
      void afterReplan();
      return true;
    },
    [askToKeepNumbers, post, afterReplan]
  );

  const onToggleFirm = useCallback(
    (row: PlannedOrderRow) =>
      void change({
        action:
          row.status === "Firm" ? "unfirmPlannedOrder" : "firmPlannedOrder",
        id: row.id
      }),
    [change]
  );

  if (!isCommonSegment) return null;

  return (
    <>
      <PlannedOrdersGrid
        title={title}
        rows={shownRows}
        todayIso={todayIso}
        onSave={onSave}
        onRowsChange={onRowsChange}
        onToggleFirm={onToggleFirm}
        firmingId={changingId}
        resetKey={gridResetKey}
        {...actionHandlers}
      />
      <Modal
        open={isConfirmOpen}
        onOpenChange={(open) => {
          if (!open) answer(false);
        }}
      >
        <ModalOverlay />
        <ModalContent>
          <ModalHeader>
            <ModalTitle>
              <Trans>Keep your numbers through plan updates?</Trans>
            </ModalTitle>
          </ModalHeader>
          <ModalBody>
            <p className="text-sm text-muted-foreground">
              <Trans>
                Saving this change firms the planned order. MRP then keeps its
                quantity and dates, and raises a planning action when it
                disagrees. Unfirm gives the order back to MRP.
              </Trans>
            </p>
          </ModalBody>
          <ModalFooter>
            <Button variant="secondary" onClick={() => answer(false)}>
              <Trans>Cancel</Trans>
            </Button>
            <Button onClick={() => answer(true)}>
              <Trans>Keep my numbers</Trans>
            </Button>
          </ModalFooter>
        </ModalContent>
      </Modal>
    </>
  );
}
