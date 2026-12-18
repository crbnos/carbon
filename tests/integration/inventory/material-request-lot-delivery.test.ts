// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

//
// An operator building a unit asks for three batch-tracked brackets. The
// request names the unit. The water spider scans the lot on the shelf, and
// delivering consumes three from it into that unit, as a station scan would:
// the operator scans nothing when the brackets arrive.

import {
  type Company,
  createCompany,
  createJob,
  USER,
  seedBatch
} from "@tests/helpers/company";
import { testId } from "@tests/helpers/database";
import { handlesOf } from "@tests/helpers/handles";
import { lotStock, seedLot, trackedActivities } from "@tests/helpers/lot-stock";
import { expect, test } from "@tests/helpers/test";
import { describe } from "vitest";
import { issueMaterial as issue } from "~/modules/inventory/inventory.service";
import { invokePosting } from "~/modules/shared/shared.service";

describe("material request lot delivery", () => {
  let f: Company;
  let shelfId: string;

  test.beforeAll(async ({ db }) => {
    f = await createCompany(db);
    shelfId = `${f.prefix}-shelf`;
    await seedBatch(f, async (trx) => {
      await trx
        .updateTable("item")
        .set({ itemTrackingType: "Batch" })
        .where("id", "=", f.partId)
        .where("companyId", "=", f.companyId)
        .execute();
      await trx
        .insertInto("storageUnit")
        .values({
          id: shelfId,
          name: "Bracket shelf",
          locationId: f.locationId,
          companyId: f.companyId,
          createdBy: USER
        })
        .execute();
    });
  });

  const deliver = (materialRequestId: string, input: Record<string, unknown>) =>
    invokePosting(
      handlesOf(f.ctx),
      "issue",
      { type: "resolveMaterialRequest", materialRequestId, ...input } as never,
      issue
    );

  /**
   * A job whose bracket line needs three, the unit it builds, a lot of five
   * brackets on the shelf, and an open request for three for the unit (or
   * for none).
   */
  async function openRequest(key: string, { withUnit = true } = {}) {
    const job = await createJob(f, key);
    await f.db
      .updateTable("jobMaterial")
      .set({ quantity: 3, estimatedQuantity: 3, requiresBatchTracking: true })
      .where("id", "=", job.materialId)
      .execute();
    const unitId = testId();
    await seedBatch(f, (trx) =>
      trx
        .insertInto("trackedEntity")
        .values({
          id: unitId,
          quantity: 1,
          status: "Reserved",
          sourceDocument: "Item",
          sourceDocumentId: f.assemblyId,
          itemId: f.assemblyId,
          companyId: f.companyId,
          createdBy: USER
        })
        .execute()
    );
    const lotId = testId();
    await seedLot(f.db, {
      id: lotId,
      readableId: `LOT-${key}`,
      itemId: f.partId,
      companyId: f.companyId,
      createdBy: USER,
      stock: [{ locationId: f.locationId, storageUnitId: shelfId, quantity: 5 }]
    });
    const request = await f.db
      .insertInto("materialRequest")
      .values({
        companyId: f.companyId,
        locationId: f.locationId,
        jobOperationId: job.operationId,
        itemId: f.partId,
        jobMaterialId: job.materialId,
        parentTrackedEntityId: withUnit ? unitId : null,
        quantity: 3,
        createdBy: USER
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    return { job, unitId, lotId, requestId: request.id };
  }

  const requestOf = async (id: string) => {
    const row = await f.db
      .selectFrom("materialRequest")
      .select(["status", "storageUnitId", "deliveredQuantity"])
      .where("id", "=", id)
      .executeTakeFirstOrThrow();
    return {
      ...row,
      deliveredQuantity:
        row.deliveredQuantity === null ? null : Number(row.deliveredQuantity)
    };
  };

  test("a scanned lot is consumed into the request's unit from its bin, and the request resolves with what was delivered", async () => {
    const { unitId, lotId, requestId } = await openRequest("deliver");

    const result = await deliver(requestId, {
      trackedEntities: [{ trackedEntityId: lotId, quantity: 3 }]
    });

    expect(result.error).toBeNull();
    expect(await requestOf(requestId)).toEqual({
      status: "Resolved",
      storageUnitId: shelfId,
      deliveredQuantity: 3
    });
    // Two stay on the shelf; three left it into the unit.
    expect(
      (await lotStock(f.db, f.companyId, lotId)).filter(
        (row) => row.quantity !== 0
      )
    ).toEqual([
      { locationId: f.locationId, storageUnitId: shelfId, quantity: 2 }
    ]);
    const consumed = (
      await trackedActivities(f.db, f.companyId, ["Consume"])
    ).filter((activity) => unitId in activity.outputs);
    expect(consumed.map((activity) => Object.values(activity.inputs))).toEqual([
      [3]
    ]);
  });

  test("a retried lot delivery answers as the first did and consumes nothing twice", async () => {
    const { lotId, requestId } = await openRequest("replay");
    const lots = [{ trackedEntityId: lotId, quantity: 3 }];
    expect(
      (await deliver(requestId, { trackedEntities: lots })).error
    ).toBeNull();

    const replay = await deliver(requestId, { trackedEntities: lots });

    expect(replay.error).toBeNull();
    expect(replay.data).toMatchObject({ alreadyResolved: true });
    expect(
      (await lotStock(f.db, f.companyId, lotId)).find(
        (row) => row.storageUnitId === shelfId
      )?.quantity
    ).toBe(2);
  });

  test("more than the request asks for is refused, and the request stays open", async () => {
    const { lotId, requestId } = await openRequest("over");

    const result = await deliver(requestId, {
      trackedEntities: [{ trackedEntityId: lotId, quantity: 4 }]
    });

    expect(result.error?.message).toBe("Deliver no more than the 3 asked for");
    expect((await requestOf(requestId)).status).toBe("Open");
  });

  test("a lot of another part is refused", async () => {
    const { requestId } = await openRequest("other-part");
    const otherLot = testId();
    await seedLot(f.db, {
      id: otherLot,
      readableId: "LOT-OTHER",
      itemId: f.assemblyId,
      companyId: f.companyId,
      createdBy: USER,
      stock: [{ locationId: f.locationId, storageUnitId: shelfId, quantity: 5 }]
    });

    const result = await deliver(requestId, {
      trackedEntities: [{ trackedEntityId: otherLot, quantity: 1 }]
    });

    expect(result.error?.message).toBe(
      "LOT-OTHER is not the part this request asks for"
    );
  });

  test("a line the station already filled is refused, not issued past", async () => {
    const { job, lotId, requestId } = await openRequest("filled");
    await f.db
      .updateTable("jobMaterial")
      .set({ quantityIssued: 3 })
      .where("id", "=", job.materialId)
      .execute();

    const result = await deliver(requestId, {
      trackedEntities: [{ trackedEntityId: lotId, quantity: 3 }]
    });

    expect(result.error?.message).toBe("This job already has all its Bracket");
    expect((await requestOf(requestId)).status).toBe("Open");
  });

  test("a request that names no unit is scanned in at the station: its lots are refused", async () => {
    const { lotId, requestId } = await openRequest("no-unit", {
      withUnit: false
    });

    const result = await deliver(requestId, {
      trackedEntities: [{ trackedEntityId: lotId, quantity: 3 }]
    });

    expect(result.error?.message).toBe(
      "This request names no unit: scan serial and batch parts in at the station"
    );
  });

  test("a serial or batch part is not delivered from a bin by quantity, nor from a bin and lots together", async () => {
    const { lotId, requestId } = await openRequest("by-bin");

    expect(
      (await deliver(requestId, { storageUnitId: shelfId, quantity: 3 })).error
        ?.message
    ).toBe("Scan the serial or batch numbers you deliver");
    expect(
      (
        await deliver(requestId, {
          storageUnitId: shelfId,
          quantity: 3,
          trackedEntities: [{ trackedEntityId: lotId, quantity: 3 }]
        })
      ).error?.message
    ).toBe("Deliver from a bin or from scanned lots, not both");
  });
});
