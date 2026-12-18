// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

//
import {
  type Company,
  createJob,
  seed,
  USER,
  createWorkCenter,
  seedBatch
} from "@tests/helpers/company";
import { expect, test } from "@tests/helpers/test";
import { describe } from "vitest";
import { getJobReleaseReadiness } from "~/modules/production/production.service";

// PostgREST returns at most this many rows per request (`max_rows`).
const ROW_CAP = 1000;

const makeMethodOf = async (company: Company, jobId: string) =>
  (
    await company.db
      .selectFrom("jobMakeMethod")
      .select("id")
      .where("jobId", "=", jobId)
      .where("parentMaterialId", "is", null)
      .executeTakeFirstOrThrow()
  ).id;

const line = (company: Company, jobId: string, jobMakeMethodId: string) => ({
  jobId,
  jobMakeMethodId,
  itemId: company.partId,
  itemType: "Part" as const,
  methodType: "Pull from Inventory" as const,
  description: "Fastener",
  quantity: 1,
  estimatedQuantity: 1,
  unitOfMeasureCode: "EA",
  companyId: company.companyId,
  createdBy: USER
});

/** A made item a job can hold as a sub-assembly. */
async function bracket(company: Company) {
  const id = `${company.prefix}-bracket`;
  await seedBatch(company, (trx) =>
    trx
      .insertInto("item")
      .values({
        id,
        readableId: id,
        name: "Bracket",
        type: "Part",
        itemTrackingType: "Inventory",
        replenishmentSystem: "Make",
        companyId: company.companyId,
        createdBy: USER
      })
      .execute()
  );
  return id;
}

describe("getJobReleaseReadiness", () => {
  test("reads materials and operations past the row cap", async ({
    client,
    company,
    otherCompany
  }) => {
    const { jobId, operationId } = await createJob(company);
    const jobMakeMethodId = await makeMethodOf(company, jobId);
    const processId = `${company.prefix}-plating`;
    await seed(company, async (trx) => {
      await trx
        .insertInto("jobMaterial")
        .values(
          Array.from({ length: ROW_CAP }, (_, index) => ({
            // Before the late bracket, whichever way the ids sort.
            ...line(company, jobId, jobMakeMethodId),
            id: `${company.prefix}-a${String(index).padStart(4, "0")}`
          }))
        )
        .execute();
      await trx
        .insertInto("process")
        .values({
          id: processId,
          name: "Plating",
          defaultStandardFactor: "Hours/Piece",
          companyId: company.companyId,
          createdBy: USER
        })
        .execute();
      await trx
        .insertInto("supplierProcess")
        .values({
          supplierId: company.supplierId,
          processId,
          companyId: company.companyId,
          createdBy: USER
        })
        .execute();
      const operation = (id: string, description: string, process: string) => ({
        id,
        jobId,
        jobMakeMethodId,
        processId: process,
        description,
        companyId: company.companyId,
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
              `${company.prefix}-a${String(index).padStart(4, "0")}`,
              "Machine",
              machining!
            )
          ),
          {
            // An outside operation release must put on a purchase order.
            ...operation(`${company.prefix}-z`, "Plating", processId),
            operationType: "Outside Processing" as const
          }
        ])
        .execute();
      const interaction = await trx
        .insertInto("supplierInteraction")
        .values({
          supplierId: company.supplierId,
          companyId: company.companyId
        })
        .returning("id")
        .executeTakeFirstOrThrow();
      for (const [key, status] of [
        ["draft", "Draft"],
        ["sent", "To Receive"]
      ] as const) {
        await trx
          .insertInto("purchaseOrder")
          .values({
            id: `${company.prefix}-po-${key}`,
            purchaseOrderId: `PO-${key}`,
            supplierId: company.supplierId,
            supplierInteractionId: interaction.id,
            // Release offers only an outside processing order.
            purchaseOrderType: "Outside Processing",
            status,
            currencyCode: "USD",
            exchangeRate: 1,
            companyId: company.companyId,
            createdBy: USER
          })
          .execute();
      }
    });
    // A sub-assembly nothing on the floor builds. Its trigger makes its method.
    await company.db
      .insertInto("jobMaterial")
      .values({
        ...line(company, jobId, jobMakeMethodId),
        id: `${company.prefix}-z-late`,
        itemId: await bracket(company),
        methodType: "Make to Order",
        description: "Late Bracket"
      })
      .execute();

    const { data, error } = await getJobReleaseReadiness(
      client,
      [jobId],
      company.companyId,
      client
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
          supplierIds: [company.supplierId],
          materialsWithoutStorageUnit: []
        }
      ],
      suppliers: [
        {
          supplierId: company.supplierId,
          draftPurchaseOrders: [
            { id: `${company.prefix}-po-draft`, purchaseOrderId: "PO-draft" }
          ]
        }
      ]
    });

    const foreign = await getJobReleaseReadiness(
      client,
      [jobId],
      otherCompany.companyId,
      client
    );
    expect(foreign.data?.jobs).toEqual([]);
  });

  test("lists pulled, stocked lines with no storage unit under strict backflush, where stock is kept", async ({
    client,
    company
  }) => {
    const { jobId, materialId } = await createJob(company);
    const jobMakeMethodId = await makeMethodOf(company, jobId);
    await company.db
      .updateTable("companySettings")
      .set({ requireBackflushStorageUnit: true })
      .where("id", "=", company.companyId)
      .execute();
    await company.db
      .insertInto("jobMaterial")
      .values([
        {
          ...line(company, jobId, jobMakeMethodId),
          itemId: await bracket(company),
          methodType: "Make to Order"
        },
        {
          ...line(company, jobId, jobMakeMethodId),
          itemId: company.serviceId,
          description: "Not stocked"
        }
      ])
      .execute();
    const missing = async () =>
      (await getJobReleaseReadiness(client, [jobId], company.companyId, client))
        .data?.jobs[0]?.materialsWithoutStorageUnit;

    // The location has no active work center and no storage unit.
    expect(await missing()).toEqual([]);
    await createWorkCenter(company);
    expect(await missing()).toEqual([]);

    await seedBatch(company, (trx) =>
      trx
        .insertInto("storageUnit")
        .values({
          id: `${company.prefix}-bin`,
          name: "Bin",
          locationId: company.locationId,
          companyId: company.companyId,
          createdBy: USER
        })
        .execute()
    );
    expect(await missing()).toEqual([
      { id: materialId, description: `${company.prefix}-PART` }
    ]);
  });
});
