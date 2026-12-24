// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// How one item's supply is sized in one netting segment: the coverage walk
// over its open orders, the change actions on them (Expedite, Defer, Cancel,
// Increase, Decrease), and the new supply (Order / Make) its projection needs.
// Pure: no I/O. The planning worklist (`deriveRowActions`) calls
// `sizeRowSupply` with a planning RPC row; the MRP engine can call it with
// inputs it builds itself, and gets the same sizing.

import { RoundingMode, round } from "@carbon/database/precision";
import {
  computePlanningOrders,
  orderSizingRules,
  reducedOrderQuantity
} from "@carbon/utils/planning-sizing";
import { parseDate } from "@internationalized/date";
import type {
  ChangeCandidate,
  OpenSupplyOrder
} from "./planning-action-types.ts";

/** Planning periods are weeks. */
export const DAYS_PER_PERIOD = 7;

/**
 * Signed day difference a − b for two ISO calendar dates. To ask only which is
 * earlier, compare the strings: ISO dates sort by date, and need no parsing.
 */
export function daysBetween(a: string, b: string): number {
  return a === b ? 0 : parseDate(a).compare(parseDate(b));
}

/** An ISO calendar date moved by `days` (negative: earlier). */
export function addDays(dateIso: string, days: number): string {
  return parseDate(dateIso).add({ days }).toString();
}

/**
 * The index of the week holding a date: the last of `periods` (chronological)
 * that starts on or before it. A date before the first week is in the first
 * week, and one after the last week's start in the last week. 0 when there
 * are no weeks.
 */
export function weekIndexOn(
  periods: readonly { startDate: string }[],
  dateIso: string
): number {
  let index = 0;
  for (const [i, period] of periods.entries()) {
    if (period.startDate <= dateIso) index = i;
    else break;
  }
  return index;
}

/**
 * `weekIndexOn`, but null for a date after the last week ends: such a date
 * is outside the horizon, not in its last week.
 */
export function weekIndexInHorizon(
  periods: readonly { startDate: string }[],
  dateIso: string
): number | null {
  const lastPeriod = periods[periods.length - 1];
  if (
    lastPeriod &&
    daysBetween(dateIso, lastPeriod.startDate) >= DAYS_PER_PERIOD
  ) {
    return null;
  }
  return weekIndexOn(periods, dateIso);
}

/** The earlier of two ISO calendar dates. */
export function earlierDate(a: string, b: string): string {
  return a <= b ? a : b;
}

/** The later of two ISO calendar dates. */
export function laterDate(a: string, b: string): string {
  return a >= b ? a : b;
}

/**
 * The quantity an order holds once a change to `quantity` is applied. Apply
 * writes a PO line in whole PURCHASE units — `round(suggested /
 * conversionFactor, 0, Up)` — so a suggestion between two multiples was
 * rounded up on the line, read as over-supply by the next run, and suggested
 * again: forever. A suggested quantity is therefore what the line will
 * actually hold. A job's quantity is written as suggested.
 */
export function quantityAfterApply(
  order: Pick<OpenSupplyOrder, "purchaseOrderLineId" | "conversionFactor">,
  quantity: number
): number {
  if (!order.purchaseOrderLineId) return quantity;
  const factor =
    order.conversionFactor && order.conversionFactor > 0
      ? order.conversionFactor
      : 1;
  // Strip float noise before the ceil: 0.07 / 0.01 is 7.000000000000001,
  // which would otherwise ceil a whole purchase unit up to the next one.
  const purchaseUnits = round(round(quantity / factor), 0, RoundingMode.Up);
  return round(purchaseUnits * factor);
}

/**
 * The order an open order or a change action targets: its PO line, its job
 * or its planned order. Null for new supply, which has no order yet.
 */
export function supplyTarget(order: {
  purchaseOrderLineId?: string | null;
  jobId?: string | null;
  plannedOrderId?: string | null;
}): string | null {
  return (
    order.purchaseOrderLineId ?? order.jobId ?? order.plannedOrderId ?? null
  );
}

