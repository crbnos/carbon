// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Runs against the local database and PostgREST; skipped without them. An
// update of a method's row cannot move it to another parent, nor reach another
// company's row.

import { describe, expect } from "vitest";
import {
  upsertJobMaterial,
  upsertJobOperation
} from "~/modules/production/production.service";
import {
  upsertQuoteMaterial,
  upsertQuoteOperation
} from "~/modules/sales/sales.service";
import { type Fixture, jobFixture, seed, USER } from "./fixtures/always-post";
import { twoCompanyTest } from "./two-companies";

const makeMethodOf = async (f: Fixture, jobId: string) =>
  (
    await f.db
      .selectFrom("jobMakeMethod")
      .select("id")
      .where("jobId", "=", jobId)
      .executeTakeFirstOrThrow()
  ).id;

/** A quote line's make method with a material and an operation. */
async function quoteMethod(f: Fixture, key: string) {
  const id = (part: string) => `${f.prefix}-${key}-${part}`;
  await seed(f, async (trx) => {
    await trx
      .insertInto("quote")
      .values({
        id: id("quote"),
        quoteId: `Q-${key}`,
        customerId: f.customerId,
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("quoteLine")
      .values({
        id: id("line"),
        quoteId: id("quote"),
        itemId: f.assemblyId,
        description: "Assembly",
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("quoteMakeMethod")
      .values({
        id: id("method"),
        quoteId: id("quote"),
        quoteLineId: id("line"),
        itemId: f.assemblyId,
        companyId: f.companyId,
        createdBy: USER
      })
      .onConflict((oc) => oc.doNothing())
      .execute();
  });
  const parents = {
    quoteId: id("quote"),
    quoteLineId: id("line"),
    quoteMakeMethodId: (
      await f.db
        .selectFrom("quoteMakeMethod")
        .select("id")
        .where("quoteLineId", "=", id("line"))
        .executeTakeFirstOrThrow()
    ).id
  };
  await seed(f, async (trx) => {
    await trx
      .insertInto("process")
      .values({
        id: id("process"),
        name: `Cut ${key}`,
        defaultStandardFactor: "Hours/Piece",
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("quoteMaterial")
      .values({
        ...parents,
        id: id("material"),
        itemId: f.partId,
        itemType: "Part",
        methodType: "Pull from Inventory",
        description: "Bracket",
        quantity: 2,
        unitCost: 0,
        unitOfMeasureCode: "EA",
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("quoteOperation")
      .values({
        ...parents,
        id: id("operation"),
        processId: id("process"),
        description: "Cut",
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
  });
  return {
    parents,
    materialId: id("material"),
    operationId: id("operation"),
    processId: id("process")
  };
}

describe("an update of a quote's method row", () => {
  const material = {
    order: 1,
    itemType: "Part" as const,
    methodType: "Pull from Inventory" as const,
    kit: false,
    description: "Renamed",
    quantity: 5,
    unitCost: 0,
    unitCostSource: "system" as const,
    unitOfMeasureCode: "EA",
    updatedBy: USER
  };
  const operation = {
    order: 1,
    operationOrder: "After Previous" as const,
    operationType: "Process" as const,
    description: "Renamed",
    updatedBy: USER
  };
  const materialOf = (f: Fixture, id: string) =>
    f.db
      .selectFrom("quoteMaterial")
      .select([
        "quoteId",
        "quoteLineId",
        "quoteMakeMethodId",
        "companyId",
        "description"
      ])
      .where("id", "=", id)
      .executeTakeFirstOrThrow();
  const operationOf = (f: Fixture, id: string) =>
    f.db
      .selectFrom("quoteOperation")
      .select([
        "quoteId",
        "quoteLineId",
        "quoteMakeMethodId",
        "companyId",
        "description"
      ])
      .where("id", "=", id)
      .executeTakeFirstOrThrow();

  twoCompanyTest("keeps the row's parents, whatever the update names", async ({ ours, client }) => {
    const own = await quoteMethod(ours, "own");
    const other = await quoteMethod(ours, "other");
    const kept = {
      ...own.parents,
      companyId: ours.companyId,
      description: "Renamed"
    };

    const savedMaterial = await upsertQuoteMaterial(client, {
      ...material,
      ...other.parents,
      id: own.materialId,
      itemId: ours.partId,
      companyId: ours.companyId
    });
    const savedOperation = await upsertQuoteOperation(client, {
      ...operation,
      ...other.parents,
      id: own.operationId,
      processId: own.processId,
      companyId: ours.companyId
    } as never);

    expect([savedMaterial.error, savedOperation.error]).toEqual([null, null]);
    expect(await materialOf(ours, own.materialId)).toEqual(kept);
    expect(await operationOf(ours, own.operationId)).toEqual(kept);
  });

  twoCompanyTest("reaches no row of another company", async ({ ours, theirs, client }) => {
    const their = await quoteMethod(theirs, "own");
    const before = [
      await materialOf(theirs, their.materialId),
      await operationOf(theirs, their.operationId)
    ];

    await upsertQuoteMaterial(client, {
      ...material,
      ...their.parents,
      id: their.materialId,
      itemId: ours.partId,
      companyId: ours.companyId
    });
    await upsertQuoteOperation(client, {
      ...operation,
      ...their.parents,
      id: their.operationId,
      processId: their.processId,
      companyId: ours.companyId
    } as never);

    expect([
      await materialOf(theirs, their.materialId),
      await operationOf(theirs, their.operationId)
    ]).toEqual(before);
  });
});

describe("an update of a job's method row", () => {
  const material = {
    description: "Renamed",
    itemType: "Part" as const,
    methodType: "Pull from Inventory" as const,
    kit: false,
    order: 1,
    quantity: 5,
    requiresBatchTracking: false,
    requiresSerialTracking: false,
    unitCost: 0,
    unitOfMeasureCode: "EA",
    updatedBy: USER
  };
  const operation = {
    order: 1,
    operationOrder: "After Previous" as const,
    operationType: "Process" as const,
    description: "Renamed",
    updatedBy: USER
  };
  const materialOf = (f: Fixture, id: string) =>
    f.db
      .selectFrom("jobMaterial")
      .select(["jobId", "jobMakeMethodId", "companyId", "description"])
      .where("id", "=", id)
      .executeTakeFirstOrThrow();
  const operationOf = (f: Fixture, id: string) =>
    f.db
      .selectFrom("jobOperation")
      .select(["jobId", "jobMakeMethodId", "companyId", "description"])
      .where("id", "=", id)
      .executeTakeFirstOrThrow();
  async function jobMethod(f: Fixture, key: string) {
    const job = await jobFixture(f, key);
    return {
      ...job,
      processId: `${f.prefix}-process-${key}`,
      parents: {
        jobId: job.jobId,
        jobMakeMethodId: await makeMethodOf(f, job.jobId)
      }
    };
  }

  twoCompanyTest("keeps the row's parents, whatever the update names", async ({ ours, client }) => {
    const own = await jobMethod(ours, "1");
    const other = await jobMethod(ours, "2");
    const kept = {
      ...own.parents,
      companyId: ours.companyId,
      description: "Renamed"
    };

    const savedMaterial = await upsertJobMaterial(client, {
      ...material,
      ...other.parents,
      id: own.materialId,
      itemId: ours.partId,
      companyId: ours.companyId
    });
    const savedOperation = await upsertJobOperation(client, ours.db, {
      ...operation,
      ...other.parents,
      id: own.operationId,
      processId: own.processId,
      companyId: ours.companyId
    } as never);

    expect([savedMaterial.error, savedOperation.error]).toEqual([null, null]);
    expect(await materialOf(ours, own.materialId)).toEqual(kept);
    expect(await operationOf(ours, own.operationId)).toEqual(kept);
  });

  twoCompanyTest("reaches no row of another company", async ({ ours, theirs, client }) => {
    const their = await jobMethod(theirs, "1");
    const before = [
      await materialOf(theirs, their.materialId),
      await operationOf(theirs, their.operationId)
    ];

    await upsertJobMaterial(client, {
      ...material,
      ...their.parents,
      id: their.materialId,
      itemId: ours.partId,
      companyId: ours.companyId
    });
    await upsertJobOperation(client, ours.db, {
      ...operation,
      ...their.parents,
      id: their.operationId,
      processId: their.processId,
      companyId: ours.companyId
    } as never);

    expect([
      await materialOf(theirs, their.materialId),
      await operationOf(theirs, their.operationId)
    ]).toEqual(before);
  });
});
