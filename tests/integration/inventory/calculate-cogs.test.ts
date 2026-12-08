// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { createCharge } from "@tests/helpers/charge";
import type { Db } from "@tests/helpers/database";
import { expect, test } from "@tests/helpers/test";
import { calculateCOGS } from "~/modules/shared/shared.service";

const relieve = (db: Db, args: Parameters<typeof calculateCOGS>[1]) =>
  db.transaction().execute((trx) => calculateCOGS(trx, args));

// A FIFO serial item with a receipt of two units at 100 (the oldest layer)
// and one unit returned to stock at 60 — a fixed asset's net book value.
test("a serial unit returned to stock is relieved from its own cost layer", async ({
  db
}) => {
  const charge = await createCharge(db);

  const item = await db
    .insertInto("item")
    .values({
      readableId: `${charge.companyId}-VEH`,
      name: "Vehicle",
      type: "Part",
      itemTrackingType: "Serial",
      companyId: charge.companyId,
      createdBy: "system"
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  // An item insert may already have created its cost row.
  await db.deleteFrom("itemCost").where("itemId", "=", item.id).execute();
  await db
    .insertInto("itemCost")
    .values({
      itemId: item.id,
      costingMethod: "FIFO",
      unitCost: 100,
      companyId: charge.companyId,
      createdBy: "system"
    })
    .execute();
  const unit = (readableId: string) =>
    db
      .insertInto("trackedEntity")
      .values({
        readableId,
        itemId: item.id,
        quantity: 1,
        sourceDocument: "Item",
        sourceDocumentId: item.id,
        companyId: charge.companyId,
        createdBy: "system"
      })
      .returning("id")
      .executeTakeFirstOrThrow();
  const returned = await unit("SN-1");
  const received = await unit("SN-2");

  const layer = (
    postingDate: string,
    quantity: number,
    cost: number,
    trackedEntityId: string | null
  ) =>
    db
      .insertInto("costLedger")
      .values({
        itemLedgerType: "Purchase",
        costLedgerType: "Direct Cost",
        adjustment: false,
        itemId: item.id,
        quantity,
        cost,
        remainingQuantity: quantity,
        postingDate,
        trackedEntityId,
        companyId: charge.companyId
      })
      .returning("id")
      .executeTakeFirstOrThrow();
  const receipt = await layer("2026-01-01", 2, 200, null);
  const returnLayer = await layer("2026-06-01", 1, 60, returned.id);

  const remaining = async (id: string) =>
    Number(
      (
        await db
          .selectFrom("costLedger")
          .select("remainingQuantity")
          .where("id", "=", id)
          .executeTakeFirstOrThrow()
      ).remainingQuantity
    );

  // The returned unit leaves at its own 60, not the oldest layer's 100.
  const own = await relieve(db, {
    itemId: item.id,
    quantity: 1,
    companyId: charge.companyId,
    trackedEntityIds: [returned.id]
  });
  expect(own.totalCost).toEqual(60);
  expect(await remaining(returnLayer.id)).toEqual(0);
  expect(await remaining(receipt.id)).toEqual(2);

  // Put the returned layer back: another unit must not eat it.
  await db
    .updateTable("costLedger")
    .set({ remainingQuantity: 1 })
    .where("id", "=", returnLayer.id)
    .execute();
  const other = await relieve(db, {
    itemId: item.id,
    quantity: 1,
    companyId: charge.companyId,
    trackedEntityIds: [received.id]
  });
  expect(other.totalCost).toEqual(100);
  expect(await remaining(returnLayer.id)).toEqual(1);

  // Nor does a consumer that names no unit, until nothing else is left.
  const anonymous = await relieve(db, {
    itemId: item.id,
    quantity: 2,
    companyId: charge.companyId
  });
  expect(anonymous.totalCost).toEqual(160);
  expect(await remaining(returnLayer.id)).toEqual(0);
});

// Children of a layer cover different units of it, in order; children of a
// layer stamped for one serial all belong to that unit (a revaluation and a
// write-down of that serial).
test("a stamped layer relieves every child; an unstamped layer one child per unit", async ({
  db
}) => {
  const charge = await createCharge(db);

  const item = await db
    .insertInto("item")
    .values({
      readableId: `${charge.companyId}-REFURB`,
      name: "Refurbished unit",
      type: "Part",
      itemTrackingType: "Serial",
      companyId: charge.companyId,
      createdBy: "system"
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  await db.deleteFrom("itemCost").where("itemId", "=", item.id).execute();
  await db
    .insertInto("itemCost")
    .values({
      itemId: item.id,
      costingMethod: "FIFO",
      unitCost: 100,
      companyId: charge.companyId,
      createdBy: "system"
    })
    .execute();
  const serial = await db
    .insertInto("trackedEntity")
    .values({
      readableId: "SN-0050",
      itemId: item.id,
      quantity: 1,
      sourceDocument: "Item",
      sourceDocumentId: item.id,
      companyId: charge.companyId,
      createdBy: "system"
    })
    .returning("id")
    .executeTakeFirstOrThrow();

  const row = (values: {
    quantity: number;
    cost: number;
    postingDate?: string;
    trackedEntityId?: string | null;
    appliesToCostLedgerId?: string | null;
    // One transaction gives every row one createdAt, and children
    // apply in createdAt order.
    createdAt?: string;
  }) =>
    db
      .insertInto("costLedger")
      .values({
        itemLedgerType: "Purchase",
        costLedgerType: values.appliesToCostLedgerId
          ? "Revaluation"
          : "Direct Cost",
        adjustment: Boolean(values.appliesToCostLedgerId),
        appliesToCostLedgerId: values.appliesToCostLedgerId ?? null,
        itemId: item.id,
        quantity: values.quantity,
        cost: values.cost,
        remainingQuantity: values.quantity,
        postingDate: values.postingDate ?? "2026-01-01",
        trackedEntityId: values.trackedEntityId ?? null,
        ...(values.createdAt ? { createdAt: values.createdAt } : {}),
        companyId: charge.companyId
      })
      .returning("id")
      .executeTakeFirstOrThrow();

  // The serial's own layer at 100.00 with a 200.00 revaluation and a
  // 50.00 write-down: it leaves at 250.00.
  const own = await row({
    quantity: 1,
    cost: 100,
    trackedEntityId: serial.id
  });
  await row({ quantity: 1, cost: 200, appliesToCostLedgerId: own.id });
  await row({ quantity: 1, cost: -50, appliesToCostLedgerId: own.id });

  const refurbished = await relieve(db, {
    itemId: item.id,
    quantity: 1,
    companyId: charge.companyId,
    trackedEntityIds: [serial.id]
  });
  expect(refurbished.totalCost).toEqual(250);

  // An unstamped layer of 4 at 100.00 with two price variance children
  // of 2 units each (+4.00 and +8.00): the first two units take the
  // first child, the next two the second — unchanged.
  const receipt = await row({
    quantity: 4,
    cost: 400,
    postingDate: "2026-02-01"
  });
  await row({
    quantity: 2,
    cost: 4,
    appliesToCostLedgerId: receipt.id,
    createdAt: "2026-02-02T00:00:00Z"
  });
  await row({
    quantity: 2,
    cost: 8,
    appliesToCostLedgerId: receipt.id,
    createdAt: "2026-02-03T00:00:00Z"
  });

  const first = await relieve(db, {
    itemId: item.id,
    quantity: 2,
    companyId: charge.companyId
  });
  expect(first.totalCost).toEqual(204);
  const second = await relieve(db, {
    itemId: item.id,
    quantity: 2,
    companyId: charge.companyId
  });
  expect(second.totalCost).toEqual(208);
});

// Project stock (Projects Phase 2a): a quantity drawn for a project relieves
// that project's layers only; a quantity with no project relieves common
// layers only.
test("the stripe decides which layers a quantity relieves", async ({ db }) => {
  const charge = await createCharge(db);

  const item = await db
    .insertInto("item")
    .values({
      readableId: `${charge.companyId}-STRIPE`,
      name: "Striped part",
      type: "Part",
      itemTrackingType: "Inventory",
      companyId: charge.companyId,
      createdBy: "system"
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  await db.deleteFrom("itemCost").where("itemId", "=", item.id).execute();
  await db
    .insertInto("itemCost")
    .values({
      itemId: item.id,
      costingMethod: "FIFO",
      unitCost: 10,
      companyId: charge.companyId,
      createdBy: "system"
    })
    .execute();
  const project = await db
    .insertInto("project")
    .values({
      name: "Striped project",
      identifier: "STRP",
      status: "Released",
      costTreatment: "Expense",
      projectStock: true,
      companyId: charge.companyId,
      createdBy: "system"
    })
    .returning("id")
    .executeTakeFirstOrThrow();

  const layer = (postingDate: string, cost: number, projectId: string | null) =>
    db
      .insertInto("costLedger")
      .values({
        itemLedgerType: "Purchase",
        costLedgerType: "Direct Cost",
        adjustment: false,
        itemId: item.id,
        quantity: 5,
        cost,
        remainingQuantity: 5,
        postingDate,
        projectId,
        companyId: charge.companyId
      })
      .returning("id")
      .executeTakeFirstOrThrow();
  // The project layer is the older one, so plain FIFO would take it.
  const projectLayer = await layer("2026-01-01", 60, project.id);
  const commonLayer = await layer("2026-02-01", 50, null);

  const remaining = async (id: string) =>
    Number(
      (
        await db
          .selectFrom("costLedger")
          .select("remainingQuantity")
          .where("id", "=", id)
          .executeTakeFirstOrThrow()
      ).remainingQuantity
    );

  const forProject = await relieve(db, {
    itemId: item.id,
    quantity: 1,
    companyId: charge.companyId,
    projectId: project.id
  });
  expect(forProject.totalCost).toEqual(12);
  expect(await remaining(projectLayer.id)).toEqual(4);
  expect(await remaining(commonLayer.id)).toEqual(5);

  const common = await relieve(db, {
    itemId: item.id,
    quantity: 1,
    companyId: charge.companyId
  });
  expect(common.totalCost).toEqual(10);
  expect(await remaining(projectLayer.id)).toEqual(4);
  expect(await remaining(commonLayer.id)).toEqual(4);
});
