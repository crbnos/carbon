// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// // Apply on either planning page: the gate lets in a planner with either page,
// and each action needs the page of what it changes (a job, a PO line, a
// planned order). Planning edits only this location's Draft or Planned jobs.

import { expectOk, expectRefusal, valueIn } from "@carbon/testing/result";
import { type Company, createJob, seed, USER } from "@tests/helpers/company";
import { withRefusedWrites } from "@tests/helpers/database";
import {
  seedPlannedOrder,
  seedPlanningAction,
  seedPlanningWeeks
} from "@tests/helpers/planning";
import { expect, test as base } from "@tests/helpers/test";
import { sql } from "kysely";
import { describe } from "vitest";
import * as production from "~/modules/production/production.server";
import * as purchasing from "~/modules/purchasing/purchasing.server";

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

async function job(company: Company, status: JobStatus, key = "1") {
  const { jobId, materialId } = await createJob(company, key, 4);
  await seed(company, (trx) =>
    trx
      .updateTable("job")
      .set({ status, dueDate: "2297-03-08", deadlineType: "Soft Deadline" })
      .where("id", "=", jobId)
      .execute()
  );
  return { jobId, materialId };
}

const jobOf = (company: Company, id: string) =>
  company.db
    .selectFrom("job")
    .select(["status", "quantity", "dueDate"])
    .where("id", "=", id)
    .executeTakeFirstOrThrow();

const actionStatus = async (company: Company, id: string) =>
  (
    await company.db
      .selectFrom("planningAction")
      .select("status")
      .where("id", "=", id)
      .executeTakeFirst()
  )?.status;

/** With the planning weeks the planned orders and actions need. */
const test = base.extend("week", async ({ company }) => {
  const weeks = await seedPlanningWeeks(company, 4, FIRST_DAY);
  return weeks[0]!;
});

