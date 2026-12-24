// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// MRP v2 Phase 2a: the diff-write of `plannedOrder` in the MRP write phase.
// A Planned row is MRP's; it keeps its id while its natural key
// stays, and is written only when a value changed. Firm and Converted rows
// are a person's or a document's, and are never touched.

import type { WeekStartDay } from "@carbon/database";
import type { DB } from "@carbon/database/client";
import { lockCompanyPlanning } from "@carbon/database/planning-lock";
import { equals } from "@carbon/database/precision";
import { type Kysely, sql } from "kysely";
import { toIsoDate } from "../scheduling/date-utils.ts";
import { jsonEquals } from "./json-equals.ts";
import {
  type ExistingPlannedOrder,
  type GeneratedPlannedOrder,
  plannedOrderNaturalKey
} from "./planned-orders.ts";
import type { DeletedPlanningActionRow } from "./planning-action-write.ts";

const BATCH_SIZE = 500;

/** How many times a run reads and plans again when its planned orders changed. */
export const MAX_PLAN_ATTEMPTS = 5;
/** The longest random pause between two attempts, so overlapping runs part. */
export const MAX_RETRY_PAUSE_MS = 250;

/**
 * `plannedOrder.updatedAt` as UTC text, the same way in the snapshot and the
 * check, so the two compare as strings.
 */
export const PLANNED_ORDER_UPDATED_AT = sql<
  string | null
>`("updatedAt" AT TIME ZONE 'UTC')::text`.as("updatedAt");

/**
 * The planned orders a run planned from, read before its other inputs
 * (`runMrp`): the database's `now()` when the read began, then each Planned
 * and Firm row's id, status and `updatedAt`.
 */
export type PlannedOrderSnapshot = {
  readStart: string;
  rows: { id: string; status: string; updatedAt: string | null }[];
};

/**
 * A `plannedOrder` row as the write reads it under the planning lock: every
 * Planned and Firm row, and any row created since the run's read began.
 */
export type CurrentPlannedOrder = {
  id: string;
  status: string;
  updatedAt: string | null;
  createdSinceRead: boolean;
};

/**
 * Someone changed the company's planned orders between the run's read and
 * its write. The write throws it before it writes, so its transaction rolls
 * back; `runMrp` reads and plans again.
 */
export class PlannedOrdersChangedError extends Error {
  constructor() {
    super("The planned orders changed while MRP was planning");
    this.name = "PlannedOrdersChangedError";
  }
}

/**
 * The company's planning week start day changed after the run read it. The
 * plan is keyed to the old day's weeks, and the change moved or deleted what
 * was on them, so the run writes nothing and plans again in the new weeks, as
 * it does when the planned orders changed.
 */
export class PlanningWeekChangedError extends PlannedOrdersChangedError {
  constructor() {
    super();
    this.message = "The planning week start day changed while MRP was planning";
    this.name = "PlanningWeekChangedError";
  }
}

/**
 * Throws `PlanningWeekChangedError` unless the company still plans in weeks
 * starting on `weekStartDay`. The read locks the settings row to the end of
 * the transaction, and `setPlanningWeekStartDay` locks it first, so a change
 * waits for this write and then moves what it wrote. Call it before any row
 * the change moves is read or written. A company with no settings row plans
 * in Sunday weeks, and no change of it exists.
 */
export async function assertPlanningWeekUnchanged(
  trx: Kysely<DB>,
  companyId: string,
  weekStartDay: WeekStartDay
): Promise<void> {
  const settings = await trx
    .selectFrom("companySettings")
    .select("planningWeekStartDay")
    .where("id", "=", companyId)
    .forShare()
    .executeTakeFirst();
  if (settings && settings.planningWeekStartDay !== weekStartDay) {
    throw new PlanningWeekChangedError();
  }
}

/**
 * Did anyone change the planned orders since the run read them? Every change
 * a person or another run makes shows here, with no clock compared in
 * TypeScript:
 *
 * - firm, unfirm, edit and convert set `updatedAt` (convert also leaves
 *   Planned / Firm, so the row is gone from the current set);
 * - a Cancel deletes the row: a loaded id is missing;
 * - another run's insert is a Planned row the run did not load, and was
 *   created after the read began.
 *
 * The write calls this before it writes anything, so nothing here is the
 * run's own.
 */
