// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { RefreshRate, useLoaderQuery, useRevalidator } from "@carbon/query";
import { toast } from "@carbon/react";
import { useLingui } from "@lingui/react/macro";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { DrawerPlannedOrder } from "~/modules/production/production.utils";
import type { PlanningAction } from "~/modules/production/types";
import type { loader as plannedOrdersLoader } from "~/routes/api+/production.planned-orders";
import { path } from "~/utils/path";
import type { PlannedOrderChange } from "./planned-order-firm";
import { useRefetchOnKey } from "./useDrawerOrders";

type PlannedOrdersArgs = {
  isOpen: boolean;
  itemId: string;
  locationId: string;
  /** The drawer row's netting segment: planned orders exist only in the
   *  common one (`''`). */
  planningSegmentId: string | null | undefined;
  orderType: "Make" | "Buy";
  /** The planning route's update action (`planning.update`). */
  updatePath: string;
  /** Bumped by the drawer to read the orders again (after an order is
   *  placed, which converts planned orders). */
  refreshKey?: number;
  /** Told the orders on every read: the drawer's suggested orders stand for
   *  them (`productionOrdersFromActions` / `plannedOrdersFromActions`). */
  onOrdersLoaded?: (orders: DrawerPlannedOrder[]) => void;
  /** The orders the drawer's parent holds from `onOrdersLoaded`, as told.
   *  The suggestions are built from them, so they match the latest read only
   *  when this is that read's own array. */
  reportedOrders: DrawerPlannedOrder[] | undefined;
  /** A planning action (an Apply) is in flight: it re-plans too. */
  isBusy?: boolean;
  /** The item's planning actions, as the page holds them: the view is held
   *  after a change until they are read again. */
  actions?: PlanningAction[];
  /** Told after a firm, unfirm or edit: the server re-planned, so the
   *  drawer's suggested orders are stale and must be built again. */
  onReplanned?: () => void;
};

/** What a planning route answers: a service result (`{ data, error }`,
 *  production) or `{ success, message }` (purchasing). */
type PlannedOrderChangeResult = {
  success?: boolean;
  message?: string;
  error?: { message: string } | null;
};

/**
 * The item's planned orders and time fence at the location, read through
 * `api+/production.planned-orders`. Any action through the router marks the
 * read stale (the root invalidation middleware), so it follows an Apply and
 * an order placed. `refreshKey` reads again after a change the router does
 * not see. Each answer is passed to `onLoaded`.
 */
function usePlannedOrdersQuery(args: {
  url: string | null;
  refreshKey: number;
  onLoaded?: (orders: DrawerPlannedOrder[]) => void;
  /** The orders the parent holds, as last told. */
  reportedOrders: DrawerPlannedOrder[] | undefined;
}) {
  const { url, refreshKey } = args;
  const query = useLoaderQuery<typeof plannedOrdersLoader>(url, {
    staleTime: RefreshRate.High,
    // the drawer remounts per item, so this only keeps the list on screen
    // while a closed drawer slides out
    keepPreviousData: true,
    // the drawer's suggested orders are built from what this passes up, so a
    // reopened drawer reads again rather than trust the cached answer: a run
    // since (Recalculate, a firm on another item) may have changed them
    refetchOnMount: "always"
  });
  useRefetchOnKey(query, url, refreshKey);

  // The latest callback, so a new function from the parent re-reads nothing.
  // Updated before the effect below reads it.
  const onLoadedRef = useRef(args.onLoaded);
  useEffect(() => {
    onLoadedRef.current = args.onLoaded;
  });
  // On every read, not only a changed answer: the parent drops its copy when
  // it re-seeds (an order placed, MRP re-ran) and the read after that often
  // answers the same orders, which keeps the same `data` reference. Never
  // while a read is in flight or after a failed one: the answer on screen is
  // then the cached one, and its ids may be converted or gone.
  //
  // Also whenever the parent holds another copy, or none: it drops its copy
  // when it re-seeds, and a read that landed before the drop (an Apply's
  // router refetch) would otherwise never reach it, and the suggestions would
  // name no planned order.
  const { data, dataUpdatedAt, isFetching, isError } = query;
  const isReported = !!data && args.reportedOrders === data.orders;
  useEffect(() => {
    if (data && dataUpdatedAt && !isFetching && !isError) {
      onLoadedRef.current?.(data.orders);
    }
  }, [data, dataUpdatedAt, isFetching, isError, isReported]);

  return query;
}

/** What the view showed when a change re-planned: the new plan differs. */
type PlanRead = {
  ordersReadAt: number;
  actions: PlanningAction[] | undefined;
};

type ReplanHold =
  | { phase: "idle" }
  | { phase: "posting" }
  | { phase: "reading"; from: PlanRead; readsDone: boolean };

/**
 * Holds the drawer's view from a change until the data itself shows the new
 * plan: the planned orders read after the change, the page's actions read
 * again (a new array: the loader answers fresh), and the page holding that
 * read of the orders. A timing signal (a read "in flight") is not enough: the
 * page's actions reach the drawer renders after the router's revalidation
 * reports idle. Never held for good: a read that answers nothing new (the
 * router skipped a revalidation) lets the view go 5 seconds after the reads.
 */
