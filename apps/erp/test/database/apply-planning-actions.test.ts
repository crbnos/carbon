// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Runs against the local database and PostgREST; skipped without them.
// Apply on either planning page: the gate lets in a planner with either page,
// and each action needs the page of what it changes (a job, a PO line, a
// planned order). Planning edits only this location's Draft or Planned jobs.

import { sql } from "kysely";
import { describe, expect } from "vitest";
import * as production from "~/modules/production/production.server";
import * as purchasing from "~/modules/purchasing/purchasing.server";
import { type Fixture, jobFixture, seed, USER } from "./fixtures/always-post";
import { withRefusedWrites } from "./fixtures/local-database";
import {
  seedPlannedOrder,
  seedPlanningAction,
  seedPlanningWeeks
} from "./fixtures/planning";
import { type TwoCompanies, twoCompanyTest } from "./two-companies";

// This file's own year: a lookup of a date's week reads every company's.
const FIRST_DAY = "2297-03-04";
const LATER = "2297-03-20";

const EDIT = ["view", "update"] as const;
const held = (...pages: string[]) =>
  Object.fromEntries(pages.map((page) => [page, [...EDIT]]));

/** Apply reads and writes through `pg`; the re-plan after it needs the service
 *  role, and would replace this file's rows of 2297. */
const NO_REPLAN = { caller: {}, system: {} };

type JobStatus = "Draft" | "Planned" | "Ready" | "In Progress";

async function job(f: Fixture, status: JobStatus, key = "1") {
  const { jobId, materialId } = await jobFixture(f, key, 4);
  await seed(f, (trx) =>
    trx
      .updateTable("job")
      .set({ status, dueDate: "2297-03-08", deadlineType: "Soft Deadline" })
      .where("id", "=", jobId)
      .execute()
  );
  return { jobId, materialId };
}

const jobOf = (f: Fixture, id: string) =>
  f.db
    .selectFrom("job")
    .select(["status", "quantity", "dueDate"])
    .where("id", "=", id)
    .executeTakeFirstOrThrow();

const actionStatus = async (f: Fixture, id: string) =>
  (
    await f.db
      .selectFrom("planningAction")
      .select("status")
      .where("id", "=", id)
      .executeTakeFirst()
  )?.status;

/** A case with the planning weeks its planned orders and actions need. */
function planningTest(
  name: string,
  fn: (t: TwoCompanies & { week: Awaited<ReturnType<typeof seedPlanningWeeks>>["weeks"][0] }) => Promise<void>
) {
  twoCompanyTest(name, async (t) => {
    const { weeks, cleanup } = await seedPlanningWeeks(t.ours, 4, FIRST_DAY);
    try {
      await fn({ ...t, week: weeks[0]! });
    } finally {
      await cleanup();
    }
  });
}

