// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The MRP run log: one `planningRun` row per run per company, written once
// at the end of the run for every outcome, in its own small transaction.

import type { DB } from "@carbon/database/client";
import { type Kysely, sql } from "kysely";
import type {
  PlannedOrderChange,
  PlannedOrderWriteCounts
} from "./planned-order-write.ts";
import type { PlanningActionChange } from "./planning-action-write.ts";

/** What started an MRP run. */
export const PLANNING_RUN_TRIGGERS = [
  "Cron",
  "Manual",
  "Replan",
  "Document"
] as const;
export type PlanningRunTrigger = (typeof PLANNING_RUN_TRIGGERS)[number];

/** How many rows the log keeps per company. The write prunes the rest. */
export const PLANNING_RUN_RETENTION = 200;

/**
 * How many planned-order changes (`planningRunChange`), and how many action
 * changes (`planningRunActionChange`), one run's row keeps. A run past it
 * keeps the first ones; its counts stay exact.
 */
export const PLANNING_RUN_CHANGE_LIMIT = 1000;

export type PlanningRunStatus = "Succeeded" | "Skipped" | "Failed";

/** The counters of one run. All 0 on a Skipped or Failed run. */
export type PlanningRunCounts = {
  /** Distinct items across the plan's forecasts and planned orders. */
  itemCount: number;
  plannedOrdersCreated: number;
  plannedOrdersUpdated: number;
  plannedOrdersDeleted: number;
  planningActionsCreated: number;
  planningActionsUpdated: number;
  planningActionsDeleted: number;
};

export const ZERO_PLANNING_RUN_COUNTS: PlanningRunCounts = {
  itemCount: 0,
  plannedOrdersCreated: 0,
  plannedOrdersUpdated: 0,
  plannedOrdersDeleted: 0,
  planningActionsCreated: 0,
  planningActionsUpdated: 0,
  planningActionsDeleted: 0
};

/**
 * One run's log row. `completedAt` and `openActionCount` are not here: the
 * write sets them from the database (now(), and the company's Open actions
 * when `worklistSaved`; NULL otherwise).
 */
export type PlanningRunRow = PlanningRunCounts & {
  companyId: string;
  createdBy: string;
  trigger: PlanningRunTrigger;
  triggerReason: string | null;
  status: PlanningRunStatus;
  /** `databaseNow` text, read before any other work of the run. */
  startedAt: string;
  errorMessage: string | null;
  /** The planned orders the run changed; the write keeps the first PLANNING_RUN_CHANGE_LIMIT. */
  plannedOrderChanges: PlannedOrderChange[];
  /** The actions the run changed, routine updates last; the write keeps the first PLANNING_RUN_CHANGE_LIMIT. */
  planningActionChanges: PlanningActionChange[];
  /**
   * Whether this run's own worklist write committed. A Skipped or Failed run
   * did not write one; nor did a Succeeded run whose planned orders saved
   * but whose worklist a newer run had already written. Only a run that
   * wrote the worklist counts the Open actions it leaves behind.
   */
  worklistSaved: boolean;
};

/** The outcome fields of a run's log row: what `runMrp` adds to the trigger. */
export type PlanningRunOutcome = PlanningRunCounts & {
  status: PlanningRunStatus;
  errorMessage: string | null;
  worklistSaved: boolean;
  plannedOrderChanges: PlannedOrderChange[];
  planningActionChanges: PlanningActionChange[];
};

/** The counts of a run's planning-action diff, and its rows. */
export type PlanningActionWriteCounts = {
  inserted: number;
  updated: number;
  deleted: number;
  changes: PlanningActionChange[];
};

/** What the retry loop reports; `actions` is null when `worklistSaved` is false. */
export type PlanningRunAttempt =
  | { skipped: true }
  | {
      skipped: false;
      itemCount: number;
      /** Summed over every attempt: what the run changed in the database. */
      plannedOrders: PlannedOrderWrites;
      actions: PlanningActionWriteCounts | null;
    };

/** What one or more attempts' planned-order writes did: counts and rows. */
export type PlannedOrderWrites = PlannedOrderWriteCounts & {
  changes: PlannedOrderChange[];
};

export const NO_PLANNED_ORDER_WRITES: PlannedOrderWrites = {
  created: 0,
  updated: 0,
  deleted: 0,
  changes: []
};

/**
 * Two attempts' planned-order writes together: the counts summed, the
 * changes of the earlier attempt first. Each attempt committed its own.
 */
export function addPlannedOrderWrites(
  a: PlannedOrderWrites,
  b: PlannedOrderWrites
): PlannedOrderWrites {
  return {
    created: a.created + b.created,
    updated: a.updated + b.updated,
    deleted: a.deleted + b.deleted,
    changes: a.changes.concat(b.changes)
  };
}