export function plannedOrdersChangedSince(
  loaded: PlannedOrderSnapshot["rows"],
  current: CurrentPlannedOrder[]
): boolean {
  if (current.some((row) => row.createdSinceRead)) return true;
  const live = current.filter(
    (row) => row.status === "Planned" || row.status === "Firm"
  );
  if (live.length !== loaded.length) return true;
  const liveById = new Map(live.map((row) => [row.id, row]));
  return loaded.some((row) => {
    const now = liveById.get(row.id);
    return (
      !now ||
      now.status !== row.status ||
      (now.updatedAt ?? null) !== (row.updatedAt ?? null)
    );
  });
}

/**
 * Under the planning lock (the caller takes it first, in `trx`): throws
 * `PlannedOrdersChangedError` when anyone changed the company's planned
 * orders since `snapshot` was read. Both writes of a run check it: the
 * planned-order write against the run's read, and the worklist write
 * against what the planned-order write committed.
 */
export async function assertPlannedOrdersUnchanged(
  trx: Kysely<DB>,
  companyId: string,
  snapshot: PlannedOrderSnapshot
): Promise<void> {
  const readStart = sql`${snapshot.readStart}::timestamptz`;
  const current = await trx
    .selectFrom("plannedOrder")
    .select([
      "id",
      "status",
      PLANNED_ORDER_UPDATED_AT,
      sql<boolean>`"createdAt" > ${readStart}`.as("createdSinceRead")
    ])
    .where("companyId", "=", companyId)
    .where(
      sql<boolean>`("status" IN ('Planned', 'Firm') OR "createdAt" > ${readStart})`
    )
    .execute();
  if (plannedOrdersChangedSince(snapshot.rows, current)) {
    throw new PlannedOrdersChangedError();
  }
}

/**
 * The company's planned orders as they stand in `db` (or its transaction):
 * the database's `now()` (in a transaction, its start, so rows it inserted
 * itself do not read as created since), then each Planned and Firm row's id,
 * status and `updatedAt`, which let a write see any change made since
 * (`plannedOrdersChangedSince`).
 *
 * Read twice per attempt of a run: FIRST, before any other input, with
 * `withOrders` — the rows are then also the plan's existing planned orders
 * (`orders`); and at the end of the Phase-7 transaction, where it is what the
 * run committed, and the worklist write checks against it.
 */
export async function readPlannedOrderSnapshot(
  db: Kysely<DB>,
  companyId: string
): Promise<PlannedOrderSnapshot>;
export async function readPlannedOrderSnapshot(
  db: Kysely<DB>,
  companyId: string,
  options: { withOrders: true }
): Promise<PlannedOrderSnapshot & { orders: ExistingPlannedOrder[] }>;
export async function readPlannedOrderSnapshot(
  db: Kysely<DB>,
  companyId: string,
  options?: { withOrders: true }
): Promise<PlannedOrderSnapshot & { orders?: ExistingPlannedOrder[] }> {
  const clock = await sql<{
    now: string;
  }>`SELECT now()::text AS "now"`.execute(db);
  const readStart = clock.rows[0]?.now;
  if (!readStart) throw new Error("Failed to read the database clock");

  const live = db
    .selectFrom("plannedOrder")
    .where("companyId", "=", companyId)
    .where("status", "in", ["Planned", "Firm"]);

  if (!options?.withOrders) {
    const rows = await live
      .select(["id", "status", PLANNED_ORDER_UPDATED_AT])
      .execute();
    return { readStart, rows };
  }

  const rows = await live
    .select([
      "id",
      "itemId",
      "locationId",
      "planningSegmentId",
      "orderType",
      "status",
      "quantity",
      "scrapQuantity",
      "dueDate",
      "releaseDate",
      "periodId",
      "splitIndex",
      "supplierId",
      "quantityTrace",
      PLANNED_ORDER_UPDATED_AT
    ])
    // the WHERE above admits these two statuses only
    .$narrowType<{ status: "Planned" | "Firm" }>()
    .execute();
  return {
    readStart,
    rows: rows.map((row) => ({
      id: row.id,
      status: row.status,
      updatedAt: row.updatedAt
    })),
    orders: rows.map((row) => ({
      id: row.id,
      itemId: row.itemId,
      locationId: row.locationId,
      planningSegmentId: row.planningSegmentId,
      orderType: row.orderType,
      status: row.status,
      quantity: Number(row.quantity),
      scrapQuantity: Number(row.scrapQuantity),
      dueDate: toIsoDate(row.dueDate)!,
      releaseDate: toIsoDate(row.releaseDate)!,
      periodId: row.periodId,
      splitIndex: row.splitIndex,
      supplierId: row.supplierId,
      quantityTrace:
        (row.quantityTrace as ExistingPlannedOrder["quantityTrace"]) ?? null
    }))
  };
}