export type DeriveChangeActionsInput = {
  onHand: number;
  /** total demand per period, chronological */
  demandPeriods: { periodId: string; startDate: string; quantity: number }[];
  openOrders: OpenSupplyOrder[];
  /** all planning periods, chronological (for mapping a date to a period) */
  periods: { id: string; startDate: string }[];
  /**
   * The reorder policy's terminal stock target (safety stock, reorder point,
   * or for Maximum Quantity the maximum).
   * The floor is needed now, so it is claimed first: from on-hand, then the
   * earliest orders. An order holding part of it is never Cancelled, Decreased
   * or Deferred. The floor has no date of its own and never Expedites an order
   * (a reorder point is a trigger to order, not a date stock is due), but
   * demand that on-hand no longer covers once the floor is held can.
   */
  policyFloor: number;
  toleranceDays: number;
  todayDate: string;
  /**
   * The most days an order may land after a need and still cover it
   * (`companySettings.reschedulePullInLimitDays`). An order further away is
   * left on its date for the needs of its own weeks, and the earlier need is
   * new supply's. SAP's rescheduling horizon. Absent or null: no limit.
   *
   * Only when new supply could arrive first: an order landing no later than
   * a new one could (`earliestNewSupplyDate`, and today plus the lead time)
   * is the need's best cover at any distance, and keeps its Expedite.
   */
  pullInLimitDays?: number | null;
  /**
   * The first date a NEW order can arrive (the start of the first week the
   * time fence lets one into). Absent: today plus the lead time.
   */
  earliestNewSupplyDate?: string;
  /**
   * How the item's policy sizes one order (`orderSizingRules`). A Decrease
   * never takes an order below its minimum or off a whole multiple — a Fixed
   * Reorder Quantity order stays a multiple of that quantity. Absent: none.
   */
  orderRules?: Pick<
    ReturnType<typeof orderSizingRules>,
    "minimum" | "multiples"
  >;
  /**
   * The item's lead time in days. An order whose latest start (due date less
   * lead time) has passed is frozen (`isOrderFrozen`): it gets no Expedite,
   * Increase or Decrease. Absent: 0 — only an overdue order is frozen.
   */
  leadTimeDays?: number;
};

/**
 * An order nothing can change in time: its due date less the item's lead
 * time is before today — every overdue order, and one due sooner than a
 * lead time away. It is already being made or shipped, so an Expedite,
 * Increase or Decrease on it cannot be carried out; a shortfall it cannot
 * cover becomes new supply instead. (An Increase on an overdue job sat beside
 * a Make for the same week, and the planner read the two as ordering twice.)
 *
 * A planned order is never frozen: no document exists, nothing is being made
 * or shipped, and planning changes it directly.
 */
export function isOrderFrozen(
  order: Pick<OpenSupplyOrder, "dueDate" | "plannedOrderId">,
  todayDate: string,
  leadTimeDays = 0
): boolean {
  if (order.plannedOrderId) return false;
  return daysBetween(order.dueDate, todayDate) < Math.max(leadTimeDays, 0);
}

/**
 * Days an order lands after it is first needed (negative: before). Both dates
 * count from today at the earliest: an overdue order arrives today, and a need
 * in the current week is needed today, not on the week's start.
 */
function daysLate(
  order: Pick<OpenSupplyOrder, "dueDate">,
  firstNeed: { startDate: string },
  todayDate: string
): number {
  return daysBetween(
    laterDate(order.dueDate, todayDate),
    laterDate(firstNeed.startDate, todayDate)
  );
}

/** The pull-in limit a company's planning starts with. */
export const DEFAULT_PULL_IN_LIMIT_DAYS = 14;

/**
 * A company's pull-in limit from its settings row: its value, null for no
 * limit, the default when the row is missing.
 */
export function pullInLimitOf(
  settings: { reschedulePullInLimitDays: number | null } | undefined
): number | null {
  if (!settings) return DEFAULT_PULL_IN_LIMIT_DAYS;
  const days = settings.reschedulePullInLimitDays;
  return days === null ? null : Math.max(0, Number(days) || 0);
}

/** The pull-in limit as the coverage walk reads it (`pullInLimitDays`). */
type PullIn = {
  limitDays: number;
  todayDate: string;
  /** No new order arrives before this: an order landing by then is kept. */
  earliestNewArrival: string;
};

/**
 * The pull-in limit for the walk, or undefined for no limit. A new order
 * arrives a lead time from today at the earliest, and no sooner than the
 * time fence lets it (`earliestNewSupplyDate`).
 */
function pullInOf(input: {
  pullInLimitDays?: number | null;
  toleranceDays: number;
  todayDate: string;
  leadTimeDays?: number;
  earliestNewSupplyDate?: string;
}): PullIn | undefined {
  if (input.pullInLimitDays === undefined || input.pullInLimitDays === null) {
    return undefined;
  }
  const byLeadTime = addDays(
    input.todayDate,
    Math.max(input.leadTimeDays ?? 0, 0)
  );
  return {
    // A limit under the tolerance would turn away an order the tolerance
    // calls on time: such an order is neither expedited nor replaced.
    limitDays: Math.max(input.pullInLimitDays, input.toleranceDays),
    todayDate: input.todayDate,
    earliestNewArrival: input.earliestNewSupplyDate
      ? laterDate(byLeadTime, input.earliestNewSupplyDate)
      : byLeadTime
  };
}

/**
 * The order lands too far after the need to cover it: more than the limit,
 * and later than a new order could arrive. The need is then new supply's.
 */
function isBeyondPullIn(
  order: OpenSupplyOrder,
  need: { startDate: string },
  pullIn: PullIn
): boolean {
  return (
    daysLate(order, need, pullIn.todayDate) > pullIn.limitDays &&
    daysBetween(order.dueDate, pullIn.earliestNewArrival) > 0
  );
}

type CoverageInput = Pick<
  DeriveChangeActionsInput,
  "onHand" | "demandPeriods" | "openOrders" | "periods" | "policyFloor"
