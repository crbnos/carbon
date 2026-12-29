// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The MRP run log: one `planningRun` row per run per company, written once
// at the end of the run for every outcome, in its own small transaction.

import { lockInTransaction } from "@carbon/database/advisory-lock";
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

/**
 * The counters of one run: what it committed. A Skipped or Failed run counts
 * the planned orders an earlier attempt committed (an attempt's plan commits
 * before its worklist), so its counts are not noise; it counts no actions
 * but those its deleted planned orders took with them.
 */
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
 * One run's log row. `completedAt` is not here: the write sets it from the
 * database clock.
 */
export type PlanningRunRow = PlanningRunCounts & {
  companyId: string;
  createdBy: string;
  trigger: PlanningRunTrigger;
  triggerReason: string | null;
  status: PlanningRunStatus;
  /**
   * `databaseNow` text, read before any other work of the run; null when that
   * read failed, and the write then takes the database's clock instead.
   */
  startedAt: string | null;
  errorMessage: string | null;
  /** The planned orders the run changed; the write keeps the first PLANNING_RUN_CHANGE_LIMIT. */
  plannedOrderChanges: PlannedOrderChange[];
  /** The actions the run changed, routine updates last; the write keeps the first PLANNING_RUN_CHANGE_LIMIT. */
  planningActionChanges: PlanningActionChange[];
  /**
   * The company's Open actions as this run's worklist write left them,
   * counted in that write's own transaction. Null when the run wrote no
   * worklist: a Skipped or Failed run, or a Succeeded one whose worklist a
   * newer run had already written. It left the worklist as it was, which is
   * not "zero open".
   */
  openActionCount: number | null;
};

/** The outcome fields of a run's log row: what `runMrp` adds to the trigger. */
export type PlanningRunOutcome = PlanningRunCounts & {
  status: PlanningRunStatus;
  errorMessage: string | null;
  openActionCount: number | null;
  plannedOrderChanges: PlannedOrderChange[];
  planningActionChanges: PlanningActionChange[];
};

/** The counts of a run's planning-action diff, and its rows. */
export type PlanningActionWriteCounts = {
  inserted: number;
  updated: number;
  deleted: number;
  changes: PlanningActionChange[];
  /** The company's Open actions after the write, in its transaction. */
  openActionCount: number;
};

/** What the retry loop reports; `actions` is null when the run wrote no worklist. */
export type PlanningRunAttempt =
  | {
      skipped: true;
      /** What earlier attempts committed before a newer run saved first. */
      itemCount: number;
      plannedOrders: PlannedOrderWrites;
    }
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
  /**
   * The actions that went with the planned orders the write deleted: the
   * foreign key cascades, so the worklist's own diff never sees them.
   */
  cascadedActionChanges: PlanningActionChange[];
};

export const NO_PLANNED_ORDER_WRITES: PlannedOrderWrites = {
  created: 0,
  updated: 0,
  deleted: 0,
  changes: [],
  cascadedActionChanges: []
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
    changes: a.changes.concat(b.changes),
    cascadedActionChanges: a.cascadedActionChanges.concat(
      b.cascadedActionChanges
    )
  };
}

/**
 * The run's action changes: the worklist diff's, with the actions the
 * planned-order write deleted by cascade among its deletions, routine
 * updates still last.
 */
function runActionChanges(
  plannedOrders: PlannedOrderWrites,
  actions: PlanningActionWriteCounts | null
): PlanningActionChange[] {
  const written = actions?.changes ?? [];
  return [
    ...written.filter((change) => !change.routine),
    ...plannedOrders.cascadedActionChanges,
    ...written.filter((change) => change.routine)
  ];
}

