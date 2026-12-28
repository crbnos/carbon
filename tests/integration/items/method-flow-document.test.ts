// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The method flow reads a level's corrections, the rework a job ran and each
// Make part's child method from its document (.ai/specs/2026-12-10-method-flow-view.md).

import { type Company, createJob, seed, USER } from "@tests/helpers/company";
import {
  createMethodImport,
  type MethodImport
} from "@tests/helpers/method-import";
import { expect, test } from "@tests/helpers/test";
import { readMethodDocument } from "~/modules/items/items.service";

/**
 * A Draft method on `ASSY`: operation A with a List step, and correction
 * `Re-machine` that step's `Fail` suggests. The correction re-cuts (a step and
 * a tool), then re-fits with the previous operation, using `COMP-2`.
 */
async function seedCorrection(m: MethodImport) {
  const { db, companyId } = m;
  const makeMethodId = await m.methodOf("ASSY");
  const id = (name: string) => m.itemId(name);
  const base = { companyId, createdBy: USER };

  await db
    .insertInto("methodOperation")
    .values({
      ...base,
      id: id("op-a"),
      makeMethodId,
      order: 1,
      description: "Cut",
      processId: m.processId("machining")
    })
    .execute();
  await db
    .insertInto("methodOperationStep")
    .values({
      ...base,
      id: id("a1"),
      operationId: id("op-a"),
      name: "Check",
      type: "List",
      listValues: ["Pass", "Fail"],
      sortOrder: 1
    })
    .execute();
  await db
    .insertInto("methodCorrection")
    .values({
      ...base,
      id: id("corr"),
      makeMethodId,
      name: "Re-machine",
      returnTo: "Continue",
      maxAttempts: 2
    })
    .execute();
  await db
    .insertInto("methodOperation")
    .values([
      {
        ...base,
        id: id("op-c1"),
        makeMethodId,
        methodCorrectionId: id("corr"),
        order: 1,
        description: "Re-cut",
        processId: m.processId("machining"),
        workCenterId: m.workCenterId
      },
      {
        ...base,
        id: id("op-c2"),
        makeMethodId,
        methodCorrectionId: id("corr"),
        order: 2,
        operationOrder: "With Previous",
        description: "Re-fit",
        processId: m.processId("bench-assembly")
      }
    ])
    .execute();
  await db
    .insertInto("methodOperationStep")
    .values({
      ...base,
      id: id("c1-step"),
      operationId: id("op-c1"),
      name: "Re-cut to size",
      type: "Task",
      sortOrder: 1
    })
    .execute();
  await db
    .insertInto("methodOperationTool")
    .values({
      ...base,
      id: id("c1-tool"),
      operationId: id("op-c1"),
      toolId: m.itemId("TOOL-1"),
      quantity: 1
    })
    .execute();
  await db
    .insertInto("methodMaterial")
    .values({
      ...base,
      id: id("c2-part"),
      makeMethodId,
      methodCorrectionId: id("corr"),
      methodOperationId: id("op-c2"),
      itemId: m.itemId("COMP-2"),
      itemType: "Part",
      methodType: "Pull from Inventory",
      quantity: 1,
      unitOfMeasureCode: "EA"
    })
    .execute();
  await db
    .insertInto("methodCorrectionTrigger")
    .values({
      ...base,
      methodCorrectionId: id("corr"),
      methodOperationStepId: id("a1"),
      listValue: "Fail"
    })
    .execute();

  return { makeMethodId, id };
}

/** The job's top-level make-method level. */
async function jobLevelOf(company: Company, jobId: string) {
  const { id } = await company.db
    .selectFrom("jobMakeMethod")
    .select("id")
    .where("jobId", "=", jobId)
    .where("parentMaterialId", "is", null)
    .where("companyId", "=", company.companyId)
    .executeTakeFirstOrThrow();
  return id;
}

test("a make method's document holds its corrections with their operations, materials and triggers", async ({
  db
}) => {
  const m = await createMethodImport(db);
  const { makeMethodId, id } = await seedCorrection(m);

  const doc = await readMethodDocument(
    db,
    { type: "make", id: makeMethodId },
    m.companyId
  );

  expect(doc?.corrections).toEqual([
    {
      id: id("corr"),
      name: "Re-machine",
      returnTo: "Continue",
      maxAttempts: 2,
      targetOperationKey: null,
      targetStepKey: null,
      operations: [
        {
          key: id("op-c1"),
          order: 1,
          operationOrder: "After Previous",
          operationType: "Process",
          description: "Re-cut",
          processId: m.processId("machining"),
          workCenterId: m.workCenterId,
          operationSupplierProcessId: null,
          steps: [{ name: "Re-cut to size", type: "Task" }],
          toolCount: 1
        },
        {
          key: id("op-c2"),
          order: 2,
          operationOrder: "With Previous",
          operationType: "Process",
          description: "Re-fit",
          processId: m.processId("bench-assembly"),
          workCenterId: null,
          operationSupplierProcessId: null,
          steps: [],
          toolCount: 0
        }
      ],
      materials: [
        { itemId: m.itemId("COMP-2"), quantity: 1, operationKey: id("op-c2") }
      ],
      triggers: [
        { stepId: id("a1"), listValue: "Fail", measurementCondition: null }
      ]
    }
  ]);
  // The flow names what a correction names from the document's labels alone.
  expect(doc?.labels.workCenters).toEqual({ [m.workCenterId]: "Mill" });
  expect(doc?.labels.items[m.itemId("COMP-2")]?.name).toBe("COMP-2");
});

