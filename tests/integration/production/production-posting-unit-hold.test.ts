// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { type Company, USER, seedBatch } from "@tests/helpers/company";
import { stockPart } from "@tests/helpers/documents";
import { handlesOf, systemServiceOf } from "@tests/helpers/handles";
import {
  holdUnits,
  raiseIssue,
  raiseIssueOnUnit,
  serialJob
} from "@tests/helpers/job-unit-hold";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import { vi } from "vitest";
import {
  fetchActivityStepRecords,
  issueMaterial
} from "~/modules/inventory/inventory.service";
import { stepRecordsForSelection } from "~/modules/inventory/ui/Traceability/stepRecords";
import {
  batchOperation,
  triggerCorrection,
  triggerRework
} from "~/modules/production/production.service";
import { invokePosting } from "~/modules/shared/shared.service";

async function attachBatch(
  company: Company,
  operationId: string,
  batchId: string
) {
  await seedBatch(company, async (trx) => {
    const op = await trx
      .selectFrom("jobOperation")
      .select("processId")
      .where("id", "=", operationId)
      .executeTakeFirstOrThrow();
    await trx
      .insertInto("jobOperationBatch")
      .values({
        id: batchId,
        processId: op.processId!,
        locationId: company.locationId,
        readableId: "BATCH-1",
        status: "Active",
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .updateTable("jobOperation")
      .set({ jobOperationBatchId: batchId })
      .where("id", "=", operationId)
      .execute();
  });
}

test("both batch output postings leave a rejected serial and its production intact", async ({
  company,
  db
}) => {
  const job = await serialJob(company, 2);
  const unitId = `${company.prefix}-unit-1`;
  await holdUnits(company, true);
  const issueId = await raiseIssue(company, 1);
  await seedBatch(company, async (trx) => {
    const row = await trx
      .insertInto("nonConformanceItem")
      .values({
        nonConformanceId: issueId,
        itemId: company.assemblyId,
        disposition: "Scrap",
        quantity: 1,
        companyId: company.companyId,
        createdBy: USER
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    await trx
      .insertInto("nonConformanceItemTrackedEntity")
      .values({
        nonConformanceId: issueId,
        nonConformanceItemId: row.id,
        trackedEntityId: unitId,
        quantity: 1,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .updateTable("nonConformance")
      .set({ status: "Closed" })
      .where("id", "=", issueId)
      .execute();
    await trx
      .updateTable("trackedEntity")
      .set({ status: "Rejected" })
      .where("id", "=", unitId)
      .execute();
    // A good sibling's completed quantity makes the second posting resumable.
    await trx
      .insertInto("productionQuantity")
      .values({
        jobOperationId: job.operationId,
        quantity: 1,
        type: "Production",
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
  });
  for (const type of [
    "jobOperationBatchComplete",
    "jobOperationBatchOutput"
  ] as const) {
    const attempt = await invokePosting(
      handlesOf(company.ctx),
      "issue",
      {
        type,
        quantity: 1,
        jobOperationId: job.operationId,
        trackedEntityId: unitId
      },
      issueMaterial
    );
    expect(attempt.error?.message).toContain("NCR-1 (Scrap)");
  }
  expect(
    await db
      .selectFrom("productionQuantity")
      .select("quantity")
      .where("jobOperationId", "=", job.operationId)
      .execute()
  ).toEqual([{ quantity: 1 }]);
  expect(
    await db
      .selectFrom("trackedActivityOutput")
      .select("trackedActivityId")
      .where("trackedEntityId", "=", unitId)
      .execute()
  ).toEqual([]);
  expect(
    await db
      .selectFrom("trackedEntity")
      .select(["quantity", "status", "readableId"])
      .where("id", "=", unitId)
      .executeTakeFirst()
  ).toEqual({ quantity: 1, status: "Rejected", readableId: "SN-001" });
  // A lot on a batch-tracked method may still complete with an open NCR.
  await seedBatch(company, async (trx) => {
    await trx
      .updateTable("nonConformance")
      .set({ status: "Registered" })
      .where("id", "=", issueId)
      .execute();
    await trx
      .updateTable("jobMakeMethod")
      .set({ requiresSerialTracking: false, requiresBatchTracking: true })
      .where("id", "=", job.makeMethodId)
      .execute();
    await trx
      .updateTable("trackedEntity")
      .set({ status: "Reserved" })
      .where("id", "=", unitId)
      .execute();
  });
  const lot = await invokePosting(
    handlesOf(company.ctx),
    "issue",
    {
      type: "jobOperationBatchOutput",
      quantity: 1,
      jobOperationId: job.operationId,
      trackedEntityId: unitId
    },
    issueMaterial
  );
  expect(lot.error).toBeNull();
  expect(
    await db
      .selectFrom("trackedEntity")
      .select("status")
      .where("id", "=", unitId)
      .executeTakeFirst()
  ).toEqual({ status: "Available" });
});

test("material issue refuses a held serial and a batch pick charges its eligible sibling", async ({
  company,
  db
}) => {
  const job = await serialJob(company, 2);
  await holdUnits(company, true);
  await raiseIssue(company, 1);
  const heldId = `${company.prefix}-unit-1`;
  const eligibleId = `${company.prefix}-unit-2`;
  const componentId = `${company.prefix}-component`;
  const batchId = `${company.prefix}-batch`;
  await seedBatch(company, async (trx) => {
    await trx
      .updateTable("jobMaterial")
      .set({ requiresBatchTracking: true })
      .where("id", "=", job.materialId)
      .execute();
    await trx
      .insertInto("trackedEntity")
      .values({
        id: componentId,
        itemId: company.partId,
        readableId: "KIT-1",
        quantity: 1,
        status: "Available",
        sourceDocument: "Item",
        sourceDocumentId: company.partId,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("itemLedger")
      .values({
        itemId: company.partId,
        trackedEntityId: componentId,
        quantity: 1,
        locationId: company.locationId,
        entryType: "Positive Adjmt.",
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
  });
  await attachBatch(company, job.operationId, batchId);
  const children = [{ trackedEntityId: componentId, quantity: 1 }];
  const direct = await invokePosting(
    handlesOf(company.ctx),
    "issue",
    {
      type: "trackedEntitiesToOperation",
      materialId: job.materialId,
      parentTrackedEntityId: heldId,
      children
    },
    issueMaterial
  );
  expect(direct.error?.message).toContain("NCR-1");
  const ledger = () =>
    db
      .selectFrom("itemLedger")
      .select("quantity")
      .where("trackedEntityId", "=", componentId)
      .where("documentType", "=", "Job Consumption")
      .execute();
  expect(await ledger()).toEqual([]);
  const pick = () =>
    invokePosting(
      handlesOf(company.ctx),
      "issue",
      {
        type: "trackedEntitiesToBatch",
        batchId,
        itemId: company.partId,
        children
      },
      issueMaterial
    );
  const secondIssue = await raiseIssue(company, 2);
  expect((await pick()).error?.message).toContain("No eligible output unit");
  expect(await ledger()).toEqual([]);
  await seedBatch(company, (trx) =>
    trx
      .updateTable("nonConformance")
      .set({ status: "Closed" })
      .where("id", "=", secondIssue)
      .where("companyId", "=", company.companyId)
      .execute()
  );
  const batch = await pick();
  expect(batch.error).toBeNull();
  expect(await ledger()).toEqual([{ quantity: -1 }]);
  const outputs = await db
    .selectFrom("trackedActivityOutput as output")
    .innerJoin(
      "trackedActivity as activity",
      "activity.id",
      "output.trackedActivityId"
    )
    .select("output.trackedEntityId")
    .where("activity.type", "=", "Consume")
    .where("activity.sourceDocumentId", "=", job.materialId)
    .execute();
  expect(outputs).toEqual([{ trackedEntityId: eligibleId }]);
});

test("material issue and batch pick refuse a held serial part into an unheld unit until its issue closes", async ({
  company,
  db
}) => {
  const job = await serialJob(company, 1);
  await holdUnits(company, true);
  const parentId = `${company.prefix}-unit-1`;
  const partUnitId = `${company.prefix}-part-unit`;
  const batchId = `${company.prefix}-batch`;
  await seedBatch(company, async (trx) => {
    await trx
      .updateTable("item")
      .set({ itemTrackingType: "Serial" })
      .where("id", "=", company.partId)
      .execute();
    await trx
      .updateTable("jobMaterial")
      .set({ requiresSerialTracking: true })
      .where("id", "=", job.materialId)
      .execute();
    await trx
      .insertInto("trackedEntity")
      .values({
        id: partUnitId,
        itemId: company.partId,
        readableId: "SA-5",
        quantity: 1,
        status: "Available",
        sourceDocument: "Item",
        sourceDocumentId: company.partId,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("itemLedger")
      .values({
        itemId: company.partId,
        trackedEntityId: partUnitId,
        quantity: 1,
        locationId: company.locationId,
        entryType: "Positive Adjmt.",
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
  });
  const issueId = await raiseIssueOnUnit(company, partUnitId, 5);
  await attachBatch(company, job.operationId, batchId);
  const children = [{ trackedEntityId: partUnitId, quantity: 1 }];
  const issue = () =>
    invokePosting(
      handlesOf(company.ctx),
      "issue",
      {
        type: "trackedEntitiesToOperation",
        materialId: job.materialId,
        parentTrackedEntityId: parentId,
        children
      },
      issueMaterial
    );
  const pick = () =>
    invokePosting(
      handlesOf(company.ctx),
      "issue",
      {
        type: "trackedEntitiesToBatch",
        batchId,
        itemId: company.partId,
        children
      },
      issueMaterial
    );
  const consumption = () =>
    db
      .selectFrom("itemLedger")
      .select("quantity")
      .where("trackedEntityId", "=", partUnitId)
      .where("documentType", "=", "Job Consumption")
      .execute();

  // The refusal names the part, not the unit it was going into.
  expect((await issue()).error?.message).toMatch(/SA-5.*NCR-5/);
  expect((await pick()).error?.message).toMatch(/SA-5.*NCR-5/);
  expect(await consumption()).toEqual([]);

  await seedBatch(company, (trx) =>
    trx
      .updateTable("nonConformance")
      .set({ status: "Closed" })
      .where("id", "=", issueId)
      .where("companyId", "=", company.companyId)
      .execute()
  );
  expect((await issue()).error).toBeNull();
  expect(await consumption()).toEqual([{ quantity: -1 }]);
  const part = await db
    .selectFrom("trackedEntity")
    .select("status")
    .where("id", "=", partUnitId)
    .executeTakeFirstOrThrow();
  expect(part).toEqual({ status: "Consumed" });
});

test("rework and correction cannot give the fourth serial production credit while it is on hold", async ({
  company,
  connect,
  db
}) => {
  const job = await serialJob(company, 4);
  await holdUnits(company, true);
  await raiseIssue(company, 4);
  const unitId = `${company.prefix}-unit-4`;
  const correctionId = `${company.prefix}-corr`;
  await seedBatch(company, async (trx) => {
    await trx
      .updateTable("jobOperation")
      .set({
        targetQuantity: 4,
        operationQuantity: 4,
        status: "In Progress"
      })
      .where("id", "=", job.operationId)
      .execute();
    await trx
      .insertInto("productionQuantity")
      .values({
        jobOperationId: job.operationId,
        type: "Production",
        quantity: 3,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("jobCorrection")
      .values({
        id: correctionId,
        jobId: job.jobId,
        jobMakeMethodId: job.makeMethodId,
        name: "Repair",
        returnTo: "Continue",
        definition: {
          version: 1,
          operations: [
            {
              key: "repair",
              operation: { description: "Repair" },
              steps: [],
              tools: [],
              parameters: []
            }
          ],
          materials: []
        },
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
  });
  const ctx = systemServiceOf(company.ctx, company.groupId);
  const dispatch = {
    jobId: job.jobId,
    triggeredAtJobOperationId: job.operationId,
    reason: "Repair",
    quantity: 1,
    trackedEntityIds: [unitId]
  };
  await expect(
    triggerRework(ctx, {
      ...dispatch,
      targetJobOperationId: job.operationId
    })
  ).rejects.toThrow("NCR-4");
  const receipt = await connect();
  let refused: Promise<void> | undefined;
  try {
    const {
      rows: [worker]
    } = await sql<{ pid: number }>`
          SELECT pg_backend_pid() AS pid
        `.execute(db);
    await receipt.transaction().execute(async (trx) => {
      // The receipt has the job. A correction waiting for it must leave
      // the serial free for the receipt's next lock.
      await trx
        .selectFrom("job")
        .select("id")
        .where("id", "=", job.jobId)
        .forUpdate()
        .executeTakeFirstOrThrow();
      refused = expect(
        triggerCorrection(ctx, { ...dispatch, jobCorrectionId: correctionId })
      ).rejects.toThrow("NCR-4");
      await vi.waitUntil(
        async () => {
          const { rows } = await sql<{ waiting: boolean }>`
              SELECT pg_backend_pid() = ANY(pg_blocking_pids(${worker!.pid})) AS waiting
            `.execute(trx);
          return rows[0]?.waiting;
        },
        { timeout: 10_000 }
      );
      await trx
        .selectFrom("trackedEntity")
        .select("id")
        .where("id", "=", unitId)
        .forUpdate()
        .noWait()
        .executeTakeFirstOrThrow();
    });
  } finally {
    await refused;
  }
  await expect(
    triggerRework(ctx, {
      ...dispatch,
      trackedEntityIds: [],
      targetJobOperationId: job.operationId
    })
  ).rejects.toThrow("Select one serial unit");
  expect(
    await db
      .selectFrom("rework")
      .select("id")
      .where("jobId", "=", job.jobId)
      .execute()
  ).toEqual([]);
  expect(
    await db
      .selectFrom("productionQuantity")
      .select(["quantity", "type"])
      .where("jobOperationId", "=", job.operationId)
      .execute()
  ).toEqual([{ quantity: 3, type: "Production" }]);
  expect(
    await db
      .selectFrom("jobOperation")
      .select("status")
      .where("id", "=", job.operationId)
      .executeTakeFirst()
  ).toEqual({ status: "In Progress" });

  await holdUnits(company, false);
  const dispatched = await triggerRework(ctx, {
    ...dispatch,
    targetJobOperationId: job.operationId
  });
  expect(dispatched.success).toBe(true);
  expect(
    await db
      .selectFrom("productionQuantity")
      .select("quantity")
      .where("jobOperationId", "=", job.operationId)
      .where("type", "=", "Rework")
      .execute()
  ).toEqual([{ quantity: 1 }]);
});

test("a batch naming an open-held output refuses before it credits the operation", async ({
  company,
  db
}) => {
  const job = await serialJob(company, 2);
  await stockPart(company, 10);
  await holdUnits(company, true);
  await raiseIssue(company, 1);
  const batchId = `${company.prefix}-batch`;
  await attachBatch(company, job.operationId, batchId);
  const result = await invokePosting(
    handlesOf(company.ctx),
    "batch-operations",
    {
      type: "complete",
      batchId,
      members: [
        {
          jobOperationId: job.operationId,
          trackedEntityId: `${company.prefix}-unit-1`,
          quantity: 1
        }
      ]
    },
    batchOperation
  );
  expect(result.error?.message).toContain("NCR-1");
  expect(
    await db
      .selectFrom("jobOperationBatch")
      .select("status")
      .where("id", "=", batchId)
      .executeTakeFirst()
  ).toEqual({ status: "Active" });
  expect(
    await db
      .selectFrom("productionQuantity")
      .select("id")
      .where("jobOperationId", "=", job.operationId)
      .execute()
  ).toEqual([]);
});

async function activeSerialBatch(company: Company, quantity: number) {
  const job = await serialJob(company, quantity);
  await stockPart(company, 10);
  const batchId = `${company.prefix}-batch`;
  await attachBatch(company, job.operationId, batchId);
  await seedBatch(company, async (trx) => {
    const op = await trx
      .updateTable("jobOperation")
      .set({
        quantityComplete: 0,
        quantityReworked: 0,
        quantityScrapped: 0,
        targetQuantity: quantity,
        operationQuantity: quantity,
        status: "In Progress"
      })
      .where("id", "=", job.operationId)
      .returning("processId")
      .executeTakeFirstOrThrow();
    const final = await trx
      .insertInto("jobOperation")
      .values({
        jobId: job.jobId,
        jobMakeMethodId: job.makeMethodId,
        processId: op.processId,
        description: "Final inspection",
        companyId: company.companyId,
        createdBy: USER
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    await trx
      .insertInto("jobOperationDependency")
      .values({
        operationId: final.id,
        dependsOnId: job.operationId,
        jobId: job.jobId,
        companyId: company.companyId
      })
      .execute();
  });
  await holdUnits(company, true);
  const issueId = await raiseIssue(company, 1);
  // Exactly what batch.$batchId.complete sends for a serial member.
  const submit = (produced: number) =>
    invokePosting(
      handlesOf(company.ctx),
      "batch-operations",
      {
        type: "complete",
        batchId,
        members: [
          {
            jobOperationId: job.operationId,
            quantity: produced,
            scrapQuantity: 0,
            trackedEntityId: null,
            batchNumber: null,
            excluded: false
          }
        ]
      },
      batchOperation
    );
  return { ...job, batchId, issueId, submit };
}

test("a process batch refuses its only held serial before any production or material issue", async ({
  company,
  db
}) => {
  const job = await activeSerialBatch(company, 1);
  const op = db
    .selectFrom("jobOperation")
    .select([
      "status",
      "quantityComplete",
      "quantityScrapped",
      "jobOperationBatchId"
    ])
    .where("id", "=", job.operationId);
  const mat = db
    .selectFrom("jobMaterial")
    .select("quantityIssued")
    .where("id", "=", job.materialId);
  const before = await op.executeTakeFirstOrThrow();
  const issued = await mat.executeTakeFirstOrThrow();
  expect((await job.submit(1)).error?.message).toContain("NCR-1");
  expect(await op.executeTakeFirstOrThrow()).toEqual(before);
  expect(await mat.executeTakeFirstOrThrow()).toEqual(issued);
  expect(
    await db
      .selectFrom("jobOperationBatch")
      .select("status")
      .where("id", "=", job.batchId)
      .executeTakeFirst()
  ).toEqual({ status: "Active" });
  expect(
    await db
      .selectFrom("productionQuantity")
      .select("id")
      .where("jobOperationId", "=", job.operationId)
      .execute()
  ).toEqual([]);
  expect(
    await db
      .selectFrom("itemLedger")
      .select("id")
      .where("documentId", "=", job.jobId)
      .execute()
  ).toEqual([]);

  await holdUnits(company, false);
  expect((await job.submit(1)).error).toBeNull();
  expect(await op.executeTakeFirstOrThrow()).toMatchObject({
    status: "Done",
    quantityComplete: 1
  });
});

test("a mixed process batch credits its eligible serial and returns the operation to the floor for its held sibling", async ({
  company,
  db
}) => {
  const job = await activeSerialBatch(company, 2);
  expect((await job.submit(2)).error?.message).toContain("NCR-1");
  // Material posting needs the company's posting accounts in phase two.
  // Release A between that failure and the operator's retry.
  const accounts = await db
    .deleteFrom("accountDefault")
    .where("companyId", "=", company.companyId)
    .returningAll()
    .executeTakeFirstOrThrow();
  expect((await job.submit(1)).error?.message).toMatch(/issue materials/i);
  const batch = db
    .selectFrom("jobOperationBatch")
    .select("status")
    .where("id", "=", job.batchId);
  expect(await batch.executeTakeFirst()).toEqual({ status: "Completing" });
  await seedBatch(company, async (trx) => {
    await trx.insertInto("accountDefault").values(accounts).execute();
    await trx
      .updateTable("nonConformance")
      .set({ status: "Closed" })
      .where("id", "=", job.issueId)
      .execute();
  });
  expect((await job.submit(2)).error?.message).toMatch(/already recorded/i);
  expect((await job.submit(1)).error).toBeNull();
  const op = db
    .selectFrom("jobOperation")
    .select(["status", "quantityComplete", "jobOperationBatchId"])
    .where("id", "=", job.operationId);
  expect(await op.executeTakeFirstOrThrow()).toEqual({
    status: "In Progress",
    quantityComplete: 1,
    jobOperationBatchId: null
  });
  const marked = () =>
    db
      .selectFrom("trackedEntity")
      .select("readableId")
      .where("companyId", "=", company.companyId)
      .where(sql<boolean>`attributes ? ${"Operation " + job.operationId}`)
      .orderBy("readableId")
      .execute();
  expect(await marked()).toEqual([{ readableId: "SN-002" }]);
  expect(await batch.executeTakeFirst()).toEqual({ status: "Completed" });
  expect(
    await db
      .selectFrom("itemLedger")
      .select("quantity")
      .where("documentId", "=", job.jobId)
      .where("documentType", "=", "Job Consumption")
      .execute()
  ).toEqual([{ quantity: -2 }]);
  const finish = () =>
    invokePosting(
      handlesOf(company.ctx),
      "issue",
      {
        type: "jobOperationSerialComplete",
        trackedEntityId: `${company.prefix}-unit-1`,
        quantity: 1,
        jobOperationId: job.operationId
      },
      issueMaterial
    );
  expect((await finish()).error).toBeNull();
  expect((await finish()).error?.message).toMatch(/already complete/i);
  expect(await marked()).toEqual([
    { readableId: "SN-001" },
    { readableId: "SN-002" }
  ]);
  expect(await op.executeTakeFirstOrThrow()).toMatchObject({
    status: "Done",
    quantityComplete: 2
  });
});

test("an active process batch cannot credit a job that ERP completed or reuse its received serial after reopen", async ({
  company,
  db
}) => {
  const job = await activeSerialBatch(company, 2);
  await sql`SELECT complete_job_to_inventory(
        p_job_id := ${job.jobId}, p_quantity_complete := 1,
        p_company_id := ${company.companyId}, p_user_id := ${USER}
      )`.execute(db);
  const ledger = db
    .selectFrom("itemLedger")
    .select(["documentType", "trackedEntityId", "quantity"])
    .where("documentId", "=", job.jobId)
    .orderBy("documentType");
  const afterReceipt = await ledger.execute();
  expect(
    afterReceipt.filter((row) => row.documentType === "Job Receipt")
  ).toEqual([
    {
      documentType: "Job Receipt",
      trackedEntityId: `${company.prefix}-unit-2`,
      quantity: 1
    }
  ]);
  expect((await job.submit(1)).error?.message).toMatch(/is Completed/);
  await seedBatch(company, (trx) =>
    trx
      .updateTable("job")
      .set({ status: "In Progress" })
      .where("id", "=", job.jobId)
      .execute()
  );
  expect((await job.submit(1)).error?.message).toMatch(/NCR-1/);
  expect(
    await db
      .selectFrom("productionQuantity")
      .select("id")
      .where("jobOperationId", "=", job.operationId)
      .execute()
  ).toEqual([]);
  expect(await ledger.execute()).toEqual(afterReceipt);
  expect(
    await db
      .selectFrom("jobOperationBatch")
      .select("status")
      .where("id", "=", job.batchId)
      .executeTakeFirst()
  ).toEqual({ status: "Active" });
});

type HistoricalBatchOutput = "Produce" | "Complete" | "multi-unit" | "unnamed";
async function seedHistoricalBatchOutput(
  company: Company,
  operationId: string,
  shape: HistoricalBatchOutput
) {
  await seedBatch(company, async (trx) => {
    if (shape !== "unnamed") {
      const activity = await trx
        .insertInto("trackedActivity")
        .values({
          type: shape === "Complete" ? "Complete" : "Produce",
          sourceDocument: "Job Operation",
          sourceDocumentId: operationId,
          attributes: { "Job Operation": operationId, Employee: USER },
          companyId: company.companyId,
          createdBy: USER
        })
        .returning("id")
        .executeTakeFirstOrThrow();
      await trx
        .insertInto("trackedActivityOutput")
        .values({
          trackedActivityId: activity.id,
          trackedEntityId: `${company.prefix}-unit-2`,
          quantity: shape === "multi-unit" ? 2 : 1,
          companyId: company.companyId,
          createdBy: USER
        })
        .execute();
    }
    await trx
      .insertInto("productionQuantity")
      .values({
        jobOperationId: operationId,
        type: "Production",
        quantity: 1,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .updateTable("jobOperation")
      .set({ quantityComplete: 1 })
      .where("id", "=", operationId)
      .execute();
  });
}

function batchGenealogy(company: Company, operationId: string) {
  return company.db
    .selectFrom("trackedActivity as a")
    .innerJoin("trackedActivityOutput as o", "o.trackedActivityId", "a.id")
    .select([
      "o.trackedEntityId",
      "o.quantity",
      "a.type",
      sql<string>`a.attributes->>'Job Operation'`.as("operation")
    ])
    .where("a.sourceDocument", "=", "Job Operation")
    .where("a.sourceDocumentId", "=", operationId)
    .where("a.companyId", "=", company.companyId)
    .where("a.type", "in", ["Produce", "Complete"])
    .orderBy("o.trackedEntityId")
    .execute();
}

for (const shape of ["Produce", "multi-unit", "unnamed"] as const) {
  test(`an open-held batch leaves historical ${shape} production and materials intact when no unit can be credited`, async ({
    company,
    db
  }) => {
    const job = await activeSerialBatch(company, shape === "Produce" ? 2 : 3);
    await seedHistoricalBatchOutput(company, job.operationId, shape);
    const before = await batchGenealogy(company, job.operationId);
    expect(
      (await job.submit(shape === "Produce" ? 1 : 2)).error?.message
    ).toMatch(shape === "Produce" ? /NCR-1/ : /earlier production/i);
    expect(await batchGenealogy(company, job.operationId)).toEqual(before);
    expect(
      await db
        .selectFrom("productionQuantity")
        .select(["type", "quantity"])
        .where("jobOperationId", "=", job.operationId)
        .execute()
    ).toEqual([{ type: "Production", quantity: 1 }]);
    expect(
      await db
        .selectFrom("jobMaterial")
        .select("quantityIssued")
        .where("id", "=", job.materialId)
        .executeTakeFirst()
    ).toEqual({ quantityIssued: 0 });
    expect(
      await db
        .selectFrom("jobOperationBatch")
        .select("status")
        .where("id", "=", job.batchId)
        .executeTakeFirst()
    ).toEqual({ status: "Active" });
  });
}

test("an ordinary batch credits only the remaining eligible sibling after a historical serial completion, including on resume", async ({
  company,
  db
}) => {
  const job = await activeSerialBatch(company, 3);
  await seedHistoricalBatchOutput(company, job.operationId, "Complete");
  const accounts = await db
    .deleteFrom("accountDefault")
    .where("companyId", "=", company.companyId)
    .returningAll()
    .executeTakeFirstOrThrow();
  expect((await job.submit(1)).error?.message).toMatch(/issue materials/i);
  await seedBatch(company, (trx) =>
    trx.insertInto("accountDefault").values(accounts).execute()
  );
  expect((await job.submit(2)).error?.message).toMatch(/already recorded/i);
  expect((await job.submit(1)).error).toBeNull();
  // Back on the individual serial screen, the pre-marker serial still
  // cannot be completed again by name.
  const duplicate = await invokePosting(
    handlesOf(company.ctx),
    "issue",
    {
      type: "jobOperationSerialComplete",
      quantity: 1,
      jobOperationId: job.operationId,
      trackedEntityId: `${company.prefix}-unit-2`
    },
    issueMaterial
  );
  expect(duplicate.error?.message).toMatch(/already complete/i);
  expect(await batchGenealogy(company, job.operationId)).toEqual([
    {
      trackedEntityId: `${company.prefix}-unit-2`,
      quantity: 1,
      type: "Complete",
      operation: job.operationId
    },
    {
      trackedEntityId: `${company.prefix}-unit-3`,
      quantity: 1,
      type: "Produce",
      operation: job.operationId
    }
  ]);
  expect(
    await db
      .selectFrom("jobOperation")
      .select(["quantityComplete", "status", "jobOperationBatchId"])
      .where("id", "=", job.operationId)
      .executeTakeFirst()
  ).toEqual({
    quantityComplete: 2,
    status: "In Progress",
    jobOperationBatchId: null
  });
});

for (const quantity of [2, 3]) {
  test(`the traceability sidebar attributes measurements only to the ${quantity - 1} serials produced in a mixed batch`, async ({
    client,
    company,
    db
  }) => {
    const scoped = quantity === 3;
    const job = await activeSerialBatch(company, scoped ? 4 : 2);
    await seedBatch(company, async (trx) => {
      if (scoped) {
        // The third unit has measurements but is outside this operation's
        // rework scope. Its place in the step index still belongs to it.
        await trx
          .insertInto("jobOperationTrackedEntity")
          .values(
            [1, 2, 4].map((n) => ({
              companyId: company.companyId,
              createdBy: USER,
              jobOperationId: job.operationId,
              trackedEntityId: `${company.prefix}-unit-${n}`
            }))
          )
          .execute();
      }
      const step = await trx
        .insertInto("jobOperationStep")
        .values({
          operationId: job.operationId,
          type: "Measurement",
          name: "Thickness",
          companyId: company.companyId,
          createdBy: USER
        })
        .returning("id")
        .executeTakeFirstOrThrow();
      await trx
        .insertInto("jobOperationStepRecord")
        .values(
          (scoped ? [15, 10, 99, 11] : [15, 10]).map((numericValue, index) => ({
            numericValue,
            index,
            jobOperationStepId: step.id,
            companyId: company.companyId,
            createdBy: USER
          }))
        )
        .execute();
    });
    expect((await job.submit(quantity - 1)).error).toBeNull();
    const activity = await db
      .selectFrom("trackedActivity")
      .select(["id", "attributes"])
      .where("companyId", "=", company.companyId)
      .where("type", "=", "Produce")
      .where("sourceDocumentId", "=", job.operationId)
      .executeTakeFirstOrThrow();
    // A serial may be renamed later. The historical activity's step
    // indices must not be re-ranked using the serials as they are now.
    await seedBatch(company, (trx) =>
      trx
        .updateTable("trackedEntity")
        .set({ readableId: "SN-999" })
        .where("id", "=", `${company.prefix}-unit-1`)
        .execute()
    );
    const measurements = {
      activityId: activity.id,
      stepRecords: await fetchActivityStepRecords(
        client,
        activity.id,
        company.companyId
      )
    };
    expect(
      stepRecordsForSelection(activity.id, measurements).map((r) => [
        r.outputSerial,
        r.index,
        r.numericValue
      ])
    ).toEqual(
      [
        ["SN-002", 1, 10],
        ["SN-004", 3, 11]
      ].slice(0, quantity - 1)
    );

    // An older batch's ordinal markers on the entities give no durable
    // evidence of the step indices. The HTTP response must withhold them.
    await seedBatch(company, (trx) =>
      trx
        .updateTable("trackedActivity")
        .set({ attributes: sql`attributes - 'Output Unit Indices'` })
        .where("id", "=", activity.id)
        .execute()
    );
    expect(
      await fetchActivityStepRecords(client, activity.id, company.companyId)
    ).toEqual([]);
  });
}
