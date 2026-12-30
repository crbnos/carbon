// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

//
// The worklist an MRP run writes: only its own company's actions, and none
// for an order a person deleted after the run read it.

import type { KyselyDatabase } from "@carbon/database/client";
import type { PlanningActionCandidate } from "@packages/planning/src/mrp/planning-action-types";
import { writePlanningActions } from "@packages/planning/src/mrp/planning-action-write";
import {
  createCompany,
  type Company,
  USER,
  seedBatch
} from "@tests/helpers/company";
import { type Connect } from "@tests/helpers/database";
import {
  type PlanningWeek,
  seedJob,
  seedPlannedOrder,
  seedPlanningAction,
  seedPlanningWeeks
} from "@tests/helpers/planning";
import { backendPid, waitUntilBlocked } from "@tests/helpers/row-lock-race";
import { expect, test } from "@tests/helpers/test";
import type { Transaction } from "kysely";
import { describe } from "vitest";

let f: Company;
let other: Company;
let week: PlanningWeek;

const candidate = (
  overrides: Partial<PlanningActionCandidate>
): PlanningActionCandidate => ({
  itemId: f.partId,
  locationId: f.locationId,
  planningSegmentId: "",
  periodId: week.id,
  type: "Decrease",
  suggestedQuantity: 5,
  suggestedDate: week.endDate,
  horizonDate: week.endDate,
  latestOrderDate: null,
  isASAP: false,
  purchaseOrderLineId: null,
  jobId: null,
  plannedOrderId: null,
  requiresManualAction: false,
  supplierId: null,
  policyName: null,
  reason: null,
  triggerValues: null,
  assignee: null,
  ...overrides
});

const write = (
  candidates: PlanningActionCandidate[],
  overrides: Partial<Parameters<typeof writePlanningActions>[1]> = {}
) =>
  writePlanningActions(f.db, {
    companyId: f.companyId,
    userId: USER,
    candidates,
    periods: [week],
    toleranceDays: 7,
    ...overrides
  });

/** Runs `run` while a person's change is open, and commits the change only
 *  when the run waits on it: the run read the rows before the change. */
async function whilePersonChanges<T>(
  connect: Connect,
  change: (trx: Transaction<KyselyDatabase>) => Promise<unknown>,
  run: () => Promise<T>
): Promise<T> {
  const person = await connect();
  const monitor = await connect();
  const runPid = await backendPid(f.db);
  const personPid = await backendPid(person);
  let running: Promise<T> | undefined;
  await person.transaction().execute(async (trx) => {
    await change(trx);
    let done = false;
    running = run().finally(() => {
      done = true;
    });
    void running.catch(() => {});
    await waitUntilBlocked(monitor, personPid, runPid, () => done);
  });
  return await running!;
}

async function actionsOf(companyId: string) {
  const rows = await f.db
    .selectFrom("planningAction")
    .select([
      "id",
      "type",
      "status",
      "suggestedQuantity",
      "jobId",
      "purchaseOrderLineId",
      "plannedOrderId"
    ])
    .where("companyId", "=", companyId)
    .orderBy("id")
    .execute();
  return rows.map((r) => ({
    ...r,
    suggestedQuantity: Number(r.suggestedQuantity)
  }));
}