/**
 * Runs `attempt` again, up to `maxAttempts` times in all, while it throws
 * `PlannedOrdersChangedError`. Any other error, or the last attempt's, ends it.
 * Between attempts it pauses a random time of up to `MAX_RETRY_PAUSE_MS`, so
 * two runs that keep changing each other's planned orders stop retrying in
 * step; `pause` replaces that wait (a test passes one that returns at once).
 */
export async function retryOnPlannedOrderChange<T>(
  attempt: (attemptNumber: number) => Promise<T>,
  options: {
    maxAttempts?: number;
    pause?: () => Promise<void>;
  } = {}
): Promise<T> {
  const { maxAttempts = MAX_PLAN_ATTEMPTS, pause = randomRetryPause } = options;
  for (let attemptNumber = 1; ; attemptNumber++) {
    try {
      return await attempt(attemptNumber);
    } catch (err) {
      if (!(err instanceof PlannedOrdersChangedError)) throw err;
      if (attemptNumber >= maxAttempts) {
        throw new Error(
          `MRP did not write its plan: the planned orders changed during each of ${maxAttempts} attempts. Run MRP again.`,
          { cause: err }
        );
      }
      await pause();
    }
  }
}

/** A random pause of up to `MAX_RETRY_PAUSE_MS`. */
function randomRetryPause(): Promise<void> {
  return new Promise((resolve) =>
    setTimeout(resolve, Math.floor(Math.random() * MAX_RETRY_PAUSE_MS))
  );
}

/** A `plannedOrder` row with status Planned, as the diff reads it. */
export type StoredPlannedOrder = {
  id: string;
  itemId: string;
  locationId: string;
  planningSegmentId: string;
  orderType: string;
  periodId: string;
  splitIndex: number;
  quantity: number;
  scrapQuantity: number;
  dueDate: string;
  releaseDate: string;
  lowLevelCode: number;
  supplierId: string | null;
  quantityTrace: unknown;
};

export type PlannedOrderDiff = {
  inserts: GeneratedPlannedOrder[];
  /** A matched row whose values changed, with the values it takes. */
  updates: { id: string; order: GeneratedPlannedOrder }[];
  deleteIds: string[];
  /** The natural key of every matched row, changed or not, to its id. */
  matchedIds: Map<string, string>;
};

/** A trace as jsonb stores it: a key whose value is undefined is gone. */
function storedJson(value: unknown): unknown {
  return value === undefined ? null : JSON.parse(JSON.stringify(value));
}

function changed(row: StoredPlannedOrder, order: GeneratedPlannedOrder) {
  return (
    !equals(row.quantity, order.quantity) ||
    !equals(row.scrapQuantity, order.scrapQuantity) ||
    row.dueDate !== order.dueDate ||
    row.releaseDate !== order.releaseDate ||
    row.lowLevelCode !== order.lowLevelCode ||
    (row.supplierId ?? null) !== (order.supplierId ?? null) ||
    !jsonEquals(row.quantityTrace ?? null, storedJson(order.quantityTrace))
  );
}