// Correction rows share the method's tables; the main line must never show them.
test("a make method's correction operations stay out of its rows", async ({
  db
}) => {
  const m = await createMethodImport(db);
  const { makeMethodId, id } = await seedCorrection(m);

  const doc = await readMethodDocument(
    db,
    { type: "make", id: makeMethodId },
    m.companyId
  );

  expect(doc?.rows.operation.map((row) => row.id)).toEqual([id("op-a")]);
  expect(doc?.rows.step.map((row) => row.id)).toEqual([id("a1")]);
  expect(doc?.rows.material).toEqual([]);
});

test("a correction's own document holds no corrections", async ({ db }) => {
  const m = await createMethodImport(db);
  const { makeMethodId, id } = await seedCorrection(m);

  const doc = await readMethodDocument(
    db,
    { type: "make", id: makeMethodId, correctionId: id("corr") },
    m.companyId
  );

  expect(doc?.rows.operation.map((row) => row.id)).toEqual([
    id("op-c1"),
    id("op-c2")
  ]);
  expect(doc?.corrections).toEqual([]);
});

test("a job's document holds its correction snapshots and the rework that ran", async ({
  company
}) => {
  const { db, companyId, prefix } = company;
  const { jobId, operationId } = await createJob(company);
  const jobMakeMethodId = await jobLevelOf(company, jobId);
  const base = { companyId, createdBy: USER };
  const id = (name: string) => `${prefix}-${name}`;
  // Named only by the snapshot, so the document reads its name apart.
  await seed(company, (trx) =>
    trx
      .insertInto("process")
      .values({
        ...base,
        id: id("deburr"),
        name: "Deburr",
        defaultStandardFactor: "Hours/Piece"
      })
      .execute()
  );
  await db
    .insertInto("jobOperationStep")
    .values({
      ...base,
      id: id("check"),
      operationId,
      name: "Check",
      type: "List",
      listValues: ["Pass", "Fail"]
    })
    .execute();
  await db
    .insertInto("jobCorrection")
    .values({
      ...base,
      id: id("corr"),
      jobId,
      jobMakeMethodId,
      name: "Deburr",
      returnTo: "Re-inspect",
      definition: JSON.stringify({
        version: 1,
        operations: [
          {
            key: "method-op",
            operation: {
              processId: id("deburr"),
              workCenterId: null,
              description: "Deburr edges",
              operationOrder: "After Previous",
              operationType: "Process",
              operationSupplierProcessId: null
            },
            steps: [
              { row: { name: "File the burr", type: "Task" }, slides: [] }
            ],
            tools: [{ toolId: company.partId, quantity: 1 }],
            parameters: []
          }
        ],
        materials: [
          {
            itemId: company.partId,
            itemType: "Part",
            methodType: "Pull from Inventory",
            description: "Bracket",
            quantity: 1,
            unitOfMeasureCode: "EA",
            order: 1,
            operationKey: "method-op"
          }
        ]
      })
    })
    .execute();
  await db
    .insertInto("jobCorrectionTrigger")
    .values({
      ...base,
      jobCorrectionId: id("corr"),
      jobOperationStepId: id("check"),
      listValue: "Fail"
    })
    .execute();
  await db
    .insertInto("rework")
    .values({
      id: id("rework"),
      companyId,
      jobId,
      jobCorrectionId: id("corr"),
      quantity: 2,
      reason: "Burr on the edge",
      requestedById: USER,
      targetJobOperationId: operationId,
      triggeredAtJobOperationId: operationId
    })
    .execute();
  const added = await db
    .insertInto("jobOperation")
    .values({
      ...base,
      jobId,
      jobMakeMethodId,
      processId: id("deburr"),
      description: "Deburr edges",
      reworkId: id("rework")
    })
    .returning("id")
    .executeTakeFirstOrThrow();

  const doc = await readMethodDocument(
    db,
    { type: "job", id: jobMakeMethodId },
    companyId
  );

  expect(doc?.corrections).toEqual([
    {
      id: id("corr"),
      name: "Deburr",
      returnTo: "Re-inspect",
      maxAttempts: null,
      targetOperationKey: null,
      targetStepKey: null,
      operations: [
        {
          key: "method-op",
          order: 1,
          operationOrder: "After Previous",
          operationType: "Process",
          description: "Deburr edges",
          processId: id("deburr"),
          workCenterId: null,
          operationSupplierProcessId: null,
          steps: [{ name: "File the burr", type: "Task" }],
          toolCount: 1
        }
      ],
      materials: [
        { itemId: company.partId, quantity: 1, operationKey: "method-op" }
      ],
      triggers: [
        { stepId: id("check"), listValue: "Fail", measurementCondition: null }
      ]
    }
  ]);
  expect(doc?.labels.processes[id("deburr")]).toBe("Deburr");
  expect(doc?.rework).toEqual([
    {
      id: id("rework"),
      triggeredAtOperationId: operationId,
      targetOperationId: operationId,
      correctionId: id("corr"),
      quantity: 2,
      reason: "Burr on the edge",
      operationIds: [added.id]
    }
  ]);
});

