// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// What production left of a picked lot goes back into the lot on the shelf it
// was split from, so a pick and its return leave no fragments behind.

import type { ServiceContext } from "@carbon/api/service-fn.server";
import { type Company, unwrap, USER, seedBatch } from "@tests/helpers/company";
import { lotsOf, seedLot, trackedActivities } from "@tests/helpers/lot-stock";
import {
  addNextOperation,
  createBin,
  createPickingList,
  createTrackedMaterialJob,
  issueLot
} from "@tests/helpers/picking";
import { expect, test } from "@tests/helpers/test";
import {
  pickPickingListLineEntity,
  setPickingListStatus
} from "~/modules/inventory/inventory.server";
import {
  cancelJob,
  setJobOperationStatus
} from "~/modules/production/production.server";

/** A job that needs 6 of a batch part, all 6 picked to lineside from a lot of 8
 *  on the shelf. */
async function pickedLot(company: Company, ctx: ServiceContext) {
  const job = await createTrackedMaterialJob(company, "Batch", { material: 6 });
  const shelf = await createBin(company, "shelf");
  const lineside = await createBin(company, "lineside");
  const list = await createPickingList(company, job, {
    quantities: [6],
    from: shelf,
    to: lineside
  });
  const shelfLot = `${company.prefix}-lot`;
  await seedLot(company.db, {
    id: shelfLot,
    readableId: "LOT-1",
    itemId: company.partId,
    companyId: company.companyId,
    createdBy: USER,
    stock: [
      { locationId: company.locationId, storageUnitId: shelf, quantity: 8 }
    ]
  });
  unwrap(
    await pickPickingListLineEntity(ctx, {
      pickingListId: list.pickingListId,
      pickingListLineId: list.lineIds[0]!,
      trackedEntityId: shelfLot,
      fromStorageUnitId: shelf,
      quantity: 6
    })
  );
  const [, picked] = await lots(company);
  return { ...job, ...list, shelf, lineside, shelfLot, pickedLot: picked!.id };
}

type Picked = Awaited<ReturnType<typeof pickedLot>>;

const lots = (company: Company) =>
  lotsOf(company.db, company.companyId, company.partId);

async function pickOf(company: Company, { pickingListId, lineIds }: Picked) {
  const [line, list, allocations] = await Promise.all([
    company.db
      .selectFrom("pickingListLine")
      .select(["quantityPicked", "quantityReturned"])
      .where("id", "=", lineIds[0]!)
      .executeTakeFirstOrThrow(),
    company.db
      .selectFrom("pickingList")
      .select("status")
      .where("id", "=", pickingListId)
      .executeTakeFirstOrThrow(),
    company.db
      .selectFrom("pickingListLineTrackedEntity")
      .select(["trackedEntityId", "quantityPicked"])
      .where("pickingListLineId", "=", lineIds[0]!)
      .execute()
  ]);
  return {
    picked: Number(line.quantityPicked),
    returned: Number(line.quantityReturned),
    list: list.status,
    allocated: Object.fromEntries(
      allocations.map((row) => [
        row.trackedEntityId,
        Number(row.quantityPicked)
      ])
    )
  };
}

const finishes = {
  "its operation finishes, and the company returns by operation": async (
    company: Company,
    ctx: ServiceContext,
    job: Picked
  ) => {
    await addNextOperation(company, job);
    await seedBatch(company, (trx) =>
      trx
        .updateTable("companySettings")
        .set({ returnPickedMaterialTiming: "operation" })
        .where("id", "=", company.companyId)
        .execute()
    );
    unwrap(
      await setJobOperationStatus(ctx, { id: job.operationId, status: "Done" })
    );
  },
  "its job completes": async (
    _company: Company,
    ctx: ServiceContext,
    job: Picked
  ) =>
    unwrap(
      await setJobOperationStatus(ctx, { id: job.operationId, status: "Done" })
    ),
  "its job is cancelled": async (
    _company: Company,
    ctx: ServiceContext,
    job: Picked
  ) => unwrap(await cancelJob(ctx, { jobId: job.jobId }))
};

test.for(Object.entries(finishes))(
  "the leftover of a picked lot returns into its shelf lot when %s",
  async ([, finish], { as, company }) => {
    const ctx = as.system();
    const job = await pickedLot(company, ctx);
    await issueLot(company, job, job.pickedLot, 2);
    const [, , consumed] = await lots(company);

    await finish(company, ctx, job);

    // 8 - 6 picked + 4 left over = 6 on the shelf; no lot was made for the 4.
    expect(await lots(company)).toEqual([
      {
        id: job.shelfLot,
        quantity: 6,
        status: "Available",
        splitFrom: null,
        stock: { [job.shelf]: 6 }
      },
      {
        id: job.pickedLot,
        quantity: 0,
        status: "Consumed",
        splitFrom: job.shelfLot,
        stock: {}
      },
      {
        id: consumed!.id,
        quantity: 2,
        status: "Consumed",
        splitFrom: job.pickedLot,
        stock: {}
      }
    ]);
    expect(
      await trackedActivities(company.db, company.companyId, ["Merge"])
    ).toEqual([
      {
        type: "Merge",
        inputs: { [job.pickedLot]: 4 },
        outputs: { [job.shelfLot]: 4 }
      }
    ]);
    expect(await pickOf(company, job)).toEqual({
      picked: 6,
      returned: 4,
      list: "Completed",
      allocated: { [job.pickedLot]: 2 }
    });
  }
);

test("a leftover whose shelf lot is used up returns to the shelf as a lot of its own", async ({
  as,
  company
}) => {
  const ctx = as.system();
  const job = await pickedLot(company, ctx);
  await issueLot(company, job, job.shelfLot, 2);

  unwrap(await cancelJob(ctx, { jobId: job.jobId }));

  expect(await lots(company)).toEqual([
    {
      id: job.shelfLot,
      quantity: 2,
      status: "Consumed",
      splitFrom: null,
      stock: {}
    },
    {
      id: job.pickedLot,
      quantity: 6,
      status: "Available",
      splitFrom: job.shelfLot,
      stock: { [job.shelf]: 6 }
    }
  ]);
  expect(
    await trackedActivities(company.db, company.companyId, ["Merge"])
  ).toEqual([]);
});

test("a cancel closes a picking list that was reopened, after the lot went back", async ({
  as,
  company
}) => {
  const ctx = as.system();
  const job = await pickedLot(company, ctx);
  unwrap(
    await setPickingListStatus(ctx, {
      pickingListId: job.pickingListId,
      status: "In Progress"
    })
  );

  unwrap(await cancelJob(ctx, { jobId: job.jobId }));

  expect((await lots(company))[0]).toMatchObject({
    id: job.shelfLot,
    quantity: 8,
    stock: { [job.shelf]: 8 }
  });
  expect(await pickOf(company, job)).toEqual({
    picked: 6,
    returned: 6,
    list: "Cancelled",
    allocated: {}
  });
});