function useReplanHold(args: {
  /** When the planned orders were last read (`dataUpdatedAt`). */
  ordersReadAt: number;
  actions: PlanningAction[] | undefined;
  /** A read behind the view is in flight, or the page holds an older one. */
  isReading: boolean;
  isError: boolean;
  /** Reads the planned orders and the page again. */
  readAgain: () => Promise<unknown>;
  onReplanned?: () => void;
}) {
  const [hold, setHold] = useState<ReplanHold>({ phase: "idle" });
  // Read when the server answers, after the click: the latest values.
  const latest = useRef(args);
  useEffect(() => {
    latest.current = args;
  });

  const release = useCallback(() => setHold({ phase: "idle" }), []);
  const startPosting = useCallback(() => setHold({ phase: "posting" }), []);

  // The server re-planned before it answered. A plain fetch bypasses the
  // router's invalidation, so read the orders and the page again here, and
  // tell the drawer its suggestions are stale.
  const afterReplan = useCallback(async () => {
    const { ordersReadAt, actions, readAgain, onReplanned } = latest.current;
    const from: PlanRead = { ordersReadAt, actions };
    setHold({ phase: "reading", from, readsDone: false });
    onReplanned?.();
    await readAgain();
    setHold((current) =>
      current.phase === "reading" && current.from === from
        ? { ...current, readsDone: true }
        : current
    );
  }, []);

  const isSettled =
    hold.phase === "reading" &&
    hold.readsDone &&
    (args.isError ||
      (!args.isReading &&
        args.ordersReadAt > hold.from.ordersReadAt &&
        (args.actions === undefined || args.actions !== hold.from.actions)));
  useEffect(() => {
    if (isSettled) release();
  }, [isSettled, release]);

  const isWaiting = hold.phase === "reading" && hold.readsDone;
  useEffect(() => {
    if (!isWaiting) return;
    const timeout = setTimeout(release, 5000);
    return () => clearTimeout(timeout);
  }, [isWaiting, release]);

  return {
    isIdle: hold.phase === "idle",
    /** Hold the drawer's view: a change is settling, or the page and the
     *  planned orders are being read again (an Apply, an order placed). */
    isViewHeld: hold.phase !== "idle" || args.isReading,
    startPosting,
    release,
    afterReplan
  };
}

/**
 * The drawer's planned orders: the item's Planned and Firm planned orders at
 * the location, read with the user's permissions as the open jobs and PO lines
 * are, and the one way the drawer changes them. Firm, Unfirm and an edit post
 * to `planning.update`. Each change re-plans on the server, so a successful
 * one reads the orders again, tells the drawer (`onReplanned`) and reloads the
 * page's data: the item's actions and the row's Make / Order quantity.
 *
 * The drawer calls it once (`useSuggestedPlannedOrders`): its suggested rows
 * and its Other Planned Orders section (`DrawerPlannedOrders`) share it.
 */
export function useDrawerPlannedOrders({
  isOpen,
  itemId,
  locationId,
  planningSegmentId,
  orderType,
  updatePath,
  refreshKey = 0,
  onOrdersLoaded,
  reportedOrders,
  isBusy = false,
  actions,
  onReplanned
}: PlannedOrdersArgs) {
  const { t } = useLingui();
  const { revalidate, state: revalidation } = useRevalidator();
  const isCommonSegment = !planningSegmentId;

  // Only while open: the drawer stays mounted on its last item so it can
  // slide out.
  const query = usePlannedOrdersQuery({
    url:
      isOpen && itemId && isCommonSegment
        ? path.to.api.plannedOrders({ itemId, locationId, orderType })
        : null,
    refreshKey,
    onLoaded: onOrdersLoaded,
    reportedOrders
  });
  const areOrdersReported =
    !!query.data && reportedOrders === query.data.orders;

  const byId = useMemo(
    () =>
      new Map(
        (isCommonSegment ? (query.data?.orders ?? []) : []).map((order) => [
          order.id,
          order
        ])
      ),
    [isCommonSegment, query.data]
  );

  const post = useCallback(
    async (body: Record<string, unknown>): Promise<string | null> => {
      try {
        const response = await fetch(updatePath, {
          method: "post",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ locationId, ...body })
        });
        const result = (await response
          .json()
          .catch(() => null)) as PlannedOrderChangeResult | null;
        if (response.ok && !result?.error && result?.success !== false) {
          return null;
        }
        return (
          result?.error?.message ??
          result?.message ??
          t`Failed to update the planned order`
        );
      } catch {
        return t`Failed to update the planned order`;
      }
    },
    [locationId, t, updatePath]
  );

  const { refetch } = query;
  const readAgain = useCallback(
    () => Promise.allSettled([refetch(), revalidate()]),
    [refetch, revalidate]
  );
  const hold = useReplanHold({
    ordersReadAt: query.dataUpdatedAt,
    actions,
    isReading:
      query.isFetching ||
      revalidation !== "idle" ||
      isBusy ||
      (!!query.data && !areOrdersReported),
    isError: query.isError,
    readAgain,
    onReplanned
  });
  const { startPosting, release, afterReplan } = hold;

  // The order a Firm / Unfirm is in flight for: one at a time per drawer,
  // until its re-plan is read.
  const [changingId, setChangingId] = useState<string | null>(null);
  const change = useCallback(
    async (request: PlannedOrderChange, successMessage?: string) => {
      setChangingId(request.id);
      startPosting();
      const failure = await post(request);
      if (failure) {
        release();
        toast.error(failure);
        return;
      }
      toast.success(
        successMessage ??
          (request.action === "unfirmPlannedOrder"
            ? t`Planned order returned to MRP`
            : t`Planned order firmed`)
      );
      await afterReplan();
    },
    [post, t, startPosting, release, afterReplan]
  );

  return {
    query,
    isCommonSegment,
    byId,
    post,
    afterReplan,
    changingId: hold.isIdle ? null : changingId,
    change,
    isViewHeld: hold.isViewHeld
  };
}

/** The drawer's planned orders and how it changes them. */
export type DrawerPlannedOrdersState = ReturnType<
  typeof useDrawerPlannedOrders
>;
