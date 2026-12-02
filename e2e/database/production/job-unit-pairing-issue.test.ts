// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  dispositionInspection,
  upsertInspectionMeasurement,
  upsertInspectionSample
} from "@carbon/database/quality";
import { receiveProductionPair } from "@e2e/database/fixtures/packout-production";
import {
  confirmPackoutCommand,
  createPairedJob
} from "@e2e/database/fixtures/paired-job";
import { stockSerials } from "@e2e/database/fixtures/serialized-sale";
import { type Company, USER } from "@e2e/helpers/company";
import { handlesOf } from "@e2e/helpers/handles";
import { expect, test } from "@e2e/helpers/test";
import { getInspectionOutcomeState } from "@mes/services/quality.server";
import { getPostableInspectionUnits } from "@mes/utils/inspectionOutcome";
import { sql } from "kysely";
import {
  issueMaterial,
  postInventoryAdjustment
} from "~/modules/inventory/inventory.service";
import { invokePosting } from "~/modules/shared/shared.service";

type Job = Awaited<ReturnType<typeof createPairedJob>>;

async function issue(
  f: Company,
  job: Job,
  sourceId: string,
  outputId = job.unitId,
  issueId?: string
) {
  return invokePosting(
    handlesOf(f.ctx),
    "issue",
    await confirmPackoutCommand(f, {
      type: "trackedEntitiesToOperation",
      materialId: job.materialId,
      jobOperationId: job.operationId,
      parentTrackedEntityId: outputId,
      children: [{ trackedEntityId: sourceId, quantity: 1 }],
      issueId,
      allowOverIssue: true
    }),
    issueMaterial
  );
}
async function complete(f: Company, job: Job) {
  return invokePosting(
    handlesOf(f.ctx),
    "issue",
    await confirmPackoutCommand(f, {
      type: "jobOperationSerialComplete",
      jobOperationId: job.operationId,
      trackedEntityId: job.unitId,
      quantity: 1
    }),
    issueMaterial
  );
}