/** The counts and rows of what a run committed: its plan, and its worklist when it wrote one. */
function committedOutcome(args: {
  itemCount: number;
  plannedOrders: PlannedOrderWrites;
  actions: PlanningActionWriteCounts | null;
}) {
  const { itemCount, plannedOrders, actions } = args;
  return {
    openActionCount: actions?.openActionCount ?? null,
    plannedOrderChanges: plannedOrders.changes,
    planningActionChanges: runActionChanges(plannedOrders, actions),
    itemCount,
    plannedOrdersCreated: plannedOrders.created,
    plannedOrdersUpdated: plannedOrders.updated,
    plannedOrdersDeleted: plannedOrders.deleted,
    planningActionsCreated: actions?.inserted ?? 0,
    planningActionsUpdated: actions?.updated ?? 0,
    planningActionsDeleted:
      (actions?.deleted ?? 0) + plannedOrders.cascadedActionChanges.length
  };
}

/** The log row's outcome for what the run's attempts reported. */
export function planningRunOutcome(
  attempt: PlanningRunAttempt
): PlanningRunOutcome {
  if (attempt.skipped) {
    // an earlier attempt's plan may have committed before a newer run saved;
    // for an order it deleted, this row is the only record
    return {
      status: "Skipped",
      errorMessage: null,
      ...committedOutcome({ ...attempt, actions: null })
    };
  }
  return {
    status: "Succeeded",
    errorMessage: null,
    ...committedOutcome(attempt)
  };
}

/**
 * The log row's outcome for a run that threw. An attempt's plan commits
 * before its worklist is written, so a run can fail after it changed
 * planned orders: `committed` holds what its attempts committed, and the
 * row says so. A plan that rolled back is not in it.
 */
export function failedPlanningRunOutcome(
  err: unknown,
  committed: { itemCount: number; plannedOrders: PlannedOrderWrites } = {
    itemCount: 0,
    plannedOrders: NO_PLANNED_ORDER_WRITES
  }
): PlanningRunOutcome {
  return {
    status: "Failed",
    errorMessage: errorMessageOf(err),
    ...committedOutcome({ ...committed, actions: null })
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

/**
 * The text the log keeps for a failure: an Error's message, a plain object's
 * string `message` (a PostgREST error the run threw as it came), else its
 * string form.
 */
export function errorMessageOf(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (
    typeof err === "object" &&
    err !== null &&
    "message" in err &&
    typeof err.message === "string"
  ) {
    return err.message;
  }
  return String(err);
}

/**
 * Inserts the run's row and the first PLANNING_RUN_CHANGE_LIMIT of its
 * planned-order changes and of its action changes, then, in the same
 * transaction, deletes the company's rows beyond the newest
 * PLANNING_RUN_RETENTION by `startedAt` (their changes go with them). The
 * company's log writes queue on one lock, so two runs ending together never
 * both keep the row the other prunes. Never call it inside the plan
 * transaction: the row must outlive a rolled-back plan.
 * @throws on a failed write; the caller decides whether that masks anything.
 */
const CHANGE_BATCH_SIZE = 500;

export async function writePlanningRun(
  db: Kysely<DB>,
  row: PlanningRunRow
): Promise<void> {
  await db.transaction().execute(async (trx) => {
    // not the planning lock: a log write never waits on a planner's change
    await lockInTransaction(trx, `planningRun:${row.companyId}`);
    const run = await trx
      .insertInto("planningRun")
      .values({
        companyId: row.companyId,
        trigger: row.trigger,
        triggerReason: row.triggerReason,
        status: row.status,
        startedAt: row.startedAt ?? sql<string>`now()`,
        completedAt: sql<string>`now()`,
        itemCount: row.itemCount,
        plannedOrdersCreated: row.plannedOrdersCreated,
        plannedOrdersUpdated: row.plannedOrdersUpdated,
        plannedOrdersDeleted: row.plannedOrdersDeleted,
        planningActionsCreated: row.planningActionsCreated,
        planningActionsUpdated: row.planningActionsUpdated,
        planningActionsDeleted: row.planningActionsDeleted,
        openActionCount: row.openActionCount,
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
