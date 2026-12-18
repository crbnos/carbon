// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The lots of an operation batch: one pick of a material for all its jobs, the
// output lot each job gets when the run is completed, and their merge into one.

import { type Company, unwrap, USER, seedBatch } from "@tests/helpers/company";
import { handlesOf } from "@tests/helpers/handles";
import { lotsOf, seedLot, trackedActivities } from "@tests/helpers/lot-stock";
import {
  type ActiveBatch,
  completeActiveBatch,
  createActiveBatch
} from "@tests/helpers/operation-batch";
import { expect, test } from "@tests/helpers/test";
import { describe } from "vitest";
import { issueMaterial } from "~/modules/inventory/inventory.service";
import { mergeBatchOutputs } from "~/modules/production/production.server";
import { invokePosting } from "~/modules/shared/shared.service";

/** Picks `quantity` of the part's lot for the whole batch. */
const pickForBatch = (company: Company, batch: ActiveBatch, quantity: number) =>
  invokePosting(
    handlesOf(company.ctx),
    "issue",
    {
      type: "trackedEntitiesToBatch",
      batchId: batch.batchId,
      itemId: company.partId,
      children: [{ trackedEntityId: batch.partLot, quantity }]
    },
    issueMaterial
  );

const parts = (company: Company) =>
  lotsOf(company.db, company.companyId, company.partId);

const outputs = (company: Company) =>
  lotsOf(company.db, company.companyId, company.assemblyId);

async function issued(company: Company, { first, second }: ActiveBatch) {
  const rows = await company.db
    .selectFrom("jobMaterial")
    .select(["id", "quantityIssued"])
    .where("id", "in", [first.materialId, second.materialId])
    .execute();
  const of = (id: string) =>
    Number(rows.find((row) => row.id === id)?.quantityIssued);
  return [of(first.materialId), of(second.materialId)];
}

describe("one pick of a lot for a batch", () => {
  test("issues each job its own share, and the lot keeps the rest", async ({
    company
  }) => {
    const batch = await createActiveBatch(company);

    unwrap(await pickForBatch(company, batch, 12));

    // 8 + 4 of the 20.
    expect(await issued(company, batch)).toEqual([8, 4]);
    const [rest, ...consumed] = await parts(company);
    expect(rest).toEqual({
      id: batch.partLot,
      quantity: 8,
      status: "Available",
      splitFrom: null,
      stock: { [batch.shelf]: 8 }
    });
    const eight = consumed.find((lot) => lot.quantity === 8)!;
    const four = consumed.find((lot) => lot.quantity === 4)!;
    expect(consumed).toHaveLength(2);
    for (const lot of [eight, four]) {
      expect(lot).toMatchObject({
        status: "Consumed",
        splitFrom: batch.partLot,
        stock: {}
      });
    }
    expect(
      await trackedActivities(company.db, company.companyId, ["Consume"])
    ).toEqual(
      expect.arrayContaining([
        {
          type: "Consume",
          inputs: { [eight.id]: 8 },
          outputs: { [batch.first.outputLot]: 4 }
        },
        {
          type: "Consume",
          inputs: { [four.id]: 4 },
          outputs: { [batch.second.outputLot]: 2 }
        }
      ])
    );
  });

  test("a pick of the whole lot splits it for all but the last job", async ({
    company
  }) => {
    const batch = await createActiveBatch(company);
    await seedBatch(company, async (trx) => {
      await trx
        .updateTable("trackedEntity")
        .set({ quantity: 12 })
        .where("id", "=", batch.partLot)
        .execute();
      await trx
        .updateTable("itemLedger")
        .set({ quantity: 12 })
        .where("trackedEntityId", "=", batch.partLot)
        .execute();
    });

    unwrap(await pickForBatch(company, batch, 12));

    expect(await issued(company, batch)).toEqual([8, 4]);
    const lots = await parts(company);
    expect(lots.map((lot) => [lot.status, lot.stock])).toEqual([
      ["Consumed", {}],
      ["Consumed", {}]
    ]);
    expect(lots.map((lot) => lot.quantity).sort()).toEqual([4, 8]);
  });

  test("a pick of more than the batch still needs is refused, and nothing is issued", async ({
    company
  }) => {
    const batch = await createActiveBatch(company);

    const { error } = await pickForBatch(company, batch, 13);

    expect(error).toMatchObject({
      status: 400,
      message: "Pick of 13 exceeds the batch's remaining requirement of 12"
    });
    expect(await issued(company, batch)).toEqual([0, 0]);
    expect((await parts(company)).map((lot) => lot.stock)).toEqual([
      { [batch.shelf]: 20 }
    ]);
  });
});

