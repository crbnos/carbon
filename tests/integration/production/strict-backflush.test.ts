// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  type Company,
  createJob,
  USER,
  unwrap,
  createWorkCenter,
  seedBatch
} from "@tests/helpers/company";
import { handlesOf } from "@tests/helpers/handles";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import {
  dryRunJobOperationIssues,
  issueMaterial,
  postInventoryAdjustment as postInventoryAdjustmentBody
} from "~/modules/inventory/inventory.service";
import {
  getMethod as getMethodBody,
  getJobReleaseReadiness
} from "~/modules/production/production.service";
import {
  getActiveMethodsMissingPullFrom,
  getStrictBackflushGapCounts
} from "~/modules/settings/settings.service";
import {
  invokePosting,
  assertMethodHasPullFrom
} from "~/modules/shared/shared.service";

type Ctx = Company["ctx"];

const issue = (ctx: Ctx, input: Parameters<typeof issueMaterial>[1]) =>
  invokePosting(handlesOf(ctx), "issue", input, issueMaterial);

const getMethod = (ctx: Ctx, input: Parameters<typeof getMethodBody>[1]) =>
  invokePosting(handlesOf(ctx), "get-method", input, getMethodBody);

const postInventoryAdjustment = (
  ctx: Ctx,
  input: Parameters<typeof postInventoryAdjustmentBody>[1]
) =>
  invokePosting(
    handlesOf(ctx),
    "post-inventory-adjustment",
    input,
    postInventoryAdjustmentBody
  );

// Strict backflush needs an active work center at the location; tests create
// their own storage units.
async function setStrict(
  company: Company,
  on: boolean,
  { withWorkCenter = true }: { withWorkCenter?: boolean } = {}
) {
  await company.db
    .updateTable("companySettings")
    .set({ requireBackflushStorageUnit: on })
    .where("id", "=", company.companyId)
    .execute();
  if (on && withWorkCenter) await createWorkCenter(company);
}