test("a job's document maps a Make part to its child method", async ({
  company
}) => {
  const { db, companyId } = company;
  const { jobId, materialId } = await createJob(company);
  const jobMakeMethodId = await jobLevelOf(company, jobId);
  const child = await db
    .insertInto("jobMakeMethod")
    .values({
      jobId,
      itemId: company.partId,
      parentMaterialId: materialId,
      companyId,
      createdBy: USER
    })
    .returning("id")
    .executeTakeFirstOrThrow();

  const doc = await readMethodDocument(
    db,
    { type: "job", id: jobMakeMethodId },
    companyId
  );

  expect(doc?.childMethods).toEqual({ [materialId]: child.id });
});

test("a job's document names the lots and serials still consumed into each line", async ({
  company
}) => {
  const { db, companyId, prefix } = company;
  const { jobId, materialId } = await createJob(company);
  const jobMakeMethodId = await jobLevelOf(company, jobId);
  const id = (name: string) => `${prefix}-${name}`;
  const base = { companyId, createdBy: USER };
  const attributes = { Job: jobId, "Job Material": materialId };
  const move = (activity: string, entity: string, quantity: number) => ({
    ...base,
    trackedActivityId: id(activity),
    trackedEntityId: id(entity),
    quantity
  });
  await seed(company, async (trx) => {
    await trx
      .insertInto("trackedEntity")
      .values(
        (
          [
            ["unit", "Reserved"],
            ["lot", "Consumed"],
            ["serial", "Scrapped"]
          ] as const
        ).map(([name, status]) => ({
          ...base,
          id: id(name),
          readableId: `${name.toUpperCase()}-1`,
          quantity: name === "lot" ? 10 : 1,
          status,
          sourceDocument: "Item",
          sourceDocumentId: company.partId
        }))
      )
      .execute();
    await trx
      .insertInto("trackedActivity")
      .values([
        { ...base, id: id("consume"), type: "Consume", attributes },
        { ...base, id: id("unconsume"), type: "Unconsume", attributes }
      ])
      .execute();
    // Three of the lot and the serial go in; one of the lot comes back out.
    await trx
      .insertInto("trackedActivityInput")
      .values([
        move("consume", "lot", 3),
        move("consume", "serial", 1),
        move("unconsume", "unit", 1)
      ])
      .execute();
    await trx
      .insertInto("trackedActivityOutput")
      .values([move("consume", "unit", 1), move("unconsume", "lot", 1)])
      .execute();
  });

  const doc = await readMethodDocument(
    db,
    { type: "job", id: jobMakeMethodId },
    companyId
  );

  // The scrapped serial is no longer in the unit.
  expect(doc?.recorded?.trackedIssued).toEqual(
    new Map([[materialId, [{ readableId: "LOT-1", quantity: 2 }]]])
  );
});

test("a quote's document holds no corrections and no rework", async ({
  company
}) => {
  const { db, companyId, prefix } = company;
  const id = (name: string) => `${prefix}-${name}`;
  const base = { companyId, createdBy: USER };
  await seed(company, async (trx) => {
    await trx
      .insertInto("quote")
      .values({
        ...base,
        id: id("quote"),
        quoteId: `Q-${prefix}`,
        customerId: company.customerId
      })
      .execute();
    await trx
      .insertInto("quoteLine")
      .values({
        ...base,
        id: id("line"),
        quoteId: id("quote"),
        itemId: company.assemblyId,
        description: "Assembly"
      })
      .execute();
    await trx
      .insertInto("quoteMakeMethod")
      .values({
        ...base,
        id: id("method"),
        quoteId: id("quote"),
        quoteLineId: id("line"),
        itemId: company.assemblyId
      })
      .onConflict((oc) => oc.doNothing())
      .execute();
  });
  const { id: quoteMakeMethodId } = await db
    .selectFrom("quoteMakeMethod")
    .select("id")
    .where("quoteLineId", "=", id("line"))
    .where("companyId", "=", companyId)
    .executeTakeFirstOrThrow();

  const doc = await readMethodDocument(
    db,
    { type: "quote", id: quoteMakeMethodId },
    companyId
  );

  expect(doc?.root.id).toBe(quoteMakeMethodId);
  expect(doc?.corrections).toEqual([]);
  expect(doc?.rework).toEqual([]);
});
