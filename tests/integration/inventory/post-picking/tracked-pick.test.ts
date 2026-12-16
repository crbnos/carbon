// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Picking part of a lot splits it: the lot on the shelf keeps its identity and
// loses the quantity, and a new lot, split from it, goes to lineside. Unpicking
// undoes the split, so the lot reads as if it was never picked.

import { type Company, unwrap, USER } from "@tests/helpers/company";
import { lotsOf, seedLot, trackedActivities } from "@tests/helpers/lot-stock";
import {
  createBin,
  createPickingList,
  createTrackedMaterialJob
} from "@tests/helpers/picking";
import { expect, test } from "@tests/helpers/test";
import { describe } from "vitest";
import { pickPickingListLineEntity } from "~/modules/inventory/inventory.server";

/** A picking list line for `needed` of a tracked part from the shelf, and one
 *  lot or serial of `onShelf` of it there. */
async function pickableLot(
  company: Company,
  {
    tracking = "Batch",
    needed,
    onShelf,
    plannedFrom
  }: {
    tracking?: "Batch" | "Serial";
    needed: number;
    onShelf: number;
    /** The bin the list planned, when the lot is in another one. */
    plannedFrom?: string;
  }
) {
  const job = await createTrackedMaterialJob(company, tracking, {
    material: needed
  });
  const shelf = await createBin(company, "shelf");
  const lineside = await createBin(company, "lineside");
  const list = await createPickingList(company, job, {
    // The second line is never picked: it keeps the list open to unpick.
    quantities: [needed, 1],
    from: plannedFrom ?? shelf,
    to: lineside
  });
  const lotId = `${company.prefix}-lot`;
  await seedLot(company.db, {
    id: lotId,
    readableId: "LOT-1",
    itemId: company.partId,
    companyId: company.companyId,
    createdBy: USER,
    stock: [
      {
        locationId: company.locationId,
        storageUnitId: shelf,
        quantity: onShelf
      }
    ]
  });
  return {
    shelf,
    lineside,
    lotId,
    materialId: job.materialId,
    line: {
      pickingListId: list.pickingListId,
      pickingListLineId: list.lineIds[0]!
    }
  };
}

type Pick = Awaited<ReturnType<typeof pickableLot>>;

const lots = (company: Company) =>
  lotsOf(company.db, company.companyId, company.partId);

const activities = (company: Company) =>
  trackedActivities(company.db, company.companyId, ["Split", "Pick"]);

/** The line's picked quantity and lots, and the bin the job draws from. */
async function lineOf(company: Company, { line, materialId }: Pick) {
  const { db } = company;
  const [row, allocations, material] = await Promise.all([
    db
      .selectFrom("pickingListLine")
      .select(["status", "quantityPicked"])
      .where("id", "=", line.pickingListLineId)
      .executeTakeFirstOrThrow(),
    db
      .selectFrom("pickingListLineTrackedEntity")
      .select(["trackedEntityId", "quantityPicked"])
      .where("pickingListLineId", "=", line.pickingListLineId)
      .execute(),
    db
      .selectFrom("jobMaterial")
      .select("storageUnitId")
      .where("id", "=", materialId)
      .executeTakeFirstOrThrow()
  ]);
  return {
    status: row.status,
    picked: Number(row.quantityPicked),
    lots: allocations.map((allocation) => [
      allocation.trackedEntityId,
      Number(allocation.quantityPicked)
    ]),
    consumesFrom: material.storageUnitId
  };
}