/** The log row's outcome for what the run's attempts reported. */
export function planningRunOutcome(
  attempt: PlanningRunAttempt
): PlanningRunOutcome {
  if (attempt.skipped) {
    return {
      ...ZERO_PLANNING_RUN_COUNTS,
      status: "Skipped",
      errorMessage: null,
      worklistSaved: false,
      plannedOrderChanges: [],
      planningActionChanges: []
    };
  }
  return {
    status: "Succeeded",
    errorMessage: null,
    worklistSaved: attempt.actions !== null,
    plannedOrderChanges: attempt.plannedOrders.changes,
    planningActionChanges: attempt.actions?.changes ?? [],
    itemCount: attempt.itemCount,
    plannedOrdersCreated: attempt.plannedOrders.created,
    plannedOrdersUpdated: attempt.plannedOrders.updated,
    plannedOrdersDeleted: attempt.plannedOrders.deleted,
    planningActionsCreated: attempt.actions?.inserted ?? 0,
    planningActionsUpdated: attempt.actions?.updated ?? 0,
    planningActionsDeleted: attempt.actions?.deleted ?? 0
  };
}

/** The log row's outcome for a run that threw. */
export function failedPlanningRunOutcome(err: unknown): PlanningRunOutcome {
  return {
    ...ZERO_PLANNING_RUN_COUNTS,
    status: "Failed",
    errorMessage: errorMessageOf(err),
    worklistSaved: false,
    plannedOrderChanges: [],
    planningActionChanges: []
  };
}

/** Distinct `itemId`s across the plan's forecasts and planned orders. */
export function countPlanItems(plan: {
  demandForecastUpserts: { itemId: string }[];
  plannedOrders: { itemId: string }[];
}): number {
  const ids = new Set<string>();
  for (const row of plan.demandForecastUpserts) ids.add(row.itemId);
  for (const order of plan.plannedOrders) ids.add(order.itemId);
  return ids.size;
}

/** The text the log keeps for a failure: an Error's message, else its string form. */
export function errorMessageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * Inserts the run's row and the first PLANNING_RUN_CHANGE_LIMIT of its
 * planned-order changes and of its action changes, then, in the same transaction, deletes the company's
 * rows beyond the newest PLANNING_RUN_RETENTION by `startedAt` (their changes
 * go with them). Never call it inside the plan transaction: the row must
 * outlive a rolled-back plan.
 * @throws on a failed write; the caller decides whether that masks anything.
 */
const CHANGE_BATCH_SIZE = 500;

export async function writePlanningRun(
  db: Kysely<DB>,
  row: PlanningRunRow
): Promise<void> {
  await db.transaction().execute(async (trx) => {
    const run = await trx
      .insertInto("planningRun")
      .values({
        companyId: row.companyId,
        trigger: row.trigger,
        triggerReason: row.triggerReason,
        status: row.status,
        startedAt: row.startedAt,
        completedAt: sql<string>`now()`,
        itemCount: row.itemCount,
        plannedOrdersCreated: row.plannedOrdersCreated,
        plannedOrdersUpdated: row.plannedOrdersUpdated,
        plannedOrdersDeleted: row.plannedOrdersDeleted,
        planningActionsCreated: row.planningActionsCreated,
        planningActionsUpdated: row.planningActionsUpdated,
        planningActionsDeleted: row.planningActionsDeleted,
        // the worklist as this run left it; a run that did not write the
        // worklist left it as it was, which is not "zero open"
        openActionCount: row.worklistSaved
          ? sql<number>`(SELECT count(*)::int FROM "planningAction" WHERE "companyId" = ${row.companyId} AND "status" = 'Open')`
          : null,
        errorMessage: row.errorMessage,
        createdBy: row.createdBy
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    const changes = row.plannedOrderChanges.slice(0, PLANNING_RUN_CHANGE_LIMIT);
    for (let i = 0; i < changes.length; i += CHANGE_BATCH_SIZE) {
      await trx
        .insertInto("planningRunChange")
        .values(
          changes.slice(i, i + CHANGE_BATCH_SIZE).map((change) => ({
            ...change,
            companyId: row.companyId,
            planningRunId: run.id,
            createdBy: row.createdBy
          }))
        )
        .execute();
    }
    const actionChanges = row.planningActionChanges.slice(
      0,
      PLANNING_RUN_CHANGE_LIMIT
    );
    for (let i = 0; i < actionChanges.length; i += CHANGE_BATCH_SIZE) {
      await trx
        .insertInto("planningRunActionChange")
        .values(
          actionChanges.slice(i, i + CHANGE_BATCH_SIZE).map((change) => ({
            ...change,
            fieldChanges: change.fieldChanges
              ? JSON.stringify(change.fieldChanges)
              : null,
            companyId: row.companyId,
            planningRunId: run.id,
            createdBy: row.createdBy
          }))
        )
        .execute();
    }
    await trx
      .deleteFrom("planningRun")
      .where("companyId", "=", row.companyId)
      .where("id", "in", (eb) =>
        eb
          .selectFrom("planningRun")
          .select("id")
          .where("companyId", "=", row.companyId)
          .orderBy("startedAt", "desc")
          .orderBy("id", "desc")
          .offset(PLANNING_RUN_RETENTION)
      )
      .execute();
  });
}