describe("completing a batch", () => {
  test("is refused while a member's earlier step is unfinished under step order Block, and records nothing", async ({
    company
  }) => {
    const batch = await createActiveBatch(company);
    await seedBatch(company, async (trx) => {
      await trx
        .updateTable("companySettings")
        .set({ stepOrderPolicy: "Block" })
        .where("id", "=", company.companyId)
        .execute();
      const member = await trx
        .selectFrom("jobOperation")
        .select(["jobMakeMethodId", "processId"])
        .where("id", "=", batch.first.operationId)
        .executeTakeFirstOrThrow();
      const prior = await trx
        .insertInto("jobOperation")
        .values({
          jobId: batch.first.jobId,
          jobMakeMethodId: member.jobMakeMethodId,
          processId: member.processId,
          description: "Prepare",
          companyId: company.companyId,
          createdBy: USER
        })
        .returning("id")
        .executeTakeFirstOrThrow();
      await trx
        .insertInto("jobOperationDependency")
        .values({
          jobId: batch.first.jobId,
          operationId: batch.first.operationId,
          dependsOnId: prior.id,
          companyId: company.companyId
        })
        .execute();
    });

    const { error } = await completeActiveBatch(company, batch);

    expect(error).toMatchObject({ message: 'Finish "Prepare" first' });
    const members = await company.db
      .selectFrom("jobOperation")
      .select(["quantityComplete", "status"])
      .where("jobOperationBatchId", "=", batch.batchId)
      .execute();
    expect(members.map((m) => Number(m.quantityComplete))).toEqual([0, 0]);
    expect(members.map((m) => m.status)).not.toContain("Done");
  });

  test("makes each job's lot Available with its number and quantity, in the bin of its job", async ({
    company
  }) => {
    const batch = await createActiveBatch(company);
    unwrap(await pickForBatch(company, batch, 12));

    unwrap(await completeActiveBatch(company, batch));

    const numbers = await company.db
      .selectFrom("trackedEntity")
      .select(["id", "readableId"])
      .where("id", "in", [batch.first.outputLot, batch.second.outputLot])
      .execute();
    expect(
      Object.fromEntries(numbers.map((lot) => [lot.id, lot.readableId]))
    ).toEqual({
      [batch.first.outputLot]: "A-1",
      [batch.second.outputLot]: "A-2"
    });
    const lots = await outputs(company);
    expect(lots).toHaveLength(2);
    expect(lots).toEqual(
      expect.arrayContaining([
        {
          id: batch.first.outputLot,
          quantity: 4,
          status: "Available",
          splitFrom: null,
          stock: { [batch.first.bin]: 4 }
        },
        {
          id: batch.second.outputLot,
          quantity: 2,
          status: "Available",
          splitFrom: null,
          stock: { [batch.second.bin]: 2 }
        }
      ])
    );
  });

  test("producing an output lot again changes nothing", async ({ company }) => {
    const batch = await createActiveBatch(company);
    unwrap(await completeActiveBatch(company, batch));
    const before = await outputs(company);

    const again = unwrap(
      await invokePosting(
        handlesOf(company.ctx),
        "issue",
        {
          type: "jobOperationBatchOutput",
          jobOperationId: batch.first.operationId,
          trackedEntityId: batch.first.outputLot,
          quantity: 4,
          readableId: "A-9"
        },
        issueMaterial
      )
    );

    expect(again).toMatchObject({ created: false });
    expect(await outputs(company)).toEqual(before);
    const produced = await trackedActivities(company.db, company.companyId, [
      "Produce"
    ]);
    expect(produced).toHaveLength(2);
    expect(produced).toEqual(
      expect.arrayContaining([
        {
          type: "Produce",
          inputs: {},
          outputs: { [batch.first.outputLot]: 4 }
        },
        {
          type: "Produce",
          inputs: {},
          outputs: { [batch.second.outputLot]: 2 }
        }
      ])
    );
    const { readableId } = await company.db
      .selectFrom("trackedEntity")
      .select("readableId")
      .where("id", "=", batch.first.outputLot)
      .executeTakeFirstOrThrow();
    expect(readableId).toBe("A-1");
  });
});