> & {
  /** Absent: an order covers a need at any distance. */
  pullIn?: PullIn;
};

type OrderCoverage = {
  order: OpenSupplyOrder;
  consumed: number;
  holdsFloor: boolean;
  firstNeed: { periodId: string; startDate: string } | null;
};

/**
 * The chronological consumption walk both the change actions and the sizing
 * projection read: the policy floor first (it is needed now), then demand,
 * each drawing down on-hand first, then the earliest open orders. The first
 * requirement an order covers is its need date.
 *
 * With a pull-in limit, an order landing more than the limit after a need
 * does not cover it when a new order could arrive sooner: the walk leaves
 * that shortfall to new supply and the order to the needs of its own weeks.
 * The orders are in date order, so the first one too far away means every
 * later one is too.
 */
function walkOrderCoverage(input: CoverageInput): OrderCoverage[] {
  const { onHand, demandPeriods, openOrders, periods, policyFloor, pullIn } =
    input;

  // An order due after the last planning week is outside what this walk can
  // judge: the demand it was raised for is not loaded (MRP plans further out
  // than the reschedule check looks), so every such order would read as
  // "nothing needs it" and be offered for Cancel. It gets no verdict instead —
  // and is not pulled in to cover an earlier need either.
  const lastPeriod = periods[periods.length - 1];
  const isInsideHorizon = (order: OpenSupplyOrder) =>
    !lastPeriod ||
    daysBetween(order.dueDate, lastPeriod.startDate) < DAYS_PER_PERIOD;

  const orders: OrderCoverage[] = openOrders
    .filter(isInsideHorizon)
    .map((order) => ({
      order,
      consumed: 0,
      holdsFloor: false,
      firstNeed: null
    }))
    .sort((a, b) => daysBetween(a.order.dueDate, b.order.dueDate));

  // Chronological consumption walk: the policy floor first (it is needed now),
  // then demand, each drawing down on-hand first, then the earliest open
  // orders. The first requirement an order covers is its need date.
  let balance = onHand;
  let cursor = 0;
  const cover = (need: { periodId: string; startDate: string } | null) => {
    while (balance < 0 && cursor < orders.length) {
      const state = orders[cursor];
      if (!state) break;
      const available = state.order.quantity - state.consumed;
      if (available <= 0) {
        cursor++;
        continue;
      }
      if (need && pullIn && isBeyondPullIn(state.order, need, pullIn)) {
        // new supply covers what is still short here
        balance = 0;
        break;
      }
      const take = Math.min(available, -balance);
      state.consumed += take;
      balance += take;
      if (!need) state.holdsFloor = true;
      else if (!state.firstNeed) state.firstNeed = need;
      if (state.consumed >= state.order.quantity) cursor++;
    }
  };
  // Covered after the demand walk, the floor took whatever was left: an order
  // that held safety stock was dated by a later demand and offered a Defer,
  // and applying it put stock under the floor until that date.
  balance -= Math.max(policyFloor, 0);
  cover(null);
  for (const demand of demandPeriods) {
    balance -= demand.quantity;
    cover({ periodId: demand.periodId, startDate: demand.startDate });
  }

  return orders;
}

/**
 * The week each open order is first needed in, by its target (PO line or
 * job id) — from the same walk as the change actions. Orders that cover no
 * dated need (unneeded, or holding only the policy floor) are absent.
 */
export function firstNeedPeriodByOrder(
  input: CoverageInput,
  /**
   * With these, a FROZEN order late by more than the tolerance is left out:
   * it gets no Expedite, so it lands when it lands, and the projection must
   * not count it earlier — the need it misses gets new supply.
   */
  frozen?: { toleranceDays: number; todayDate: string; leadTimeDays?: number }
): Map<string, string> {
  const needs = new Map<string, string>();
  for (const { order, firstNeed } of walkOrderCoverage(input)) {
    const ref = supplyTarget(order);
    if (!ref || !firstNeed) continue;
    if (
      frozen &&
      isOrderFrozen(order, frozen.todayDate, frozen.leadTimeDays) &&
      daysLate(order, firstNeed, frozen.todayDate) > frozen.toleranceDays
    ) {
      continue;
    }
    needs.set(ref, firstNeed.periodId);
  }
  return needs;
}

/**
 * SAP-style rescheduling check over one item+location. Claims the policy
 * floor, then walks demand chronologically, against on-hand and then open
 * orders (earliest first) as the balance goes negative; each order's FIRST
 * covered demand dates it, and an order holding the floor is never deferred.
 * Emits at most ONE action per open order:
 *   consumed = 0                        → Cancel
 *   |expected − needed| > tolerance     → Expedite / Defer, where expected is
 *                                          the due date and needed the first
 *                                          need's week start, each no earlier
 *                                          than today
 *   overdue, still required, no action above → Overdue: the planner chases
 *                                          it on the order; never applied. An
 *                                          unreleased document keeps its
 *                                          Release instead
 *   leftover quantity (no date action)  → Decrease, to what the order will
 *                                          hold (`quantityAfterApply`)
 */