/**
 * The diff of one run, pure.
 *
 * 1. A generated order that matches a Planned row on the natural key
 *    updates the row, only when a value changed. The id stays.
 * 2. A generated order that matches no row is inserted.
 * 3. A Planned row that matches no generated order is deleted, unless it is
 *    held (inside the time fence): a held row keeps its values and gets a
 *    Cancel action instead.
 *
 * `existing` holds Planned rows only, so Firm and Converted rows are never
 * matched, updated or deleted. A held row is never matched either: its
 * values are the plan's input this run, not its output.
 */
export function diffPlannedOrders(args: {
  existing: StoredPlannedOrder[];
  generated: GeneratedPlannedOrder[];
  heldPlannedOrderIds: ReadonlySet<string>;
}): PlannedOrderDiff {
  const existingByKey = new Map<string, StoredPlannedOrder>();
  for (const row of args.existing) {
    if (args.heldPlannedOrderIds.has(row.id)) continue;
    existingByKey.set(plannedOrderNaturalKey(row), row);
  }

  const inserts: GeneratedPlannedOrder[] = [];
  const updates: PlannedOrderDiff["updates"] = [];
  const matchedIds = new Map<string, string>();
  const seen = new Set<string>();
  for (const order of args.generated) {
    if (seen.has(order.naturalKey)) continue; // one row per natural key
    seen.add(order.naturalKey);
    const row = existingByKey.get(order.naturalKey);
    if (!row) {
      inserts.push(order);
      continue;
    }
    matchedIds.set(order.naturalKey, row.id);
    if (changed(row, order)) updates.push({ id: row.id, order });
  }

  const deleteIds = args.existing
    .filter(
      (row) =>
        !args.heldPlannedOrderIds.has(row.id) &&
        !matchedIds.has(plannedOrderNaturalKey(row))
    )
    .map((row) => row.id);

  return { inserts, updates, deleteIds, matchedIds };
}

/**
 * Diff-writes the company's Planned rows inside the caller's transaction and
 * returns the id of every generated order by its natural key.
 *
 * With `snapshot` (what the run planned from), it first checks under the lock
 * that no one changed the planned orders since (`plannedOrdersChangedSince`)
 * and throws `PlannedOrdersChangedError`, writing nothing, when someone did.
 *
 * It takes the company's planning lock FIRST, before it reads: the ERP's
 * convert (`settleNewSupplyPlanningActions`) takes the same lock, so a
 * planned order is never converted between this read and this write. Call it
 * as the first statement of the transaction, so the lock is taken before any
 * row lock. The read is under the lock too, so a row converted or firmed
 * since the run's own read is not Planned here and is left alone; every
 * DELETE and UPDATE re-checks the status on the row as well.
 *
 * Only the rows at `locationIds` are diffed: the locations the run planned.
 * Set-based: one DELETE, one `UPDATE … FROM (VALUES …)` and one INSERT per
 * 500 rows, each scoped by `companyId`.
 */
/** How many Planned rows one run's write inserted, updated and deleted. */
export type PlannedOrderWriteCounts = {
  created: number;
  updated: number;
  deleted: number;
};

/**
 * One planned order a run's write changed, for the run log
 * (`planningRunChange`). The values are the order as the write left it
 * (Created, Updated) or as it was (Deleted); `previous*` is set on Updated only.
 * An update can change none of these: the diff also writes the order's
 * `lowLevelCode` and `quantityTrace`, which the log does not keep.
 */
export type PlannedOrderChange = {
  change: "Created" | "Updated" | "Deleted";
  plannedOrderId: string;
  itemId: string;
  locationId: string;
  planningSegmentId: string;
  orderType: "Make" | "Buy";
  quantity: number;
  scrapQuantity: number;
  dueDate: string;
  releaseDate: string;
  supplierId: string | null;
  previousQuantity: number | null;
  previousScrapQuantity: number | null;
  previousDueDate: string | null;
  previousReleaseDate: string | null;
  previousSupplierId: string | null;
};

const NO_PREVIOUS = {
  previousQuantity: null,
  previousScrapQuantity: null,
  previousDueDate: null,
  previousReleaseDate: null,
  previousSupplierId: null
};

/**
 * The changes of one diff, as written: deletes, then updates, then inserts.
 * `existing` holds every row the diff read; `idByKey` names each inserted
 * order's new id.
 */