test("a scan binds one exact source to the selected piece of a multi-piece job", async ({
  company: f
}) => {
  const production = await receiveProductionPair(f);
  const job = await createPairedJob(f, production.productionItemId);
  const wrong = await f.db
    .insertInto("trackedEntity")
    .values({
      itemId: f.partId,
      sourceDocument: "Item",
      sourceDocumentId: f.partId,
      readableId: "OTHER",
      quantity: 1,
      status: "Available",
      companyId: f.companyId,
      createdBy: USER
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  expect((await issue(f, job, wrong.id!)).error).toBeTruthy();
  const changeSource = () =>
    f.db
      .updateTable("trackedEntity")
      .where("companyId", "=", f.companyId)
      .where("id", "=", production.first.id!);
  const rejectSource = async () =>
    expect((await issue(f, job, production.first.id!)).error).toBeTruthy();
  await changeSource().set({ readableId: "   " }).execute();
  await rejectSource();
  await changeSource()
    .set({ readableId: production.first.serial, quantity: 2 })
    .execute();
  await rejectSource();
  await changeSource().set({ quantity: 1, status: "On Hold" }).execute();
  await rejectSource();
  const original = await f.db
    .selectFrom("trackedEntity")
    .select("attributes")
    .where("id", "=", production.first.id!)
    .where("companyId", "=", f.companyId)
    .executeTakeFirstOrThrow();
  await changeSource()
    .set({
      status: "Available",
      attributes: {
        ...(original.attributes as Record<string, string>),
        Shipment: "draft"
      }
    })
    .execute();
  await rejectSource();
  await changeSource().set({ attributes: original.attributes }).execute();

  const scan = crypto.randomUUID();
  expect(
    (await issue(f, job, production.first.id!, job.unitId, scan)).error
  ).toBeNull();
  expect(
    (await issue(f, job, production.first.id!, job.unitId, scan)).error
  ).toBeNull();

  expect((await issue(f, job, production.second.id!)).error).toBeTruthy();
  const offPlan = await invokePosting(
    handlesOf(f.ctx),
    "issue",
    {
      type: "trackedEntitiesToOperation",
      itemId: production.productionItemId,
      jobOperationId: job.operationId,
      parentTrackedEntityId: job.unitId,
      children: [{ trackedEntityId: production.second.id!, quantity: 1 }],
      allowOverIssue: true
    },
    issueMaterial
  );
  expect(offPlan.error?.message).toContain("planned pack-out material");
  const units = await f.db
    .selectFrom("trackedEntity")
    .select(["id", "quantity", "readableId"])
    .where("companyId", "=", f.companyId)
    .where("itemId", "=", job.salesItemId)
    .orderBy("createdAt")
    .execute();
  expect(units).toEqual([
    { id: job.unitId, quantity: 1, readableId: production.first.serial },
    { id: expect.any(String), quantity: 1, readableId: null }
  ]);
  // A reduced target leaves a legitimate reserved spare on this job.
  await f.db
    .updateTable("job")
    .set({ quantity: 1 })
    .where("id", "=", job.jobId)
    .where("companyId", "=", f.companyId)
    .execute();
  expect(
    (await issue(f, job, production.second.id!, units[1]!.id!)).error?.message
  ).toContain("All planned sales units");
  await f.db
    .updateTable("job")
    .set({ quantity: 2 })
    .where("id", "=", job.jobId)
    .where("companyId", "=", f.companyId)
    .execute();
  expect(
    (await issue(f, job, production.first.id!, units[1]!.id!)).error
  ).toBeTruthy();
  const consumption = await f.db
    .selectFrom("itemLedger")
    .select(["trackedEntityId", "quantity"])
    .where("companyId", "=", f.companyId)
    .where("documentId", "=", job.jobId)
    .where("documentType", "=", "Job Consumption")
    .execute();
  expect(consumption).toEqual([
    { trackedEntityId: production.first.id, quantity: -1 }
  ]);
});

async function packoutInspection(f: Company, job: Job, lotSize: number) {
  return f.db
    .insertInto("inspection")
    .values({
      inspectionId: "INS-PACKOUT",
      companyId: f.companyId,
      createdBy: USER,
      sourceDocument: "Job Operation",
      sourceDocumentId: job.jobId,
      sourceDocumentLineId: job.operationId,
      itemId: job.salesItemId,
      lotSize,
      sampleSize: 1,
      samplingStandard: "ANSI_Z1_4",
      samplingPlanType: "All",
      acceptanceNumber: 0,
      rejectionNumber: 1,
      status: "In Progress"
    })
    .returning("id")
    .executeTakeFirstOrThrow();
}

test("an inspected component stays fitted and Accept requires a fitted component for every selected output", async ({
  company: f
}) => {
  const [first, second] = await stockSerials(f, [40, 22]);
  const job = await createPairedJob(f, f.assemblyId);
  expect((await issue(f, job, first!.id)).error).toBeNull();
  const units = await f.db
    .selectFrom("trackedEntity")
    .select("id")
    .where("companyId", "=", f.companyId)
    .where("itemId", "=", job.salesItemId)
    .execute();
  const blankId = units.find((unit) => unit.id !== job.unitId)!.id!;
  const lot = await packoutInspection(f, job, 2);
  const binding = (outputId: string) =>
    f.db
      .selectFrom("jobUnitPairing")
      .select(["id", "serial", "createdAt"])
      .where("companyId", "=", f.companyId)
      .where("outputId", "=", outputId)
      .where("releasedAt", "is", null)
      .executeTakeFirstOrThrow();
  const original = await binding(job.unitId);
  const record = (status: "Pending" | "Passed", seen: typeof original) =>
    upsertInspectionSample(f.db, {
      companyId: f.companyId,
      inspectedBy: USER,
      inspectionId: lot.id,
      trackedEntityId: job.unitId,
      expectedSerial: seen.serial,
      expectedPairingId: seen.id,
      status
    });
  const giveBack = () =>
    invokePosting(
      handlesOf(f.ctx),
      "issue",
      {
        type: "unconsumeTrackedEntities",
        materialId: job.materialId,
        parentTrackedEntityId: job.unitId,
        pairingId: original.id,
        children: [{ trackedEntityId: first!.id, quantity: 1 }]
      },
      issueMaterial
    );
  const accept = (pairings: Record<string, string>) =>
    dispositionInspection(f.db, {
      id: lot.id,
      companyId: f.companyId,
      dispositionedBy: USER,
      decision: "Accept",
      requireOpen: true,
      serialAcceptance: {
        acceptedUnitIds: [job.unitId, blankId],
        failedUnitIds: [],
        pairings
      }
    });
  const passed = await record("Passed", original);
  expect(passed.error).toBeNull();
  expect(
    (
      await upsertInspectionSample(f.db, {
        companyId: f.companyId,
        inspectedBy: USER,
        inspectionId: lot.id,
        sampleId: passed.data!.id,
        expectedPairingId: original.id,
        expectedSerial: original.serial,
        status: "Passed"
      })
    ).error
  ).toBeNull();
  expect((await giveBack()).error?.message).toContain(
    "Quality has recorded an inspection"
  );
  expect(await binding(job.unitId)).toEqual(original);
  expect(
    (await accept({ [job.unitId]: original.id })).error?.message
  ).toContain("fitted component");
  expect(
    await f.db
      .selectFrom("inspection")
      .select(["status", "acceptedUnitIds"])
      .where("id", "=", lot.id)
      .executeTakeFirst()
  ).toEqual({ status: "In Progress", acceptedUnitIds: null });
  expect(
    await f.db
      .selectFrom("productionQuantity")
      .select("id")
      .where("inspectionId", "=", lot.id)
      .execute()
  ).toEqual([]);

  // Quality clears the result before the exchange. A delayed pass for the
  // returned component cannot pass its replacement.
  expect((await record("Pending", original)).error).toBeNull();
  expect((await giveBack()).error).toBeNull();
  expect((await issue(f, job, second!.id)).error).toBeNull();
  const replacement = await binding(job.unitId);
  expect((await record("Passed", original)).error?.message).toContain(
    "fitted component"
  );
  // Historical data may already contain the exchange. Reopening Complete
  // Passed sends the replacement pairing, but the old sample cannot post it.
  const oldSample = await f.db
    .updateTable("inspectionSample")
    .set({ status: "Passed", inspectedAt: original.createdAt })
    .where("companyId", "=", f.companyId)
    .where("inspectionId", "=", lot.id)
    .where("trackedEntityId", "=", job.unitId)
    .returning("id")
    .executeTakeFirstOrThrow();
  const historical = await invokePosting(
    handlesOf(f.ctx),
    "issue",
    {
      type: "jobOperationSerialComplete",
      jobOperationId: job.operationId,
      trackedEntityId: job.unitId,
      pairingId: replacement.id,
      inspectionId: lot.id,
      inspectionSampleId: oldSample.id,
      quantity: 1
    },
    issueMaterial
  );
  expect(historical.error?.message).toContain("fitted component");
  expect(
    await f.db
      .selectFrom("productionQuantity")
      .select("id")
      .where("inspectionSampleId", "=", oldSample.id)
      .execute()
  ).toEqual([]);
  expect((await record("Passed", replacement)).error).toBeNull();
  expect((await issue(f, job, first!.id, blankId)).error).toBeNull();
  const sibling = await binding(blankId);
  expect(
    (await accept({ [job.unitId]: replacement.id, [blankId]: sibling.id }))
      .error
  ).toBeNull();
  expect(
    await f.db
      .selectFrom("inspection")
      .select(["status", "acceptedUnitIds"])
      .where("id", "=", lot.id)
      .executeTakeFirst()
  ).toEqual({ status: "Passed", acceptedUnitIds: [job.unitId, blankId] });
  const returnUnsampled = await invokePosting(
    handlesOf(f.ctx),
    "issue",
    {
      type: "unconsumeTrackedEntities",
      materialId: job.materialId,
      parentTrackedEntityId: blankId,
      pairingId: sibling.id,
      children: [{ trackedEntityId: first!.id, quantity: 1 }]
    },
    issueMaterial
  );
  expect(returnUnsampled.error?.message).toContain(
    "Quality has recorded an inspection"
  );
});

test("sample and measurement saves for a returned component cannot pass a replacement with the same label", async ({
  company: f,
  client
}) => {
  const [first, second] = await stockSerials(f, [40, 22]);
  const job = await createPairedJob(f, f.assemblyId, 1);
  const lot = await packoutInspection(f, job, 1);
  const activePair = () =>
    f.db
      .selectFrom("jobUnitPairing")
      .select(["id", "serial", "sourceId"])
      .where("companyId", "=", f.companyId)
      .where("outputId", "=", job.unitId)
      .where("releasedAt", "is", null)
      .executeTakeFirstOrThrow();
  expect((await issue(f, job, first!.id)).error).toBeNull();
  const original = await activePair();
  const common = {
    inspectionId: lot.id,
    companyId: f.companyId,
    expectedSerial: original.serial
  };
  const sample = await upsertInspectionSample(f.db, {
    ...common,
    status: "Pending",
    inspectedBy: USER,
    trackedEntityId: job.unitId,
    expectedPairingId: original.id
  });
  expect(sample.error).toBeNull();
  const sampleId = sample.data!.id;
  const giveBack = await invokePosting(
    handlesOf(f.ctx),
    "issue",
    {
      type: "unconsumeTrackedEntities",
      materialId: job.materialId,
      parentTrackedEntityId: job.unitId,
      children: [{ trackedEntityId: first!.id, quantity: 1 }],
      pairingId: original.id
    },
    issueMaterial
  );
  expect(giveBack.error).toBeNull();
  // Correct the source labels while both are loose, then scan a different
  // component with the same label as the old inspection screen.
  await f.db
    .updateTable("trackedEntity")
    .set({ readableId: "RELABELLED" })
    .where("companyId", "=", f.companyId)
    .where("id", "=", first!.id)
    .execute();
  await f.db
    .updateTable("trackedEntity")
    .set({ readableId: original.serial })
    .where("companyId", "=", f.companyId)
    .where("id", "=", second!.id)
    .execute();
  expect((await issue(f, job, second!.id)).error).toBeNull();
  const replacement = await activePair();
  expect(replacement).toEqual({
    id: expect.any(String),
    sourceId: second!.id,
    serial: original.serial
  });
  expect(replacement.id).not.toBe(original.id);

  const document = await f.db
    .insertInto("inspectionDocument")
    .values({
      companyId: f.companyId,
      name: "Pack-out checks",
      partId: job.salesItemId,
      createdBy: USER
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  const feature = await f.db
    .insertInto("inspectionFeature")
    .values({
      companyId: f.companyId,
      inspectionDocumentId: document.id,
      label: "1",
      pageNumber: 1,
      nominalValue: "10",
      createdBy: USER
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  const verdict = (status: "Pending" | "Passed", expectedPairingId?: string) =>
    upsertInspectionSample(f.db, {
      ...common,
      sampleId,
      expectedPairingId,
      status,
      inspectedBy: USER
    });
  const measure = (value: string, expectedPairingId?: string) =>
    upsertInspectionMeasurement(f.db, {
      ...common,
      sampleId,
      expectedPairingId,
      inspectionFeatureId: feature.id,
      value,
      userId: USER
    });
  for (const stale of [original.id, undefined]) {
    expect((await verdict("Passed", stale)).error?.message).toContain(
      "fitted component"
    );
    expect((await measure("10", stale)).error?.message).toContain(
      "fitted component"
    );
  }
  const completionCandidates = async () => {
    const { data, message } = await getInspectionOutcomeState(client as never, {
      inspectionId: lot.id,
      companyId: f.companyId
    });
    if (!data) throw new Error(message);
    return getPostableInspectionUnits(data, data.inspection);
  };
  expect(await completionCandidates()).toEqual([]);
  const readSample = () =>
    f.db
      .selectFrom("inspectionSample")
      .select(["status", "trackedEntityId"])
      .where("companyId", "=", f.companyId)
      .where("id", "=", sampleId)
      .executeTakeFirstOrThrow();
  expect(await readSample()).toEqual({
    status: "Pending",
    trackedEntityId: job.unitId
  });
  expect(
    await f.db
      .selectFrom("inspectionMeasurement")
      .select("id")
      .where("inspectionSampleId", "=", sampleId)
      .execute()
  ).toEqual([]);
  expect((await measure("10", replacement.id)).error).toBeNull();
  expect((await verdict("Passed", replacement.id)).error).toBeNull();
  expect((await verdict("Pending", original.id)).error?.message).toContain(
    "fitted component"
  );
  expect((await measure("", original.id)).error?.message).toContain(
    "fitted component"
  );
  expect(
    await f.db
      .selectFrom("inspectionMeasurement")
      .select(["status", "value"])
      .where("inspectionSampleId", "=", sampleId)
      .executeTakeFirstOrThrow()
  ).toEqual({ status: "Passed", value: 10 });
  expect(await completionCandidates()).toEqual([
    { trackedEntityId: job.unitId, inspectionSampleId: sampleId }
  ]);
  expect(await readSample()).toEqual({
    status: "Passed",
    trackedEntityId: job.unitId
  });
});

test("giving back a component averages its original issue cost into the remaining stock", async ({
  company: f
}) => {
  const [source] = await stockSerials(f, [22]);
  const setStockRate = (unitCost: number) =>
    f.db
      .updateTable("itemCost")
      .set({ costingMethod: "Average", unitCost })
      .where("companyId", "=", f.companyId)
      .where("itemId", "=", f.assemblyId)
      .execute();
  await setStockRate(22);
  const job = await createPairedJob(f, f.assemblyId);
  expect((await issue(f, job, source!.id)).error).toBeNull();

  // A second unit arrives for $40 while the first is issued to the job.
  await stockSerials(f, [40], 1);
  await setStockRate(40);
  const giveBack = await invokePosting(
    handlesOf(f.ctx),
    "issue",
    {
      type: "unconsumeTrackedEntities",
      materialId: job.materialId,
      parentTrackedEntityId: job.unitId,
      children: [{ trackedEntityId: source!.id, quantity: 1 }]
    },
    issueMaterial
  );
  expect(giveBack.error).toBeNull();
  expect(
    (
      await sql`SELECT "quantityOnHand", "unitCost", "totalValue"
      FROM get_inventory_valuation(${f.companyId}) WHERE "itemId" = ${f.assemblyId}`.execute(
        f.db
      )
    ).rows
  ).toEqual([{ quantityOnHand: 2, unitCost: 31, totalValue: 62 }]);

  expect((await issue(f, job, source!.id)).error).toBeNull();
  expect(
    await f.db
      .selectFrom("costLedger")
      .select(["quantity", "cost"])
      .where("companyId", "=", f.companyId)
      .where("documentId", "=", job.jobId)
      .where("documentType", "=", "Job Consumption")
      .orderBy("entryNumber")
      .execute()
  ).toEqual([
    { quantity: -1, cost: -22 },
    { quantity: 1, cost: 22 },
    { quantity: -1, cost: -31 }
  ]);
});

test("returning a paired source restores its own FIFO layer at its issued cost", async ({
  company: f
}) => {
  const production = await receiveProductionPair(f);
  const job = await createPairedJob(f, production.productionItemId);
  const source = production.first.id!;
  // Provenance can name the original job while itemId identifies its SKU.
  await f.db
    .updateTable("trackedEntity")
    .set({ sourceDocument: "Job", sourceDocumentId: production.jobId })
    .where("id", "=", source)
    .where("companyId", "=", f.companyId)
    .executeTakeFirstOrThrow();
  await f.db
    .updateTable("trackedEntity")
    .set({ readableId: production.first.serial })
    .where("companyId", "=", f.companyId)
    .where("id", "=", job.unitId)
    .executeTakeFirstOrThrow();
  expect((await issue(f, job, source)).error).toBeNull();
  await f.db
    .updateTable("itemCost")
    .set({ unitCost: 87 })
    .where("companyId", "=", f.companyId)
    .where("itemId", "=", production.productionItemId)
    .returning("itemId")
    .executeTakeFirstOrThrow();
  const activePair = () =>
    f.db
      .selectFrom("jobUnitPairing")
      .select("id")
      .where("companyId", "=", f.companyId)
      .where("outputId", "=", job.unitId)
      .where("releasedAt", "is", null)
      .executeTakeFirstOrThrow();
  const giveBack = (pairingId?: string) =>
    invokePosting(
      handlesOf(f.ctx),
      "issue",
      {
        type: "unconsumeTrackedEntities",
        materialId: job.materialId,
        parentTrackedEntityId: job.unitId,
        pairingId,
        children: [{ trackedEntityId: source, quantity: 1 }]
      },
      issueMaterial
    );
  const firstPair = await activePair();
  expect((await giveBack(firstPair.id)).error).toBeNull();
  const output = await f.db
    .selectFrom("trackedEntity")
    .select("readableId")
    .where("id", "=", job.unitId)
    .where("companyId", "=", f.companyId)
    .executeTakeFirstOrThrow();
  expect(output.readableId).toBe(production.first.serial);
  const layer = () =>
    f.db
      .selectFrom("costLedger")
      .select(["cost", "remainingQuantity"])
      .where("companyId", "=", f.companyId)
      .where("trackedEntityId", "=", source)
      .where("documentType", "=", "Job Consumption")
      .where("documentId", "=", job.jobId)
      .where("quantity", "=", 1)
      .executeTakeFirstOrThrow();
  expect(await layer()).toEqual({ cost: 20, remainingQuantity: 1 });
  expect((await issue(f, job, source)).error).toBeNull();
  expect(await layer()).toEqual({ cost: 20, remainingQuantity: 0 });
  const replacementPair = await activePair();
  expect((await giveBack(firstPair.id)).error).toBeTruthy();
  expect((await giveBack()).error).toBeTruthy();
  expect(await activePair()).toEqual(replacementPair);
  expect((await giveBack(replacementPair.id)).error).toBeNull();
});

test("scrap followed by recovery cannot number the old output until its replacement is scanned", async ({
  company: f
}) => {
  const production = await receiveProductionPair(f);
  const job = await createPairedJob(f, production.productionItemId);
  const reason = await f.db
    .insertInto("scrapReason")
    .values({ name: "Damaged", companyId: f.companyId, createdBy: USER })
    .returning("id")
    .executeTakeFirstOrThrow();
  expect((await issue(f, job, production.first.id!)).error).toBeNull();
  const scrap = await invokePosting(
    handlesOf(f.ctx),
    "issue",
    {
      type: "scrapTrackedEntity",
      trackedEntityId: production.first.id!,
      materialId: job.materialId,
      parentTrackedEntityId: job.unitId,
      scrapReasonId: reason.id
    },
    issueMaterial
  );
  expect(scrap.error).toBeNull();
  const recovered = await invokePosting(
    handlesOf(f.ctx),
    "post-inventory-adjustment",
    {
      adjustmentType: "Unscrap",
      quantity: 1,
      itemId: production.productionItemId,
      locationId: f.locationId,
      trackedEntityId: production.first.id!
    },
    postInventoryAdjustment
  );
  expect(recovered.error).toBeNull();
  expect((await complete(f, job)).error).toBeTruthy();
  const output = await f.db
    .selectFrom("trackedEntity")
    .select("readableId")
    .where("id", "=", job.unitId)
    .where("companyId", "=", f.companyId)
    .executeTakeFirstOrThrow();
  expect(output.readableId).toBeNull();
  expect((await issue(f, job, production.second.id!)).error).toBeNull();
  expect((await complete(f, job)).error).toBeNull();
  const links = await f.db
    .selectFrom("jobUnitPairing")
    .select(["sourceId", "releasedAt"])
    .where("companyId", "=", f.companyId)
    .where("outputId", "=", job.unitId)
    .orderBy("serial")
    .execute();
  expect(links).toEqual([
    { sourceId: production.first.id, releasedAt: expect.anything() },
    { sourceId: production.second.id, releasedAt: null }
  ]);
});

test("a competing manual serial edit cannot erase a paired unit's completion marker", async ({
  company: f,
  connect
}) => {
  const editor = await connect();
  const production = await receiveProductionPair(f);
  const job = await createPairedJob(f, production.productionItemId);
  expect((await issue(f, job, production.first.id!)).error).toBeNull();
  const {
    rows: [mes]
  } = await sql<{ pid: number }>`SELECT pg_backend_pid() as pid`.execute(f.db);
  let result: ReturnType<typeof complete> | undefined;
  try {
    // The planner starts a save while MES is completing. A matching value
    // is a harmless save; changing a serial with an active pair is refused.
    await editor.transaction().execute(async (trx) => {
      await trx
        .selectFrom("trackedEntity")
        .select("id")
        .where("companyId", "=", f.companyId)
        .where("id", "=", job.unitId)
        .forUpdate()
        .executeTakeFirstOrThrow();
      result = complete(f, job);
      await expect
        .poll(
          async () => {
            const {
              rows: [r]
            } = await sql<{
              blocked: boolean;
            }>`SELECT pg_backend_pid()=ANY(pg_blocking_pids(${mes!.pid})) AS blocked`.execute(
              trx
            );
            return r?.blocked;
          },
          { timeout: 5000 }
        )
        .toBe(true);
      await trx
        .updateTable("trackedEntity")
        .set({ readableId: production.first.serial })
        .where("companyId", "=", f.companyId)
        .where("id", "=", job.unitId)
        .returning("id")
        .executeTakeFirstOrThrow();
    });
  } finally {
    if (result) expect((await result).error).toBeNull();
  }
  await expect(
    editor
      .updateTable("trackedEntity")
      .set({ readableId: "MANUAL" })
      .where("companyId", "=", f.companyId)
      .where("id", "=", job.unitId)
      .execute()
  ).rejects.toThrow();
  expect((await complete(f, job)).error).toBeNull();
  const reported = await f.db
    .selectFrom("productionQuantity")
    .select("quantity")
    .where("companyId", "=", f.companyId)
    .where("jobOperationId", "=", job.operationId)
    .where("type", "=", "Production")
    .execute();
  expect(reported).toEqual([{ quantity: 1 }]);
});

test("a delayed scan or completion cannot act on a renamed, returned, or replaced component", async ({
  company: f
}) => {
  const {
    productionItemId,
    first: a,
    second: b
  } = await receiveProductionPair(f);
  const job = await createPairedJob(f, productionItemId);
  type Command = Parameters<typeof issueMaterial>[1];
  const post = (input: Command) =>
    invokePosting(handlesOf(f.ctx), "issue", input, issueMaterial);
  const scan = (id: string) =>
    confirmPackoutCommand(f, {
      type: "trackedEntitiesToOperation",
      materialId: job.materialId,
      jobOperationId: job.operationId,
      parentTrackedEntityId: job.unitId,
      children: [{ trackedEntityId: id, quantity: 1 }]
    });
  const log = () =>
    confirmPackoutCommand(f, {
      type: "jobOperationSerialComplete",
      jobOperationId: job.operationId,
      trackedEntityId: job.unitId,
      quantity: 1
    });
  const back = (id: string, pairingId: string) =>
    post({
      type: "unconsumeTrackedEntities",
      pairingId,
      materialId: job.materialId,
      parentTrackedEntityId: job.unitId,
      children: [{ trackedEntityId: id, quantity: 1 }]
    });
  const oldLabel = await scan(a.id!);
  await f.db
    .updateTable("trackedEntity")
    .set({ readableId: "RELABELED" })
    .where("id", "=", a.id!)
    .where("companyId", "=", f.companyId)
    .returning("id")
    .executeTakeFirstOrThrow();
  expect((await post(oldLabel)).error?.message).toContain("serial has changed");
  const firstScan = await scan(a.id!);
  expect((await post(firstScan)).error).toBeNull();
  expect((await post(firstScan)).error).toBeNull();
  const delayedLog = await log();
  const pairA = await f.db
    .selectFrom("jobUnitPairing")
    .select("id")
    .where("sourceId", "=", a.id!)
    .where("companyId", "=", f.companyId)
    .executeTakeFirstOrThrow();
  expect((await back(a.id!, pairA.id!)).error).toBeNull();
  expect((await post(firstScan)).error?.message).toContain("already been used");
  expect((await post(await scan(b.id!))).error).toBeNull();
  expect((await post(delayedLog)).error?.message).toContain(
    "component has changed"
  );
  const quantities = () =>
    f.db
      .selectFrom("productionQuantity")
      .select("quantity")
      .where("companyId", "=", f.companyId)
      .where("jobOperationId", "=", job.operationId)
      .execute();
  expect(await quantities()).toEqual([]);
  const freshLog = await log();
  expect((await post(freshLog)).error).toBeNull();
  expect((await post(delayedLog)).error?.message).toContain(
    "component has changed"
  );
  expect((await post(freshLog)).error).toBeNull();
  const pairB = await f.db
    .selectFrom("jobUnitPairing")
    .select("id")
    .where("sourceId", "=", b.id!)
    .where("companyId", "=", f.companyId)
    .executeTakeFirstOrThrow();
  expect((await back(b.id!, pairB.id!)).error?.message).toContain(
    "logged complete"
  );
  const output = await f.db
    .selectFrom("trackedEntity")
    .select(["readableId", "status"])
    .where("id", "=", job.unitId)
    .where("companyId", "=", f.companyId)
    .executeTakeFirstOrThrow();
  expect(output).toEqual({ readableId: b.serial, status: "Available" });
  expect(await quantities()).toHaveLength(1);
  const posted = await f.db
    .selectFrom("itemLedger")
    .select(["trackedEntityId", "quantity"])
    .where("documentId", "=", job.jobId)
    .where("companyId", "=", f.companyId)
    .where("itemId", "=", productionItemId)
    .orderBy("entryNumber")
    .execute();
  expect(
    posted.map((row) => [row.trackedEntityId, Number(row.quantity)])
  ).toEqual([
    [a.id, -1],
    [a.id, 1],
    [b.id, -1]
  ]);
});

test("returning one packed component preserves a concurrent issue on the same material line", async ({
  company: f,
  connect
}) => {
  const peer = await connect();
  const observer = await connect();
  const pending: Promise<Awaited<ReturnType<typeof issue>>>[] = [];
  try {
    const {
      productionItemId,
      first: a,
      second: b
    } = await receiveProductionPair(f);
    const job = await createPairedJob(f, productionItemId);
    expect((await issue(f, job, a.id!)).error).toBeNull();
    const blank = await f.db
      .selectFrom("trackedEntity")
      .select("id")
      .where("companyId", "=", f.companyId)
      .where("itemId", "=", job.salesItemId)
      .where(sql<boolean>`attributes->>'Job' = ${job.jobId}`)
      .where("readableId", "is", null)
      .executeTakeFirstOrThrow();
    const scan = await confirmPackoutCommand(f, {
      type: "trackedEntitiesToOperation",
      materialId: job.materialId,
      jobOperationId: job.operationId,
      parentTrackedEntityId: blank.id!,
      children: [{ trackedEntityId: b.id!, quantity: 1 }]
    });
    const pid = async (db: Company["db"]) =>
      (await sql<{ id: number }>`SELECT pg_backend_pid() AS id`.execute(db))
        .rows[0]!.id;
    const [issuer, receiver, blocker] = await Promise.all([
      pid(f.db),
      pid(peer),
      pid(observer)
    ]);
    await observer.transaction().execute(async (trx) => {
      await trx
        .selectFrom("trackedEntity")
        .select("id")
        .where("companyId", "=", f.companyId)
        .where("id", "=", b.id!)
        .forUpdate()
        .executeTakeFirstOrThrow();
      const waits = async (waiting: number, holding: number) =>
        (
          await sql<{
            v: boolean;
          }>`SELECT ${holding}::int = ANY(pg_blocking_pids(${waiting})) AS v`.execute(
            trx
          )
        ).rows[0]!.v;
      pending.push(
        invokePosting(handlesOf(f.ctx), "issue", scan, issueMaterial)
      );
      await expect.poll(() => waits(issuer, blocker)).toBe(true);
      pending.push(
        invokePosting(
          handlesOf({ ...f.ctx, db: peer }),
          "issue",
          {
            type: "unconsumeTrackedEntities",
            materialId: job.materialId,
            parentTrackedEntityId: job.unitId,
            children: [{ trackedEntityId: a.id!, quantity: 1 }]
          },
          issueMaterial
        )
      );
      await expect.poll(() => waits(receiver, issuer)).toBe(true);
    });
    expect((await Promise.all(pending)).map((result) => result.error)).toEqual([
      null,
      null
    ]);
    const material = await f.db
      .selectFrom("jobMaterial")
      .select("quantityIssued")
      .where("id", "=", job.materialId)
      .where("companyId", "=", f.companyId)
      .executeTakeFirstOrThrow();
    expect(Number(material.quantityIssued)).toBe(1);
    const active = await f.db
      .selectFrom("jobUnitPairing")
      .select("sourceId")
      .where("jobId", "=", job.jobId)
      .where("companyId", "=", f.companyId)
      .where("releasedAt", "is", null)
      .execute();
    expect(active).toEqual([{ sourceId: b.id }]);
    const ledger = await f.db
      .selectFrom("itemLedger")
      .select((eb) => eb.fn.sum("quantity").as("net"))
      .where("companyId", "=", f.companyId)
      .where("documentId", "=", job.jobId)
      .where("itemId", "=", productionItemId)
      .executeTakeFirstOrThrow();
    expect(Number(ledger.net)).toBe(-1);
  } finally {
    await Promise.allSettled(pending);
  }
});

test("a stocked production unit with legacy Item provenance can be packed and received", async ({
  company: f
}) => {
  const production = await receiveProductionPair(f);
  const job = await createPairedJob(f, production.productionItemId);
  const source = await f.db
    .updateTable("trackedEntity")
    .set({
      itemId: null,
      sourceDocument: "Item",
      sourceDocumentId: production.productionItemId
    })
    .where("companyId", "=", f.companyId)
    .where("id", "=", production.first.id!)
    .returning(["id", "itemId"])
    .executeTakeFirstOrThrow();
  expect(source.itemId).toBeNull();
  expect((await issue(f, job, source.id!)).error).toBeNull();
  expect((await complete(f, job)).error).toBeNull();
  await sql`SELECT receive_job_to_inventory(
      ${job.jobId}, 1::numeric, ${f.companyId}, ${USER},
      p_expected_serials => ARRAY[${production.first.serial}]::text[]
    )`.execute(f.db);
  const moves = await f.db
    .selectFrom("itemLedger")
    .select(["trackedEntityId", "itemId", "quantity"])
    .where("companyId", "=", f.companyId)
    .where("documentId", "=", job.jobId)
    .orderBy("entryNumber")
    .execute();
  expect(moves).toEqual([
    {
      trackedEntityId: source.id,
      itemId: production.productionItemId,
      quantity: -1
    },
    { trackedEntityId: job.unitId, itemId: job.salesItemId, quantity: 1 }
  ]);
});

test("a legacy sales unit blocks a colliding scan before source debit or pairing", async ({
  company: f
}) => {
  const production = await receiveProductionPair(f);
  const job = await createPairedJob(f, production.productionItemId);
  const sales = await f.db
    .insertInto("trackedEntity")
    .values({
      sourceDocument: "Item",
      sourceDocumentId: job.salesItemId,
      readableId: production.first.serial,
      quantity: 1,
      status: "Available",
      companyId: f.companyId,
      createdBy: USER
    })
    .returning(["id", "itemId"])
    .executeTakeFirstOrThrow();
  expect(sales.itemId).toBeNull();
  await f.db
    .insertInto("itemLedger")
    .values({
      itemId: job.salesItemId,
      trackedEntityId: sales.id,
      entryType: "Positive Adjmt.",
      quantity: 1,
      locationId: f.locationId,
      companyId: f.companyId,
      createdBy: USER
    })
    .execute();
  expect((await issue(f, job, production.first.id!)).error?.message).toMatch(
    /serial already/
  );
  const pairings = await f.db
    .selectFrom("jobUnitPairing")
    .select("id")
    .where("jobId", "=", job.jobId)
    .where("companyId", "=", f.companyId)
    .execute();
  expect(pairings).toEqual([]);
  const stock = await f.db
    .selectFrom("itemLedger")
    .select("quantity")
    .where("trackedEntityId", "=", production.first.id!)
    .where("companyId", "=", f.companyId)
    .execute();
  expect(stock).toEqual([{ quantity: 1 }]);
});