export function deriveChangeActions(
  input: DeriveChangeActionsInput
): ChangeCandidate[] {
  const { openOrders, periods, toleranceDays, todayDate } = input;

  if (openOrders.length === 0) return [];

  const periodFor = (dateIso: string): { id: string; startDate: string } =>
    periods[weekIndexOn(periods, dateIso)] ?? { id: "", startDate: dateIso };

  const orders = walkOrderCoverage({ ...input, pullIn: pullInOf(input) });

  const actions: ChangeCandidate[] = [];
  for (const { order, consumed, holdsFloor, firstNeed } of orders) {
    // Planning changes a planned order itself: never a manual action.
    const isPlannedOrder = Boolean(order.plannedOrderId);
    const target = {
      purchaseOrderLineId: order.purchaseOrderLineId ?? null,
      jobId: order.jobId ?? null,
      plannedOrderId: order.plannedOrderId ?? null,
      requiresManualAction: !isPlannedOrder && order.requiresManualAction,
      supplierId: order.supplierId ?? null,
      policyName: null,
      triggerValues: null,
      latestOrderDate: null
    };

    if (consumed <= 0) {
      const period = periodFor(order.dueDate);
      actions.push({
        ...target,
        type: "Cancel",
        periodId: period.id,
        suggestedQuantity: order.quantity,
        suggestedDate: order.dueDate,
        horizonDate: order.dueDate,
        isASAP: false,
        reason: "No remaining requirement for this order"
      });
      continue;
    }

    const frozen = isOrderFrozen(order, todayDate, input.leadTimeDays);

    if (firstNeed) {
      // An overdue order arrives today at the earliest, not on its old due
      // date: measured from that date it read as "early" and was offered a
      // Defer to a date already past. Likewise a need in the current week is
      // needed today, not on the week's start: Apply writes the suggested
      // date onto the order, so an Expedite to a past week start made the
      // order overdue — read as arriving today, days after the week start —
      // and the same Expedite came back every run whenever the tolerance was
      // under a week.
      const needDate = laterDate(firstNeed.startDate, todayDate);
      // gap > 0: the order lands AFTER it is needed
      const gap = daysLate(order, firstNeed, todayDate);
      // Moving a promised date is agreed with the supplier, not applied.
      const dateTarget = {
        ...target,
        requiresManualAction:
          !isPlannedOrder &&
          (target.requiresManualAction || Boolean(order.dateIsPromised))
      };
      // A frozen order cannot be pulled in; the need it misses is planned
      // as new supply (`firstNeedPeriodByOrder` leaves it where it lands).
      if (gap > toleranceDays && frozen) continue;
      if (gap > toleranceDays) {
        actions.push({
          ...dateTarget,
          type: "Expedite",
          periodId: firstNeed.periodId,
          suggestedQuantity: order.quantity,
          suggestedDate: needDate,
          horizonDate: earlierDate(order.dueDate, needDate),
          isASAP: daysBetween(firstNeed.startDate, todayDate) < 0,
          reason: `Needed ${gap} days earlier than its current date`
        });
        continue;
      }
      // An order holding the floor is needed now, whatever demand follows.
      if (gap < -toleranceDays && !holdsFloor) {
        actions.push({
          ...dateTarget,
          type: "Defer",
          periodId: firstNeed.periodId,
          suggestedQuantity: order.quantity,
          suggestedDate: needDate,
          horizonDate: earlierDate(order.dueDate, needDate),
          isASAP: false,
          reason: `Not needed until ${-gap} days after its current date`
        });
        continue;
      }
    }

    // An overdue order that is still required: frozen, so MRP cannot pull it
    // in, and nothing above fired. The planner chases it on the order, so it
    // always requires manual action. A planned order is never frozen and gets
    // an Expedite instead; an unreleased document (`release` set) is not
    // being made or shipped, and its ASAP Release is the action. The reason
    // names no day count: a count changes daily and would rewrite the row
    // every run.
    if (
      !isPlannedOrder &&
      !order.release &&
      daysBetween(order.dueDate, todayDate) < 0
    ) {
      const period = periodFor(order.dueDate);
      actions.push({
        ...target,
        type: "Overdue",
        periodId: period.id,
        suggestedQuantity: order.quantity,
        suggestedDate: order.dueDate,
        horizonDate: order.dueDate,
        isASAP: true,
        requiresManualAction: true,
        reason: "Overdue and still required"
      });
      continue;
    }

    // Round at the compare: `consumed` is a running float sum, so the raw
    // difference can be ~1e-16 for an order that is fully required.
    // Nor can a frozen order be cut back.
    if (frozen) continue;
    const required = round(consumed);
    // What the order holds once decreased — no less than the policy's
    // minimum, on its whole multiples, and a PO line in whole purchase
    // units — so an order already at that quantity is left alone.
    const decreasedTo = quantityAfterApply(
      order,
      input.orderRules
        ? reducedOrderQuantity(required, order.quantity, input.orderRules)
        : required
    );
    if (round(order.quantity - decreasedTo) > 0) {
      const period = periodFor(order.dueDate);
      actions.push({
        ...target,
        type: "Decrease",
        periodId: period.id,
        suggestedQuantity: decreasedTo,
        suggestedDate: order.dueDate,
        horizonDate: order.dueDate,
        isASAP: false,
        reason: `Only ${required} of ${order.quantity} is required`
      });
    }
  }

  return actions;
}

