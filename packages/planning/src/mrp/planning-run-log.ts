// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The MRP run log: one `planningRun` row per run per company, written once
// at the end of the run for every outcome, in its own small transaction.

import type { DB } from "@carbon/database/client";
import { type Kysely, sql } from "kysely";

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
 * for a Succeeded run; NULL for a run that saved nothing).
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
};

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
 * Inserts the run's row and, in the same transaction, deletes the company's
 * rows beyond the newest PLANNING_RUN_RETENTION by `startedAt`. Never call it
 * inside the plan transaction: the row must outlive a rolled-back plan.
 * @throws on a failed write; the caller decides whether that masks anything.
 */
export async function writePlanningRun(
  db: Kysely<DB>,
  row: PlanningRunRow
): Promise<void> {
  await db.transaction().execute(async (trx) => {
    await trx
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
        // the worklist as the run leaves it; a run that saved nothing left
        // it as it was, which is not "zero open"
        openActionCount:
          row.status === "Succeeded"
            ? sql<number>`(SELECT count(*)::int FROM "planningAction" WHERE "companyId" = ${row.companyId} AND "status" = 'Open')`
            : null,
        errorMessage: row.errorMessage,
        createdBy: row.createdBy
      })
      .execute();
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