describe("a lot on a picking list", () => {
  test("a pick of part of a lot sends a new lot, split from it, to lineside", async ({
    as,
    company
  }) => {
    const pick = await pickableLot(company, { needed: 6, onShelf: 8 });

    unwrap(
      await pickPickingListLineEntity(as.system(), {
        ...pick.line,
        trackedEntityId: pick.lotId,
        fromStorageUnitId: pick.shelf,
        quantity: 6
      })
    );

    const [, child] = await lots(company);
    expect(await lots(company)).toEqual([
      {
        id: pick.lotId,
        quantity: 2,
        status: "Available",
        splitFrom: null,
        stock: { [pick.shelf]: 2 }
      },
      {
        id: child!.id,
        quantity: 6,
        status: "Available",
        splitFrom: pick.lotId,
        stock: { [pick.lineside]: 6 }
      }
    ]);
    expect(await lineOf(company, pick)).toEqual({
      status: "Picked",
      picked: 6,
      lots: [[child!.id, 6]],
      consumesFrom: pick.lineside
    });
    expect(await activities(company)).toEqual(
      expect.arrayContaining([
        {
          type: "Split",
          inputs: { [pick.lotId]: 6 },
          outputs: { [child!.id]: 6 }
        },
        { type: "Pick", inputs: { [child!.id]: 6 }, outputs: {} }
      ])
    );
  });

  test("an unpick puts the split lot back into the lot it came from", async ({
    as,
    company
  }) => {
    const ctx = as.system();
    const pick = await pickableLot(company, { needed: 6, onShelf: 8 });
    unwrap(
      await pickPickingListLineEntity(ctx, {
        ...pick.line,
        trackedEntityId: pick.lotId,
        fromStorageUnitId: pick.shelf,
        quantity: 6
      })
    );
    const [, child] = await lots(company);

    unwrap(
      await pickPickingListLineEntity(ctx, {
        ...pick.line,
        trackedEntityId: child!.id,
        quantity: 6,
        unpick: true
      })
    );

    expect(await lots(company)).toEqual([
      {
        id: pick.lotId,
        quantity: 8,
        status: "Available",
        splitFrom: null,
        stock: { [pick.shelf]: 8 }
      },
      {
        id: child!.id,
        quantity: 0,
        status: "Consumed",
        splitFrom: pick.lotId,
        stock: {}
      }
    ]);
    expect(await lineOf(company, pick)).toEqual({
      status: "Pending",
      picked: 0,
      lots: [],
      consumesFrom: pick.shelf
    });
    expect(await activities(company)).toEqual([]);
  });

  test("a pick of a whole lot moves the lot itself", async ({
    as,
    company
  }) => {
    const pick = await pickableLot(company, { needed: 8, onShelf: 8 });

    unwrap(
      await pickPickingListLineEntity(as.system(), {
        ...pick.line,
        trackedEntityId: pick.lotId,
        fromStorageUnitId: pick.shelf,
        quantity: 8
      })
    );

    expect(await lots(company)).toEqual([
      {
        id: pick.lotId,
        quantity: 8,
        status: "Available",
        splitFrom: null,
        stock: { [pick.lineside]: 8 }
      }
    ]);
    expect(await activities(company)).toEqual([
      { type: "Pick", inputs: { [pick.lotId]: 8 }, outputs: {} }
    ]);
  });

  test("a pick of more than the lot holds is refused, and nothing moves", async ({
    as,
    company
  }) => {
    const pick = await pickableLot(company, { needed: 9, onShelf: 8 });

    const settled = await pickPickingListLineEntity(as.system(), {
      ...pick.line,
      trackedEntityId: pick.lotId,
      fromStorageUnitId: pick.shelf,
      quantity: 9
    });
    const error = settled.isErr() ? settled.error : null;

    expect(error).toMatchObject({
      category: "validation",
      message: "Pick of 9 exceeds the 8 on hand for this lot"
    });
    expect((await lots(company)).map((lot) => lot.stock)).toEqual([
      { [pick.shelf]: 8 }
    ]);
    expect(await lineOf(company, pick)).toMatchObject({
      status: "Pending",
      picked: 0,
      lots: []
    });
  });
});

test("a serial moves to lineside when picked and back to its shelf when unpicked", async ({
  as,
  company
}) => {
  const ctx = as.system();
  const pick = await pickableLot(company, {
    tracking: "Serial",
    needed: 2,
    onShelf: 1
  });

  unwrap(
    await pickPickingListLineEntity(ctx, {
      ...pick.line,
      trackedEntityId: pick.lotId,
      fromStorageUnitId: pick.shelf,
      quantity: 1
    })
  );
  expect((await lots(company)).map((lot) => lot.stock)).toEqual([
    { [pick.lineside]: 1 }
  ]);
  expect(await lineOf(company, pick)).toEqual({
    status: "Picked",
    picked: 1,
    lots: [[pick.lotId, 1]],
    consumesFrom: pick.lineside
  });

  unwrap(
    await pickPickingListLineEntity(ctx, {
      ...pick.line,
      trackedEntityId: pick.lotId,
      quantity: 1,
      unpick: true
    })
  );
  expect(await lots(company)).toEqual([
    {
      id: pick.lotId,
      quantity: 1,
      status: "Available",
      splitFrom: null,
      stock: { [pick.shelf]: 1 }
    }
  ]);
  expect(await lineOf(company, pick)).toEqual({
    status: "Pending",
    picked: 0,
    lots: [],
    consumesFrom: pick.shelf
  });
  expect(await activities(company)).toEqual([]);
});

// A picker takes a lot from where it is, which need not be the bin the list
// planned. The unpick must put it back there.
describe.for(["Batch", "Serial"] as const)(
  "%s stock picked from a bin the list did not plan",
  (tracking) => {
    test("goes back to the bin it was picked from", async ({ as, company }) => {
      const ctx = as.system();
      const pick = await pickableLot(company, {
        tracking,
        needed: 1,
        onShelf: 1,
        plannedFrom: await createBin(company, "planned")
      });
      unwrap(
        await pickPickingListLineEntity(ctx, {
          ...pick.line,
          trackedEntityId: pick.lotId,
          fromStorageUnitId: pick.shelf,
          quantity: 1
        })
      );

      unwrap(
        await pickPickingListLineEntity(ctx, {
          ...pick.line,
          trackedEntityId: pick.lotId,
          quantity: 1,
          unpick: true
        })
      );

      expect((await lots(company)).map((lot) => lot.stock)).toEqual([
        { [pick.shelf]: 1 }
      ]);
    });
  }
);