/**
 * The stock projection as if every open order arrived when it is needed: an
 * expedited order's quantity counts from the week it is needed instead of the
 * week it lands — and so does an order that is late by no more than the
 * reschedule tolerance, which gets no Expedite (`firstNeedPeriods`).
 *
 * New-supply sizing reads this projection. Sized on the raw one, a shortage an
 * Expedite already covers also got an Order (or Make) for the same week, and
 * applying both doubled that week's supply and left the order's old week short.
 * An order a few days late was the same case without the Expedite: a need of
 * 100 this week and a PO of 100 landing next Sunday read as short by 100 this
 * week, so sizing ordered 100 more — folded into "Increase from 100 to 200"
 * on that very PO, and a Decrease back on the next run.
 * Only Expedite moves supply EARLIER; Defer, Cancel and Decrease take away
 * supply nothing needs, so they cannot open a shortage and are not applied.
 *
 * `projections[i]` is the projected on-hand at the end of `periods[i]`. An order
 * dated before the first week counts in it (as MRP books overdue supply); one
 * dated after the last week is outside the projection.
 */
export function projectionsWithExpedites(args: {
  projections: number[];
  periods: { id: string; startDate: string }[];
  changeActions: Pick<
    ChangeCandidate,
    "type" | "periodId" | "purchaseOrderLineId" | "jobId" | "plannedOrderId"
  >[];
  openOrders: OpenSupplyOrder[];
  /** The week each order is first needed in (`firstNeedPeriodByOrder`). */
  firstNeedPeriods?: Map<string, string>;
}): number[] {
  const { projections, periods, changeActions, openOrders } = args;
  const adjusted = [...projections];

  // past the last week: after every week of the projection
  const weekOf = (dateIso: string): number =>
    weekIndexInHorizon(periods, dateIso) ?? periods.length;

  // Each order moves once, to the week it is needed. An Expedite names that
  // week itself; the walk's first need covers the rest.
  const needPeriodByOrder = new Map<string, string>();
  for (const action of changeActions) {
    if (action.type !== "Expedite") continue;
    const target = supplyTarget(action);
    if (target) needPeriodByOrder.set(target, action.periodId);
  }
  for (const [target, periodId] of args.firstNeedPeriods ?? []) {
    if (!needPeriodByOrder.has(target)) needPeriodByOrder.set(target, periodId);
  }

  for (const [target, periodId] of needPeriodByOrder) {
    const order = openOrders.find((o) => supplyTarget(o) === target);
    const needIndex = periods.findIndex((p) => p.id === periodId);
    if (!order || needIndex < 0) continue;

    // an order landing in or before its need week moves nothing
    const landIndex = Math.min(weekOf(order.dueDate), adjusted.length);
    for (let i = needIndex; i < landIndex; i++) {
      adjusted[i] = (adjusted[i] ?? 0) + order.quantity;
    }
  }
  return adjusted;
}

/**
 * Fold a new-supply suggestion into an existing open order landing in the same
 * window: instead of "create another order" AND leaving the existing one
 * unchanged, emit ONE Increase on that order (to existing + suggested). Only
 * orders that received no other action are eligible — one action per target.
 */