/** A Draft order for 5 of the fixture's part. */
async function purchaseOrderLine(f: Fixture) {
  const id = `${f.prefix}-pol`;
  await seed(f, async (trx) => {
    const interaction = await trx
      .insertInto("supplierInteraction")
      .values({ supplierId: f.supplierId, companyId: f.companyId })
      .returning("id")
      .executeTakeFirstOrThrow();
    await trx
      .insertInto("purchaseOrder")
      .values({
        id: `${f.prefix}-po`,
        purchaseOrderId: "PO-1",
        supplierId: f.supplierId,
        supplierInteractionId: interaction.id,
        status: "Draft",
        currencyCode: "USD",
        exchangeRate: 1,
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("purchaseOrderLine")
      .values({
        id,
        purchaseOrderId: `${f.prefix}-po`,
        purchaseOrderLineType: "Part",
        itemId: f.partId,
        purchaseQuantity: 5,
        supplierUnitPrice: 8,
        exchangeRate: 1,
        conversionFactor: 1,
        locationId: f.locationId,
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
  });
  return id;
}

describe("purchasing's Apply", () => {
  planningTest("needs the page of what each action changes", async ({ ours, as, week }) => {
    const plannedOrderId = await seedPlannedOrder(ours, {
      key: "buy",
      week,
      orderType: "Buy"
    });
    const cancel = await seedPlanningAction(ours, {
      key: "cancel",
      type: "Cancel",
      periodId: week.id,
      plannedOrderId
    });
    const lineId = await purchaseOrderLine(ours);
    const increase = await seedPlanningAction(ours, {
      key: "increase",
      type: "Increase",
      periodId: week.id,
      purchaseOrderLineId: lineId,
      suggestedQuantity: 8
    });
    const apply = (...pages: string[]) =>
      purchasing.applyPlanningActions(as.employee(held(...pages), NO_REPLAN), {
        planningActionIds: [cancel, increase],
        type: "apply"
      });
    const state = async () => ({
      order: await ours.db
        .selectFrom("plannedOrder")
        .select("id")
        .where("id", "=", plannedOrderId)
        .execute(),
      line: await ours.db
        .selectFrom("purchaseOrderLine")
        .select("purchaseQuantity")
        .where("id", "=", lineId)
        .executeTakeFirstOrThrow()
    });

    const neither = await apply("production.materialPlanning");
    expect(neither.error?.category).toBe("forbidden");
    expect(await state()).toEqual({
      order: [{ id: plannedOrderId }],
      line: { purchaseQuantity: 5 }
    });

    // Only Purchase Orders: the line moves, the planned order is refused.
    const ordersOnly = await apply("purchasing.purchaseOrders");
    expect(ordersOnly.data).toMatchObject({
      applied: [increase],
      errors: [expect.stringContaining(cancel)]
    });
    expect(await state()).toEqual({
      order: [{ id: plannedOrderId }],
      line: { purchaseQuantity: 8 }
    });
    expect(await actionStatus(ours, cancel)).toBe("Open");
  });

  planningTest("with Material Planning alone changes the planned order, not the line", async ({ ours, as, week }) => {
    const plannedOrderId = await seedPlannedOrder(ours, {
      key: "buy",
      week,
      orderType: "Buy"
    });
    const cancel = await seedPlanningAction(ours, {
      key: "cancel",
      type: "Cancel",
      periodId: week.id,
      plannedOrderId
    });
    const lineId = await purchaseOrderLine(ours);
    const increase = await seedPlanningAction(ours, {
      key: "increase",
      type: "Increase",
      periodId: week.id,
      purchaseOrderLineId: lineId,
      suggestedQuantity: 8
    });

    const result = await purchasing.applyPlanningActions(
      as.employee(held("purchasing.materialPlanning"), NO_REPLAN),
      { planningActionIds: [cancel, increase], type: "apply" }
    );

    expect(result.data).toMatchObject({
      applied: [cancel],
      errors: [expect.stringContaining(increase)]
    });
    expect(
      await ours.db
        .selectFrom("purchaseOrderLine")
        .select("purchaseQuantity")
        .where("id", "=", lineId)
        .executeTakeFirstOrThrow()
    ).toEqual({ purchaseQuantity: 5 });
    expect(await actionStatus(ours, increase)).toBe("Open");
  });

  // Once a write may have committed, a later failure is an `errors` line,
  // never an error that hides what was applied.
  planningTest("answers a planned order that could not be written as an error line", async ({ ours, as, week }) => {
    const plannedOrderId = await seedPlannedOrder(ours, {
      key: "buy",
      week,
      orderType: "Buy"
    });
    const defer = await seedPlanningAction(ours, {
      key: "defer",
      type: "Defer",
      periodId: week.id,
      plannedOrderId,
      suggestedDate: LATER
    });

    const result = await withRefusedWrites(
      ours.db,
      "plannedOrder",
      sql`"status" = 'Firm'`,
      () =>
        purchasing.applyPlanningActions(as.employee({ purchasing: "all" }, NO_REPLAN), {
          planningActionIds: [defer],
          type: "apply"
        })
    );

    expect(result.error).toBeNull();
    expect(result.data).toMatchObject({ success: false, applied: [] });
    expect(result.data?.errors).toHaveLength(1);
    expect(await actionStatus(ours, defer)).toBe("Open");
  });
});

describe("production's Apply", () => {
  async function actions(f: Fixture, week: { id: string }, status: JobStatus = "Draft") {
    const { jobId } = await job(f, status);
    const plannedOrderId = await seedPlannedOrder(f, {
      key: "make",
      week: week as never,
      itemId: f.assemblyId
    });
    return {
      jobId,
      plannedOrderId,
      deferJob: await seedPlanningAction(f, {
        key: "defer-job",
        type: "Defer",
        periodId: week.id,
        jobId,
        suggestedDate: LATER
      }),
      deferOrder: await seedPlanningAction(f, {
        key: "defer-order",
        type: "Defer",
        periodId: week.id,
        plannedOrderId,
        suggestedDate: LATER
      })
    };
  }
  const orderDate = async (f: Fixture, id: string) =>
    (
      await f.db
        .selectFrom("plannedOrder")
        .select("dueDate")
        .where("id", "=", id)
        .executeTakeFirstOrThrow()
    ).dueDate;

  planningTest("needs Material Planning, and Jobs for a job", async ({ ours, as, week }) => {
    const a = await actions(ours, week);
    const apply = (...pages: string[]) =>
      production.applyPlanningActions(as.employee(held(...pages), NO_REPLAN), {
        planningActionIds: [a.deferJob, a.deferOrder]
      });

    expect((await apply("production.jobs")).error?.category).toBe("forbidden");
    expect(await actionStatus(ours, a.deferOrder)).toBe("Open");

    const planner = await apply("production.materialPlanning");
    expect(planner.data).toMatchObject({
      applied: [a.deferOrder],
      errors: [expect.stringContaining(a.deferJob)]
    });
    expect(await orderDate(ours, a.plannedOrderId)).toBe(LATER);
    expect(await jobOf(ours, a.jobId)).toMatchObject({ dueDate: "2297-03-08" });
    expect(await actionStatus(ours, a.deferJob)).toBe("Open");
  });

  planningTest("answers each failed write as an error line, and keeps what was applied", async ({ ours, as, week }) => {
    const a = await actions(ours, week);

    const result = await withRefusedWrites(
      ours.db,
      "plannedOrder",
      sql`"status" = 'Firm'`,
      () =>
        production.applyPlanningActions(as.employee({ production: "all" }, NO_REPLAN), {
          planningActionIds: [a.deferJob, a.deferOrder]
        })
    );

    expect(result.error).toBeNull();
    expect(result.data).toMatchObject({
      applied: [a.deferJob],
      errors: [expect.any(String)]
    });
    expect(await jobOf(ours, a.jobId)).toMatchObject({ dueDate: LATER });
    expect(await actionStatus(ours, a.deferOrder)).toBe("Open");
  });

  planningTest("answers a reschedule that could not be written as an error line", async ({ ours, as, week }) => {
    const a = await actions(ours, week);

    const result = await withRefusedWrites(
      ours.db,
      "job",
      sql`"dueDate" = ${sql.lit(LATER)}`,
      () =>
        production.applyPlanningActions(as.employee({ production: "all" }, NO_REPLAN), {
          planningActionIds: [a.deferJob, a.deferOrder]
        })
    );

    expect(result.error).toBeNull();
    expect(result.data).toMatchObject({
      applied: [a.deferOrder],
      errors: [expect.any(String)]
    });
    expect(await actionStatus(ours, a.deferJob)).toBe("Open");
  });

  planningTest("sends a job on the floor to review, once, without claiming its action", async ({ ours, as, week }) => {
    const { jobId } = await job(ours, "In Progress");
    const increase = await seedPlanningAction(ours, {
      key: "increase",
      type: "Increase",
      periodId: week.id,
      jobId,
      suggestedQuantity: 10
    });

    const result = await production.applyPlanningActions(
      as.employee({ production: "all" }, NO_REPLAN),
      { planningActionIds: [increase, increase] }
    );

    expect(result.data).toEqual({
      applied: [],
      requiresManualAction: [{ id: increase, jobId }],
      warnings: [],
      errors: [],
      // Applied Transfer actions answer the Draft transfers they created.
      transfers: []
    });
    expect(await actionStatus(ours, increase)).toBe("Open");
    expect(await jobOf(ours, jobId)).toMatchObject({ quantity: 4 });
  });

  planningTest("refuses an action of another type than the one asked for, and another company's", async ({ ours, theirs, as, week }) => {
    const our = await actions(ours, week);
    const their = await actions(theirs, week);

    const result = await production.applyPlanningActions(
      as.employee({ production: "all" }, NO_REPLAN),
      { planningActionIds: [our.deferJob, their.deferJob], type: "Cancel" }
    );
    const foreign = await production.applyPlanningActions(
      as.employee({ production: "all" }, NO_REPLAN),
      { planningActionIds: [their.deferJob, their.deferOrder] }
    );

    expect(result.data).toMatchObject({
      applied: [],
      errors: [expect.any(String), expect.any(String)]
    });
    // Another company's action reads as one that does not exist.
    const missing = await production.applyPlanningActions(
      as.employee({ production: "all" }, NO_REPLAN),
      { planningActionIds: ["no-such-action"] }
    );
    expect(foreign.data).toMatchObject({
      applied: [],
      errors: [their.deferJob, their.deferOrder].map((id) =>
        missing.data!.errors[0]!.replace("no-such-action", id)
      )
    });
    expect(await jobOf(ours, our.jobId)).toMatchObject({ status: "Draft" });
    expect(await jobOf(theirs, their.jobId)).toMatchObject({
      status: "Draft",
      dueDate: "2297-03-08"
    });
    expect(await actionStatus(theirs, their.deferJob)).toBe("Open");
    expect(await actionStatus(theirs, their.deferOrder)).toBe("Open");
  });
});

describe("planning's own edit of a job", () => {
  const JOBS = { "production.jobs": [...EDIT] };
  const edit = (
    ctx: Parameters<typeof production.updatePlannedJob>[0],
    f: Fixture,
    id: string,
    locationId = f.locationId
  ) =>
    production.updatePlannedJob(ctx, {
      locationId,
      job: { id, field: "quantity", value: 5 }
    });

  twoCompanyTest("is for this company's unreleased jobs at the location", async ({ ours, theirs, as }) => {
    const draft = await job(ours, "Draft");
    const ready = await job(ours, "Ready", "2");
    const foreign = await job(theirs, "Draft");
    const ctx = as.employee(JOBS);

    const elsewhere = await edit(ctx, ours, draft.jobId, ours.otherLocationId);
    const released = await edit(ctx, ours, ready.jobId);
    const other = await edit(ctx, theirs, foreign.jobId);
    expect(elsewhere.error?.category).toBe("conflict");
    expect(released.error?.category).toBe("conflict");
    expect(other.error?.category).toBe("notFound");
    for (const [f, id] of [
      [ours, draft.jobId],
      [ours, ready.jobId],
      [theirs, foreign.jobId]
    ] as const) {
      expect(await jobOf(f, id)).toMatchObject({ quantity: 4 });
    }

    expect(await edit(ctx, ours, draft.jobId)).toEqual({
      data: { id: draft.jobId, warning: null },
      error: null
    });
    expect(await jobOf(ours, draft.jobId)).toMatchObject({ quantity: 5 });
  });

  twoCompanyTest("keeps a saved quantity when the recalculation fails, and says so", async ({ ours, as }) => {
    const { jobId } = await job(ours, "Draft");

    const result = await withRefusedWrites(
      ours.db,
      "jobMaterial",
      // Two of the part for each of 5.
      sql`"estimatedQuantity" = 10`,
      () => edit(as.employee(JOBS), ours, jobId)
    );

    expect(result).toEqual({
      data: { id: jobId, warning: expect.any(String) },
      error: null
    });
    expect(await jobOf(ours, jobId)).toMatchObject({ quantity: 5 });
  });

  twoCompanyTest("does not plan a Draft job a sales order owns", async ({ ours, as }) => {
    const { jobId } = await job(ours, "Draft");
    await seed(ours, async (trx) => {
      await trx
        .insertInto("salesOrder")
        .values({
          id: `${ours.prefix}-so`,
          salesOrderId: "SO-1",
          customerId: ours.customerId,
          currencyCode: "USD",
          companyId: ours.companyId,
          createdBy: USER
        })
        .execute();
      await trx
        .updateTable("job")
        .set({ salesOrderId: `${ours.prefix}-so` })
        .where("id", "=", jobId)
        .execute();
    });

    const result = await production.planJobFromPlanning(as.employee(JOBS), {
      locationId: ours.locationId,
      jobId
    });

    expect(result.error?.category).toBe("conflict");
    expect(await jobOf(ours, jobId)).toMatchObject({ status: "Draft" });
  });
});
