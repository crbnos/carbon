// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Runs against the local database and PostgREST; skipped without them. An
// update of a method's row cannot move it to another parent, nor reach another
// company's row.

import { describe } from "vitest";
import {
  upsertJobMaterial,
  upsertJobOperation
} from "~/modules/production/production.service";
import {
  upsertQuoteMaterial,
  upsertQuoteOperation
} from "~/modules/sales/sales.service";
import { type Company, createJob, seed, USER } from "./fixtures/company";
import { expect, test } from "./test";

const makeMethodOf = async (company: Company, jobId: string) =>
  (
    await company.db
      .selectFrom("jobMakeMethod")
      .select("id")
      .where("jobId", "=", jobId)
      .executeTakeFirstOrThrow()
  ).id;

/** A quote line's make method with a material and an operation. */
async function quoteMethod(company: Company, key: string) {
  const id = (part: string) => `${company.prefix}-${key}-${part}`;
  await seed(company, async (trx) => {
    await trx
      .insertInto("quote")
      .values({
        id: id("quote"),
        quoteId: `Q-${key}`,
        customerId: company.customerId,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("quoteLine")
      .values({
        id: id("line"),
        quoteId: id("quote"),
        itemId: company.assemblyId,
        description: "Assembly",
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("quoteMakeMethod")
      .values({
        id: id("method"),
        quoteId: id("quote"),
        quoteLineId: id("line"),
        itemId: company.assemblyId,
        companyId: company.companyId,
        createdBy: USER
      })
      .onConflict((oc) => oc.doNothing())
      .execute();
  });
  const parents = {
    quoteId: id("quote"),
    quoteLineId: id("line"),
    quoteMakeMethodId: (
      await company.db
        .selectFrom("quoteMakeMethod")
        .select("id")
        .where("quoteLineId", "=", id("line"))
        .executeTakeFirstOrThrow()
    ).id
  };
  await seed(company, async (trx) => {
    await trx
      .insertInto("process")
      .values({
        id: id("process"),
        name: `Cut ${key}`,
        defaultStandardFactor: "Hours/Piece",
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("quoteMaterial")
      .values({
        ...parents,
        id: id("material"),
        itemId: company.partId,
        itemType: "Part",
        methodType: "Pull from Inventory",
        description: "Bracket",
        quantity: 2,
        unitCost: 0,
        unitOfMeasureCode: "EA",
        companyId: company.companyId,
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
        companyId: company.companyId,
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
  const materialOf = (company: Company, id: string) =>
    company.db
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
  const operationOf = (company: Company, id: string) =>
    company.db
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

  test("keeps the row's parents, whatever the update names", async ({
    client,
    company
  }) => {
    const own = await quoteMethod(company, "own");
    const other = await quoteMethod(company, "other");
    const kept = {
      ...own.parents,
      companyId: company.companyId,
      description: "Renamed"
    };

    const savedMaterial = await upsertQuoteMaterial(client, {
      ...material,
      ...other.parents,
      id: own.materialId,
      itemId: company.partId,
      companyId: company.companyId
    });
    const savedOperation = await upsertQuoteOperation(client, {
      ...operation,
      ...other.parents,
      id: own.operationId,
      processId: own.processId,
      companyId: company.companyId
    } as never);

    expect([savedMaterial.error, savedOperation.error]).toEqual([null, null]);
    expect(await materialOf(company, own.materialId)).toEqual(kept);
    expect(await operationOf(company, own.operationId)).toEqual(kept);
  });

  test("reaches no row of another company", async ({
    client,
    company,
    otherCompany
  }) => {
    const their = await quoteMethod(otherCompany, "own");
    const before = [
      await materialOf(otherCompany, their.materialId),
      await operationOf(otherCompany, their.operationId)
    ];

    await upsertQuoteMaterial(client, {
      ...material,
      ...their.parents,
      id: their.materialId,
      itemId: company.partId,
      companyId: company.companyId
    });
    await upsertQuoteOperation(client, {
      ...operation,
      ...their.parents,
      id: their.operationId,
      processId: their.processId,
      companyId: company.companyId
    } as never);

    expect([
      await materialOf(otherCompany, their.materialId),
      await operationOf(otherCompany, their.operationId)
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
  const materialOf = (company: Company, id: string) =>
    company.db
      .selectFrom("jobMaterial")
      .select(["jobId", "jobMakeMethodId", "companyId", "description"])
      .where("id", "=", id)
      .executeTakeFirstOrThrow();
  const operationOf = (company: Company, id: string) =>
    company.db
      .selectFrom("jobOperation")
      .select(["jobId", "jobMakeMethodId", "companyId", "description"])
      .where("id", "=", id)
      .executeTakeFirstOrThrow();
  async function jobMethod(company: Company, key: string) {
    const job = await createJob(company, key);
    return {
      ...job,
      processId: `${company.prefix}-process-${key}`,
      parents: {
        jobId: job.jobId,
        jobMakeMethodId: await makeMethodOf(company, job.jobId)
      }
    };
  }

  test("keeps the row's parents, whatever the update names", async ({
    client,
    company
  }) => {
    const own = await jobMethod(company, "1");
    const other = await jobMethod(company, "2");
    const kept = {
      ...own.parents,
      companyId: company.companyId,
      description: "Renamed"
    };

    const savedMaterial = await upsertJobMaterial(client, {
      ...material,
      ...other.parents,
      id: own.materialId,
      itemId: company.partId,
      companyId: company.companyId
    });
    const savedOperation = await upsertJobOperation(client, company.db, {
      ...operation,
      ...other.parents,
      id: own.operationId,
      processId: own.processId,
      companyId: company.companyId
    } as never);

    expect([savedMaterial.error, savedOperation.error]).toEqual([null, null]);
    expect(await materialOf(company, own.materialId)).toEqual(kept);
    expect(await operationOf(company, own.operationId)).toEqual(kept);
  });

  test("reaches no row of another company", async ({
    client,
    company,
    otherCompany
  }) => {
    const their = await jobMethod(otherCompany, "1");
    const before = [
      await materialOf(otherCompany, their.materialId),
      await operationOf(otherCompany, their.operationId)
    ];

    await upsertJobMaterial(client, {
      ...material,
      ...their.parents,
      id: their.materialId,
      itemId: company.partId,
      companyId: company.companyId
    });
    await upsertJobOperation(client, company.db, {
      ...operation,
      ...their.parents,
      id: their.operationId,
      processId: their.processId,
      companyId: company.companyId
    } as never);

    expect([
      await materialOf(otherCompany, their.materialId),
      await operationOf(otherCompany, their.operationId)
    ]).toEqual(before);
  });
});