export function convertOrdersToIncreases(args: {
  sizingCandidates: ChangeCandidate[];
  openOrders: OpenSupplyOrder[];
  changeActions: ChangeCandidate[];
  toleranceDays: number;
  todayDate: string;
  /**
   * The most one order may hold (`orderSizingRules(...).maximum`: the batch
   * size, the fixed reorder quantity, the maximum order quantity). A
   * suggestion is folded only into an order it fits; otherwise it stays a new
   * order. 0 or absent: no limit.
   */
  maximumPerOrder?: number;
  /** The item's lead time: a frozen order (`isOrderFrozen`) is never increased. */
  leadTimeDays?: number;
}): ChangeCandidate[] {
  const { sizingCandidates, openOrders, changeActions, toleranceDays } = args;
  const maximumPerOrder = args.maximumPerOrder ?? 0;
  // Both dates as the day they mean: an overdue order lands today, and a
  // suggestion for the current week (dated its start) is needed today — so
  // an order an Expedite moved to today still matches this week's shortfall.
  const asOfToday = (dateIso: string) => laterDate(dateIso, args.todayDate);

  const targeted = new Set(changeActions.map((a) => supplyTarget(a) ?? ""));
  const used = new Set<string>();

  return sizingCandidates.map((candidate) => {
    if (candidate.type !== "Order" && candidate.type !== "Make") {
      return candidate;
    }
    const match = openOrders.find((order) => {
      const ref = supplyTarget(order) ?? "";
      if (!ref || targeted.has(ref) || used.has(ref)) return false;
      // An Order folds only into a PO line or a Buy planned order, a Make
      // only into a job or a Make planned order.
      const isBuy = order.plannedOrderId
        ? order.orderType === "Buy"
        : Boolean(order.purchaseOrderLineId);
      const isMake = order.plannedOrderId
        ? order.orderType === "Make"
        : Boolean(order.jobId);
      if (candidate.type === "Order" && !isBuy) return false;
      if (candidate.type === "Make" && !isMake) return false;
      if (isOrderFrozen(order, args.todayDate, args.leadTimeDays)) return false;
      // Growing an order past what one order holds (a batch, a fixed
      // reorder quantity, the maximum order quantity) breaks the rule it was
      // sized by, so the suggestion stays a new order of its own.
      if (
        maximumPerOrder > 0 &&
        round(
          quantityAfterApply(
            order,
            order.quantity + candidate.suggestedQuantity
          )
        ) > maximumPerOrder
      ) {
        return false;
      }
      return (
        Math.abs(
          daysBetween(
            asOfToday(order.dueDate),
            asOfToday(candidate.suggestedDate)
          )
        ) <= toleranceDays
      );
    });
    if (!match) return candidate;
    // What the order holds once increased — a PO line in whole purchase
    // units — so the next run reads exactly what Apply wrote.
    const increasedTo = quantityAfterApply(
      match,
      match.quantity + candidate.suggestedQuantity
    );
    if (round(increasedTo - match.quantity) <= 0) return candidate;
    used.add(supplyTarget(match) ?? "");
    return {
      ...candidate,
      type: "Increase",
      purchaseOrderLineId: match.purchaseOrderLineId ?? null,
      jobId: match.jobId ?? null,
      plannedOrderId: match.plannedOrderId ?? null,
      // planning changes a planned order itself
      requiresManualAction: !match.plannedOrderId && match.requiresManualAction,
      // the line's own supplier — the candidate carries the item's preferred
      // one, which need not be who this PO is with
      supplierId: match.supplierId ?? null,
      horizonDate: earlierDate(match.dueDate, candidate.suggestedDate),
      suggestedQuantity: increasedTo,
      reason: `Increase from ${match.quantity} to cover a shortfall of ${round(candidate.suggestedQuantity)}`
    };
  });
}

function policyFloorFor(row: {
  reorderingPolicy: string;
  demandAccumulationSafetyStock: number;
  reorderPoint: number;
  maximumInventoryQuantity: number;
  supersessionMode: string | null;
  minimumReserveQuantity: number;
}): number {
  if (row.supersessionMode === "Stock Only") {
    return Number(row.minimumReserveQuantity) || 0;
  }
  switch (row.reorderingPolicy) {
    case "Demand-Based Reorder":
      return Number(row.demandAccumulationSafetyStock) || 0;
    case "Fixed Reorder Quantity":
      return Number(row.reorderPoint) || 0;
    // Maximum Quantity orders up to the maximum, so every order up to it is
    // wanted: holding only the reorder point offered the rest for Cancel.
    case "Maximum Quantity":
      return Math.max(
        Number(row.reorderPoint) || 0,
        Number(row.maximumInventoryQuantity) || 0
      );
    default:
      return 0;
  }
}

/**
 * The reorder policy fields the sizing reads: the RPC row's columns, or the
 * engine's own copy of `itemPlanning` and `itemReplenishment`, each through
 * `planningPolicyRowOf`.
 */
export type PlanningPolicyRow = {
  reorderingPolicy: string;
  reorderPoint: number;
  reorderQuantity: number;
  minimumOrderQuantity: number;
  maximumOrderQuantity: number;
  orderMultiple: number;
  lotSize: number;
  maximumInventoryQuantity: number;
  demandAccumulationPeriod: number;
  demandAccumulationSafetyStock: number;
  leadTime: number;
};

type NullableNumber = number | string | null | undefined;

/**
 * The policy fields as the sizing reads them, from a planning RPC row or the
 * engine's own read of `itemPlanning` and `itemReplenishment`, neither of
 * which COALESCEs them: a null (or unreadable) value is 0, and a null
 * accumulation period is one week.
 */
export function planningPolicyRowOf(row: {
  reorderingPolicy: string;
  reorderPoint: NullableNumber;
  reorderQuantity: NullableNumber;
  minimumOrderQuantity: NullableNumber;
  maximumOrderQuantity: NullableNumber;
  orderMultiple: NullableNumber;
  lotSize: NullableNumber;
  maximumInventoryQuantity: NullableNumber;
  demandAccumulationPeriod: NullableNumber;
  demandAccumulationSafetyStock: NullableNumber;
  leadTime: NullableNumber;
}): PlanningPolicyRow {
  return {
    reorderingPolicy: row.reorderingPolicy,
    reorderPoint: Number(row.reorderPoint) || 0,
    reorderQuantity: Number(row.reorderQuantity) || 0,
    minimumOrderQuantity: Number(row.minimumOrderQuantity) || 0,
    maximumOrderQuantity: Number(row.maximumOrderQuantity) || 0,
    orderMultiple: Number(row.orderMultiple) || 0,
    lotSize: Number(row.lotSize) || 0,
    maximumInventoryQuantity: Number(row.maximumInventoryQuantity) || 0,
    demandAccumulationPeriod: Number(row.demandAccumulationPeriod) || 1,
    demandAccumulationSafetyStock:
      Number(row.demandAccumulationSafetyStock) || 0,
    leadTime: Number(row.leadTime) || 0
  };
}