describe("merging a batch's output lots", () => {
  /** Two lots of the assembly that no batch made. */
  async function unrelatedLots(company: Company, bin: string) {
    const ids = [`${company.prefix}-other-1`, `${company.prefix}-other-2`];
    for (const id of ids) {
      await seedLot(company.db, {
        id,
        readableId: id,
        itemId: company.assemblyId,
        companyId: company.companyId,
        createdBy: USER,
        stock: [
          { locationId: company.locationId, storageUnitId: bin, quantity: 5 }
        ]
      });
    }
    return ids;
  }

  test("makes one lot of them, leaves the stock in its bins, and touches no other lot", async ({
    as,
    company
  }) => {
    const batch = await createActiveBatch(company);
    unwrap(await completeActiveBatch(company, batch));
    const others = await unrelatedLots(company, batch.first.bin);
    const otherLots = (await outputs(company)).filter((lot) =>
      others.includes(lot.id)
    );

    unwrap(
      await mergeBatchOutputs(as.system(), {
        batchId: batch.batchId,
        itemId: company.assemblyId
      })
    );

    const lots = await outputs(company);
    const own = [batch.first.outputLot, batch.second.outputLot];
    const merged = lots.find((lot) => ![...own, ...others].includes(lot.id))!;
    expect(lots).toHaveLength(5);
    expect(merged).toMatchObject({
      quantity: 6,
      status: "Available",
      stock: { [batch.first.bin]: 4, [batch.second.bin]: 2 }
    });
    for (const id of own) {
      expect(lots.find((lot) => lot.id === id)).toMatchObject({
        status: "Consumed",
        stock: {}
      });
    }
    expect(lots.filter((lot) => others.includes(lot.id))).toEqual(otherLots);
    expect(
      await trackedActivities(company.db, company.companyId, ["Merge"])
    ).toEqual([
      {
        type: "Merge",
        inputs: {
          [batch.first.outputLot]: 4,
          [batch.second.outputLot]: 2
        },
        outputs: { [merged.id]: 6 }
      }
    ]);
  });

  test("a second merge is refused and changes nothing", async ({
    as,
    company
  }) => {
    const ctx = as.system();
    const batch = await createActiveBatch(company);
    unwrap(await completeActiveBatch(company, batch));
    const merge = () =>
      mergeBatchOutputs(ctx, {
        batchId: batch.batchId,
        itemId: company.assemblyId
      });
    unwrap(await merge());
    const before = await outputs(company);

    const again = await merge();

    expect(again).toBeRefused({ category: "rule" });
    expect(await outputs(company)).toEqual(before);
  });

  test("a batch still running has nothing to merge", async ({
    as,
    company
  }) => {
    const batch = await createActiveBatch(company);
    const before = await outputs(company);

    const settled = await mergeBatchOutputs(as.system(), {
      batchId: batch.batchId,
      itemId: company.assemblyId
    });

    expect(settled).toBeRefused({ category: "rule" });
    expect(await outputs(company)).toEqual(before);
  });
});
