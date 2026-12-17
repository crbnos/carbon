// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// One scan on a picking list splits the count across every kit that needs the
// item: `inventoryLines` posts the split in one transaction, and refuses all
// of it when a line moved since the split was planned.

import { type Db } from "@tests/helpers/database";
import { handlesOf } from "@tests/helpers/handles";
import { createProjectCompany } from "@tests/helpers/project";
import { expect, test } from "@tests/helpers/test";
import { postPicking as postPickingBody } from "~/modules/inventory/inventory.service";
import { invokePosting } from "~/modules/shared/shared.service";

type Ctx = Parameters<typeof handlesOf>[0];

const postPicking = (ctx: Ctx, input: Parameters<typeof postPickingBody>[1]) =>
  invokePosting(handlesOf(ctx), "post-picking", input, postPickingBody);

/** Two lines of one item on a list: 2 for the first kit, 1 for the second. */
async function twoKits(db: Db, key: string) {
  const f = await createProjectCompany(db, { costTreatment: "Expense" });
  const { itemId, locationId } = await f.addStockedItem(key, {
    quantity: 5,
    unitCost: 10
  });
  const job = await f.addConsumeToProjectJob(key, {
    locationId,
    materialItemId: itemId,
    quantityPerParent: 3,
    jobQuantity: 1,
    consumeToProject: false
  });
  const pickingListId = `${f.prefix}-${key}-pl`;
  const first = `${f.prefix}-${key}-a`;
  const second = `${f.prefix}-${key}-b`;
  await f.db.transaction().execute(async (trx) => {
    await trx
      .insertInto("pickingList")
      .values({
        id: pickingListId,
        pickingListId: `${f.prefix}-PL-${key}`,
        status: "In Progress",
        locationId,
        companyId: f.companyId,
        createdBy: "system"
      })
      .execute();
    await trx
      .insertInto("pickingListLine")
      .values(
        [
          { id: first, quantityToPick: 2 },
          { id: second, quantityToPick: 1 }
        ].map((line) => ({
          ...line,
          pickingListId,
          jobId: job.jobId,
          jobMaterialId: job.materialId,
          jobOperationId: job.operationId,
          itemId,
          companyId: f.companyId,
          createdBy: "system"
        }))
      )
      .execute();
  });
  const picked = async () =>
    Object.fromEntries(
      (
        await f.db
          .selectFrom("pickingListLine")
          .select(["id", "quantityPicked"])
          .where("pickingListId", "=", pickingListId)
          .where("companyId", "=", f.companyId)
          .execute()
      ).map((line) => [line.id, Number(line.quantityPicked)])
    );
  return { f, locationId, pickingListId, first, second, picked };
}

test("a split picks every kit's share together", async ({ db }) => {
  const { f, locationId, pickingListId, first, second, picked } = await twoKits(
    db,
    "split"
  );

  const result = await postPicking(f.ctx, {
    type: "inventoryLines",
    pickingListId,
    locationId,
    picks: [
      { pickingListLineId: first, quantity: 2, expectedPicked: 0 },
      { pickingListLineId: second, quantity: 1, expectedPicked: 0 }
    ]
  });

  expect(result.error).toBeNull();
  expect(await picked()).toEqual({ [first]: 2, [second]: 1 });
});

test("a split planned before another pick picks nothing", async ({ db }) => {
  const { f, locationId, pickingListId, first, second, picked } = await twoKits(
    db,
    "stale"
  );
  // Another device picks the second kit after the scan was planned.
  expect(
    (
      await postPicking(f.ctx, {
        type: "inventory",
        pickingListId,
        pickingListLineId: second,
        quantity: 1,
        locationId
      })
    ).error
  ).toBeNull();

  const result = await postPicking(f.ctx, {
    type: "inventoryLines",
    pickingListId,
    locationId,
    picks: [
      { pickingListLineId: first, quantity: 2, expectedPicked: 0 },
      { pickingListLineId: second, quantity: 1, expectedPicked: 0 }
    ]
  });

  expect(result.error?.message).toContain("This list changed since the scan");
  expect(await picked()).toEqual({ [first]: 0, [second]: 1 });
  const firstLedger = await f.db
    .selectFrom("itemLedger")
    .select("id")
    .where("companyId", "=", f.companyId)
    .where("documentLineId", "=", first)
    .execute();
  expect(firstLedger).toEqual([]);
});

test("a split on a closed list is refused", async ({ db }) => {
  const { f, locationId, pickingListId, first, picked } = await twoKits(
    db,
    "closed"
  );
  await f.db
    .updateTable("pickingList")
    .set({ status: "Completed" })
    .where("id", "=", pickingListId)
    .where("companyId", "=", f.companyId)
    .execute();

  const result = await postPicking(f.ctx, {
    type: "inventoryLines",
    pickingListId,
    locationId,
    picks: [{ pickingListLineId: first, quantity: 2, expectedPicked: 0 }]
  });

  expect(result.error?.message).toContain("This picking list is closed");
  expect((await picked())[first]).toBe(0);
});
