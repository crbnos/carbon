// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Runs against the local database and PostgREST; skipped without them.

import { describe, expect } from "vitest";
import { getJobReleaseReadiness } from "~/modules/production/production.service";
import {
  type Fixture,
  jobFixture,
  seed,
  USER,
  workCenterFixture
} from "./fixtures/always-post";
import { twoCompanyTest } from "./two-companies";

// PostgREST returns at most this many rows per request (`max_rows`).
const ROW_CAP = 1000;

const makeMethodOf = async (f: Fixture, jobId: string) =>
  (
    await f.db
      .selectFrom("jobMakeMethod")
      .select("id")
      .where("jobId", "=", jobId)
      .where("parentMaterialId", "is", null)
      .executeTakeFirstOrThrow()
  ).id;

const line = (f: Fixture, jobId: string, jobMakeMethodId: string) => ({
  jobId,
  jobMakeMethodId,
  itemId: f.partId,
  itemType: "Part" as const,
  methodType: "Pull from Inventory" as const,
  description: "Fastener",
  quantity: 1,
  estimatedQuantity: 1,
  unitOfMeasureCode: "EA",
  companyId: f.companyId,
  createdBy: USER
});

/** A made item a job can hold as a sub-assembly. */
async function bracket(f: Fixture) {
  const id = `${f.prefix}-bracket`;
  await seed(f, (trx) =>
    trx
      .insertInto("item")
      .values({
        id,
        readableId: id,
        name: "Bracket",
        type: "Part",
        itemTrackingType: "Inventory",
        replenishmentSystem: "Make",
        companyId: f.companyId,
        createdBy: USER
      })
      .execute()
  );
  return id;
}

describe("getJobReleaseReadiness", () => {
  twoCompanyTest("reads materials and operations past the row cap", async ({ ours, theirs, client }) => {
    const { jobId, operationId } = await jobFixture(ours);
    const jobMakeMethodId = await makeMethodOf(ours, jobId);
    const processId = `${ours.prefix}-plating`;
    await seed(ours, async (trx) => {
      await trx
        .insertInto("jobMaterial")
        .values(
          Array.from({ length: ROW_CAP }, (_, index) => ({
            // Before the late bracket, whichever way the ids sort.
            ...line(ours, jobId, jobMakeMethodId),
            id: `${ours.prefix}-a${String(index).padStart(4, "0")}`
          }))
        )
        .execute();
      await trx
        .insertInto("process")
        .values({
          id: processId,
          name: "Plating",
          defaultStandardFactor: "Hours/Piece",
          companyId: ours.companyId,
          createdBy: USER
        })
        .execute();
      await trx
        .insertInto("supplierProcess")
        .values({
          supplierId: ours.supplierId,
          processId,
          companyId: ours.companyId,
          createdBy: USER
        })
        .execute();
      const operation = (id: string, description: string, process: string) => ({
        id,
        jobId,
        jobMakeMethodId,
        processId: process,
        description,
        companyId: ours.companyId,
        createdBy: USER
      });
      const { processId: machining } = await trx
        .selectFrom("jobOperation")
        .select("processId")
        .where("id", "=", operationId)
        .executeTakeFirstOrThrow();
      await trx
        .insertInto("jobOperation")
        .values([
          ...Array.from({ length: ROW_CAP }, (_, index) =>
            operation(
              `${ours.prefix}-a${String(index).padStart(4, "0")}`,
              "Machine",
              machining!
            )
          ),
          {
            // An outside operation release must put on a purchase order.
            ...operation(`${ours.prefix}-z`, "Plating", processId),
            operationType: "Outside Processing" as const
          }
        ])
        .execute();
      const interaction = await trx
        .insertInto("supplierInteraction")
        .values({ supplierId: ours.supplierId, companyId: ours.companyId })
        .returning("id")
        .executeTakeFirstOrThrow();
      for (const [key, status] of [
        ["draft", "Draft"],
        ["sent", "To Receive"]
      ] as const) {
        await trx
          .insertInto("purchaseOrder")
          .values({
            id: `${ours.prefix}-po-${key}`,
            purchaseOrderId: `PO-${key}`,
            supplierId: ours.supplierId,
            supplierInteractionId: interaction.id,
            status,
            currencyCode: "USD",
            exchangeRate: 1,
            companyId: ours.companyId,
            createdBy: USER
          })
          .execute();
      }
    });
    // A sub-assembly nothing on the floor builds. Its trigger makes its method.
    await ours.db
      .insertInto("jobMaterial")
      .values({
        ...line(ours, jobId, jobMakeMethodId),
        id: `${ours.prefix}-z-late`,
        itemId: await bracket(ours),
        methodType: "Make to Order",
        description: "Late Bracket"
      })
      .execute();

    const { data, error } = await getJobReleaseReadiness(
      client,
      [jobId],
      ours.companyId
    );

    expect(error).toBeNull();
    expect(data).toEqual({
      jobs: [
        {
          id: jobId,
          jobId: "J-1",
          status: "Draft",
          manufacturingBlocked: false,
          nothingToMake: false,
          makeToAssetError: null,
          missingAssemblies: [
            { makeMethodId: expect.any(String), description: "Late Bracket" }
          ],
          outsideOperationsWithoutSupplier: [],
          supplierIds: [ours.supplierId],
          materialsWithoutStorageUnit: []
        }
      ],
      suppliers: [
        {
          supplierId: ours.supplierId,
          draftPurchaseOrders: [
            { id: `${ours.prefix}-po-draft`, purchaseOrderId: "PO-draft" }
          ]
        }
      ]
    });

    const foreign = await getJobReleaseReadiness(
      client,
      [jobId],
      theirs.companyId
    );
    expect(foreign.data?.jobs).toEqual([]);
  });

  twoCompanyTest("lists pulled, stocked lines with no storage unit under strict backflush, where stock is kept", async ({ ours, client }) => {
    const { jobId, materialId } = await jobFixture(ours);
    const jobMakeMethodId = await makeMethodOf(ours, jobId);
    await ours.db
      .updateTable("companySettings")
      .set({ requireBackflushStorageUnit: true })
      .where("id", "=", ours.companyId)
      .execute();
    await ours.db
      .insertInto("jobMaterial")
      .values([
        {
          ...line(ours, jobId, jobMakeMethodId),
          itemId: await bracket(ours),
          methodType: "Make to Order"
        },
        {
          ...line(ours, jobId, jobMakeMethodId),
          itemId: ours.serviceId,
          description: "Not stocked"
        }
      ])
      .execute();
    const missing = async () =>
      (await getJobReleaseReadiness(client, [jobId], ours.companyId)).data
        ?.jobs[0]?.materialsWithoutStorageUnit;

    // The location has no active work center and no storage unit.
    expect(await missing()).toEqual([]);
    await workCenterFixture(ours);
    expect(await missing()).toEqual([]);

    await seed(ours, (trx) =>
      trx
        .insertInto("storageUnit")
        .values({
          id: `${ours.prefix}-bin`,
          name: "Bin",
          locationId: ours.locationId,
          companyId: ours.companyId,
          createdBy: USER
        })
        .execute()
    );
    expect(await missing()).toEqual([
      { id: materialId, description: `${ours.prefix}-PART` }
    ]);
  });
});