async function pick(
  company: Company,
  job: { jobId: string; materialId: string },
  from: string,
  to: string,
  quantity: number,
  listKey = "PL"
) {
  await seedBatch(company, async (trx) => {
    const list = await trx
      .insertInto("pickingList")
      .values({
        pickingListId: `${job.jobId}-${listKey}`,
        locationId: company.locationId,
        companyId: company.companyId,
        createdBy: USER
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    await trx
      .insertInto("pickingListLine")
      .values({
        pickingListId: list.id,
        jobId: job.jobId,
        jobMaterialId: job.materialId,
        itemId: company.partId,
        quantityToPick: 2,
        quantityPicked: quantity,
        storageUnitId: from,
        toStorageUnitId: to,
        status: "Picked",
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("itemLedger")
      .values([
        {
          entryType: "Transfer",
          documentType: "Direct Transfer",
          documentId: list.id,
          itemId: company.partId,
          quantity: -quantity,
          locationId: company.locationId,
          storageUnitId: from,
          companyId: company.companyId,
          createdBy: USER
        },
        {
          entryType: "Transfer",
          documentType: "Direct Transfer",
          documentId: list.id,
          itemId: company.partId,
          quantity,
          locationId: company.locationId,
          storageUnitId: to,
          companyId: company.companyId,
          createdBy: USER
        }
      ])
      .execute();
    await trx
      .updateTable("jobMaterial")
      .set({ storageUnitId: to })
      .where("id", "=", job.materialId)
      .where("companyId", "=", company.companyId)
      .execute();
  });
}

const byBin = (rows: { storageUnitId: string | null; quantity: number }[]) =>
  [...rows].sort((a, b) =>
    (a.storageUnitId ?? "").localeCompare(b.storageUnitId ?? "")
  );

async function storageUnit(
  company: Company,
  name: string,
  { nettable = true }: { nettable?: boolean } = {}
): Promise<string> {
  const row = await company.db
    .insertInto("storageUnit")
    .values({
      name: `${company.prefix} ${name}`,
      locationId: company.locationId,
      nettable,
      companyId: company.companyId,
      createdBy: USER
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  return row.id;
}

async function stockBin(
  company: Company,
  storageUnitId: string,
  quantity: number
) {
  unwrap(
    await postInventoryAdjustment(company.ctx, {
      adjustmentType: "Positive Adjmt.",
      itemId: company.partId,
      locationId: company.locationId,
      storageUnitId,
      quantity
    })
  );
}

async function setMaterialBin(
  company: Company,
  materialId: string,
  storageUnitId: string | null
) {
  await company.db
    .updateTable("jobMaterial")
    .set({ storageUnitId })
    .where("id", "=", materialId)
    .where("companyId", "=", company.companyId)
    .execute();
}

async function consumption(company: Company, jobId: string) {
  return company.db
    .selectFrom("itemLedger")
    .select(["storageUnitId", "quantity"])
    .where("documentId", "=", jobId)
    .where("entryType", "=", "Consumption")
    .where("companyId", "=", company.companyId)
    .execute()
    .then((rows) =>
      rows.map((row) => ({ ...row, quantity: Number(row.quantity) }))
    );
}

test("strict backflush refuses a short bin and never draws from another one", async ({
  company
}) => {
  const shelfA = await storageUnit(company, "Shelf A");
  const shelfB = await storageUnit(company, "Shelf B");
  await stockBin(company, shelfA, 1);
  await stockBin(company, shelfB, 10);
  const job = await createJob(company);
  await setMaterialBin(company, job.materialId, shelfA);
  await setStrict(company, true);

  const result = await issue(company.ctx, {
    type: "jobOperation",
    id: job.operationId,
    quantity: 1
  });
  expect(result.error?.status).toBe(409);
  expect(result.error?.message).toBe(
    `Not enough ${company.prefix}-PART in ${company.prefix} Shelf A: need 2, have 1`
  );
  expect(await consumption(company, job.jobId)).toEqual([]);

  await stockBin(company, shelfA, 1);
  unwrap(
    await issue(company.ctx, {
      type: "jobOperation",
      id: job.operationId,
      quantity: 1
    })
  );
  expect(await consumption(company, job.jobId)).toEqual([
    { storageUnitId: shelfA, quantity: -2 }
  ]);
});

test("strict backflush refuses a material with no storage unit", async ({
  company
}) => {
  const shelfB = await storageUnit(company, "Shelf B");
  await stockBin(company, shelfB, 10);
  const job = await createJob(company);
  await setStrict(company, true);

  const result = await issue(company.ctx, {
    type: "jobOperation",
    id: job.operationId,
    quantity: 1
  });
  expect(result.error?.message).toBe(
    `${company.prefix}-PART has no Pull From storage unit on job J-1`
  );
  expect(await consumption(company, job.jobId)).toEqual([]);
});

test("with negative stock allowed, strict backflush draws its own bin below zero", async ({
  company,
  db
}) => {
  const shelfA = await storageUnit(company, "Shelf A");
  const shelfB = await storageUnit(company, "Shelf B");
  await stockBin(company, shelfA, 1);
  await stockBin(company, shelfB, 10);
  const job = await createJob(company);
  await setMaterialBin(company, job.materialId, shelfA);
  await setStrict(company, true);
  await db
    .updateTable("companySettings")
    .set({ preventNegativeBackflush: false })
    .where("id", "=", company.companyId)
    .execute();

  unwrap(
    await issue(company.ctx, {
      type: "jobOperation",
      id: job.operationId,
      quantity: 1
    })
  );
  expect(await consumption(company, job.jobId)).toEqual([
    { storageUnitId: shelfA, quantity: -2 }
  ]);

  const second = await createJob(company, "2");
  const missing = await issue(company.ctx, {
    type: "jobOperation",
    id: second.operationId,
    quantity: 1
  });
  expect(missing.error?.message).toBe(
    `${company.prefix}-PART has no Pull From storage unit on job J-2`
  );

  const third = await createJob(company, "3");
  await setMaterialBin(company, third.materialId, shelfA);
  await sql`SELECT backflush_job_materials(${third.jobId}, 1, ${company.companyId}, ${USER})`.execute(
    db
  );
  expect(await consumption(company, third.jobId)).toEqual([
    { storageUnitId: shelfA, quantity: -2 }
  ]);
});

test("a batch dry run holds operations that share a bin to their combined demand", async ({
  company,
  db
}) => {
  const shelfA = await storageUnit(company, "Shelf A");
  await stockBin(company, shelfA, 3);
  const first = await createJob(company, "1");
  const second = await createJob(company, "2");
  await setMaterialBin(company, first.materialId, shelfA);
  await setMaterialBin(company, second.materialId, shelfA);
  await setStrict(company, true);

  const check = (operationIds: string[]) =>
    dryRunJobOperationIssues(db, {
      companyId: company.companyId,
      userId: USER,
      operations: operationIds.map((id) => ({ id, quantity: 1 }))
    });

  // Each needs 2 of the 3 on the shelf: alone each fits, together not.
  await check([first.operationId]);
  await check([second.operationId]);
  await expect(
    check([first.operationId, second.operationId])
  ).rejects.toMatchObject({
    status: 409,
    message: `Not enough ${company.prefix}-PART in ${company.prefix} Shelf A: need 2, have 1`
  });
  expect(await consumption(company, first.jobId)).toEqual([]);
  expect(await consumption(company, second.jobId)).toEqual([]);
});

test("a dry run reports the refusal and writes nothing", async ({
  company,
  db
}) => {
  const shelfA = await storageUnit(company, "Shelf A");
  await stockBin(company, shelfA, 1);
  const job = await createJob(company);
  await setMaterialBin(company, job.materialId, shelfA);

  unwrap(
    await issue(company.ctx, {
      type: "jobOperationDryRun",
      id: job.operationId,
      quantity: 1
    })
  );

  await setStrict(company, true);
  const short = await issue(company.ctx, {
    type: "jobOperationDryRun",
    id: job.operationId,
    quantity: 1
  });
  expect(short.error?.status).toBe(409);

  await stockBin(company, shelfA, 1);
  unwrap(
    await issue(company.ctx, {
      type: "jobOperationDryRun",
      id: job.operationId,
      quantity: 1
    })
  );
  expect(await consumption(company, job.jobId)).toEqual([]);
  const material = await db
    .selectFrom("jobMaterial")
    .select("quantityIssued")
    .where("id", "=", job.materialId)
    .executeTakeFirstOrThrow();
  expect(Number(material.quantityIssued ?? 0)).toBe(0);
});

test("strict manual issue of a planned material uses only its own bin", async ({
  company
}) => {
  const shelfA = await storageUnit(company, "Shelf A");
  const shelfB = await storageUnit(company, "Shelf B");
  await stockBin(company, shelfA, 1);
  await stockBin(company, shelfB, 10);
  const job = await createJob(company);
  await setMaterialBin(company, job.materialId, shelfA);
  await setStrict(company, true);

  const result = await issue(company.ctx, {
    type: "partToOperation",
    id: job.operationId,
    itemId: company.partId,
    materialId: job.materialId,
    quantity: 2,
    adjustmentType: "Negative Adjmt."
  });
  expect(result.error?.message).toBe(
    `Not enough ${company.prefix}-PART in ${company.prefix} Shelf A: need 2, have 1`
  );
  expect(await consumption(company, job.jobId)).toEqual([]);
});

test("the SQL job-completion backflush refuses a short bin under strict backflush", async ({
  company,
  db
}) => {
  const shelfA = await storageUnit(company, "Shelf A");
  const shelfB = await storageUnit(company, "Shelf B");
  await stockBin(company, shelfA, 1);
  await stockBin(company, shelfB, 10);
  const job = await createJob(company);
  await setMaterialBin(company, job.materialId, shelfA);
  await setStrict(company, true);

  await expect(
    sql`SELECT backflush_job_materials(${job.jobId}, 1, ${company.companyId}, ${USER})`.execute(
      db
    )
  ).rejects.toThrow(
    `Not enough ${company.prefix}-PART in ${company.prefix} Shelf A: need 2, have 1`
  );
  expect(await consumption(company, job.jobId)).toEqual([]);

  await setMaterialBin(company, job.materialId, null);
  await expect(
    sql`SELECT backflush_job_materials(${job.jobId}, 1, ${company.companyId}, ${USER})`.execute(
      db
    )
  ).rejects.toThrow(`${company.prefix}-PART has no Pull From storage unit`);
});

test("activation needs a Pull From at each location with an active work center", async ({
  company,
  db
}) => {
  const shelfA = await storageUnit(company, "Shelf A");
  const makeMethodId = `${company.prefix}-make-method`;
  await seedBatch(company, async (trx) => {
    await trx
      .insertInto("makeMethod")
      .values({
        id: makeMethodId,
        itemId: company.assemblyId,
        version: 99,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("methodMaterial")
      .values({
        makeMethodId,
        itemId: company.partId,
        itemType: "Part",
        methodType: "Pull from Inventory",
        quantity: 2,
        unitOfMeasureCode: "EA",
        storageUnitIds: {},
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
  });

  await assertMethodHasPullFrom(db, {
    makeMethodId,
    companyId: company.companyId
  });

  await createWorkCenter(company);
  await expect(
    assertMethodHasPullFrom(db, {
      makeMethodId,
      companyId: company.companyId
    })
  ).rejects.toThrow(
    `Set a Pull From storage unit before you activate this version: ${company.prefix}-PART`
  );

  await db
    .updateTable("methodMaterial")
    .set({ storageUnitIds: { [company.locationId]: shelfA } })
    .where("makeMethodId", "=", makeMethodId)
    .execute();
  await assertMethodHasPullFrom(db, {
    makeMethodId,
    companyId: company.companyId
  });
});

test("after a partial pick, the rest comes from the Pull From, not from lineside", async ({
  company,
  db
}) => {
  const shelfA = await storageUnit(company, "Shelf A");
  const lineside = await storageUnit(company, "Lineside");
  await stockBin(company, shelfA, 4);
  await setStrict(company, true);

  const job = await createJob(company);
  await setMaterialBin(company, job.materialId, shelfA);
  await pick(company, job, shelfA, lineside, 1);
  unwrap(
    await issue(company.ctx, {
      type: "jobOperation",
      id: job.operationId,
      quantity: 1
    })
  );
  expect(byBin(await consumption(company, job.jobId))).toEqual(
    byBin([
      { storageUnitId: lineside, quantity: -1 },
      { storageUnitId: shelfA, quantity: -1 }
    ])
  );

  const second = await createJob(company, "2");
  await setMaterialBin(company, second.materialId, shelfA);
  await pick(company, second, shelfA, lineside, 1);
  await sql`SELECT backflush_job_materials(${second.jobId}, 1, ${company.companyId}, ${USER})`.execute(
    db
  );
  expect(byBin(await consumption(company, second.jobId))).toEqual(
    byBin([
      { storageUnitId: lineside, quantity: -1 },
      { storageUnitId: shelfA, quantity: -1 }
    ])
  );
});

test("the SQL job-completion backflush draws every lineside bin the material was picked to", async ({
  company,
  db
}) => {
  const shelfA = await storageUnit(company, "Shelf A");
  const linesideOne = await storageUnit(company, "Lineside 1");
  const linesideTwo = await storageUnit(company, "Lineside 2");
  await stockBin(company, shelfA, 2);
  await setStrict(company, true);

  const job = await createJob(company);
  await setMaterialBin(company, job.materialId, shelfA);
  await pick(company, job, shelfA, linesideOne, 1, "PL-1");
  await pick(company, job, shelfA, linesideTwo, 1, "PL-2");
  await sql`SELECT backflush_job_materials(${job.jobId}, 1, ${company.companyId}, ${USER})`.execute(
    db
  );
  expect(byBin(await consumption(company, job.jobId))).toEqual(
    byBin([
      { storageUnitId: linesideOne, quantity: -1 },
      { storageUnitId: linesideTwo, quantity: -1 }
    ])
  );
});

test("strict backflush skips a location with no active work center", async ({
  company,
  db
}) => {
  const shelfB = await storageUnit(company, "Shelf B");
  await stockBin(company, shelfB, 10);
  await setStrict(company, true, { withWorkCenter: false });

  const job = await createJob(company);
  unwrap(
    await issue(company.ctx, {
      type: "jobOperation",
      id: job.operationId,
      quantity: 1
    })
  );
  expect(await consumption(company, job.jobId)).toEqual([
    { storageUnitId: shelfB, quantity: -2 }
  ]);

  const second = await createJob(company, "2");
  await sql`SELECT backflush_job_materials(${second.jobId}, 1, ${company.companyId}, ${USER})`.execute(
    db
  );
  expect(await consumption(company, second.jobId)).toEqual([
    { storageUnitId: shelfB, quantity: -2 }
  ]);
});

test("the SQL refusal counts every short material against a shared bin", async ({
  company,
  db
}) => {
  // Two lines of 2 on a bin holding 1: the second sees the first's need
  // ("have 0"), in either loop order.
  const shelfA = await storageUnit(company, "Shelf A");
  await stockBin(company, shelfA, 1);
  await setStrict(company, true);
  const job = await createJob(company);
  await setMaterialBin(company, job.materialId, shelfA);
  const makeMethod = await db
    .selectFrom("jobMakeMethod")
    .select("id")
    .where("jobId", "=", job.jobId)
    .where("companyId", "=", company.companyId)
    .executeTakeFirstOrThrow();
  await db
    .insertInto("jobMaterial")
    .values({
      jobId: job.jobId,
      jobMakeMethodId: makeMethod.id,
      jobOperationId: job.operationId,
      itemId: company.partId,
      itemType: "Part",
      methodType: "Pull from Inventory",
      description: "Bracket",
      quantity: 2,
      estimatedQuantity: 2,
      unitOfMeasureCode: "EA",
      storageUnitId: shelfA,
      companyId: company.companyId,
      createdBy: USER
    })
    .execute();

  const refusal =
    await sql`SELECT backflush_job_materials(${job.jobId}, 1, ${company.companyId}, ${USER})`
      .execute(db)
      .then(
        () => null,
        (error: Error) => error.message
      );
  expect(refusal).toContain(
    `Not enough ${company.prefix}-PART in ${company.prefix} Shelf A: need 2, have 1`
  );
  expect(refusal).toContain(
    `Not enough ${company.prefix}-PART in ${company.prefix} Shelf A: need 2, have 0`
  );
  expect(await consumption(company, job.jobId)).toEqual([]);
});

async function jobLineBinFromBom(
  company: Company,
  key: string,
  storageUnitIds: Record<string, string>
): Promise<string | null> {
  const makeMethodId = `${company.prefix}-make-method-${key}`;
  const jobId = `${company.prefix}-bom-job-${key}`;
  await seedBatch(company, async (trx) => {
    await trx
      .insertInto("makeMethod")
      .values({
        id: makeMethodId,
        itemId: company.assemblyId,
        version: 100 + Number(key),
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("methodMaterial")
      .values({
        makeMethodId,
        itemId: company.partId,
        itemType: "Part",
        methodType: "Pull from Inventory",
        quantity: 2,
        unitOfMeasureCode: "EA",
        storageUnitIds,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("job")
      .values({
        id: jobId,
        jobId: `J-BOM-${key}`,
        itemId: company.assemblyId,
        quantity: 1,
        unitOfMeasureCode: "EA",
        locationId: company.locationId,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
  });
  unwrap(
    await getMethod(company.ctx, {
      type: "itemToJob",
      sourceId: company.assemblyId,
      targetId: jobId,
      versionId: makeMethodId
    })
  );
  const line = await company.db
    .selectFrom("jobMaterial")
    .select("storageUnitId")
    .where("jobId", "=", jobId)
    .where("itemId", "=", company.partId)
    .where("companyId", "=", company.companyId)
    .executeTakeFirstOrThrow();
  return line.storageUnitId;
}

test("under strict backflush, job creation never gives a line the fullest bin", async ({
  company,
  db
}) => {
  const shelfA = await storageUnit(company, "Shelf A");
  const shelfB = await storageUnit(company, "Shelf B");
  await stockBin(company, shelfB, 10);

  expect(await jobLineBinFromBom(company, "1", {})).toBe(shelfB);

  await setStrict(company, true);
  expect(await jobLineBinFromBom(company, "2", {})).toBeNull();

  await db
    .insertInto("pickMethod")
    .values({
      itemId: company.partId,
      locationId: company.locationId,
      defaultStorageUnitId: shelfA,
      companyId: company.companyId,
      createdBy: USER
    })
    .execute();
  expect(await jobLineBinFromBom(company, "3", {})).toBe(shelfA);

  expect(
    await jobLineBinFromBom(company, "4", { [company.locationId]: shelfB })
  ).toBe(shelfB);
});

test("under strict backflush, a non-nettable default bin leaves the job line without a bin", async ({
  company,
  db
}) => {
  const quarantine = await storageUnit(company, "Quarantine", {
    nettable: false
  });
  const shelfB = await storageUnit(company, "Shelf B");
  await stockBin(company, shelfB, 10);
  await db
    .insertInto("pickMethod")
    .values({
      itemId: company.partId,
      locationId: company.locationId,
      defaultStorageUnitId: quarantine,
      companyId: company.companyId,
      createdBy: USER
    })
    .onConflict((oc) =>
      oc
        .columns(["itemId", "locationId"])
        .doUpdateSet({ defaultStorageUnitId: quarantine })
    )
    .execute();

  // Off: the fullest nettable bin, never the quarantine default.
  expect(await jobLineBinFromBom(company, "1", {})).toBe(shelfB);

  // On: no guess at all, so release asks for a Pull From.
  await setStrict(company, true);
  expect(await jobLineBinFromBom(company, "2", {})).toBeNull();
});

test("under strict backflush, a non-nettable Pull From blocks activation and release", async ({
  client,
  company,
  db
}) => {
  const quarantine = await storageUnit(company, "Quarantine", {
    nettable: false
  });
  const shelfA = await storageUnit(company, "Shelf A");
  await setStrict(company, true);
  const label = `${company.prefix}-PART (${company.prefix} Quarantine is non-nettable)`;

  const makeMethodId = `${company.prefix}-make-method-quarantine`;
  await seedBatch(company, async (trx) => {
    await trx
      .insertInto("makeMethod")
      .values({
        id: makeMethodId,
        itemId: company.assemblyId,
        version: 98,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("methodMaterial")
      .values({
        makeMethodId,
        itemId: company.partId,
        itemType: "Part",
        methodType: "Pull from Inventory",
        quantity: 2,
        unitOfMeasureCode: "EA",
        storageUnitIds: { [company.locationId]: quarantine },
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
  });
  await expect(
    assertMethodHasPullFrom(db, {
      makeMethodId,
      companyId: company.companyId
    })
  ).rejects.toThrow(
    `Set a Pull From storage unit before you activate this version: ${label}`
  );

  // An Active method with that line is listed, at the line's location.
  await db
    .updateTable("makeMethod")
    .set({ status: "Active" })
    .where("id", "=", makeMethodId)
    .where("companyId", "=", company.companyId)
    .execute();
  const listed = (
    await getActiveMethodsMissingPullFrom(db, company.companyId)
  ).data?.find((method) => method.makeMethodId === makeMethodId);
  expect(listed?.materials).toEqual([`${company.prefix}-PART`]);
  expect(listed?.locations).toHaveLength(1);

  const job = await createJob(company);
  await db
    .updateTable("job")
    .set({ status: "Ready" })
    .where("id", "=", job.jobId)
    .where("companyId", "=", company.companyId)
    .execute();
  const readiness = async () =>
    (
      await getJobReleaseReadiness(
        client,
        [job.jobId],
        company.companyId,
        client
      )
    ).data?.jobs[0]?.materialsWithoutStorageUnit;
  const gaps = async () =>
    (await getStrictBackflushGapCounts(db, company.companyId)).data?.jobs;

  await setMaterialBin(company, job.materialId, shelfA);
  expect(await readiness()).toEqual([]);
  expect(await gaps()).toBe(0);

  await setMaterialBin(company, job.materialId, quarantine);
  expect(await readiness()).toEqual([
    { id: job.materialId, description: label }
  ]);
  expect(await gaps()).toBe(1);
});
