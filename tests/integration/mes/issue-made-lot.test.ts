// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A batch subassembly made inside the job (Make to Order) never enters stock.
// The operator of the operation that uses it must still be able to issue its
// lot, because a required scan refuses the completion without it.

import type { Database } from "@carbon/database";
import { getIssueLotsForItem } from "@mes/services/inventory.service";
import { resolveTravelerMaterial } from "@mes/services/traveler.server";
import { getRequiredScanShortfall } from "@packages/lib/src/production/required-scans-read";
import type { SupabaseClient } from "@supabase/supabase-js";
import { type Company, seedBatch, USER } from "@tests/helpers/company";
import { handlesOf } from "@tests/helpers/handles";
import { serialJob } from "@tests/helpers/job-unit-hold";
import { seedLot } from "@tests/helpers/lot-stock";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import { issueMaterial } from "~/modules/inventory/inventory.service";
import { invokePosting } from "~/modules/shared/shared.service";

/** A serial job whose first operation uses a batch rotor. */
async function jobUsingRotor(
  f: Company,
  methodType: "Make to Order" | "Pull from Inventory"
) {
  const job = await serialJob(f, 1);
  const rotorId = `${f.prefix}-rotor`;
  await f.db
    .updateTable("companySettings")
    .set({ requireTrackedMaterialsIssued: true })
    .where("id", "=", f.companyId)
    .execute();
  await seedBatch(f, (trx) =>
    trx
      .insertInto("item")
      .values({
        id: rotorId,
        readableId: `${f.prefix}-ROTOR`,
        name: "Rotor",
        type: "Part",
        itemTrackingType: "Batch",
        replenishmentSystem: "Make",
        companyId: f.companyId,
        createdBy: USER
      })
      .execute()
  );
  const material = await f.db
    .insertInto("jobMaterial")
    .values({
      jobId: job.jobId,
      jobMakeMethodId: job.makeMethodId,
      jobOperationId: job.operationId,
      itemId: rotorId,
      itemType: "Part",
      methodType,
      description: "Rotor",
      quantity: 1,
      estimatedQuantity: 1,
      requiresBatchTracking: true,
      unitOfMeasureCode: "EA",
      companyId: f.companyId,
      createdBy: USER
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  return { ...job, rotorId, materialId: material.id };
}

/** Completes the rotor's own operation in the job, and returns its lot. */
async function makeRotor(
  f: Company,
  job: Awaited<ReturnType<typeof jobUsingRotor>>
) {
  const method = await f.db
    .selectFrom("jobMakeMethod")
    .select("id")
    .where("parentMaterialId", "=", job.materialId)
    .where("companyId", "=", f.companyId)
    .executeTakeFirstOrThrow();
  const lot = await f.db
    .selectFrom("trackedEntity")
    .select("id")
    .where("companyId", "=", f.companyId)
    .where(sql<boolean>`attributes->>'Job Make Method' = ${method.id}`)
    .executeTakeFirstOrThrow();
  const { processId } = await f.db
    .selectFrom("jobOperation")
    .select("processId")
    .where("id", "=", job.operationId)
    .executeTakeFirstOrThrow();
  const operation = await f.db
    .insertInto("jobOperation")
    .values({
      jobId: job.jobId,
      jobMakeMethodId: method.id,
      processId,
      description: "Balance rotor",
      operationQuantity: 1,
      companyId: f.companyId,
      createdBy: USER
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  const completed = await invokePosting(
    handlesOf(f.ctx),
    "issue",
    {
      type: "jobOperationBatchComplete",
      quantity: 1,
      jobOperationId: operation.id,
      trackedEntityId: lot.id
    },
    issueMaterial
  );
  expect(completed.error).toBeNull();
  const made = await f.db
    .selectFrom("trackedEntity")
    .select(["status", "quantity"])
    .where("id", "=", lot.id)
    .executeTakeFirstOrThrow();
  expect(made).toMatchObject({ status: "Available", quantity: 1 });
  return { lotId: lot.id, operationId: operation.id };
}

/** What the Issue dialog lists for the rotor, and what a scan of a lot's label says. */
async function offered(
  client: SupabaseClient<Database>,
  f: Company,
  job: Awaited<ReturnType<typeof jobUsingRotor>>,
  lotId: string
) {
  const lots = await getIssueLotsForItem(client, client, {
    itemId: job.rotorId,
    companyId: f.companyId,
    jobOperationId: job.operationId
  });
  expect(lots.error).toBeNull();
  return {
    listed: lots.data?.map(({ id, quantity, madeInJob }) => ({
      id,
      quantity,
      madeInJob
    })),
    scanned: await resolveTravelerMaterial(client, {
      companyId: f.companyId,
      jobOperationId: job.operationId,
      trackedEntityId: lotId,
      parentTrackedEntityId: `${f.prefix}-unit-1`
    })
  };
}

const seedStock = (f: Company, itemId: string, id: string) =>
  seedLot(f.db, {
    id,
    readableId: "LOT-STOCK",
    itemId,
    companyId: f.companyId,
    createdBy: USER,
    stock: [
      {
        locationId: f.locationId,
        storageUnitId: null,
        quantity: 1,
        projectId: null
      }
    ]
  });

const closeOperation = (f: Company, operationId: string) =>
  f.db
    .updateTable("jobOperation")
    .set({ status: "Done" })
    .where("id", "=", operationId)
    .where("companyId", "=", f.companyId)
    .execute();

for (const methodType of ["Pull from Inventory", "Make to Order"] as const) {
  test(`a ${methodType} rotor lot is offered, issued to the unit and clears its required scan`, async ({
    client,
    company
  }) => {
    const job = await jobUsingRotor(company, methodType);
    const madeInJob = methodType === "Make to Order";
    let lotId = `${company.prefix}-stock-lot`;
    if (madeInJob) {
      const made = await makeRotor(company, job);
      lotId = made.lotId;
      await closeOperation(company, made.operationId);
    } else await seedStock(company, job.rotorId, lotId);

    const unitId = `${company.prefix}-unit-1`;
    const shortfall = () =>
      getRequiredScanShortfall(client, {
        companyId: company.companyId,
        jobOperationId: job.operationId,
        trackedEntityId: unitId,
        parentIsSerial: true,
        quantity: 1
      });
    expect((await shortfall()).message).toContain("Scan in these parts first");
    expect(await offered(client, company, job, lotId)).toEqual({
      listed: [{ id: lotId, quantity: 1, madeInJob }],
      scanned: { materialId: job.materialId, quantity: 1 }
    });

    const issued = await invokePosting(
      handlesOf(company.ctx),
      "issue",
      {
        type: "trackedEntitiesToOperation",
        materialId: job.materialId,
        parentTrackedEntityId: unitId,
        children: [{ trackedEntityId: lotId, quantity: 1 }]
      },
      issueMaterial
    );
    expect(issued.error).toBeNull();
    expect((await shortfall()).message).toBeNull();
    expect((await offered(client, company, job, lotId)).listed).toEqual([]);
  });
}

// A later completion rewrites the lot's quantity, so a lot issued before the
// last one would lose what is made after it.
test("a rotor lot is not offered while the job is still making it", async ({
  client,
  company
}) => {
  const job = await jobUsingRotor(company, "Make to Order");
  const { lotId } = await makeRotor(company, job);

  expect(await offered(client, company, job, lotId)).toEqual({
    listed: [],
    scanned: { refusal: expect.stringContaining("Finish every operation") }
  });
});

test("the lot the job made is listed before the stocked ones", async ({
  client,
  company
}) => {
  const job = await jobUsingRotor(company, "Make to Order");
  const { lotId, operationId } = await makeRotor(company, job);
  await closeOperation(company, operationId);
  const stockId = `${company.prefix}-a-stock-lot`;
  await seedStock(company, job.rotorId, stockId);

  const { listed } = await offered(client, company, job, lotId);
  expect(listed?.map((lot) => lot.id)).toEqual([lotId, stockId]);
});
