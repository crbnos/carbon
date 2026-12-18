// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Picked material the production did not use goes back to the bin it came from:
// when its operation finishes or when the whole job does, as the company chose.

import type { ServiceContext } from "@carbon/api/service-fn.server";
import {
  type Company,
  createJob,
  USER,
  unwrap,
  seedBatch
} from "@tests/helpers/company";
import {
  addNextOperation,
  createBin,
  createPickingList
} from "@tests/helpers/picking";
import { expect, test } from "@tests/helpers/test";
import { describe } from "vitest";
import { pickPickingListLineChecked } from "~/modules/inventory/inventory.server";
import {
  completeOperation,
  createProductionQuantity,
  setJobOperationStatus
} from "~/modules/production/production.server";

/** A job of 2 assemblies with two operations. The first needs 1 part per
 *  assembly: both are picked to lineside from a shelf that held 10. */
async function pickedJob(
  company: Company,
  ctx: ServiceContext,
  returnPickedMaterialTiming: "job" | "operation"
) {
  const shelf = await createBin(company, "shelf");
  const lineside = await createBin(company, "lineside");
  const job = await createJob(company, "1", 2);
  await seedBatch(company, async (trx) => {
    await trx
      .updateTable("companySettings")
      .set({ returnPickedMaterialTiming })
      .where("id", "=", company.companyId)
      .execute();
    await trx
      .updateTable("job")
      .set({ status: "In Progress" })
      .where("id", "=", job.jobId)
      .execute();
    await trx
      .updateTable("jobOperation")
      .set({ targetQuantity: 2 })
      .where("id", "=", job.operationId)
      .execute();
    await trx
      .updateTable("jobMaterial")
      .set({ quantity: 1, estimatedQuantity: 2 })
      .where("id", "=", job.materialId)
      .execute();
    await trx
      .insertInto("itemLedger")
      .values({
        itemId: company.partId,
        quantity: 10,
        locationId: company.locationId,
        storageUnitId: shelf,
        entryType: "Positive Adjmt.",
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
  });
  const lastOperationId = await addNextOperation(company, job);
  const list = await createPickingList(company, job, {
    quantities: [2],
    from: shelf,
    to: lineside
  });
  const line = {
    pickingListId: list.pickingListId,
    pickingListLineId: list.lineIds[0]!
  };
  unwrap(await pickPickingListLineChecked(ctx, { ...line, quantity: 2 }));
  return { ...job, ...line, lastOperationId, shelf, lineside };
}

async function state(
  company: Company,
  job: Awaited<ReturnType<typeof pickedJob>>
) {
  const { db } = company;
  const [bins, line, list, material] = await Promise.all([
    db
      .selectFrom("itemLedger")
      .select("storageUnitId")
      .select((eb) => eb.fn.sum("quantity").as("quantity"))
      .where("itemId", "=", company.partId)
      .where("companyId", "=", company.companyId)
      .groupBy("storageUnitId")
      .execute(),
    db
      .selectFrom("pickingListLine")
      .select(["quantityPicked", "quantityReturned", "status"])
      .where("id", "=", job.pickingListLineId)
      .executeTakeFirstOrThrow(),
    db
      .selectFrom("pickingList")
      .select("status")
      .where("id", "=", job.pickingListId)
      .executeTakeFirstOrThrow(),
    db
      .selectFrom("jobMaterial")
      .select(["quantityIssued", "storageUnitId"])
      .where("id", "=", job.materialId)
      .executeTakeFirstOrThrow()
  ]);
  const onHand = (bin: string) =>
    Number(bins.find((row) => row.storageUnitId === bin)?.quantity ?? 0);
  return {
    shelf: onHand(job.shelf),
    lineside: onHand(job.lineside),
    picked: Number(line.quantityPicked),
    returned: Number(line.quantityReturned),
    issued: Number(material.quantityIssued),
    consumesFrom: material.storageUnitId === job.shelf ? "shelf" : "lineside",
    line: line.status,
    list: list.status
  };
}

describe("returned when its operation finishes", () => {
  test("what the operation did not consume goes back, and the pick stays picked", async ({
    as,
    company
  }) => {
    const ctx = as.system();
    const job = await pickedJob(company, ctx, "operation");
    unwrap(
      await completeOperation(ctx, {
        operationId: job.operationId,
        quantity: 1
      })
    );

    unwrap(
      await setJobOperationStatus(ctx, { id: job.operationId, status: "Done" })
    );

    // 2 picked - 1 issued = 1 back on the shelf, which held 10 - 2.
    expect(await state(company, job)).toEqual({
      shelf: 9,
      lineside: 0,
      picked: 2,
      returned: 1,
      issued: 1,
      consumesFrom: "shelf",
      line: "Picked",
      list: "Completed"
    });
  });

  test("what the completed units still need stays at lineside, however often the operation is finished", async ({
    as,
    company
  }) => {
    const ctx = as.system();
    const job = await pickedJob(company, ctx, "operation");
    // One unit reported, its part not issued yet.
    unwrap(
      await createProductionQuantity(ctx, {
        jobOperationId: job.operationId,
        type: "Production",
        quantity: 1
      })
    );

    for (let finished = 0; finished < 2; finished++) {
      unwrap(
        await setJobOperationStatus(ctx, {
          id: job.operationId,
          status: "Done"
        })
      );
    }

    // 2 picked - 1 the unit needs = 1 back.
    expect(await state(company, job)).toEqual({
      shelf: 9,
      lineside: 1,
      picked: 2,
      returned: 1,
      issued: 0,
      consumesFrom: "lineside",
      line: "Picked",
      list: "Completed"
    });
  });
});

describe("returned when the job finishes", () => {
  test("an operation that is not the last returns nothing", async ({
    as,
    company
  }) => {
    const ctx = as.system();
    const job = await pickedJob(company, ctx, "job");
    unwrap(
      await completeOperation(ctx, {
        operationId: job.operationId,
        quantity: 1
      })
    );

    unwrap(
      await setJobOperationStatus(ctx, { id: job.operationId, status: "Done" })
    );

    expect(await state(company, job)).toMatchObject({
      shelf: 8,
      lineside: 1,
      returned: 0,
      consumesFrom: "lineside"
    });
  });
});

// The last operation completes the job, whose leftovers are surplus whichever
// timing the company chose.
test.for(["job", "operation"] as const)(
  "the job's last operation returns what is left, timed by %s",
  async (timing, { as, company }) => {
    const ctx = as.system();
    const job = await pickedJob(company, ctx, timing);
    for (const operationId of [job.operationId, job.lastOperationId]) {
      unwrap(await completeOperation(ctx, { operationId, quantity: 1 }));
      unwrap(
        await setJobOperationStatus(ctx, { id: operationId, status: "Done" })
      );
    }

    const { status } = await company.db
      .selectFrom("job")
      .select("status")
      .where("id", "=", job.jobId)
      .executeTakeFirstOrThrow();
    expect(status).toBe("Completed");
    expect(await state(company, job)).toEqual({
      shelf: 9,
      lineside: 0,
      picked: 2,
      returned: 1,
      issued: 1,
      consumesFrom: "shelf",
      line: "Picked",
      list: "Completed"
    });
  }
);