export function plannedOrderChanges(args: {
  diff: Pick<PlannedOrderDiff, "inserts" | "updates" | "deleteIds">;
  existing: StoredPlannedOrder[];
  idByKey: ReadonlyMap<string, string>;
}): PlannedOrderChange[] {
  const rowById = new Map(args.existing.map((row) => [row.id, row]));
  const changes: PlannedOrderChange[] = [];
  for (const id of args.diff.deleteIds) {
    const row = rowById.get(id);
    if (!row) continue;
    changes.push({
      change: "Deleted",
      plannedOrderId: row.id,
      itemId: row.itemId,
      locationId: row.locationId,
      planningSegmentId: row.planningSegmentId,
      orderType: row.orderType as PlannedOrderChange["orderType"],
      quantity: row.quantity,
      scrapQuantity: row.scrapQuantity,
      dueDate: row.dueDate,
      releaseDate: row.releaseDate,
      supplierId: row.supplierId,
      ...NO_PREVIOUS
    });
  }
  for (const { id, order } of args.diff.updates) {
    const row = rowById.get(id);
    changes.push({
      change: "Updated",
      plannedOrderId: id,
      ...orderValues(order),
      previousQuantity: row?.quantity ?? null,
      previousScrapQuantity: row?.scrapQuantity ?? null,
      previousDueDate: row?.dueDate ?? null,
      previousReleaseDate: row?.releaseDate ?? null,
      previousSupplierId: row?.supplierId ?? null
    });
  }
  for (const order of args.diff.inserts) {
    const id = args.idByKey.get(order.naturalKey);
    if (!id) continue;
    changes.push({
      change: "Created",
      plannedOrderId: id,
      ...orderValues(order),
      ...NO_PREVIOUS
    });
  }
  return changes;
}

function orderValues(order: GeneratedPlannedOrder) {
  return {
    itemId: order.itemId,
    locationId: order.locationId,
    planningSegmentId: order.planningSegmentId,
    orderType: order.orderType,
    quantity: order.quantity,
    scrapQuantity: order.scrapQuantity,
    dueDate: order.dueDate,
    releaseDate: order.releaseDate,
    supplierId: order.supplierId
  };
}