async function purchaseOrderLine(of: Company, key: string): Promise<string> {
  const id = `${of.prefix}-pol-${key}`;
  await seedBatch(of, async (trx) => {
    const interaction = await trx
      .insertInto("supplierInteraction")
      .values({ supplierId: of.supplierId, companyId: of.companyId })
      .returning("id")
      .executeTakeFirstOrThrow();
    await trx
      .insertInto("purchaseOrder")
      .values({
        id: `${of.prefix}-po-${key}`,
        purchaseOrderId: `PO-${key}`,
        status: "To Receive",
        supplierId: of.supplierId,
        supplierInteractionId: interaction.id,
        companyId: of.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("purchaseOrderLine")
      .values({
        id,
        purchaseOrderId: `${of.prefix}-po-${key}`,
        purchaseOrderLineType: "Part",
        itemId: of.partId,
        purchaseQuantity: 10,
        conversionFactor: 1,
        inventoryUnitOfMeasureCode: "EA",
        locationId: of.locationId,
        companyId: of.companyId,
        createdBy: USER
      })
      .execute();
  });
  return id;
}

describe("writePlanningActions", () => {
  test.beforeEach(async ({ db }) => {
    f = await createCompany(db);
    other = await createCompany(db);
    const seeded = await seedPlanningWeeks(f, 1, "2290-01-01");
    week = seeded[0]!;
  });

  test("writes the actions whose order is the company's, and drops those whose order is gone or another company's", async () => {
    const jobId = await seedJob(f, { key: "own", quantity: 10 });
    const purchaseOrderLineId = await purchaseOrderLine(f, "own");
    const plannedOrderId = await seedPlannedOrder(f, { key: "own", week });
    const kept = [
      candidate({ jobId }),
      candidate({ purchaseOrderLineId, type: "Cancel" }),
      candidate({ plannedOrderId, type: "Expedite" }),
      candidate({ type: "Order", suggestedQuantity: 7 })
    ];
    const diff = await write([
      ...kept,
      candidate({ jobId: "gone" }),
      candidate({ purchaseOrderLineId: "gone", type: "Cancel" }),
      candidate({ plannedOrderId: "gone", type: "Expedite" }),
      candidate({
        jobId: await seedJob(other, { key: "theirs", quantity: 10 })
      }),
      candidate({
        purchaseOrderLineId: await purchaseOrderLine(other, "theirs"),
        type: "Cancel"
      }),
      candidate({
        plannedOrderId: await seedPlannedOrder(other, {
          key: "theirs",
          week
        }),
        type: "Expedite"
      })
    ]);

    expect(diff?.inserts).toEqual(kept);
    const stored = await actionsOf(f.companyId);
    expect(
      stored
        .map((a) => [
          a.type,
          a.suggestedQuantity,
          a.jobId ?? a.purchaseOrderLineId ?? a.plannedOrderId
        ])
        .sort()
    ).toEqual([
      ["Cancel", 5, purchaseOrderLineId],
      ["Decrease", 5, jobId],
      ["Expedite", 5, plannedOrderId],
      ["Order", 7, null]
    ]);
    expect(await actionsOf(other.companyId)).toEqual([]);
  });

  test("writes an Overdue on a purchase order line with its flags", async () => {
    const purchaseOrderLineId = await purchaseOrderLine(f, "overdue");
    await write([
      candidate({
        purchaseOrderLineId,
        type: "Overdue",
        isASAP: true,
        requiresManualAction: true
      })
    ]);

    const stored = await f.db
      .selectFrom("planningAction")
      .select(["type", "isASAP", "requiresManualAction"])
      .where("companyId", "=", f.companyId)
      .where("purchaseOrderLineId", "=", purchaseOrderLineId)
      .execute();
    expect(stored).toEqual([
      { type: "Overdue", isASAP: true, requiresManualAction: true }
    ]);
  });

  // A change action names exactly one order (planningAction_change_target_chk).
  test("refuses an Overdue that names no order", async () => {
    await expect(write([candidate({ type: "Overdue" })])).rejects.toThrow();
    expect(await actionsOf(f.companyId)).toEqual([]);
  });

  // Its insert would fail on the foreign key and the whole run with it.
  test("waits for a person deleting the order an action names, then writes the rest without it", async ({
    connect
  }) => {
    const jobId = await seedJob(f, { key: "deleted", quantity: 10 });
    await whilePersonChanges(
      connect,
      (trx) => trx.deleteFrom("job").where("id", "=", jobId).execute(),
      () =>
        write([
          candidate({ jobId }),
          candidate({ type: "Order", suggestedQuantity: 7 })
        ])
    );

    expect(
      (await actionsOf(f.companyId)).map((a) => [a.type, a.jobId])
    ).toEqual([["Order", null]]);
  });

  test("updates and deletes only the company's actions that nobody actioned", async () => {
    const jobId = await seedJob(f, { key: "actioned", quantity: 10 });
    await seedPlanningAction(f, {
      key: "updated",
      type: "Order",
      periodId: week.id
    });
    await seedPlanningAction(f, {
      key: "gone",
      type: "Make",
      periodId: week.id
    });
    const actioned = await seedPlanningAction(f, {
      key: "actioned",
      type: "Decrease",
      periodId: week.id,
      jobId,
      status: "Actioned"
    });
    // the same ids in another company, and one on the key the run inserts
    const twin = {
      companyId: other.companyId,
      itemId: f.partId,
      locationId: f.locationId,
      periodId: week.id,
      suggestedQuantity: 10,
      suggestedDate: f.today,
      horizonDate: f.today,
      createdBy: USER
    };
    const id = (key: string) => `${f.prefix}-action-${key}`;
    await f.db
      .insertInto("planningAction")
      .values([
        { ...twin, id: id("updated"), type: "Order" },
        { ...twin, id: id("gone"), type: "Make" },
        {
          ...twin,
          id: id("theirs"),
          type: "Order",
          planningSegmentId: "segment"
        }
      ])
      .execute();
    const theirs = await actionsOf(other.companyId);

    const segmented = candidate({
      type: "Order",
      planningSegmentId: "segment"
    });
    const diff = await write([
      candidate({ type: "Order", suggestedQuantity: 12 }),
      // the need came back after a person actioned it
      candidate({ jobId }),
      segmented
    ]);

    expect(diff?.inserts).toEqual([candidate({ jobId }), segmented]);
    expect(await actionsOf(other.companyId)).toEqual(theirs);
    const stored = await actionsOf(f.companyId);
    expect(
      stored.map((a) => [a.type, a.status, a.suggestedQuantity]).sort()
    ).toEqual([
      ["Decrease", "Actioned", 10],
      ["Decrease", "Open", 5],
      ["Order", "Open", 12],
      ["Order", "Open", 5]
    ]);
    expect(stored.map((a) => a.id)).toContain(actioned);
  });

  // What the run log keeps of the write (`planningRunActionChange`): a
  // deleted action is gone from `planningAction`, so its row there is the
  // only record of it.
  test("reports each action it wrote: a new action's id, every column an update changed, and a deleted action's values", async () => {
    await seedPlanningAction(f, {
      key: "updated",
      type: "Order",
      periodId: week.id,
      suggestedQuantity: 10,
      reason: "Below reorder point"
    });
    const gone = await seedPlanningAction(f, {
      key: "gone",
      type: "Make",
      periodId: week.id,
      status: "Dismissed"
    });

    const diff = await write([
      candidate({
        type: "Order",
        suggestedQuantity: 12,
        reason: "Below reorder point"
      }),
      candidate({ type: "Order", planningSegmentId: "segment" })
    ]);

    const inserted = await f.db
      .selectFrom("planningAction")
      .select("id")
      .where("companyId", "=", f.companyId)
      .where("planningSegmentId", "=", "segment")
      .executeTakeFirstOrThrow();
    expect(diff?.changes).toMatchObject([
      {
        change: "Created",
        planningActionId: inserted.id,
        type: "Order",
        planningSegmentId: "segment",
        status: "Open",
        fieldChanges: null
      },
      {
        change: "Updated",
        planningActionId: `${f.prefix}-action-updated`,
        suggestedQuantity: 12,
        reason: "Below reorder point",
        routine: false,
        fieldChanges: { suggestedQuantity: { from: 10, to: 12 } }
      },
      {
        change: "Deleted",
        planningActionId: gone,
        type: "Make",
        status: "Dismissed",
        fieldChanges: null
      }
    ]);
  });

  // Assign and Action do not take the run's lock. The run log reports what
  // the statements did, not what the diff asked.
  for (const [name, candidates] of [
    ["update", () => [candidate({ type: "Order" })]],
    ["delete", () => []]
  ] as const) {
    test(`its ${name} leaves an action a person actioned after the read, and does not report it`, async ({
      connect
    }) => {
      const id = await seedPlanningAction(f, {
        key: "raced",
        type: "Order",
        periodId: week.id
      });
      const written = await whilePersonChanges(
        connect,
        (trx) =>
          trx
            .updateTable("planningAction")
            .set({ status: "Actioned" })
            .where("id", "=", id)
            .execute(),
        () => write(candidates())
      );
      expect(await actionsOf(f.companyId)).toMatchObject([
        { id, status: "Actioned", suggestedQuantity: 10 }
      ]);
      expect(written).toMatchObject({
        updates: [],
        deleteIds: [],
        changes: []
      });
    });
  }

  test("keeps the assignee a person chose after the read, updates the rest, and reports only the rest", async ({
    connect
  }) => {
    const id = await seedPlanningAction(f, {
      key: "raced",
      type: "Order",
      periodId: week.id
    });
    const written = await whilePersonChanges(
      connect,
      (trx) =>
        trx
          .updateTable("planningAction")
          .set({ assignee: null, assigneeOverridden: true })
          .where("id", "=", id)
          .execute(),
      () => write([candidate({ type: "Order", assignee: USER })])
    );
    expect(
      await f.db
        .selectFrom("planningAction")
        .select(["assignee", "suggestedQuantity"])
        .where("id", "=", id)
        .execute()
    ).toEqual([{ assignee: null, suggestedQuantity: 5 }]);
    expect(written?.changes).toHaveLength(1);
    expect(written?.changes[0]?.fieldChanges).toHaveProperty(
      "suggestedQuantity"
    );
    expect(written?.changes[0]?.fieldChanges).not.toHaveProperty("assignee");
  });

  // A run that started later read newer inputs: this one's plan is older.
  test("writes nothing when a newer run saved", async () => {
    await f.db
      .updateTable("companySettings")
      .set({ lastMrpRunStartedAt: "2290-01-01T10:00:00Z" })
      .where("id", "=", f.companyId)
      .execute();

    expect(
      await write([candidate({ type: "Order" })], {
        runStartedAt: "2290-01-01T09:59:59.999999Z"
      })
    ).toBeNull();
    expect(await actionsOf(f.companyId)).toEqual([]);

    await write([candidate({ type: "Order" })], {
      runStartedAt: "2290-01-01T10:00:00.000000Z"
    });
    expect(await actionsOf(f.companyId)).toHaveLength(1);
  });
});