export type RowSizingInput = {
  kind: "Order" | "Make";
  /** A project segment is lot-for-lot: no reorder point, safety stock or Stock Only reserve. */
  isProjectSegment: boolean;
  supersessionMode: string | null;
  /** The RPC's shortfall; read only for a Stock Only item. */
  quantityToOrder: number;
  minimumReserveQuantity: number;
  quantityOnHand: number;
  /** Nettable on-hand of the item in the segment. */
  onHand: number;
  /** What a project segment takes from common stock, per period. A common row ignores it. */
  draws: { periodId: string; quantity: number }[];
  /** This run's weeks, current first. */
  periods: { id: string; startDate: string }[];
  /** Cumulative projected stock at the end of each period, before draws. */
  projections: number[];
  /** Demand of the item in the segment, by period id. */
  demandByPeriod: Map<string, number>;
  /** Open PO lines or jobs of the item in the segment. */
  openOrders: OpenSupplyOrder[];
  policy: PlanningPolicyRow;
  preferredSupplierId: string | null;
  toleranceDays: number;
  todayDate: string;
  /** `DeriveChangeActionsInput.pullInLimitDays`. */
  pullInLimitDays?: number | null;
  /**
   * The first period a NEW order can arrive in (a planning time fence). Each
   * earlier period is sized on the stock it will have then: a shortfall no
   * new order can reach is not ordered again. Unset, every period is sized
   * as it stands.
   */
  earliestNewSupplyIndex?: number;
  /**
   * The first date a NEW order can arrive (the fence end plus the lead
   * time). The pull-in limit keeps an order landing by then: it is the
   * need's best cover. Unset: the start of `earliestNewSupplyIndex`'s week.
   */
  earliestNewSupplyDate?: string;
};

export type RowSizingResult = {
  /** Expedite, Defer, Cancel and Decrease on the open orders. */
  changeActions: ChangeCandidate[];
  /** Order / Make, and the Increase each one folded into an open order. */
  newSupply: ChangeCandidate[];
};

/** The draws summed per period, positive draws only. */
export function drawsByPeriod(
  draws: { periodId: string; quantity: number }[]
): Map<string, number> {
  const drawByPeriod = new Map<string, number>();
  for (const draw of draws) {
    if (draw.quantity <= 0) continue;
    drawByPeriod.set(
      draw.periodId,
      (drawByPeriod.get(draw.periodId) ?? 0) + draw.quantity
    );
  }
  return drawByPeriod;
}

/**
 * The projection as new supply can change it: a period before
 * `earliestIndex` reads no lower than `earliestIndex` itself, the first
 * period a new order can reach. A shortfall that is gone by then needs no
 * order; one that lasts is ordered once, in the first period it shows.
 */
function sizedFrom(projections: number[], earliestIndex?: number): number[] {
  if (!earliestIndex || earliestIndex <= 0) return projections;
  const last = Math.min(earliestIndex, projections.length - 1);
  const reachable = projections[last] ?? 0;
  return projections.map((value, i) =>
    i < last ? Math.max(value, reachable) : value
  );
}

/**
 * The change actions on a row's open orders and the new supply its projection
 * needs. A draw counts as the segment's own stock from its period on, so a
 * project segment's Order or Make covers only the remainder.
 */