/** A Draft order for 5 of the fixture's part. */
async function purchaseOrderLine(company: Company) {
  const id = `${company.prefix}-pol`;
  await seed(company, async (trx) => {
    const interaction = await trx
      .insertInto("supplierInteraction")
      .values({ supplierId: company.supplierId, companyId: company.companyId })
      .returning("id")
      .executeTakeFirstOrThrow();
    await trx
      .insertInto("purchaseOrder")
      .values({
        id: `${company.prefix}-po`,
        purchaseOrderId: "PO-1",
        supplierId: company.supplierId,
        supplierInteractionId: interaction.id,
        status: "Draft",
        currencyCode: "USD",
        exchangeRate: 1,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("purchaseOrderLine")
      .values({
        id,
        purchaseOrderId: `${company.prefix}-po`,
        purchaseOrderLineType: "Part",
        itemId: company.partId,
        purchaseQuantity: 5,
        supplierUnitPrice: 8,
        exchangeRate: 1,
        conversionFactor: 1,
        locationId: company.locationId,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
  });
  return id;
}

describe("purchasing's Apply", () => {
  test("needs the page of what each action changes", async ({
    as,
    week,
    company
  }) => {
    const plannedOrderId = await seedPlannedOrder(company, {
      key: "buy",
      week,
      orderType: "Buy"
    });
    const cancel = await seedPlanningAction(company, {
      key: "cancel",
      type: "Cancel",
      periodId: week.id,
      plannedOrderId
    });
    const lineId = await purchaseOrderLine(company);
    const increase = await seedPlanningAction(company, {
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
      order: await company.db
        .selectFrom("plannedOrder")
        .select("id")
        .where("id", "=", plannedOrderId)
        .execute(),
      line: await company.db
        .selectFrom("purchaseOrderLine")
        .select("purchaseQuantity")
        .where("id", "=", lineId)
        .executeTakeFirstOrThrow()
    });

    const neither = await apply("production.materialPlanning");
    expect(expectRefusal(neither).category).toBe("forbidden");
    expect(await state()).toEqual({
      order: [{ id: plannedOrderId }],
      line: { purchaseQuantity: 5 }
    });

    // Only Purchase Orders: the line moves, the planned order is refused.
    const ordersOnly = await apply("purchasing.purchaseOrders");
    expect(ordersOnly.unwrap()).toMatchObject({
      applied: [increase],
      errors: [expect.stringContaining(cancel)]
    });
    expect(await state()).toEqual({
      order: [{ id: plannedOrderId }],
      line: { purchaseQuantity: 8 }
    });
    expect(await actionStatus(company, cancel)).toBe("Open");
  });

  test("with Material Planning alone changes the planned order, not the line", async ({
    as,
    week,
    company
  }) => {
    const plannedOrderId = await seedPlannedOrder(company, {
      key: "buy",
      week,
      orderType: "Buy"
    });
    const cancel = await seedPlanningAction(company, {
      key: "cancel",
      type: "Cancel",
      periodId: week.id,
      plannedOrderId
    });
    const lineId = await purchaseOrderLine(company);
    const increase = await seedPlanningAction(company, {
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

    expect(result.unwrap()).toMatchObject({
      applied: [cancel],
      errors: [expect.stringContaining(increase)]
    });
    expect(
      await company.db
        .selectFrom("purchaseOrderLine")
        .select("purchaseQuantity")
        .where("id", "=", lineId)
        .executeTakeFirstOrThrow()
    ).toEqual({ purchaseQuantity: 5 });
    expect(await actionStatus(company, increase)).toBe("Open");
  });

  // Once a write may have committed, a later failure is an `errors` line,
  // never an error that hides what was applied.
  test("answers a planned order that could not be written as an error line", async ({
    as,
    week,
    company
  }) => {
    const plannedOrderId = await seedPlannedOrder(company, {
      key: "buy",
      week,
      orderType: "Buy"
    });
    const defer = await seedPlanningAction(company, {
      key: "defer",
      type: "Defer",
      periodId: week.id,
      plannedOrderId,
      suggestedDate: LATER
    });

    const result = await withRefusedWrites(
      company.db,
      "plannedOrder",
      sql`"status" = 'Firm'`,
      () =>
        purchasing.applyPlanningActions(
          as.employee({ purchasing: "all" }, NO_REPLAN),
          {
            planningActionIds: [defer],
            type: "apply"
          }
        )
    );

    expectOk(result);
    expect(result.unwrap()).toMatchObject({ success: false, applied: [] });
    expect(valueIn(result)?.errors).toHaveLength(1);
    expect(await actionStatus(company, defer)).toBe("Open");
  });
});

describe("production's Apply", () => {
  async function actions(
    company: Company,
    week: { id: string },
    status: JobStatus = "Draft"
  ) {
    const { jobId } = await job(company, status);
    const plannedOrderId = await seedPlannedOrder(company, {
      key: "make",
      week: week as never,
      itemId: company.assemblyId
    });
    return {
      jobId,
      plannedOrderId,
      deferJob: await seedPlanningAction(company, {
        key: "defer-job",
        type: "Defer",
        periodId: week.id,
        jobId,
        suggestedDate: LATER
      }),
      deferOrder: await seedPlanningAction(company, {
        key: "defer-order",
        type: "Defer",
        periodId: week.id,
        plannedOrderId,
        suggestedDate: LATER
      })
    };
  }
  const orderDate = async (company: Company, id: string) =>
    (
      await company.db
        .selectFrom("plannedOrder")
        .select("dueDate")
        .where("id", "=", id)
        .executeTakeFirstOrThrow()
    ).dueDate;

  test("needs Material Planning, and Jobs for a job", async ({
    as,
    week,
    company
  }) => {
    const a = await actions(company, week);
    const apply = (...pages: string[]) =>
      production.applyPlanningActions(as.employee(held(...pages), NO_REPLAN), {
        planningActionIds: [a.deferJob, a.deferOrder]
      });

    expect(expectRefusal(await apply("production.jobs")).category).toBe(
      "forbidden"
    );
    expect(await actionStatus(company, a.deferOrder)).toBe("Open");

    const planner = await apply("production.materialPlanning");
    expect(planner.unwrap()).toMatchObject({
      applied: [a.deferOrder],
      errors: [expect.stringContaining(a.deferJob)]
    });
    expect(await orderDate(company, a.plannedOrderId)).toBe(LATER);
    expect(await jobOf(company, a.jobId)).toMatchObject({
      dueDate: "2297-03-08"
    });
    expect(await actionStatus(company, a.deferJob)).toBe("Open");
  });

  test("answers each failed write as an error line, and keeps what was applied", async ({
    as,
    week,
    company
  }) => {
    const a = await actions(company, week);

    const result = await withRefusedWrites(
      company.db,
      "plannedOrder",
      sql`"status" = 'Firm'`,
      () =>
        production.applyPlanningActions(
          as.employee({ production: "all" }, NO_REPLAN),
          {
            planningActionIds: [a.deferJob, a.deferOrder]
          }
        )
    );

    expectOk(result);
    expect(result.unwrap()).toMatchObject({
      applied: [a.deferJob],
      errors: [expect.any(String)]
    });
    expect(await jobOf(company, a.jobId)).toMatchObject({ dueDate: LATER });
    expect(await actionStatus(company, a.deferOrder)).toBe("Open");
  });

  test("answers a reschedule that could not be written as an error line", async ({
    as,
    week,
    company
  }) => {
    const a = await actions(company, week);

    const result = await withRefusedWrites(
      company.db,
      "job",
      sql`"dueDate" = ${sql.lit(LATER)}`,
      () =>
        production.applyPlanningActions(
          as.employee({ production: "all" }, NO_REPLAN),
          {
            planningActionIds: [a.deferJob, a.deferOrder]
          }
        )
    );

    expectOk(result);
    expect(result.unwrap()).toMatchObject({
      applied: [a.deferOrder],
      errors: [expect.any(String)]
    });
    expect(await actionStatus(company, a.deferJob)).toBe("Open");
  });

  test("sends a job on the floor to review, once, without claiming its action", async ({
    as,
    week,
    company
  }) => {
    const { jobId } = await job(company, "In Progress");
    const increase = await seedPlanningAction(company, {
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

    expect(result.unwrap()).toEqual({
      applied: [],
      requiresManualAction: [{ id: increase, jobId }],
      warnings: [],
      errors: [],
      // Applied Transfer actions answer the Draft transfers they created.
      transfers: []
    });
    expect(await actionStatus(company, increase)).toBe("Open");
    expect(await jobOf(company, jobId)).toMatchObject({ quantity: 4 });
  });

  test("refuses an action of another type than the one asked for, and another company's", async ({
    as,
    week,
    company,
    otherCompany
  }) => {
    const our = await actions(company, week);
    const their = await actions(otherCompany, week);

    const result = await production.applyPlanningActions(
      as.employee({ production: "all" }, NO_REPLAN),
      { planningActionIds: [our.deferJob, their.deferJob], type: "Cancel" }
    );
    const foreign = await production.applyPlanningActions(
      as.employee({ production: "all" }, NO_REPLAN),
      { planningActionIds: [their.deferJob, their.deferOrder] }
    );

    expect(result.unwrap()).toMatchObject({
      applied: [],
      errors: [expect.any(String), expect.any(String)]
    });
    // Another company's action reads as one that does not exist.
    const missing = await production.applyPlanningActions(
      as.employee({ production: "all" }, NO_REPLAN),
      { planningActionIds: ["no-such-action"] }
    );
    expect(foreign.unwrap()).toMatchObject({
      applied: [],
      errors: [their.deferJob, their.deferOrder].map((id) =>
        missing.unwrap()!.errors[0]!.replace("no-such-action", id)
      )
    });
    expect(await jobOf(company, our.jobId)).toMatchObject({ status: "Draft" });
    expect(await jobOf(otherCompany, their.jobId)).toMatchObject({
      status: "Draft",
      dueDate: "2297-03-08"
    });
    expect(await actionStatus(otherCompany, their.deferJob)).toBe("Open");
    expect(await actionStatus(otherCompany, their.deferOrder)).toBe("Open");
  });
});

describe("planning's own edit of a job", () => {
  const JOBS = { "production.jobs": [...EDIT] };
  const edit = (
    ctx: Parameters<typeof production.updatePlannedJob>[0],
    company: Company,
    id: string,
    locationId = company.locationId
  ) =>
    production.updatePlannedJob(ctx, {
      locationId,
      job: { id, field: "quantity", value: 5 }
    });

  test("is for this company's unreleased jobs at the location", async ({
    as,
    company,
    otherCompany
  }) => {
    const draft = await job(company, "Draft");
    const ready = await job(company, "Ready", "2");
    const foreign = await job(otherCompany, "Draft");
    const ctx = as.employee(JOBS);

    const elsewhere = await edit(
      ctx,
      company,
      draft.jobId,
      company.otherLocationId
    );
    const released = await edit(ctx, company, ready.jobId);
    const other = await edit(ctx, otherCompany, foreign.jobId);
    expect(expectRefusal(elsewhere).category).toBe("conflict");
    expect(expectRefusal(released).category).toBe("conflict");
    expect(expectRefusal(other).category).toBe("notFound");
    for (const [f, id] of [
      [company, draft.jobId],
      [company, ready.jobId],
      [otherCompany, foreign.jobId]
    ] as const) {
      expect(await jobOf(f, id)).toMatchObject({ quantity: 4 });
    }

    expect(expectOk(await edit(ctx, company, draft.jobId))).toEqual({
      id: draft.jobId,
      warning: null
    });
    expect(await jobOf(company, draft.jobId)).toMatchObject({ quantity: 5 });
  });

  test("keeps a saved quantity when the recalculation fails, and says so", async ({
    as,
    company
  }) => {
    const { jobId } = await job(company, "Draft");

    const result = await withRefusedWrites(
      company.db,
      "jobMaterial",
      // Two of the part for each of 5.
      sql`"estimatedQuantity" = 10`,
      () => edit(as.employee(JOBS), company, jobId)
    );

    expect(expectOk(result)).toEqual({
      id: jobId,
      warning: expect.any(String)
    });
    expect(await jobOf(company, jobId)).toMatchObject({ quantity: 5 });
  });

  test("does not plan a Draft job a sales order owns", async ({
    as,
    company
  }) => {
    const { jobId } = await job(company, "Draft");
    await seed(company, async (trx) => {
      await trx
        .insertInto("salesOrder")
        .values({
          id: `${company.prefix}-so`,
          salesOrderId: "SO-1",
          customerId: company.customerId,
          currencyCode: "USD",
          companyId: company.companyId,
          createdBy: USER
        })
        .execute();
      await trx
        .updateTable("job")
        .set({ salesOrderId: `${company.prefix}-so` })
        .where("id", "=", jobId)
        .execute();
    });

    const result = await production.planJobFromPlanning(as.employee(JOBS), {
      locationId: company.locationId,
      jobId
    });

    expect(expectRefusal(result).category).toBe("conflict");
    expect(await jobOf(company, jobId)).toMatchObject({ status: "Draft" });
  });
});