export async function writePlannedOrderDiff(
  trx: Kysely<DB>,
  args: {
    companyId: string;
    userId: string;
    locationIds: string[];
    generated: GeneratedPlannedOrder[];
    heldPlannedOrderIds: string[];
    updatedAt: string;
    snapshot?: PlannedOrderSnapshot;
  }
): Promise<{
  idByKey: Map<string, string>;
  counts: PlannedOrderWriteCounts;
  changes: PlannedOrderChange[];
  /**
   * The worklist's actions on the planned orders this write deleted: the
   * foreign key deletes them with their order, so the worklist's own diff
   * never sees them go. As they were, for the run log.
   */
  cascadedActions: DeletedPlanningActionRow[];
}> {
  const { companyId, userId, updatedAt } = args;
  await lockCompanyPlanning(trx, companyId);

  if (args.snapshot) {
    await assertPlannedOrdersUnchanged(trx, companyId, args.snapshot);
  }
  if (args.locationIds.length === 0) {
    return {
      idByKey: new Map(),
      counts: { created: 0, updated: 0, deleted: 0 },
      changes: [],
      cascadedActions: []
    };
  }

  const locationIds = new Set(args.locationIds);
  const rows = await trx
    .selectFrom("plannedOrder")
    .select([
      "id",
      "itemId",
      "locationId",
      "planningSegmentId",
      "orderType",
      "periodId",
      "splitIndex",
      "quantity",
      "scrapQuantity",
      "dueDate",
      "releaseDate",
      "lowLevelCode",
      "supplierId",
      "quantityTrace"
    ])
    .where("companyId", "=", companyId)
    .where("status", "=", "Planned")
    .where("locationId", "in", args.locationIds)
    .execute();

  const existing = rows.map((row) => ({
    ...row,
    quantity: Number(row.quantity),
    scrapQuantity: Number(row.scrapQuantity),
    dueDate: toIsoDate(row.dueDate)!,
    releaseDate: toIsoDate(row.releaseDate)!
  }));
  const diff = diffPlannedOrders({
    existing,
    generated: args.generated.filter((order) =>
      locationIds.has(order.locationId)
    ),
    heldPlannedOrderIds: new Set(args.heldPlannedOrderIds)
  });

  const cascadedActions: DeletedPlanningActionRow[] = [];
  for (let i = 0; i < diff.deleteIds.length; i += BATCH_SIZE) {
    const batch = diff.deleteIds.slice(i, i + BATCH_SIZE);
    // read before the delete takes them; Actioned rows are history, which
    // the worklist's diff leaves alone too
    cascadedActions.push(
      ...(await trx
        .selectFrom("planningAction")
        .select([
          "id",
          "itemId",
          "locationId",
          "planningSegmentId",
          "type",
          "status",
          "suggestedQuantity",
          "suggestedDate",
          "latestOrderDate",
          "supplierId",
          "plannedOrderId",
          "jobId",
          "purchaseOrderLineId",
          "policyName",
          "reason"
        ])
        .where("companyId", "=", companyId)
        .where("status", "!=", "Actioned")
        .where("plannedOrderId", "in", batch)
        .execute())
    );
    await trx
      .deleteFrom("plannedOrder")
      .where("companyId", "=", companyId)
      .where("status", "=", "Planned")
      .where("id", "in", batch)
      .execute();
  }

  for (let i = 0; i < diff.updates.length; i += BATCH_SIZE) {
    const values = sql.join(
      diff.updates
        .slice(i, i + BATCH_SIZE)
        .map(
          ({ id, order }) =>
            sql`(${id}, ${order.quantity}, ${order.scrapQuantity}, ${order.dueDate}, ${order.releaseDate}, ${order.lowLevelCode}, ${order.supplierId}, ${JSON.stringify(
              order.quantityTrace
            )})`
        )
    );
    await sql`
      UPDATE "plannedOrder" AS t
      SET "quantity" = v."quantity"::numeric,
          "scrapQuantity" = v."scrapQuantity"::numeric,
          "dueDate" = v."dueDate"::date,
          "releaseDate" = v."releaseDate"::date,
          "lowLevelCode" = v."lowLevelCode"::integer,
          "supplierId" = v."supplierId"::text,
          "quantityTrace" = v."quantityTrace"::jsonb,
          "updatedBy" = ${userId},
          "updatedAt" = ${updatedAt}
      FROM (VALUES ${values}) AS v("id", "quantity", "scrapQuantity", "dueDate", "releaseDate", "lowLevelCode", "supplierId", "quantityTrace")
      WHERE t."id" = v."id"
        AND t."companyId" = ${companyId}
        AND t."status" = 'Planned'
    `.execute(trx);
  }

  const idByKey = new Map(diff.matchedIds);
  for (let i = 0; i < diff.inserts.length; i += BATCH_SIZE) {
    const inserted = await trx
      .insertInto("plannedOrder")
      .values(
        diff.inserts.slice(i, i + BATCH_SIZE).map((order) => ({
          companyId,
          itemId: order.itemId,
          locationId: order.locationId,
          planningSegmentId: order.planningSegmentId,
          orderType: order.orderType,
          status: "Planned" as const,
          quantity: order.quantity,
          scrapQuantity: order.scrapQuantity,
          quantityTrace: JSON.stringify(order.quantityTrace),
          dueDate: order.dueDate,
          releaseDate: order.releaseDate,
          periodId: order.periodId,
          splitIndex: order.splitIndex,
          lowLevelCode: order.lowLevelCode,
          supplierId: order.supplierId,
          createdBy: userId
        }))
      )
      .returning([
        "id",
        "itemId",
        "locationId",
        "planningSegmentId",
        "orderType",
        "periodId",
        "splitIndex"
      ])
      .execute();
    for (const row of inserted) {
      idByKey.set(plannedOrderNaturalKey(row), row.id);
    }
  }

  return {
    idByKey,
    counts: {
      created: diff.inserts.length,
      updated: diff.updates.length,
      deleted: diff.deleteIds.length
    },
    changes: plannedOrderChanges({ diff, existing, idByKey }),
    cascadedActions
  };
}