export function sizeRowSupply(input: RowSizingInput): RowSizingResult {
  const {
    kind,
    isProjectSegment,
    periods,
    demandByPeriod,
    openOrders,
    policy,
    toleranceDays,
    todayDate
  } = input;

  const drawByPeriod = drawsByPeriod(isProjectSegment ? input.draws : []);
  const drawTotal = [...drawByPeriod.values()].reduce((a, b) => a + b, 0);

  // change actions against real open documents
  const demandPeriods = periods
    .filter((p) => (demandByPeriod.get(p.id) ?? 0) > 0)
    .map((p) => ({
      periodId: p.id,
      startDate: p.startDate,
      quantity: demandByPeriod.get(p.id) ?? 0
    }));

  const earliestNewSupplyDate =
    input.earliestNewSupplyDate ??
    (input.earliestNewSupplyIndex !== undefined
      ? periods[input.earliestNewSupplyIndex]?.startDate
      : undefined);
  const coverageInput: CoverageInput = {
    pullIn: pullInOf({
      ...input,
      leadTimeDays: Number(policy.leadTime) || 0,
      earliestNewSupplyDate
    }),
    onHand: input.onHand + drawTotal,
    demandPeriods,
    openOrders,
    periods,
    policyFloor: isProjectSegment
      ? 0
      : policyFloorFor({
          ...policy,
          supersessionMode: input.supersessionMode,
          minimumReserveQuantity: input.minimumReserveQuantity
        })
  };
  const { leadTime } = policy;
  // lot-for-lot in a project segment: one order per short week, sized to the
  // shortfall
  const sizingPolicy = isProjectSegment
    ? "Demand-Based Reorder"
    : policy.reorderingPolicy;
  const sizingParams = isProjectSegment
    ? {
        reorderPoint: 0,
        reorderQuantity: 0,
        minimumOrderQuantity: 0,
        maximumOrderQuantity: 0,
        orderMultiple: 0,
        lotSize: 0,
        maximumInventoryQuantity: 0,
        demandAccumulationPeriod: 1,
        demandAccumulationSafetyStock: 0,
        leadTime
      }
    : {
        reorderPoint: policy.reorderPoint,
        reorderQuantity: policy.reorderQuantity,
        minimumOrderQuantity: policy.minimumOrderQuantity,
        maximumOrderQuantity: policy.maximumOrderQuantity,
        orderMultiple: policy.orderMultiple,
        lotSize: policy.lotSize,
        maximumInventoryQuantity: policy.maximumInventoryQuantity,
        demandAccumulationPeriod: policy.demandAccumulationPeriod,
        demandAccumulationSafetyStock: policy.demandAccumulationSafetyStock,
        leadTime
      };
  const orderRules = orderSizingRules(
    !isProjectSegment && input.supersessionMode === "Stock Only"
      ? "Stock Only"
      : sizingPolicy,
    sizingParams
  );
  const changeActions = deriveChangeActions({
    ...coverageInput,
    toleranceDays,
    todayDate,
    pullInLimitDays: input.pullInLimitDays,
    earliestNewSupplyDate,
    orderRules,
    leadTimeDays: leadTime
  });

  // new-supply suggestions from the shared sizing (same math as the grid),
  // sized on the projection with every open order counted from the week
  // it is needed: every Expedite above done, and an order late within the
  // tolerance counted as on time, as the reschedule check judged it
  let sizing: ChangeCandidate[] = [];
  if (!isProjectSegment && input.supersessionMode === "Stock Only") {
    const shortfall = Math.max(0, Number(input.quantityToOrder) || 0);
    const firstPeriod = periods[0];
    if (shortfall > 0 && firstPeriod) {
      const startDate = parseDate(firstPeriod.startDate)
        .subtract({ days: leadTime })
        .toString();
      sizing = [
        {
          type: kind,
          periodId: firstPeriod.id,
          suggestedQuantity: shortfall,
          suggestedDate: firstPeriod.startDate,
          horizonDate: firstPeriod.startDate,
          latestOrderDate: startDate,
          isASAP: daysBetween(startDate, todayDate) < 0,
          purchaseOrderLineId: null,
          jobId: null,
          plannedOrderId: null,
          requiresManualAction: false,
          supplierId: kind === "Order" ? input.preferredSupplierId : null,
          policyName: "Stock Only",
          reason: "Below the minimum reserve for a superseded item",
          triggerValues: {
            projectedStock: Number(input.quantityOnHand) || 0,
            reorderPoint: Number(input.minimumReserveQuantity) || 0,
            leadTime
          }
        }
      ];
    }
  } else {
    // A draw is the segment's stock from its period on.
    let drawn = 0;
    const projected = periods.map((p, i) => {
      drawn += drawByPeriod.get(p.id) ?? 0;
      return (input.projections[i] ?? 0) + drawn;
    });
    const projections = sizedFrom(
      projectionsWithExpedites({
        projections: projected,
        periods,
        changeActions,
        openOrders,
        firstNeedPeriods: firstNeedPeriodByOrder(coverageInput, {
          toleranceDays,
          todayDate,
          leadTimeDays: leadTime
        })
      }),
      input.earliestNewSupplyIndex
    );
    sizing = computePlanningOrders({
      reorderingPolicy: sizingPolicy,
      periods,
      projections,
      todayDate,
      params: sizingParams
    }).map((order) => ({
      type: kind,
      periodId: order.periodId,
      suggestedQuantity: order.quantity,
      suggestedDate: order.dueDate,
      horizonDate: order.dueDate,
      latestOrderDate: order.startDate,
      isASAP: order.isASAP,
      purchaseOrderLineId: null,
      jobId: null,
      plannedOrderId: null,
      requiresManualAction: false,
      supplierId: kind === "Order" ? input.preferredSupplierId : null,
      policyName: isProjectSegment ? "Lot-for-Lot" : order.policyName,
      reason: null,
      triggerValues: isProjectSegment
        ? {
            projectedStock: order.triggerValues.projectedStock,
            leadTime
          }
        : order.triggerValues
    }));
  }

  const newSupply = convertOrdersToIncreases({
    sizingCandidates: sizing,
    openOrders,
    changeActions,
    toleranceDays,
    todayDate,
    maximumPerOrder: orderRules.maximum,
    leadTimeDays: leadTime
  });

  return { changeActions, newSupply };
}
