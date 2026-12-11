// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Carry a component's serial through pack-out.
// Covers both baseline fixtures with ordinary unmarked controls and every
// proof in Steps 1–6 using synthetic items and serials.

import {
  dispositionInspection,
  upsertInspectionMeasurement,
  upsertInspectionSample
} from "@carbon/database/quality";
import { getShipmentTracking } from "@carbon/database/shipment-tracking";
import { finishJobOperation } from "@mes/services/operations.service";
import { insertProductionQuantityIfCurrent } from "@mes/services/production-quantity.server";
import {
  findTrackedEntityByCode,
  reconcileTravelerScanAttempt
} from "@mes/services/traveler.server";
import {
  type Company,
  createCompany,
  seed,
  USER,
  unwrap
} from "@tests/helpers/company";
import { connectLocalTestDatabase } from "@tests/helpers/database";
import { handlesOf } from "@tests/helpers/handles";
import { holdUnits, raiseIssueOnUnit } from "@tests/helpers/job-unit-hold";
import {
  backendPid,
  waitUntilAnyBlocked,
  waitUntilBlocked
} from "@tests/helpers/row-lock-race";
import {
  buildReceiptConfirmation,
  createAndPostStockShipment,
  createPackoutFixture,
  draftStockShipment,
  issueSource,
  logUnitComplete,
  postStockShipment
} from "@tests/helpers/serial-source-packout";
import {
  getTestServiceRoleClient,
  operationContext
} from "@tests/helpers/supabase";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import { describe, vi } from "vitest";
import { scanKanban } from "~/modules/inventory/inventory.server";
import {
  assignShipmentSerial,
  issueMaterial,
  postInventoryAdjustment
} from "~/modules/inventory/inventory.service";
import { updateMethodMaterial } from "~/modules/items/items.server";
import {
  upsertMethodMaterial,
  upsertMethodOperation
} from "~/modules/items/items.service";
import {
  completeJob,
  convertSalesOrderLinesToJobs,
  copyMethodToJob,
  createJobOperation,
  createProductionEvent,
  createProductionQuantity,
  releaseJobs,
  updateJobMaterial,
  updateProductionQuantity
} from "~/modules/production/production.server";
import * as productionService from "~/modules/production/production.service";
import {
  getJobReceiptPreview,
  insertJob
} from "~/modules/production/production.service";
import {
  getReceiptConfirmation,
  getTrackedReceiptQuantity
} from "~/modules/production/ui/Jobs/job-complete-logic";
import { invokePosting } from "~/modules/shared/shared.service";

/** Net debit by GL account for this company. Every account read here is an
 *  asset or expense, whose lines are already debit-signed. */
async function glBalanceByAccount(company: Company) {
  const rows = await company.db
    .selectFrom("journalLine as jl")
    .innerJoin("journal as j", "j.id", "jl.journalId")
    .select([
      "jl.accountId",
      sql<number>`COALESCE(SUM(jl.amount), 0)::float8`.as("net")
    ])
    .where("j.companyId", "=", company.companyId)
    .where("j.status", "in", ["Posted", "Reversed"])
    .groupBy("jl.accountId")
    .execute();
  const byId = new Map(rows.map((r) => [r.accountId, Number(r.net)]));
  return {
    inventory: byId.get(company.account("inventory")) ?? 0,
    wip: byId.get(company.account("wip")) ?? 0,
    finishedGoods: byId.get(company.account("finished-goods")) ?? 0,
    cogs: byId.get(company.account("cogs")) ?? 0,
    scrap: byId.get(company.account("scrap")) ?? 0
  };
}

/** Reads Consume genealogy edges (input -> output) recorded in trackedActivity. */
async function genealogyInputsForOutput(company: Company, outputId: string) {
  return company.db
    .selectFrom("trackedActivityOutput as tao")
    .innerJoin("trackedActivity as ta", "ta.id", "tao.trackedActivityId")
    .innerJoin("trackedActivityInput as tai", "tai.trackedActivityId", "ta.id")
    .select([
      "tao.trackedEntityId as outputId",
      "tai.trackedEntityId as inputId",
      "tai.quantity"
    ])
    .where("ta.companyId", "=", company.companyId)
    .where("ta.type", "=", "Consume")
    .where("tao.trackedEntityId", "=", outputId)
    .execute();
}

// ============================================================================
// First evidence fixtures + ordinary unmarked controls
// ============================================================================

describe("First evidence fixtures and ordinary controls", () => {
  for (const variant of ["pre-created", "deferred"] as const) {
    test(`Fixture 1 (${variant} outputs): ship SN-102 and finish staged sibling SN-101 without reopening or repicking`, async ({
      db
    }) => {
      const company = await createCompany(db);
      const client = getTestServiceRoleClient();
      const f = await createPackoutFixture(company, {
        key: `f1-${variant}`,
        quantity: 2,
        serialSource: true,
        deferredSeed: variant === "deferred",
        sourceSpecs: [
          { serial: "SN-102", cost: 40, bin: "staged" },
          { serial: "SN-101", cost: 22, bin: "staged" }
        ]
      });

      const sn102 = f.sources[0]!;
      const sn101 = f.sources[1]!;

      // 1. Fit SN-102 into the first unit (or start a unit from deferred seed).
      const issue1 = await issueSource(f, {
        sourceId: sn102.id,
        outputId: variant === "pre-created" ? f.units[0]!.id : undefined,
        attemptId: `att-f1-${variant}-1`
      });
      expect(issue1.error).toBeNull();
      const out102Id = issue1.data!.trackedEntityId as string;
      expect(issue1.data!.readableId).toBe("SN-102");
      const pair102Id = issue1.data!.pairingId as string;
      expect(
        await company.db
          .selectFrom("jobUnitPairing")
          .select(["sourceId", "outputId", "serial", "releasedAt"])
          .where("id", "=", pair102Id)
          .where("companyId", "=", company.companyId)
          .executeTakeFirstOrThrow()
      ).toEqual({
        sourceId: sn102.id,
        outputId: out102Id,
        serial: "SN-102",
        releasedAt: null
      });

      // Log SN-102 complete at the operation (1 of 2 pieces).
      const log1 = await invokePosting(
        handlesOf(company.ctx),
        "issue",
        {
          type: "jobOperationSerialComplete",
          jobOperationId: f.operationId,
          trackedEntityId: out102Id,
          pairingId: pair102Id,
          quantity: 1
        },
        issueMaterial
      );
      expect(log1.error).toBeNull();

      // 2. Receive SN-102 only (partial receipt).
      const conf1 = await buildReceiptConfirmation(company, f.jobId, [
        out102Id
      ]);
      expect(conf1.chosen.map((c) => c.readableId)).toEqual(["SN-102"]);
      const rec1 = await completeJob(
        operationContext(company, client, USER),
        conf1.payload
      );
      expect(rec1.error).toBeNull();
      expect(rec1.data?.completed).toBe(false);

      // Assert job and terminal operation remained open, and SN-101 stayed staged in stagedBinId.
      const jobMid = await db
        .selectFrom("job")
        .select(["status", "quantityReceivedToInventory"])
        .where("id", "=", f.jobId)
        .executeTakeFirstOrThrow();
      expect(jobMid.status).toBe("In Progress");
      expect(jobMid.quantityReceivedToInventory).toBe(1);

      const opMid = await db
        .selectFrom("jobOperation")
        .select(["status"])
        .where("id", "=", f.operationId)
        .executeTakeFirstOrThrow();
      expect(opMid.status).not.toBe("Done");

      const sn101Ledger = await db
        .selectFrom("itemLedger")
        .select(["storageUnitId", sql<number>`SUM(quantity)::float8`.as("qty")])
        .where("companyId", "=", company.companyId)
        .where("trackedEntityId", "=", sn101.id)
        .groupBy("storageUnitId")
        .execute();
      expect(sn101Ledger).toEqual([{ storageUnitId: f.stagedBinId, qty: 1 }]);

      // 3. Post stock shipment for SN-102 and reopen to trace output -> input.
      const shipped = await createAndPostStockShipment(
        f,
        out102Id,
        `f1-${variant}-102`
      );
      const reopened = await getShipmentTracking(
        client,
        shipped.shipmentId,
        company.companyId
      );
      expect(reopened.error).toBeNull();
      expect(reopened.data).toHaveLength(1);
      expect(reopened.data?.[0]?.id).toBe(out102Id);
      expect(reopened.data?.[0]?.readableId).toBe("SN-102");

      const gen102 = await genealogyInputsForOutput(company, out102Id);
      expect(gen102).toEqual([
        { outputId: out102Id, inputId: sn102.id, quantity: 1 }
      ]);

      // 4. Return to the SAME open MES job, issue staged SN-101, and finish it.
      const issue2 = await issueSource(f, {
        sourceId: sn101.id,
        outputId: variant === "pre-created" ? f.units[1]!.id : undefined,
        attemptId: `att-f1-${variant}-2`
      });
      expect(issue2.error).toBeNull();
      const out101Id = issue2.data!.trackedEntityId as string;
      expect(issue2.data!.readableId).toBe("SN-101");
      const pair101Id = issue2.data!.pairingId as string;

      const log2 = await invokePosting(
        handlesOf(company.ctx),
        "issue",
        {
          type: "jobOperationSerialComplete",
          jobOperationId: f.operationId,
          trackedEntityId: out101Id,
          pairingId: pair101Id,
          quantity: 1
        },
        issueMaterial
      );
      // Finishing the last piece in MES is the final completion: it
      // receives SN-101 and closes the job once.
      expect(log2.error).toBeNull();

      const jobEnd = await db
        .selectFrom("job")
        .select(["status", "quantityReceivedToInventory"])
        .where("id", "=", f.jobId)
        .executeTakeFirstOrThrow();
      expect(jobEnd.status).toBe("Completed");
      expect(jobEnd.quantityReceivedToInventory).toBe(2);

      // Each output has exactly one Job Receipt, and only SN-102 has shipped.
      const receipts = await db
        .selectFrom("itemLedger")
        .select(["trackedEntityId", "quantity"])
        .where("companyId", "=", company.companyId)
        .where("documentId", "=", f.jobId)
        .where("documentType", "=", "Job Receipt")
        .orderBy("trackedEntityId", "asc")
        .execute();
      expect(receipts).toHaveLength(2);
      expect(new Set(receipts.map((r) => r.trackedEntityId))).toEqual(
        new Set([out102Id, out101Id])
      );

      const shipLedgers = await db
        .selectFrom("itemLedger")
        .select(["trackedEntityId", "quantity"])
        .where("companyId", "=", company.companyId)
        .where("itemId", "=", f.salesItemId)
        .where("documentType", "=", "Sales Shipment")
        .execute();
      expect(shipLedgers).toEqual([
        { trackedEntityId: out102Id, quantity: -1 }
      ]);
    });
  }

  test("Fixture 1 ordinary unmarked serialized control preserves standard job behavior", async ({
    db
  }) => {
    const company = await createCompany(db);
    const client = getTestServiceRoleClient();
    const f = await createPackoutFixture(company, {
      key: "f1-ord",
      quantity: 2,
      serialSource: false,
      withSequence: true,
      sourceSpecs: [
        { serial: "ORD-IN-1", cost: 40, bin: "staged" },
        { serial: "ORD-IN-2", cost: 22, bin: "staged" }
      ]
    });

    // Ordinary job got its own sequence numbers, NOT component serials.
    expect(f.units.map((u) => u.readableId).sort()).toEqual([
      "PKG-0001",
      "PKG-0002"
    ]);
    const issue1 = await issueSource(f, {
      sourceId: f.sources[0]!.id,
      outputId: f.units[0]!.id
    });
    expect(issue1.error).toBeNull();
    const issue2 = await issueSource(f, {
      sourceId: f.sources[1]!.id,
      outputId: f.units[1]!.id
    });
    expect(issue2.error).toBeNull();

    // Ordinary job completes via standard preview without pairings.
    const preview = await getJobReceiptPreview(db, f.jobId, company.companyId);
    expect(preview?.tracking.isPairedJob).toBe(false);
    const tracked = getTrackedReceiptQuantity(preview!);
    const confirmation = getReceiptConfirmation(
      preview!,
      tracked?.choice.mode === "serials" ? tracked.choice.serials : undefined
    );
    expect(confirmation?.expectedPairings).toBeUndefined();
    const done = await completeJob(operationContext(company, client, USER), {
      jobId: f.jobId,
      quantityComplete: 2,
      ...(confirmation ?? {})
    });
    expect(done.error).toBeNull();
    const job = await db
      .selectFrom("job")
      .select(["status", "quantityReceivedToInventory"])
      .where("id", "=", f.jobId)
      .executeTakeFirstOrThrow();
    expect(job.status).toBe("Completed");
    expect(job.quantityReceivedToInventory).toBe(2);
  });

  test("Fixture 2 (combined receipt): $40 and $22 fitted before receipt; ship $22 -> $22 COGS, $40 FG, $0 WIP", async ({
    db
  }) => {
    const company = await createCompany(db);
    const client = getTestServiceRoleClient();
    const f = await createPackoutFixture(company, {
      key: "f2-comb",
      quantity: 2,
      serialSource: true,
      costingMethod: "FIFO",
      sourceSpecs: [
        { serial: "VAL-40", cost: 40, bin: "stock" },
        { serial: "VAL-22", cost: 22, bin: "stock" }
      ],
      stagePicks: false
    });

    const src40 = f.sources[0]!;
    const src22 = f.sources[1]!;

    const i1 = await issueSource(f, {
      sourceId: src40.id,
      outputId: f.units[0]!.id,
      attemptId: "att-f2c-1"
    });
    expect(i1.error).toBeNull();
    const out40Id = i1.data!.trackedEntityId as string;
    const i2 = await issueSource(f, {
      sourceId: src22.id,
      outputId: f.units[1]!.id,
      attemptId: "att-f2c-2"
    });
    expect(i2.error).toBeNull();
    const out22Id = i2.data!.trackedEntityId as string;

    // Both fitted -> $62 in WIP, $0 in FG.
    const beforeRec = await glBalanceByAccount(company);
    expect(beforeRec.wip).toBeCloseTo(62, 2);
    expect(beforeRec.finishedGoods).toBeCloseTo(0, 2);

    // One combined receipt for both units.
    const conf = await buildReceiptConfirmation(company, f.jobId, [
      out40Id,
      out22Id
    ]);
    const rec = await completeJob(
      operationContext(company, client, USER),
      conf.payload
    );
    expect(rec.error).toBeNull();
    expect(rec.data?.completed).toBe(true);

    // Verify qty-1 unit-bound output cost layers ($40 and $22).
    const outLayers = await db
      .selectFrom("costLedger")
      .select(["trackedEntityId", "quantity", "cost"])
      .where("companyId", "=", company.companyId)
      .where("itemId", "=", f.salesItemId)
      .where("itemLedgerType", "=", "Output")
      .execute();
    const layerByUnit = new Map(outLayers.map((l) => [l.trackedEntityId, l]));
    expect(layerByUnit.get(out40Id)).toMatchObject({
      quantity: 1,
      cost: 40
    });
    expect(layerByUnit.get(out22Id)).toMatchObject({
      quantity: 1,
      cost: 22
    });

    // Ship the $22 piece first -> $22 COGS, $40 FG remaining, $0 WIP.
    await createAndPostStockShipment(f, out22Id, "f2-comb-22");
    const afterShip = await glBalanceByAccount(company);
    expect(afterShip.cogs).toBeCloseTo(22, 2);
    expect(afterShip.finishedGoods).toBeCloseTo(40, 2);
    expect(afterShip.wip).toBeCloseTo(0, 2);
  });

  test("Fixture 2 (separate receipts): receive $40 first -> $40 FG / $22 WIP checkpoint -> receive $22 -> ship $22 -> $22 COGS / $40 FG", async ({
    db
  }) => {
    const company = await createCompany(db);
    const client = getTestServiceRoleClient();
    const f = await createPackoutFixture(company, {
      key: "f2-sep",
      quantity: 2,
      serialSource: true,
      costingMethod: "FIFO",
      sourceSpecs: [
        { serial: "SEP-40", cost: 40, bin: "stock" },
        { serial: "SEP-22", cost: 22, bin: "stock" }
      ],
      stagePicks: false
    });

    const i1 = await issueSource(f, {
      sourceId: f.sources[0]!.id,
      outputId: f.units[0]!.id,
      attemptId: "att-f2s-1"
    });
    expect(i1.error).toBeNull();
    const out40Id = i1.data!.trackedEntityId as string;

    const i2 = await issueSource(f, {
      sourceId: f.sources[1]!.id,
      outputId: f.units[1]!.id,
      attemptId: "att-f2s-2"
    });
    expect(i2.error).toBeNull();
    const out22Id = i2.data!.trackedEntityId as string;

    // Receive ONLY the $40 output first.
    const conf40 = await buildReceiptConfirmation(company, f.jobId, [out40Id]);
    const rec40 = await completeJob(
      operationContext(company, client, USER),
      conf40.payload
    );
    expect(rec40.error).toBeNull();
    expect(rec40.data?.completed).toBe(false);

    // Intermediate checkpoint: $40 in FG and $22 still in WIP for this job!
    const mid = await glBalanceByAccount(company);
    expect(mid.finishedGoods).toBeCloseTo(40, 2);
    expect(mid.wip).toBeCloseTo(22, 2);

    // Now receive the $22 output.
    const conf22 = await buildReceiptConfirmation(company, f.jobId, [out22Id]);
    const rec22 = await completeJob(
      operationContext(company, client, USER),
      conf22.payload
    );
    expect(rec22.error).toBeNull();
    expect(rec22.data?.completed).toBe(true);

    const postRec = await glBalanceByAccount(company);
    expect(postRec.finishedGoods).toBeCloseTo(62, 2);
    expect(postRec.wip).toBeCloseTo(0, 2);

    // Ship the $22 piece first.
    await createAndPostStockShipment(f, out22Id, "f2-sep-22");
    const afterShip = await glBalanceByAccount(company);
    expect(afterShip.cogs).toBeCloseTo(22, 2);
    expect(afterShip.finishedGoods).toBeCloseTo(40, 2);
    expect(afterShip.wip).toBeCloseTo(0, 2);
  });
});

// ============================================================================
// Step 1 · BOM mark, snapshot, copy, routing and numbering
// ============================================================================

describe("Step 1 · BOM mark, snapshot, copy, routing and numbering", () => {
  test("saves checkbox, keeps job snapshot across original revision, handles duplicate SKU, carton-first deferred seed, sequence isolation, and legacy split refusal", async ({
    db
  }) => {
    const company = await createCompany(db);
    const client = getTestServiceRoleClient();
    const f = await createPackoutFixture(company, {
      key: "s1-core",
      quantity: 2,
      serialSource: true,
      deferredSeed: true,
      withCarton: true,
      withDuplicateSkuLine: true,
      withSequence: true,
      sourceSpecs: [
        { serial: "SRC-1", cost: 30, bin: "staged" },
        { serial: "ACC-1", cost: 5, bin: "staged" }
      ]
    });

    // 1. Sequence spent ZERO numbers on marked job creation/release!
    const seqBefore = await db
      .selectFrom("itemSerialSequence")
      .select("next")
      .where("itemId", "=", f.salesItemId)
      .where("companyId", "=", company.companyId)
      .executeTakeFirstOrThrow();
    expect(seqBefore.next).toBe(0);

    // 2. Revising original methodMaterial to uncheck isSerialSource does NOT alter the job snapshot.
    const uncheck = await upsertMethodMaterial(client, {
      id: f.methodMaterialId,
      makeMethodId: f.makeMethodId,
      itemId: f.compItemId,
      itemType: "Part",
      methodType: "Pull from Inventory",
      sourcingType: "Specified",
      kit: false,
      quantity: 1,
      unitOfMeasureCode: "EA",
      order: 1,
      isSerialSource: false,
      updatedBy: USER
    });
    expect(uncheck.error).toBeNull();

    const jobMatSnap = await db
      .selectFrom("jobMaterial")
      .select("isSerialSource")
      .where("id", "=", f.jobMaterialId)
      .executeTakeFirstOrThrow();
    expect(jobMatSnap.isSerialSource).toBe(true);

    // 3. Re-check isSerialSource and verify a second serial source on the same method is refused.
    const recheck = await upsertMethodMaterial(client, {
      id: f.methodMaterialId,
      makeMethodId: f.makeMethodId,
      itemId: f.compItemId,
      itemType: "Part",
      methodType: "Pull from Inventory",
      sourcingType: "Specified",
      kit: false,
      quantity: 1,
      unitOfMeasureCode: "EA",
      order: 1,
      isSerialSource: true,
      updatedBy: USER
    });
    expect(recheck.error).toBeNull();

    const secondSource = await upsertMethodMaterial(client, {
      makeMethodId: f.makeMethodId,
      itemId: f.compItemId,
      itemType: "Part",
      methodType: "Pull from Inventory",
      sourcingType: "Specified",
      kit: false,
      quantity: 1,
      unitOfMeasureCode: "EA",
      order: 4,
      isSerialSource: true,
      companyId: company.companyId,
      createdBy: USER
    });
    expect(secondSource.error?.message).toBe(
      "Only one component per method version can be marked as the serial source."
    );

    // 4. Reject quantity !== 1 and cross-company attempts.
    const badQty = await upsertMethodMaterial(client, {
      id: f.methodMaterialId,
      makeMethodId: f.makeMethodId,
      itemId: f.compItemId,
      itemType: "Part",
      methodType: "Pull from Inventory",
      sourcingType: "Specified",
      kit: false,
      quantity: 2,
      unitOfMeasureCode: "EA",
      order: 1,
      isSerialSource: true,
      updatedBy: USER
    });
    expect(badQty.error?.message).toBe(
      "The serial source component must have an effective quantity of 1 per finished unit."
    );

    const otherCompany = await createCompany(db);
    const crossCompany = await upsertMethodMaterial(client, {
      makeMethodId: f.makeMethodId,
      itemId: otherCompany.partId,
      itemType: "Part",
      methodType: "Pull from Inventory",
      sourcingType: "Specified",
      kit: false,
      quantity: 1,
      unitOfMeasureCode: "EA",
      order: 5,
      isSerialSource: true,
      companyId: otherCompany.companyId,
      createdBy: USER
    });
    expect(crossCompany.error?.message).toBe("Make method not found");

    // 5. Issue carton first into deferred seed -> spends 0 sequence numbers and leaves seed unnumbered.
    const cartonIssue = await invokePosting(
      handlesOf(company.ctx),
      "issue",
      {
        type: "partToOperation",
        id: f.operationId,
        itemId: f.cartonItemId,
        materialId: f.cartonMaterialId!,
        quantity: 1,
        adjustmentType: "Negative Adjmt."
      },
      issueMaterial
    );
    expect(cartonIssue.error).toBeNull();

    // 6. Issue marked line -> inherits SRC-1; unmarked duplicate-SKU accessory does NOT overwrite serial.
    const dupLine = await db
      .selectFrom("jobMaterial")
      .select("id")
      .where("jobId", "=", f.jobId)
      .where("itemId", "=", f.compItemId)
      .where("isSerialSource", "=", false)
      .executeTakeFirstOrThrow();

    const markedStart = await issueSource(f, {
      sourceId: f.sources[0]!.id,
      attemptId: "att-s1-marked"
    });
    expect(markedStart.error).toBeNull();
    const startedOutId = markedStart.data!.trackedEntityId as string;
    expect(markedStart.data!.readableId).toBe("SRC-1");

    const unmarkedAcc = await issueSource(f, {
      sourceId: f.sources[1]!.id,
      outputId: startedOutId,
      materialId: dupLine.id
    });
    expect(unmarkedAcc.error).toBeNull();
    const outRow = await db
      .selectFrom("trackedEntity")
      .select("readableId")
      .where("id", "=", startedOutId)
      .executeTakeFirstOrThrow();
    expect(outRow.readableId).toBe("SRC-1");

    // 7. Direct legacy split RPC refused on marked job with zero writes.
    const splitRes = await client.rpc("split_serial_units_for_completion", {
      p_job_id: f.jobId,
      p_make_method_id: f.jobMakeMethodId,
      p_count: 1,
      p_company_id: company.companyId
    });
    expect(splitRes.error?.message).toBe(
      "Cannot split serial units for a job that inherits component serial numbers."
    );

    // 8. Sequence STILL at 0; an ordinary job on the same item gets PKG-0001!
    const seqAfterMarked = await db
      .selectFrom("itemSerialSequence")
      .select("next")
      .where("itemId", "=", f.salesItemId)
      .where("companyId", "=", company.companyId)
      .executeTakeFirstOrThrow();
    expect(seqAfterMarked.next).toBe(0);

    await db
      .updateTable("methodMaterial")
      .set({ isSerialSource: false })
      .where("id", "=", f.methodMaterialId)
      .execute();
    await db
      .updateTable("companySettings")
      .set({ serialNumberTiming: "jobCreation" })
      .where("id", "=", company.companyId)
      .execute();
    const ordJob = await insertJob(client, db, {
      itemId: f.salesItemId,
      quantity: 1,
      locationId: company.locationId,
      companyId: company.companyId,
      createdBy: USER
    });
    expect(ordJob.error).toBeNull();
    const ordUnits = await db
      .selectFrom("trackedEntity")
      .select("readableId")
      .where("companyId", "=", company.companyId)
      .where(sql<boolean>`attributes->>'Job' = ${ordJob.data!.id}`)
      .execute();
    expect(ordUnits.map((u) => u.readableId)).toEqual(["PKG-0001"]);
  });

  test("failed getMethod on an intended marked job rolls back the draft job and spends zero numbers", async ({
    db
  }) => {
    const company = await createCompany(db);
    const client = getTestServiceRoleClient();
    const f = await createPackoutFixture(company, {
      key: "s1-failcopy",
      quantity: 1,
      serialSource: true,
      withSequence: true,
      sourceSpecs: []
    });

    // The marked component stops being serial tracked after the BOM was
    // saved, so getMethod rejects the configured line.
    await seed(company, async (trx) => {
      await trx
        .updateTable("item")
        .set({ itemTrackingType: "Inventory" })
        .where("id", "=", f.compItemId)
        .where("companyId", "=", company.companyId)
        .execute();
    });

    const jobsBefore = await db
      .selectFrom("job")
      .select("id")
      .where("companyId", "=", company.companyId)
      .execute();

    const failed = await insertJob(client, db, {
      itemId: f.salesItemId,
      quantity: 1,
      locationId: company.locationId,
      companyId: company.companyId,
      createdBy: USER
    });
    expect(failed.error?.message).toBe(
      "The serial source component must be Serial tracked."
    );

    const jobsAfter = await db
      .selectFrom("job")
      .select("id")
      .where("companyId", "=", company.companyId)
      .execute();
    expect(jobsAfter).toHaveLength(jobsBefore.length);

    const seq = await db
      .selectFrom("itemSerialSequence")
      .select("next")
      .where("itemId", "=", f.salesItemId)
      .where("companyId", "=", company.companyId)
      .executeTakeFirstOrThrow();
    expect(seq.next).toBe(0);
  });
});

// ============================================================================
// Step 2 · Issue reconciliation and pairing lifecycle
// ============================================================================

describe("Step 2 · Issue reconciliation and pairing lifecycle", () => {
  test("reconciles lost response on last traveler slot before capacity exit, supports undo + refit with fresh attemptId, rejects stale undo/Scrap/Log", async ({
    db
  }) => {
    const company = await createCompany(db);
    const client = getTestServiceRoleClient();
    const f = await createPackoutFixture(company, {
      key: "s2-rec",
      quantity: 1,
      serialSource: true,
      deferredSeed: true,
      sourceSpecs: [{ serial: "SLOT-A", cost: 30, bin: "staged" }]
    });
    const srcA = f.sources[0]!;

    // 1. Occupy the ONLY traveler slot with attemptId "att-last-slot".
    const first = await issueSource(f, {
      sourceId: srcA.id,
      attemptId: "att-last-slot"
    });
    expect(first.error).toBeNull();
    const outId = first.data!.trackedEntityId as string;
    const origPairingId = first.data!.pairingId as string;
    expect(first.data!.readableId).toBe("SLOT-A");

    // 2. The same attempt id sent as a traveler scan is another request: the
    // scan reconciler refuses it before the barcode lookup. A true traveler
    // replay is proved through the route (tests/integration/mes).
    const scanReplay = await reconcileTravelerScanAttempt(client, {
      companyId: company.companyId,
      attemptId: "att-last-slot",
      scanCode: "SLOT-A",
      operationId: f.operationId,
      trackedEntityId: null,
      expectedSerial: "SLOT-A"
    });
    expect(scanReplay).toMatchObject({ kind: "refuse" });

    // Also replay the consume posting directly on the now-full job (capacity = 1/1).
    const directReplay = await issueSource(f, {
      sourceId: srcA.id,
      attemptId: "att-last-slot"
    });
    expect(directReplay.error).toBeNull();
    expect(directReplay.data!.trackedEntityId).toBe(outId);
    expect(directReplay.data!.readableId).toBe("SLOT-A");
    expect(directReplay.data!.pairingId).toBe(origPairingId);

    const pairsAfterReplay = await db
      .selectFrom("jobUnitPairing")
      .select("id")
      .where("jobId", "=", f.jobId)
      .execute();
    expect(pairsAfterReplay).toHaveLength(1);

    // 3. Undo A (releases pairing and clears carried serial), then refit A to SAME output with fresh attemptId.
    const undo1 = await invokePosting(
      handlesOf(company.ctx),
      "issue",
      {
        type: "unconsumeTrackedEntities",
        materialId: f.jobMaterialId,
        parentTrackedEntityId: outId,
        pairingId: origPairingId,
        children: [{ trackedEntityId: srcA.id, quantity: 1 }]
      },
      issueMaterial
    );
    expect(undo1.error).toBeNull();

    const clearedOut = await db
      .selectFrom("trackedEntity")
      .select("readableId")
      .where("id", "=", outId)
      .executeTakeFirstOrThrow();
    expect(clearedOut.readableId ?? "").toBe("");

    // Replaying the released attemptId must refuse with zero writes.
    const replayAfterRelease = await reconcileTravelerScanAttempt(client, {
      companyId: company.companyId,
      attemptId: "att-last-slot",
      scanCode: "SLOT-A",
      operationId: f.operationId,
      trackedEntityId: null,
      expectedSerial: "SLOT-A"
    });
    expect(replayAfterRelease.kind).toBe("refuse");

    const refit = await issueSource(f, {
      sourceId: srcA.id,
      outputId: outId,
      attemptId: "att-refit-fresh"
    });
    expect(refit.error).toBeNull();
    const newPairingId = refit.data!.pairingId as string;
    expect(newPairingId).not.toBe(origPairingId);

    // 4. Delayed undo, Scrap, and MES Log from the original screen (stale origPairingId) must ALL refuse!
    const staleUndo = await invokePosting(
      handlesOf(company.ctx),
      "issue",
      {
        type: "unconsumeTrackedEntities",
        materialId: f.jobMaterialId,
        parentTrackedEntityId: outId,
        pairingId: origPairingId,
        children: [{ trackedEntityId: srcA.id, quantity: 1 }]
      },
      issueMaterial
    );
    expect(staleUndo.error?.message).toBe(
      "This packing relationship has changed. Refresh the unit before giving its component back."
    );

    const staleScrap = await invokePosting(
      handlesOf(company.ctx),
      "issue",
      {
        type: "scrapTrackedEntity",
        trackedEntityId: srcA.id,
        materialId: f.jobMaterialId,
        parentTrackedEntityId: outId,
        scrapReasonId: f.scrapReasonId,
        pairingId: origPairingId
      },
      issueMaterial
    );
    expect(staleScrap.error?.message).toBe(
      "This packing relationship has changed. Reopen Scrap and confirm the unit."
    );

    const staleLog = await invokePosting(
      handlesOf(company.ctx),
      "issue",
      {
        type: "jobOperationSerialComplete",
        jobOperationId: f.operationId,
        trackedEntityId: outId,
        pairingId: origPairingId,
        quantity: 1
      },
      issueMaterial
    );
    expect(staleLog.error?.message).toBe(
      "The packed component has changed. Refresh and confirm the unit before logging it complete."
    );

    const activePair = await db
      .selectFrom("jobUnitPairing")
      .select(["id", "releasedAt"])
      .where("id", "=", newPairingId)
      .executeTakeFirstOrThrow();
    expect(activePair.releasedAt).toBeNull();
  });

  test("rejects blank source label and conflicting manual output serial; preserves matching manual output serial on undo", async ({
    db
  }) => {
    const company = await createCompany(db);
    const f = await createPackoutFixture(company, {
      key: "s2-labels",
      quantity: 2,
      serialSource: true,
      sourceSpecs: [
        { serial: "MATCH-1", cost: 25, bin: "staged" },
        { serial: "CONFLICT-2", cost: 25, bin: "staged" }
      ]
    });

    // Create a blank-label source component.
    const blankSrcId = `${company.prefix}-blank-src`;
    await seed(company, async (trx) => {
      await trx
        .insertInto("trackedEntity")
        .values({
          id: blankSrcId,
          readableId: "   ",
          quantity: 1,
          status: "Available",
          sourceDocument: "Item",
          sourceDocumentId: f.compItemId,
          itemId: f.compItemId,
          companyId: company.companyId,
          createdBy: USER
        })
        .execute();
      await trx
        .insertInto("itemLedger")
        .values({
          itemId: f.compItemId,
          trackedEntityId: blankSrcId,
          quantity: 1,
          locationId: company.locationId,
          storageUnitId: f.stagedBinId,
          entryType: "Positive Adjmt.",
          companyId: company.companyId,
          createdBy: USER
        })
        .execute();
    });

    // Blank source label refused with zero writes.
    const blankRefused = await issueSource(f, {
      sourceId: blankSrcId,
      outputId: f.units[0]!.id
    });
    expect(blankRefused.error?.message).toBe(
      "The serial-source component has a blank serial number and cannot be carried to the finished unit."
    );

    // Pre-label output 0 with MATCH-1 (matching manual label) and output 1 with OTHER-99 (conflicting).
    await db
      .updateTable("trackedEntity")
      .set({ readableId: "MATCH-1" })
      .where("id", "=", f.units[0]!.id)
      .execute();
    await db
      .updateTable("trackedEntity")
      .set({ readableId: "OTHER-99" })
      .where("id", "=", f.units[1]!.id)
      .execute();

    // Conflicting manual serial refused with zero writes.
    const conflict = await issueSource(f, {
      sourceId: f.sources[1]!.id,
      outputId: f.units[1]!.id
    });
    expect(conflict.error?.message).toBe(
      "The sales unit already has a different serial (OTHER-99). Correct the serial or select another unit."
    );
    const src2After = await db
      .selectFrom("trackedEntity")
      .select("status")
      .where("id", "=", f.sources[1]!.id)
      .executeTakeFirstOrThrow();
    expect(src2After.status).toBe("Available");

    // Matching manual serial succeeds with assignedSerial=false and is PRESERVED on undo!
    const matched = await issueSource(f, {
      sourceId: f.sources[0]!.id,
      outputId: f.units[0]!.id,
      attemptId: "att-manual-match"
    });
    expect(matched.error).toBeNull();
    const pairRow = await db
      .selectFrom("jobUnitPairing")
      .select(["id", "assignedSerial"])
      .where("id", "=", matched.data!.pairingId as string)
      .executeTakeFirstOrThrow();
    expect(pairRow.assignedSerial).toBe(false);

    const undoMatched = await invokePosting(
      handlesOf(company.ctx),
      "issue",
      {
        type: "unconsumeTrackedEntities",
        materialId: f.jobMaterialId,
        parentTrackedEntityId: f.units[0]!.id,
        pairingId: pairRow.id,
        children: [{ trackedEntityId: f.sources[0]!.id, quantity: 1 }]
      },
      issueMaterial
    );
    expect(undoMatched.error).toBeNull();
    const out0AfterUndo = await db
      .selectFrom("trackedEntity")
      .select("readableId")
      .where("id", "=", f.units[0]!.id)
      .executeTakeFirstOrThrow();
    expect(out0AfterUndo.readableId).toBe("MATCH-1");
  });

  test("material-request delivery rejects retry with different source, rejects replay after undo, and rejects ambiguous batch / qty-only adjustment on marked line", async ({
    db
  }) => {
    const company = await createCompany(db);
    const f = await createPackoutFixture(company, {
      key: "s2-mr",
      quantity: 2,
      serialSource: true,
      sourceSpecs: [
        { serial: "MR-1", cost: 20, bin: "staged" },
        { serial: "MR-2", cost: 20, bin: "staged" }
      ]
    });

    // Quantity-only partToOperation on marked line refused.
    const qtyOnly = await invokePosting(
      handlesOf(company.ctx),
      "issue",
      {
        type: "partToOperation",
        id: f.operationId,
        itemId: f.compItemId,
        materialId: f.jobMaterialId,
        quantity: 1,
        adjustmentType: "Positive Adjmt."
      },
      issueMaterial
    );
    expect(qtyOnly.error?.message).toBe(
      "Quantity-only adjustments are not allowed on a serial-source material. Issue or return the serialized component directly."
    );

    // Ambiguous batch issue on a marked operation batch with multiple parents refused.
    const batchId = `${company.prefix}-opbatch`;
    await seed(company, async (trx) => {
      await trx
        .insertInto("jobOperationBatch")
        .values({
          id: batchId,
          readableId: "B-1",
          locationId: company.locationId,
          processId: f.processId,
          workCenterId: f.workCenterId,
          status: "Active",
          companyId: company.companyId,
          createdBy: USER
        })
        .execute();
      await trx
        .updateTable("jobOperation")
        .set({ jobOperationBatchId: batchId })
        .where("id", "=", f.operationId)
        .execute();
    });
    const batch = await invokePosting(
      handlesOf(company.ctx),
      "issue",
      {
        type: "trackedEntitiesToBatch",
        batchId,
        itemId: f.compItemId,
        children: [{ trackedEntityId: f.sources[0]!.id, quantity: 1 }]
      },
      issueMaterial
    );
    expect(batch.error?.message).toBe(
      "Select an explicit sales unit when issuing a serial-source component."
    );

    // Create an Open materialRequest targeting output 0 and the marked line.
    const mrId = `${company.prefix}-mr-1`;
    await seed(company, async (trx) => {
      await trx
        .insertInto("materialRequest")
        .values({
          id: mrId,
          itemId: f.compItemId,
          jobOperationId: f.operationId,
          jobMaterialId: f.jobMaterialId,
          parentTrackedEntityId: f.units[0]!.id,
          locationId: company.locationId,
          quantity: 1,
          status: "Open",
          companyId: company.companyId,
          createdBy: USER
        })
        .execute();
    });

    const deliver1 = await invokePosting(
      handlesOf(company.ctx),
      "issue",
      {
        type: "resolveMaterialRequest",
        materialRequestId: mrId,
        attemptId: "att-mr-1",
        trackedEntities: [{ trackedEntityId: f.sources[0]!.id, quantity: 1 }]
      },
      issueMaterial
    );
    expect(deliver1.error).toBeNull();
    const mrData = deliver1.data as { readableId?: string; pairingId?: string };
    expect(mrData?.readableId).toBe("MR-1");
    const mrPairingId = mrData?.pairingId!;
    expect(
      await company.db
        .selectFrom("jobUnitPairing")
        .select(["sourceId", "serial", "releasedAt"])
        .where("id", "=", mrPairingId)
        .where("companyId", "=", company.companyId)
        .executeTakeFirstOrThrow()
    ).toEqual({ sourceId: f.sources[0]!.id, serial: "MR-1", releasedAt: null });

    // Retry resolved qty-1 delivery with a DIFFERENT source -> refused (409).
    const diffSrc = await invokePosting(
      handlesOf(company.ctx),
      "issue",
      {
        type: "resolveMaterialRequest",
        materialRequestId: mrId,
        attemptId: "att-mr-diff",
        trackedEntities: [{ trackedEntityId: f.sources[1]!.id, quantity: 1 }]
      },
      issueMaterial
    );
    expect(diffSrc.error?.status).toBe(409);

    // Undo the pairing, then replay original attemptId -> refused (409).
    const undo = await invokePosting(
      handlesOf(company.ctx),
      "issue",
      {
        type: "unconsumeTrackedEntities",
        materialId: f.jobMaterialId,
        parentTrackedEntityId: f.units[0]!.id,
        pairingId: mrPairingId,
        children: [{ trackedEntityId: f.sources[0]!.id, quantity: 1 }]
      },
      issueMaterial
    );
    expect(undo.error).toBeNull();

    const replayAfterUndo = await invokePosting(
      handlesOf(company.ctx),
      "issue",
      {
        type: "resolveMaterialRequest",
        materialRequestId: mrId,
        attemptId: "att-mr-1",
        trackedEntities: [{ trackedEntityId: f.sources[0]!.id, quantity: 1 }]
      },
      issueMaterial
    );
    expect(replayAfterUndo.error?.status).toBe(409);
  });

  test("concurrent connection races on same source allow exactly one winner with clean counts", async ({
    db
  }) => {
    const company = await createCompany(db);
    const f = await createPackoutFixture(company, {
      key: "s2-race",
      quantity: 2,
      serialSource: true,
      sourceSpecs: [
        { serial: "RACE-1", cost: 25, bin: "staged" },
        { serial: "RACE-2", cost: 25, bin: "staged" }
      ]
    });

    const conn2 = await connectLocalTestDatabase();
    try {
      const ctx2 = { ...company.ctx, db: conn2 };
      const [r1, r2] = await Promise.all([
        invokePosting(
          handlesOf(company.ctx),
          "issue",
          {
            type: "trackedEntitiesToOperation",
            jobOperationId: f.operationId,
            materialId: f.jobMaterialId,
            parentTrackedEntityId: f.units[0]!.id,
            children: [{ trackedEntityId: f.sources[0]!.id, quantity: 1 }],
            attemptId: "race-a"
          },
          issueMaterial
        ),
        invokePosting(
          handlesOf(ctx2),
          "issue",
          {
            type: "trackedEntitiesToOperation",
            jobOperationId: f.operationId,
            materialId: f.jobMaterialId,
            parentTrackedEntityId: f.units[1]!.id,
            children: [{ trackedEntityId: f.sources[0]!.id, quantity: 1 }],
            attemptId: "race-b"
          },
          issueMaterial
        )
      ]);
      const successes = [r1, r2].filter((r) => r.error === null);
      const failures = [r1, r2].filter((r) => r.error !== null);
      expect(successes).toHaveLength(1);
      expect(failures).toHaveLength(1);

      const activePairs = await db
        .selectFrom("jobUnitPairing")
        .select("id")
        .where("jobId", "=", f.jobId)
        .where("releasedAt", "is", null)
        .execute();
      expect(activePairs).toHaveLength(1);

      const consumeInputs = await db
        .selectFrom("trackedActivityInput as tai")
        .innerJoin("trackedActivity as ta", "ta.id", "tai.trackedActivityId")
        .select("tai.trackedActivityId")
        .where("ta.companyId", "=", company.companyId)
        .where("ta.type", "=", "Consume")
        .where("tai.trackedEntityId", "=", f.sources[0]!.id)
        .execute();
      expect(consumeInputs).toHaveLength(1);
    } finally {
      await conn2.destroy();
    }
  });
});

// ============================================================================
// Step 3 · Partial receipt, closure, zero-good Finish, terminal OP, cleanup
// ============================================================================

describe("Step 3 · Partial receipt, closure, zero-good Finish, terminal OP and cleanup recovery", () => {
  test("replay of partial receipt returns original partial result; post-commit sweep failure recovers once and partial replay runs zero sweep attempts", async ({
    db
  }) => {
    const company = await createCompany(db);
    const client = getTestServiceRoleClient();
    const f = await createPackoutFixture(company, {
      key: "s3-cleanup",
      quantity: 2,
      serialSource: true,
      sourceSpecs: [
        { serial: "CLN-1", cost: 30, bin: "staged" },
        { serial: "CLN-2", cost: 30, bin: "staged" }
      ]
    });

    const i1 = await issueSource(f, {
      sourceId: f.sources[0]!.id,
      outputId: f.units[0]!.id
    });
    expect(i1.error).toBeNull();
    const i2 = await issueSource(f, {
      sourceId: f.sources[1]!.id,
      outputId: f.units[1]!.id
    });
    expect(i2.error).toBeNull();

    // 1. Partial receipt of CLN-1 + replay of partial confirmation.
    const partialConf = await buildReceiptConfirmation(company, f.jobId, [
      f.units[0]!.id
    ]);
    const p1 = await completeJob(
      operationContext(company, client, USER),
      partialConf.payload
    );
    expect(p1.error).toBeNull();
    expect(p1.data?.completed).toBe(false);

    const p1Replay = await completeJob(
      operationContext(company, client, USER),
      partialConf.payload
    );
    expect(p1Replay.error).toBeNull();
    expect(p1Replay.data?.completed).toBe(false);
    expect(p1Replay.data?.confirmationId).toBe(p1.data?.confirmationId);

    // 2. Final receipt of CLN-2 with a one-time injected sweep failure!
    const finalConf = await buildReceiptConfirmation(company, f.jobId, [
      f.units[1]!.id
    ]);

    let sweepAttempts = 0;
    const origSweep = productionService.returnPickedRemaindersForJob;
    const spy = vi
      .spyOn(productionService, "returnPickedRemaindersForJob")
      .mockImplementation(async (...args) => {
        sweepAttempts += 1;
        if (sweepAttempts === 1) {
          return {
            data: null,
            error: { message: "Injected one-time sweep failure" }
          } as Awaited<ReturnType<typeof origSweep>>;
        }
        return origSweep(...args);
      });

    try {
      const fAttempt1 = await completeJob(
        operationContext(company, client, USER),
        finalConf.payload
      );
      expect(fAttempt1.error).toBeNull();
      expect(fAttempt1.data?.completed).toBe(true);
      expect(fAttempt1.data?.warning).toMatch(
        /returning picked material failed/i
      );
      expect(sweepAttempts).toBe(1);

      const receiptsBeforeRetry = await db
        .selectFrom("itemLedger")
        .select("id")
        .where("companyId", "=", company.companyId)
        .where("documentId", "=", f.jobId)
        .where("documentType", "=", "Job Receipt")
        .execute();
      expect(receiptsBeforeRetry).toHaveLength(2);

      // Retry SAME final confirmation -> sweep succeeds once, receipt counts unchanged!
      const fAttempt2 = await completeJob(
        operationContext(company, client, USER),
        finalConf.payload
      );
      expect(fAttempt2.error).toBeNull();
      expect(fAttempt2.data?.completed).toBe(true);
      expect(fAttempt2.data?.warning).toBeNull();
      expect(sweepAttempts).toBe(2);

      // Third retry of final confirmation -> cleanupCompleted=true -> ZERO additional sweep attempts!
      const fAttempt3 = await completeJob(
        operationContext(company, client, USER),
        finalConf.payload
      );
      expect(fAttempt3.error).toBeNull();
      expect(fAttempt3.data?.completed).toBe(true);
      expect(sweepAttempts).toBe(2);

      // Replay earlier PARTIAL confirmation AFTER job is closed -> returns completed=false and ZERO sweep attempts!
      const partialAfterFinal = await completeJob(
        operationContext(company, client, USER),
        partialConf.payload
      );
      expect(partialAfterFinal.error).toBeNull();
      expect(partialAfterFinal.data?.completed).toBe(false);
      expect(sweepAttempts).toBe(2);

      const receiptsAfter = await db
        .selectFrom("itemLedger")
        .select("id")
        .where("companyId", "=", company.companyId)
        .where("documentId", "=", f.jobId)
        .where("documentType", "=", "Job Receipt")
        .execute();
      expect(receiptsAfter).toHaveLength(2);
    } finally {
      spy.mockRestore();
    }
  });

  test("Zero-good Finish keeps job open when 1 piece is scrapped or in rework with sibling staged; closes once with 0 receipts when all pieces are scrapped", async ({
    db
  }) => {
    const company = await createCompany(db);
    const client = getTestServiceRoleClient();
    const f = await createPackoutFixture(company, {
      key: "s3-zerogood",
      quantity: 2,
      serialSource: true,
      sourceSpecs: [
        { serial: "ZG-1", cost: 20, bin: "staged" },
        { serial: "ZG-2", cost: 20, bin: "staged" }
      ]
    });

    // Fit ZG-1 and scrap it on the job while ZG-2 stays staged.
    const i1 = await issueSource(f, {
      sourceId: f.sources[0]!.id,
      outputId: f.units[0]!.id
    });
    expect(i1.error).toBeNull();
    const scrap1 = await invokePosting(
      handlesOf(company.ctx),
      "issue",
      {
        type: "jobOperationScrap",
        jobOperationId: f.operationId,
        trackedEntityId: f.units[0]!.id,
        pairingId: i1.data!.pairingId as string,
        quantity: 1,
        scrapReasonId: f.scrapReasonId
      },
      issueMaterial
    );
    expect(scrap1.error).toBeNull();

    // Zero-good Finish with 1 scrapped + 1 sibling remaining -> refused, job & op remain open, 0 receipts!
    const fin1 = await finishJobOperation(client, {
      jobOperationId: f.operationId,
      companyId: company.companyId,
      userId: USER
    });
    expect(fin1.error?.message).toBe(
      "Finish requires every planned pack-out unit to be logged or scrapped. Receive completed units from the job to leave the remaining work open."
    );
    const job1 = await db
      .selectFrom("job")
      .select("status")
      .where("id", "=", f.jobId)
      .executeTakeFirstOrThrow();
    expect(job1.status).toBe("In Progress");

    // Separate check: 1 rework + 1 sibling staged also stays open.
    const fRework = await createPackoutFixture(company, {
      key: "s3-rework",
      quantity: 2,
      serialSource: true,
      cutover: false,
      sourceSpecs: [
        { serial: "RW-1", cost: 20, bin: "staged" },
        { serial: "RW-2", cost: 20, bin: "staged" }
      ]
    });
    await db
      .insertInto("productionQuantity")
      .values({
        jobOperationId: fRework.operationId,
        type: "Rework",
        quantity: 1,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    const finRw = await finishJobOperation(client, {
      jobOperationId: fRework.operationId,
      companyId: company.companyId,
      userId: USER
    });
    expect(finRw.error?.message).toBe(
      "Finish requires every planned pack-out unit to be logged or scrapped. Receive completed units from the job to leave the remaining work open."
    );

    // Positive control: genuinely scrap the second piece too, then Finish -> closes once with 0 receipts!
    const i2 = await issueSource(f, {
      sourceId: f.sources[1]!.id,
      outputId: f.units[1]!.id
    });
    expect(i2.error).toBeNull();
    const scrap2 = await invokePosting(
      handlesOf(company.ctx),
      "issue",
      {
        type: "jobOperationScrap",
        jobOperationId: f.operationId,
        trackedEntityId: f.units[1]!.id,
        pairingId: i2.data!.pairingId as string,
        quantity: 1,
        scrapReasonId: f.scrapReasonId
      },
      issueMaterial
    );
    expect(scrap2.error).toBeNull();

    const finAllScrap = await finishJobOperation(client, {
      jobOperationId: f.operationId,
      companyId: company.companyId,
      userId: USER
    });
    expect(finAllScrap.error).toBeNull();

    const jobClosed = await db
      .selectFrom("job")
      .select(["status", "quantityReceivedToInventory"])
      .where("id", "=", f.jobId)
      .executeTakeFirstOrThrow();
    expect(jobClosed.status).toBe("Completed");
    expect(jobClosed.quantityReceivedToInventory).toBe(0);

    const receipts = await db
      .selectFrom("itemLedger")
      .select("id")
      .where("companyId", "=", company.companyId)
      .where("documentId", "=", f.jobId)
      .where("documentType", "=", "Job Receipt")
      .execute();
    expect(receipts).toHaveLength(0);
  });

  test("rejects terminal Outside Processing on save, routing edit and release while ordinary OP job works", async ({
    db
  }) => {
    const company = await createCompany(db);
    const client = getTestServiceRoleClient();
    const f = await createPackoutFixture(company, {
      key: "s3-op",
      quantity: 1,
      serialSource: true,
      sourceSpecs: []
    });

    // Adding a terminal Outside Processing operation to a marked method is refused.
    const addOp = await upsertMethodOperation(client, {
      makeMethodId: f.makeMethodId,
      order: 2,
      operationOrder: "After Previous",
      operationType: "Outside Processing",
      processId: f.processId,
      description: "Vendor Plating",
      setupTime: 0,
      laborTime: 0,
      machineTime: 0,
      companyId: company.companyId,
      createdBy: USER
    });
    expect(addOp.error?.message).toMatch(/Outside Processing/i);

    // Updating the existing terminal operation to Outside Processing is also refused.
    const updOp = await upsertMethodOperation(client, {
      id: f.methodOpId,
      makeMethodId: f.makeMethodId,
      order: 1,
      operationOrder: "After Previous",
      operationType: "Outside Processing",
      processId: f.processId,
      description: "Pack-out Station",
      setupTime: 0,
      laborTime: 0,
      machineTime: 0,
      updatedBy: USER
    });
    expect(updOp.error?.message).toMatch(/Outside Processing/i);

    // Ordinary unmarked job with terminal Outside Processing is allowed.
    await db
      .updateTable("methodMaterial")
      .set({ isSerialSource: false })
      .where("id", "=", f.methodMaterialId)
      .execute();
    const allowOp = await upsertMethodOperation(client, {
      id: f.methodOpId,
      makeMethodId: f.makeMethodId,
      order: 1,
      operationOrder: "After Previous",
      operationType: "Outside Processing",
      processId: f.processId,
      description: "Vendor Pack",
      setupTime: 0,
      laborTime: 0,
      machineTime: 0,
      updatedBy: USER
    });
    expect(allowOp.error).toBeNull();

    // Trying to re-enable isSerialSource while final op is Outside Processing is refused.
    const optInOp = await upsertMethodMaterial(client, {
      id: f.methodMaterialId,
      makeMethodId: f.makeMethodId,
      itemId: f.compItemId,
      itemType: "Part",
      methodType: "Pull from Inventory",
      sourcingType: "Specified",
      kit: false,
      quantity: 1,
      unitOfMeasureCode: "EA",
      order: 1,
      isSerialSource: true,
      updatedBy: USER
    });
    expect(optInOp.error?.message).toMatch(/Outside Processing/i);
  });
});

// ============================================================================
// Step 4 · Receipt preview, inspection binding and ERP Unscrap
// ============================================================================

describe("Step 4 · Receipt preview, inspection binding and ERP Unscrap", () => {
  test("rebind with same literal label invalidates stale preview, inspection Pass, measurement, destination-only change, and legacy confirmation shapes", async ({
    db
  }) => {
    const company = await createCompany(db);
    const client = getTestServiceRoleClient();
    const f = await createPackoutFixture(company, {
      key: "s4-rebind",
      quantity: 1,
      serialSource: true,
      sourceSpecs: [{ serial: "DUP-LBL", cost: 20, bin: "staged" }]
    });

    const srcA = f.sources[0]!;
    const outId = f.units[0]!.id;

    // 1. Fit A, capture receipt preview A.
    const iA = await issueSource(f, {
      sourceId: srcA.id,
      outputId: outId,
      attemptId: "att-s4-A"
    });
    expect(iA.error).toBeNull();
    const pairA = iA.data!.pairingId as string;

    const previewA = await buildReceiptConfirmation(company, f.jobId, [outId]);

    // Quantity-only & unit-ID-only public RPCs must refuse marked jobs.
    const qtyOnlyRpc = await client.rpc("complete_job_to_inventory", {
      p_job_id: f.jobId,
      p_quantity_complete: 1,
      p_company_id: company.companyId,
      p_user_id: USER
    });
    expect(qtyOnlyRpc.error?.message).toBe(
      "Paired pack-out jobs require a receipt preview with confirmed unit pairings and destination."
    );

    const unitOnlyRpc = await client.rpc(
      "complete_job_to_inventory_previewed",
      {
        p_job_id: f.jobId,
        p_quantity_complete: 1,
        p_company_id: company.companyId,
        p_user_id: USER,
        p_expected_unit_ids: [outId]
      }
    );
    expect(unitOnlyRpc.error?.message).toBe(
      "Paired pack-out jobs require a receipt preview with confirmed unit pairings and destination."
    );

    // Destination-only change with old preview must refuse!
    const wrongDest = await completeJob(
      operationContext(company, client, USER),
      {
        ...previewA.payload,
        storageUnitId: f.fgAltBinId
      }
    );
    expect(wrongDest.error?.message).toBe(
      "The receipt destination differs from the preview. Reopen the Complete dialog and confirm the destination."
    );

    // Create an inspection document + feature + lot for this operation.
    const inspDocId = `${company.prefix}-idoc-1`;
    const inspId = `${company.prefix}-insp-1`;
    const featId = `${company.prefix}-feat-1`;
    await seed(company, async (trx) => {
      await trx
        .insertInto("inspectionDocument")
        .values({
          id: inspDocId,
          partId: f.salesItemId,
          name: "Packout Check",
          status: "Active",
          version: 1,
          companyId: company.companyId,
          createdBy: USER
        })
        .execute();
      await trx
        .insertInto("inspectionFeature")
        .values({
          id: featId,
          inspectionDocumentId: inspDocId,
          label: "Label check",
          pageNumber: 1,
          type: "Checkbox",
          companyId: company.companyId,
          createdBy: USER
        })
        .execute();
      await trx
        .insertInto("inspection")
        .values({
          id: inspId,
          inspectionId: "INSP-1",
          inspectionDocumentId: inspDocId,
          sourceDocument: "Job Operation",
          sourceDocumentId: f.jobId,
          sourceDocumentLineId: f.operationId,
          itemId: f.salesItemId,
          lotSize: 1,
          sampleSize: 1,
          acceptanceNumber: 0,
          rejectionNumber: 1,
          samplingPlanType: "All",
          samplingStandard: "ANSI_Z1_4",
          status: "Pending",
          companyId: company.companyId,
          createdBy: USER
        })
        .execute();
      // A lot snapshots one sampling plan per feature, as lot creation does.
      await trx
        .insertInto("inspectionSamplingPlan")
        .values({
          inspectionId: inspId,
          inspectionFeatureId: featId,
          sampleSize: 1,
          acceptanceNumber: 0,
          rejectionNumber: 1,
          companyId: company.companyId,
          createdBy: USER
        })
        .execute();
    });

    // 2. Undo A and fit physical source B with the IDENTICAL literal label "DUP-LBL" on the SAME output!
    const undoA = await invokePosting(
      handlesOf(company.ctx),
      "issue",
      {
        type: "unconsumeTrackedEntities",
        materialId: f.jobMaterialId,
        parentTrackedEntityId: outId,
        pairingId: pairA,
        children: [{ trackedEntityId: srcA.id, quantity: 1 }]
      },
      issueMaterial
    );
    expect(undoA.error).toBeNull();

    // Stock B with same literal label "DUP-LBL" (different physical entity ID!).
    const srcBId = `${company.prefix}-srcB`;
    await seed(company, async (trx) => {
      await trx
        .insertInto("trackedEntity")
        .values({
          id: srcBId,
          readableId: "DUP-LBL",
          quantity: 1,
          status: "Available",
          sourceDocument: "Item",
          sourceDocumentId: f.compItemId,
          itemId: f.compItemId,
          companyId: company.companyId,
          createdBy: USER
        })
        .execute();
      await trx
        .insertInto("itemLedger")
        .values({
          itemId: f.compItemId,
          trackedEntityId: srcBId,
          quantity: 1,
          locationId: company.locationId,
          storageUnitId: f.stagedBinId,
          entryType: "Positive Adjmt.",
          companyId: company.companyId,
          createdBy: USER
        })
        .execute();
      await trx
        .insertInto("costLedger")
        .values({
          itemId: f.compItemId,
          trackedEntityId: srcBId,
          quantity: 1,
          remainingQuantity: 1,
          cost: 20,
          nominalCost: 20,
          costLedgerType: "Direct Cost",
          itemLedgerType: "Positive Adjmt.",
          postingDate: company.today,
          companyId: company.companyId
        })
        .execute();
    });

    const iB = await issueSource(f, {
      sourceId: srcBId,
      outputId: outId,
      attemptId: "att-s4-B"
    });
    expect(iB.error).toBeNull();
    const pairB = iB.data!.pairingId as string;
    expect(pairB).not.toBe(pairA);

    // 3. Delayed sample Pass, delayed measurement, delayed disposition, and delayed receipt for A ALL refuse!
    const staleSample = await upsertInspectionSample(db, {
      inspectionId: inspId,
      trackedEntityId: outId,
      expectedPairingId: pairA,
      status: "Passed",
      companyId: company.companyId,
      inspectedBy: USER
    });
    expect(staleSample.error?.message).toBe(
      "Confirm the fitted component and inspect the current unit before recording this result."
    );

    const staleDisp = await dispositionInspection(db, {
      id: inspId,
      decision: "Accept",
      companyId: company.companyId,
      dispositionedBy: USER,
      serialAcceptance: {
        acceptedUnitIds: [outId],
        failedUnitIds: [],
        pairings: { [outId]: pairA }
      }
    });
    expect(staleDisp.error?.message).toBe(
      "Confirm the fitted component and inspect the current unit before recording this result."
    );

    const staleRec = await completeJob(
      operationContext(company, client, USER),
      previewA.payload
    );
    expect(staleRec.error?.message).toBe(
      "The serials or destination available for this receipt changed. Reopen the Complete dialog and review the units."
    );

    // 4. Register sample for B, test stale measurement for A refused, valid measurement for B succeeds!
    const sampleB = await upsertInspectionSample(db, {
      inspectionId: inspId,
      trackedEntityId: outId,
      expectedPairingId: pairB,
      status: "Pending",
      companyId: company.companyId,
      inspectedBy: USER
    });
    expect(sampleB.error).toBeNull();

    const staleMeas = await upsertInspectionMeasurement(db, {
      inspectionId: inspId,
      sampleId: sampleB.data!.id,
      inspectionFeatureId: featId,
      expectedPairingId: pairA,
      passed: "true",
      companyId: company.companyId,
      userId: USER
    });
    expect(staleMeas.error?.message).toBe(
      "Confirm the fitted component and inspect the current unit before recording this result."
    );

    const validMeas = await upsertInspectionMeasurement(db, {
      inspectionId: inspId,
      sampleId: sampleB.data!.id,
      inspectionFeatureId: featId,
      expectedPairingId: pairB,
      passed: "true",
      companyId: company.companyId,
      userId: USER
    });
    expect(validMeas.error).toBeNull();

    // Undo of B is refused while post-pairing quality evidence exists!
    const undoBlockedByQuality = await invokePosting(
      handlesOf(company.ctx),
      "issue",
      {
        type: "unconsumeTrackedEntities",
        materialId: f.jobMaterialId,
        parentTrackedEntityId: outId,
        pairingId: pairB,
        children: [{ trackedEntityId: srcBId, quantity: 1 }]
      },
      issueMaterial
    );
    expect(undoBlockedByQuality.error?.message).toBe(
      "Quality has recorded an inspection for this unit. Clear its result before removing the component."
    );

    // 5. Held unit is excluded from receipt preview; once issue closes, fresh receipt for B succeeds!
    await holdUnits(company, true);
    await raiseIssueOnUnit(company, outId, 1);
    const heldPreview = await getJobReceiptPreview(
      db,
      f.jobId,
      company.companyId
    );
    expect(heldPreview?.tracking.trackedEntities[0]?.held).toBe(true);
    await db
      .updateTable("nonConformance")
      .set({ status: "Closed" })
      .where("companyId", "=", company.companyId)
      .execute();

    const freshB = await buildReceiptConfirmation(company, f.jobId, [outId]);
    expect(freshB.payload.expectedPairings?.[outId]).toBe(pairB);
    const recB = await completeJob(
      operationContext(company, client, USER),
      freshB.payload
    );
    expect(recB.error).toBeNull();
    expect(recB.data?.completed).toBe(true);
  });

  test("ERP Unscrap refuses pre-receipt job-scrapped output; positive control stock-scrapped received output unscraps once", async ({
    db
  }) => {
    const company = await createCompany(db);
    const client = getTestServiceRoleClient();
    const f = await createPackoutFixture(company, {
      key: "s4-unscrap",
      quantity: 2,
      serialSource: true,
      sourceSpecs: [
        { serial: "SCR-JOB", cost: 30, bin: "staged" },
        { serial: "SCR-STK", cost: 30, bin: "staged" }
      ]
    });

    // Piece 1: fit & scrap on job BEFORE receipt.
    const i1 = await issueSource(f, {
      sourceId: f.sources[0]!.id,
      outputId: f.units[0]!.id
    });
    expect(i1.error).toBeNull();
    const jobScrap = await invokePosting(
      handlesOf(company.ctx),
      "issue",
      {
        type: "jobOperationScrap",
        jobOperationId: f.operationId,
        trackedEntityId: f.units[0]!.id,
        pairingId: i1.data!.pairingId as string,
        quantity: 1,
        scrapReasonId: f.scrapReasonId
      },
      issueMaterial
    );
    expect(jobScrap.error).toBeNull();

    const ledgersBefore = await db
      .selectFrom("itemLedger")
      .select("id")
      .where("trackedEntityId", "=", f.units[0]!.id)
      .execute();

    // ERP Unscrap MUST refuse and leave status=Scrapped with zero adjustments/layers/journals!
    const badUnscrap = await invokePosting(
      handlesOf(company.ctx),
      "post-inventory-adjustment",
      {
        adjustmentType: "Unscrap",
        itemId: f.salesItemId,
        trackedEntityId: f.units[0]!.id,
        quantity: 1
      },
      postInventoryAdjustment
    );
    expect(badUnscrap.error?.message).toBe(
      "This unit was scrapped on its job without leaving stock, so there is nothing to restore. Only a unit scrapped from stock, or a component issued to a job and scrapped there, can be unscrapped."
    );

    const unit0After = await db
      .selectFrom("trackedEntity")
      .select("status")
      .where("id", "=", f.units[0]!.id)
      .executeTakeFirstOrThrow();
    expect(unit0After.status).toBe("Scrapped");

    const ledgersAfter = await db
      .selectFrom("itemLedger")
      .select("id")
      .where("trackedEntityId", "=", f.units[0]!.id)
      .execute();
    expect(ledgersAfter).toHaveLength(ledgersBefore.length);

    // Piece 2 (positive control): fit, receive into stock, scrap from stock, then Unscrap ONCE!
    const i2 = await issueSource(f, {
      sourceId: f.sources[1]!.id,
      outputId: f.units[1]!.id
    });
    expect(i2.error).toBeNull();
    await logUnitComplete(f, f.units[1]!.id);
    const conf2 = await buildReceiptConfirmation(company, f.jobId, [
      f.units[1]!.id
    ]);
    const rec2 = await completeJob(
      operationContext(company, client, USER),
      conf2.payload
    );
    expect(rec2.error).toBeNull();

    const stockScrap = await invokePosting(
      handlesOf(company.ctx),
      "post-inventory-adjustment",
      {
        adjustmentType: "Scrap",
        itemId: f.salesItemId,
        locationId: company.locationId,
        storageUnitId: f.fgBinId,
        trackedEntityId: f.units[1]!.id,
        quantity: 1,
        scrapReasonId: f.scrapReasonId
      },
      postInventoryAdjustment
    );
    expect(stockScrap.error).toBeNull();

    const goodUnscrap = await invokePosting(
      handlesOf(company.ctx),
      "post-inventory-adjustment",
      {
        adjustmentType: "Unscrap",
        itemId: f.salesItemId,
        trackedEntityId: f.units[1]!.id,
        quantity: 1
      },
      postInventoryAdjustment
    );
    expect(goodUnscrap.error).toBeNull();

    // Second Unscrap of the already-reversed scrap movement must refuse.
    const secondUnscrap = await invokePosting(
      handlesOf(company.ctx),
      "post-inventory-adjustment",
      {
        adjustmentType: "Unscrap",
        itemId: f.salesItemId,
        trackedEntityId: f.units[1]!.id,
        quantity: 1
      },
      postInventoryAdjustment
    );
    expect(secondUnscrap.error?.message).toBe(
      "Only scrapped tracked entities can be unscrapped"
    );
  });
});

// ============================================================================
// Step 5 · Paired valuation and pre-receipt undo
// ============================================================================

describe("Step 5 · Paired valuation and pre-receipt undo", () => {
  test("undo restores exact booked $40 and $0 issue values even after itemCost changes; Average and Standard controls preserved", async ({
    db
  }) => {
    const company = await createCompany(db);
    const f = await createPackoutFixture(company, {
      key: "s5-undo",
      quantity: 2,
      serialSource: true,
      costingMethod: "FIFO",
      sourceSpecs: [
        { serial: "UNDO-40", cost: 40, bin: "stock" },
        { serial: "UNDO-0", cost: 0, bin: "stock" }
      ],
      stagePicks: false
    });

    // 1. Issue $40 source, change itemCost to $22, then undo -> restores $40 layer and reverses $40 WIP!
    const i40 = await issueSource(f, {
      sourceId: f.sources[0]!.id,
      outputId: f.units[0]!.id
    });
    expect(i40.error).toBeNull();
    expect((await glBalanceByAccount(company)).wip).toBeCloseTo(40, 2);

    await db
      .updateTable("itemCost")
      .set({ unitCost: 22 })
      .where("itemId", "=", f.compItemId)
      .where("companyId", "=", company.companyId)
      .execute();

    const undo40 = await invokePosting(
      handlesOf(company.ctx),
      "issue",
      {
        type: "unconsumeTrackedEntities",
        materialId: f.jobMaterialId,
        parentTrackedEntityId: f.units[0]!.id,
        pairingId: i40.data!.pairingId as string,
        children: [{ trackedEntityId: f.sources[0]!.id, quantity: 1 }]
      },
      issueMaterial
    );
    expect(undo40.error).toBeNull();
    expect((await glBalanceByAccount(company)).wip).toBeCloseTo(0, 2);

    const restored40 = await db
      .selectFrom("costLedger")
      .select(["quantity", "cost", "itemLedgerType"])
      .where("companyId", "=", company.companyId)
      .where("trackedEntityId", "=", f.sources[0]!.id)
      .where("itemLedgerType", "=", "Consumption")
      .where("quantity", ">", 0)
      .executeTakeFirstOrThrow();
    expect(restored40).toMatchObject({
      quantity: 1,
      cost: 40
    });

    // 2. Issue booked $0 source while itemCost is $35, then undo -> restores $0 layer and $0 WIP!
    await db
      .updateTable("itemCost")
      .set({ unitCost: 35 })
      .where("itemId", "=", f.compItemId)
      .where("companyId", "=", company.companyId)
      .execute();

    const i0 = await issueSource(f, {
      sourceId: f.sources[1]!.id,
      outputId: f.units[1]!.id
    });
    expect(i0.error).toBeNull();
    expect((await glBalanceByAccount(company)).wip).toBeCloseTo(0, 2);

    const undo0 = await invokePosting(
      handlesOf(company.ctx),
      "issue",
      {
        type: "unconsumeTrackedEntities",
        materialId: f.jobMaterialId,
        parentTrackedEntityId: f.units[1]!.id,
        pairingId: i0.data!.pairingId as string,
        children: [{ trackedEntityId: f.sources[1]!.id, quantity: 1 }]
      },
      issueMaterial
    );
    expect(undo0.error).toBeNull();
    expect((await glBalanceByAccount(company)).wip).toBeCloseTo(0, 2);

    const restored0 = await db
      .selectFrom("costLedger")
      .select(["quantity", "cost"])
      .where("companyId", "=", company.companyId)
      .where("trackedEntityId", "=", f.sources[1]!.id)
      .where("itemLedgerType", "=", "Consumption")
      .where("quantity", ">", 0)
      .executeTakeFirstOrThrow();
    expect(restored0).toMatchObject({
      quantity: 1,
      cost: 0
    });

    // 3. Average and Standard costing controls preserve existing policies on paired receipt.
    for (const method of ["Average", "Standard"] as const) {
      const fPolicy = await createPackoutFixture(company, {
        key: `s5-${method.toLowerCase()}`,
        quantity: 1,
        serialSource: true,
        costingMethod: method,
        cutover: false,
        sourceSpecs: [{ serial: `${method}-1`, cost: 50, bin: "stock" }],
        stagePicks: false
      });
      await db
        .updateTable("itemCost")
        .set({ unitCost: 50 })
        .where("itemId", "=", fPolicy.salesItemId)
        .where("companyId", "=", company.companyId)
        .execute();
      const iss = await issueSource(fPolicy, {
        sourceId: fPolicy.sources[0]!.id,
        outputId: fPolicy.units[0]!.id
      });
      expect(iss.error).toBeNull();
      const conf = await buildReceiptConfirmation(company, fPolicy.jobId, [
        fPolicy.units[0]!.id
      ]);
      const rec = await completeJob(
        operationContext(company, getTestServiceRoleClient(), USER),
        conf.payload
      );
      expect(rec.error).toBeNull();
      expect(rec.data?.completed).toBe(true);
    }
  });
});

// ============================================================================
// Step 6 · Stock shipment selection and traveler lookup
// ============================================================================

describe("Step 6 · Stock shipment selection and traveler lookup", () => {
  test("preserves literal labels (' X ' vs 'X'), resolves active pair only without a 3rd match, reverts ambiguity after manual-label undo, and rejects unreceived/foreign/already-shipped units", async ({
    db
  }) => {
    const company = await createCompany(db);
    const client = getTestServiceRoleClient();
    const f = await createPackoutFixture(company, {
      key: "s6-ship",
      quantity: 2,
      serialSource: true,
      sourceSpecs: [
        { serial: " X ", cost: 30, bin: "staged" },
        { serial: "X", cost: 30, bin: "staged" }
      ]
    });

    // 1. Fit literal " X " and "X" into outputs 0 and 1.
    const iSpace = await issueSource(f, {
      sourceId: f.sources[0]!.id,
      outputId: f.units[0]!.id
    });
    expect(iSpace.error).toBeNull();
    expect(iSpace.data!.readableId).toBe(" X ");

    const iPlain = await issueSource(f, {
      sourceId: f.sources[1]!.id,
      outputId: f.units[1]!.id
    });
    expect(iPlain.error).toBeNull();
    expect(iPlain.data!.readableId).toBe("X");

    // 2. Traveler lookup: plain " X " resolves to the active output because exact pair proves it!
    const foundPaired = await findTrackedEntityByCode(client, {
      companyId: company.companyId,
      code: " X "
    });
    expect(foundPaired.kind).toBe("found");
    if (foundPaired.kind === "found") {
      expect(foundPaired.entity.id).toBe(f.units[0]!.id);
    }

    // Exact entity ID lookup still resolves directly.
    const foundById = await findTrackedEntityByCode(client, {
      companyId: company.companyId,
      code: f.sources[0]!.id
    });
    expect(foundById.kind).toBe("found");
    if (foundById.kind === "found") {
      expect(foundById.entity.id).toBe(f.sources[0]!.id);
    }

    // Adding an unrelated 3rd exact match for " X " makes plain lookup ambiguous!
    const thirdId = `${company.prefix}-third-x`;
    await seed(company, async (trx) => {
      await trx
        .insertInto("trackedEntity")
        .values({
          id: thirdId,
          readableId: " X ",
          quantity: 1,
          status: "Available",
          sourceDocument: "Item",
          sourceDocumentId: company.partId,
          itemId: company.partId,
          companyId: company.companyId,
          createdBy: USER
        })
        .execute();
    });
    const foundAmbig3 = await findTrackedEntityByCode(client, {
      companyId: company.companyId,
      code: " X "
    });
    expect(foundAmbig3.kind).toBe("ambiguous");

    // Remove the 3rd match, then test undo with preserved matching manual label -> ambiguous again!
    await db.deleteFrom("trackedEntity").where("id", "=", thirdId).execute();
    await db
      .updateTable("jobUnitPairing")
      .set({ assignedSerial: false })
      .where("id", "=", iPlain.data!.pairingId as string)
      .execute();
    const undoPlain = await invokePosting(
      handlesOf(company.ctx),
      "issue",
      {
        type: "unconsumeTrackedEntities",
        materialId: f.jobMaterialId,
        parentTrackedEntityId: f.units[1]!.id,
        pairingId: iPlain.data!.pairingId as string,
        children: [{ trackedEntityId: f.sources[1]!.id, quantity: 1 }]
      },
      issueMaterial
    );
    expect(undoPlain.error).toBeNull();
    const ambigAfterUndo = await findTrackedEntityByCode(client, {
      companyId: company.companyId,
      code: "X"
    });
    expect(ambigAfterUndo.kind).toBe("ambiguous");

    // 3. Reject unreceived unit, foreign unit, and already-shipped unit on stock shipment!
    const soId = `${company.prefix}-so-guard`;
    const soLineId = `${company.prefix}-sol-guard`;
    const shpId = `${company.prefix}-shp-guard`;
    const shpLineId = `${company.prefix}-shpl-guard`;
    await seed(company, async (trx) => {
      await trx
        .insertInto("salesOrder")
        .values({
          id: soId,
          salesOrderId: "SO-GUARD",
          customerId: company.customerId,
          currencyCode: "USD",
          exchangeRate: 1,
          status: "To Ship and Invoice",
          companyId: company.companyId,
          createdBy: USER
        })
        .execute();
      await trx
        .insertInto("salesOrderLine")
        .values({
          id: soLineId,
          salesOrderId: soId,
          salesOrderLineType: "Part",
          itemId: f.salesItemId,
          saleQuantity: 1,
          unitPrice: 100,
          unitOfMeasureCode: "EA",
          locationId: company.locationId,
          companyId: company.companyId,
          createdBy: USER
        })
        .execute();
      await trx
        .insertInto("shipment")
        .values({
          id: shpId,
          shipmentId: "SHP-GUARD",
          sourceDocument: "Sales Order",
          sourceDocumentId: soId,
          sourceDocumentReadableId: "SO-GUARD",
          customerId: company.customerId,
          locationId: company.locationId,
          status: "Draft",
          companyId: company.companyId,
          createdBy: USER
        })
        .execute();
      await trx
        .insertInto("shipmentLine")
        .values({
          id: shpLineId,
          shipmentId: shpId,
          lineId: soLineId,
          itemId: f.salesItemId,
          shippedQuantity: 1,
          orderQuantity: 1,
          unitOfMeasure: "EA",
          unitPrice: 100,
          requiresSerialTracking: true,
          locationId: company.locationId,
          companyId: company.companyId,
          createdBy: USER
        })
        .execute();
    });

    // Unreceived unit refused.
    await expect(
      assignShipmentSerial(db, {
        companyId: company.companyId,
        shipmentId: shpId,
        shipmentLineId: shpLineId,
        trackedEntityId: f.units[0]!.id,
        index: 0
      })
    ).rejects.toThrow();

    // Foreign-company unit refused.
    const foreign = await createCompany(db);
    const foreignUnitId = `${foreign.prefix}-foreign-u`;
    await seed(foreign, async (trx) => {
      await trx
        .insertInto("trackedEntity")
        .values({
          id: foreignUnitId,
          readableId: "FOREIGN-1",
          quantity: 1,
          status: "Available",
          sourceDocument: "Item",
          sourceDocumentId: foreign.partId,
          itemId: foreign.partId,
          companyId: foreign.companyId,
          createdBy: USER
        })
        .execute();
    });
    await expect(
      assignShipmentSerial(db, {
        companyId: company.companyId,
        shipmentId: shpId,
        shipmentLineId: shpLineId,
        trackedEntityId: foreignUnitId,
        index: 0
      })
    ).rejects.toThrow();

    // Receive " X ", ship it cleanly, verify reopened literal label, then reject assigning already-shipped unit.
    await logUnitComplete(f, f.units[0]!.id);
    const conf = await buildReceiptConfirmation(company, f.jobId, [
      f.units[0]!.id
    ]);
    const rec = await completeJob(
      operationContext(company, client, USER),
      conf.payload
    );
    expect(rec.error).toBeNull();

    const shipped = await createAndPostStockShipment(
      f,
      f.units[0]!.id,
      "s6-space"
    );
    const reopened = await getShipmentTracking(
      client,
      shipped.shipmentId,
      company.companyId
    );
    expect(reopened.error).toBeNull();
    expect(reopened.data?.[0]?.readableId).toBe(" X ");
    expect(reopened.data?.[0]?.id).toBe(f.units[0]!.id);

    // Already-shipped unit refused on the draft guard shipment.
    await expect(
      assignShipmentSerial(db, {
        companyId: company.companyId,
        shipmentId: shpId,
        shipmentLineId: shpLineId,
        trackedEntityId: f.units[0]!.id,
        index: 0
      })
    ).rejects.toThrow();
  });
});

// ============================================================================
// Holds, closure, valuation, recovery, numbering and guards
// ============================================================================

/** Backends waiting on `holder`, directly or behind another of its waiters:
 *  a second writer of the row queues behind the first. */
async function waitersOf(
  db: Awaited<ReturnType<typeof connectLocalTestDatabase>>,
  holder: number
) {
  const { rows } = await sql<{ count: number }>`
    SELECT count(*)::int AS count FROM pg_stat_activity a
    WHERE ${holder} = ANY(pg_blocking_pids(a.pid))
      OR EXISTS (
        SELECT 1 FROM unnest(pg_blocking_pids(a.pid)) AS b(pid)
        WHERE ${holder} = ANY(pg_blocking_pids(b.pid))
      )`.execute(db);
  return rows[0]!.count;
}

/** Starts `first`, then `second`, each once the one before waits on a lock
 *  another connection holds on the unit (or has answered without it), then
 *  lets them go: the first started is the first to take the unit. */
async function inTurnBehindUnitLock<A, B>(
  connect: () => Promise<Awaited<ReturnType<typeof connectLocalTestDatabase>>>,
  monitor: Awaited<ReturnType<typeof connectLocalTestDatabase>>,
  unitId: string,
  first: () => Promise<A>,
  second: () => Promise<B>
): Promise<[A, B]> {
  const holder = await connect();
  const holderPid = await backendPid(holder);
  let a!: Promise<A>;
  let b!: Promise<B>;
  let aDone = false;
  let bDone = false;
  await holder.transaction().execute(async (trx) => {
    await sql`SELECT 1 FROM "trackedEntity" WHERE id = ${unitId} FOR UPDATE`.execute(
      trx
    );
    a = first().finally(() => {
      aDone = true;
    });
    await vi.waitUntil(
      async () => aDone || (await waitersOf(monitor, holderPid)) >= 1,
      { timeout: 15_000, interval: 20 }
    );
    expect(aDone).toBe(false);
    b = second().finally(() => {
      bDone = true;
    });
    await vi.waitUntil(
      async () => bDone || (await waitersOf(monitor, holderPid)) >= 2,
      { timeout: 15_000, interval: 20 }
    );
  });
  return Promise.all([a, b]);
}

async function jobReceipts(f: { company: Company; jobId: string }) {
  return f.company.db
    .selectFrom("itemLedger")
    .select(["trackedEntityId", "quantity"])
    .where("companyId", "=", f.company.companyId)
    .where("documentId", "=", f.jobId)
    .where("documentType", "=", "Job Receipt")
    .orderBy("trackedEntityId", "asc")
    .execute();
}

async function jobState(f: { company: Company; jobId: string }) {
  return f.company.db
    .selectFrom("job")
    .select(["status", "quantityReceivedToInventory"])
    .where("id", "=", f.jobId)
    .where("companyId", "=", f.company.companyId)
    .executeTakeFirstOrThrow();
}

/** A pack-out job of one fitted unit, logged and received into stock. */
async function receivedPackedUnit(company: Company, key: string) {
  const f = await createPackoutFixture(company, {
    key,
    quantity: 1,
    sourceSpecs: [{ serial: `${key.toUpperCase()}-1`, cost: 30, bin: "staged" }]
  });
  const issued = await issueSource(f, {
    sourceId: f.sources[0]!.id,
    outputId: f.units[0]!.id
  });
  expect(issued.error).toBeNull();
  await logUnitComplete(f, f.units[0]!.id);
  expect((await jobState(f)).status).toBe("Completed");
  return f;
}

describe("Holds, closure, valuation, recovery, numbering and guards", () => {
  // A hold raised while a shipment posts is read under the posting's lock on
  // the unit: the unit does not leave.
  test("a unit put on hold while its shipment posts is not shipped, and nothing is booked", async ({
    db,
    connect
  }) => {
    const company = await createCompany(db);
    const f = await receivedPackedUnit(company, "hold-ship");
    const unitId = f.units[0]!.id;
    const shipment = await draftStockShipment(f, unitId, "hold-ship");
    await holdUnits(company, true);
    const issueId = `${company.prefix}-ship-ncr`;
    await seed(company, async (trx) => {
      await trx
        .insertInto("nonConformanceType")
        .values({
          id: `${issueId}-type`,
          name: "Dented case",
          companyId: company.companyId,
          createdBy: USER
        })
        .execute();
      await trx
        .insertInto("nonConformance")
        .values({
          id: issueId,
          nonConformanceId: "NCR-SHIP",
          name: "Dented case",
          source: "Internal",
          locationId: company.locationId,
          nonConformanceTypeId: `${issueId}-type`,
          openDate: "2026-12-10",
          companyId: company.companyId,
          createdBy: USER
        })
        .execute();
    });
    const journalsBefore = await db
      .selectFrom("journal")
      .select("id")
      .where("companyId", "=", company.companyId)
      .execute();

    // The issue is linked to the unit but not committed when the posting
    // starts: the posting must wait for it and then read the hold.
    const [linker, poster] = await Promise.all([connect(), connect()]);
    const [linkerPid, posterPid] = await Promise.all([
      backendPid(linker),
      backendPid(poster)
    ]);
    let finished = false;
    let posting!: ReturnType<typeof postStockShipment>;
    await linker.transaction().execute(async (trx) => {
      await trx
        .insertInto("nonConformanceTrackedEntity")
        .values({
          nonConformanceId: issueId,
          trackedEntityId: unitId,
          companyId: company.companyId,
          createdBy: USER
        })
        .execute();
      posting = postStockShipment(f, shipment.shipmentId, poster).finally(
        () => {
          finished = true;
        }
      );
      await waitUntilBlocked(db, linkerPid, posterPid, () => finished);
    });

    const posted = await posting;
    expect(posted.error?.message).toMatch(/on quality hold/);
    const shipped = await db
      .selectFrom("itemLedger")
      .select("id")
      .where("companyId", "=", company.companyId)
      .where("trackedEntityId", "=", unitId)
      .where("documentType", "=", "Sales Shipment")
      .execute();
    expect(shipped).toEqual([]);
    const journalsAfter = await db
      .selectFrom("journal")
      .select("id")
      .where("companyId", "=", company.companyId)
      .execute();
    expect(journalsAfter).toHaveLength(journalsBefore.length);
    const unit = await db
      .selectFrom("trackedEntity")
      .select("status")
      .where("id", "=", unitId)
      .executeTakeFirstOrThrow();
    expect(unit.status).toBe("Available");
  });

  // Units are counted, not quantities: one received in the ERP without a log
  // and one logged in MES are two finished units.
  test("a unit received without a log and its sibling logged complete close the job, each received once", async ({
    db
  }) => {
    const company = await createCompany(db);
    const client = getTestServiceRoleClient();
    const f = await createPackoutFixture(company, {
      key: "close-distinct",
      quantity: 2,
      sourceSpecs: [
        { serial: "CD-1", cost: 30, bin: "staged" },
        { serial: "CD-2", cost: 20, bin: "staged" }
      ]
    });
    for (const [i, source] of f.sources.entries()) {
      const issued = await issueSource(f, {
        sourceId: source.id,
        outputId: f.units[i]!.id
      });
      expect(issued.error).toBeNull();
    }
    const first = await buildReceiptConfirmation(company, f.jobId, [
      f.units[0]!.id
    ]);
    const received = await completeJob(
      operationContext(company, client, USER),
      first.payload
    );
    expect(received.error).toBeNull();
    expect(received.data?.completed).toBe(false);

    await logUnitComplete(f, f.units[1]!.id);

    expect(await jobState(f)).toEqual({
      status: "Completed",
      quantityReceivedToInventory: 2
    });
    expect(await jobReceipts(f)).toEqual(
      [f.units[0]!.id, f.units[1]!.id]
        .sort()
        .map((trackedEntityId) => ({ trackedEntityId, quantity: 1 }))
    );
  });

  test("Finish counts a unit both logged and received once, and refuses while its sibling is unfinished", async ({
    db
  }) => {
    const company = await createCompany(db);
    const client = getTestServiceRoleClient();
    const f = await createPackoutFixture(company, {
      key: "close-overlap",
      quantity: 2,
      sourceSpecs: [
        { serial: "CO-1", cost: 30, bin: "staged" },
        { serial: "CO-2", cost: 20, bin: "staged" }
      ]
    });
    for (const [i, source] of f.sources.entries()) {
      const issued = await issueSource(f, {
        sourceId: source.id,
        outputId: f.units[i]!.id
      });
      expect(issued.error).toBeNull();
    }
    await logUnitComplete(f, f.units[0]!.id);
    const first = await buildReceiptConfirmation(company, f.jobId, [
      f.units[0]!.id
    ]);
    expect(
      (
        await completeJob(
          operationContext(company, client, USER),
          first.payload
        )
      ).error
    ).toBeNull();

    const finish = await finishJobOperation(client, {
      jobOperationId: f.operationId,
      companyId: company.companyId,
      userId: USER
    });
    expect(finish.error?.message).toBe(
      "Finish requires every planned pack-out unit to be logged or scrapped. Receive completed units from the job to leave the remaining work open."
    );
    expect(await jobState(f)).toEqual({
      status: "In Progress",
      quantityReceivedToInventory: 1
    });

    await logUnitComplete(f, f.units[1]!.id);
    expect((await jobState(f)).status).toBe("Completed");
    expect(await jobReceipts(f)).toHaveLength(2);
  });

  // Worked example: $40 in unit 1 and $22 in unit 2. Receiving unit 2 alone
  // books its own $22; the $40 stays in WIP for unit 1.
  test("receiving the second unit alone books its own component cost and leaves the first in WIP", async ({
    db
  }) => {
    const company = await createCompany(db);
    const client = getTestServiceRoleClient();
    const f = await createPackoutFixture(company, {
      key: "pick-second",
      quantity: 2,
      sourceSpecs: [
        { serial: "PS-40", cost: 40, bin: "staged" },
        { serial: "PS-22", cost: 22, bin: "staged" }
      ]
    });
    for (const [i, source] of f.sources.entries()) {
      const issued = await issueSource(f, {
        sourceId: source.id,
        outputId: f.units[i]!.id
      });
      expect(issued.error).toBeNull();
    }
    const second = await buildReceiptConfirmation(company, f.jobId, [
      f.units[1]!.id
    ]);
    expect(second.chosen.map((unit) => unit.readableId)).toEqual(["PS-22"]);
    const received = await completeJob(
      operationContext(company, client, USER),
      second.payload
    );
    expect(received.error).toBeNull();

    const layer = await db
      .selectFrom("costLedger")
      .select(["quantity", "cost"])
      .where("companyId", "=", company.companyId)
      .where("trackedEntityId", "=", f.units[1]!.id)
      .where("itemLedgerType", "=", "Output")
      .execute();
    expect(layer).toEqual([{ quantity: 1, cost: 22 }]);
    const gl = await glBalanceByAccount(company);
    expect(gl.wip).toBeCloseTo(40, 2);
    expect(gl.finishedGoods).toBeCloseTo(22, 2);
  });

  // The base policy for an unmarked job: no repricing without WIP, and none
  // when stock after the receipt is not positive.
  test("an ordinary Average job's receipt leaves the unit cost alone at zero WIP and when stock stays negative", async ({
    db
  }) => {
    const company = await createCompany(db);
    const client = getTestServiceRoleClient();
    const receiveOrdinary = async (
      f: Awaited<ReturnType<typeof createPackoutFixture>>
    ) => {
      const preview = await getJobReceiptPreview(
        db,
        f.jobId,
        company.companyId
      );
      const tracked = getTrackedReceiptQuantity(preview!);
      const confirmation = getReceiptConfirmation(
        preview!,
        tracked?.choice.mode === "serials" ? tracked.choice.serials : undefined
      );
      const done = await completeJob(operationContext(company, client, USER), {
        jobId: f.jobId,
        quantityComplete: 1,
        ...(confirmation ?? {})
      });
      expect(done.error).toBeNull();
    };
    const unitCostOf = async (itemId: string) =>
      Number(
        (
          await db
            .selectFrom("itemCost")
            .select("unitCost")
            .where("itemId", "=", itemId)
            .where("companyId", "=", company.companyId)
            .executeTakeFirstOrThrow()
        ).unitCost
      );
    const stockAt = async (itemId: string, quantity: number) => {
      await seed(company, async (trx) => {
        await trx
          .updateTable("itemCost")
          .set({ unitCost: 50 })
          .where("itemId", "=", itemId)
          .where("companyId", "=", company.companyId)
          .execute();
        await trx
          .insertInto("itemLedger")
          .values({
            entryType: quantity > 0 ? "Positive Adjmt." : "Negative Adjmt.",
            itemId,
            quantity,
            locationId: company.locationId,
            postingDate: "2026-12-01",
            companyId: company.companyId
          })
          .execute();
      });
    };

    // Zero WIP: one in stock at $50, a job with nothing issued.
    const idle = await createPackoutFixture(company, {
      key: "avg-zero",
      quantity: 1,
      serialSource: false,
      costingMethod: "Average",
      sourceSpecs: [],
      stagePicks: false
    });
    await stockAt(idle.salesItemId, 1);
    await receiveOrdinary(idle);
    expect(await unitCostOf(idle.salesItemId)).toBe(50);

    // Negative stock: -2 at $50, a job with $40 issued. After the receipt
    // stock is -1, so the cost stays $50.
    const short = await createPackoutFixture(company, {
      key: "avg-negative",
      quantity: 1,
      serialSource: false,
      cutover: false,
      costingMethod: "Average",
      sourceSpecs: [{ serial: "AVN-40", cost: 40, bin: "stock" }],
      stagePicks: false
    });
    await stockAt(short.salesItemId, -2);
    const issued = await issueSource(short, {
      sourceId: short.sources[0]!.id,
      outputId: short.units[0]!.id
    });
    expect(issued.error).toBeNull();
    await receiveOrdinary(short);
    expect(await unitCostOf(short.salesItemId)).toBe(50);
  });

  // Accounting has no rule yet for splitting cost shared by every unit, so a
  // receipt that would have to split it is refused whole.
  test("a partial receipt that would split shared WIP is refused and books nothing; receiving every unit together goes through", async ({
    db
  }) => {
    const company = await createCompany(db);
    const client = getTestServiceRoleClient();
    const f = await createPackoutFixture(company, {
      key: "shared-wip",
      quantity: 2,
      withCarton: true,
      sourceSpecs: [
        { serial: "SW-1", cost: 30, bin: "staged" },
        { serial: "SW-2", cost: 20, bin: "staged" }
      ]
    });
    // $5 a carton, issued to the operation rather than to one unit.
    await seed(company, async (trx) => {
      await trx
        .updateTable("costLedger")
        .set({ cost: 20, nominalCost: 20 })
        .where("companyId", "=", company.companyId)
        .where("itemId", "=", f.cartonItemId)
        .where("itemLedgerType", "=", "Positive Adjmt.")
        .execute();
    });
    for (const [i, source] of f.sources.entries()) {
      const issued = await issueSource(f, {
        sourceId: source.id,
        outputId: f.units[i]!.id
      });
      expect(issued.error).toBeNull();
    }
    const carton = await invokePosting(
      handlesOf(company.ctx),
      "issue",
      {
        type: "partToOperation",
        id: f.operationId,
        itemId: f.cartonItemId,
        materialId: f.cartonMaterialId,
        quantity: 1,
        adjustmentType: "Negative Adjmt."
      },
      issueMaterial
    );
    expect(carton.error).toBeNull();

    const before = {
      gl: await glBalanceByAccount(company),
      layers: await db
        .selectFrom("costLedger")
        .select("id")
        .where("companyId", "=", company.companyId)
        .execute(),
      staged: await db
        .selectFrom("itemLedger")
        .select(["itemId", sql<number>`SUM(quantity)::float8`.as("qty")])
        .where("companyId", "=", company.companyId)
        .where("storageUnitId", "=", f.stagedBinId)
        .groupBy("itemId")
        .orderBy("itemId")
        .execute(),
      picks: await db
        .selectFrom("pickingListLine")
        .select(["id", "quantityPicked"])
        .where("companyId", "=", company.companyId)
        .execute()
    };

    const partial = await buildReceiptConfirmation(company, f.jobId, [
      f.units[0]!.id
    ]);
    const refused = await completeJob(
      operationContext(company, client, USER),
      partial.payload
    );
    expect(refused.error?.message).toMatch(/shared cost in WIP/);
    expect(await jobReceipts(f)).toEqual([]);
    expect(await jobState(f)).toEqual({
      status: "In Progress",
      quantityReceivedToInventory: 0
    });
    expect({
      gl: await glBalanceByAccount(company),
      layers: await db
        .selectFrom("costLedger")
        .select("id")
        .where("companyId", "=", company.companyId)
        .execute(),
      staged: await db
        .selectFrom("itemLedger")
        .select(["itemId", sql<number>`SUM(quantity)::float8`.as("qty")])
        .where("companyId", "=", company.companyId)
        .where("storageUnitId", "=", f.stagedBinId)
        .groupBy("itemId")
        .orderBy("itemId")
        .execute(),
      picks: await db
        .selectFrom("pickingListLine")
        .select(["id", "quantityPicked"])
        .where("companyId", "=", company.companyId)
        .execute()
    }).toEqual(before);

    const all = await buildReceiptConfirmation(company, f.jobId);
    const together = await completeJob(
      operationContext(company, client, USER),
      all.payload
    );
    expect(together.error).toBeNull();
    expect(together.data?.completed).toBe(true);
    expect(await jobReceipts(f)).toHaveLength(2);
  });

  test("a component scrapped on an ordinary job and on a pack-out job is recovered into stock by Unscrap", async ({
    db
  }) => {
    const company = await createCompany(db);
    for (const serialSource of [false, true]) {
      const key = serialSource ? "rec-packed" : "rec-ordinary";
      const f = await createPackoutFixture(company, {
        key,
        quantity: 2,
        serialSource,
        cutover: !serialSource,
        sourceSpecs: [
          { serial: `${key.toUpperCase()}-1`, cost: 25, bin: "staged" }
        ]
      });
      const issued = await issueSource(f, {
        sourceId: f.sources[0]!.id,
        outputId: f.units[0]!.id
      });
      expect(issued.error).toBeNull();
      const scrapped = await invokePosting(
        handlesOf(company.ctx),
        "issue",
        {
          type: "scrapTrackedEntity",
          trackedEntityId: f.sources[0]!.id,
          materialId: f.jobMaterialId,
          parentTrackedEntityId: f.units[0]!.id,
          scrapReasonId: f.scrapReasonId,
          ...(serialSource
            ? { pairingId: issued.data!.pairingId as string }
            : {})
        },
        issueMaterial
      );
      expect(scrapped.error).toBeNull();

      // The clerk's form names the unit only, not where it goes.
      const recovered = await invokePosting(
        handlesOf(company.ctx),
        "post-inventory-adjustment",
        {
          adjustmentType: "Unscrap",
          itemId: f.compItemId,
          trackedEntityId: f.sources[0]!.id,
          quantity: 1
        },
        postInventoryAdjustment
      );
      expect(recovered.error).toBeNull();
      const restored = await db
        .selectFrom("itemLedger as l")
        .innerJoin("costLedger as c", (join) =>
          join
            .onRef("c.documentId", "=", "l.id")
            .onRef("c.companyId", "=", "l.companyId")
        )
        .select([
          "l.locationId",
          "l.storageUnitId",
          "l.quantity",
          "c.cost",
          "c.quantity as costQuantity"
        ])
        .where("l.companyId", "=", company.companyId)
        .where("l.trackedEntityId", "=", f.sources[0]!.id)
        .where("l.documentType", "=", "Scrap")
        .where("l.quantity", ">", 0)
        .execute();
      // Back in the bin the issue took it from, at the $25 it was issued at.
      expect(
        restored.map((row) => ({
          ...row,
          quantity: Number(row.quantity),
          cost: Number(row.cost),
          costQuantity: Number(row.costQuantity)
        }))
      ).toEqual([
        {
          locationId: company.locationId,
          storageUnitId: f.stagedBinId,
          quantity: 1,
          cost: 25,
          costQuantity: 1
        }
      ]);

      // In stock again, it is issued like any other, here to the next unit.
      const reissued = await issueSource(f, {
        sourceId: f.sources[0]!.id,
        outputId: f.units[1]!.id
      });
      expect(reissued.error).toBeNull();
      const component = await db
        .selectFrom("trackedEntity")
        .select("status")
        .where("id", "=", f.sources[0]!.id)
        .executeTakeFirstOrThrow();
      expect(component.status).toBe("Consumed");
    }
  });

  test("a component issued at $0 is unscrapped at $0, whatever it costs today", async ({
    db
  }) => {
    const company = await createCompany(db);
    for (const serialSource of [false, true]) {
      const key = serialSource ? "zero-packed" : "zero-ordinary";
      const f = await createPackoutFixture(company, {
        key,
        quantity: 1,
        serialSource,
        cutover: !serialSource,
        sourceSpecs: [
          { serial: `${key.toUpperCase()}-1`, cost: 0, bin: "staged" }
        ]
      });
      const issued = await issueSource(f, {
        sourceId: f.sources[0]!.id,
        outputId: f.units[0]!.id
      });
      expect(issued.error).toBeNull();
      // What the issue booked for the unit: a $0 row it keeps.
      const issueCost = await db
        .selectFrom("costLedger")
        .select(["id", "cost", "quantity"])
        .where("companyId", "=", company.companyId)
        .where("trackedEntityId", "=", f.sources[0]!.id)
        .where("itemLedgerType", "=", "Consumption")
        .execute();
      expect(
        issueCost.map((row) => [Number(row.cost), Number(row.quantity)])
      ).toEqual([[0, -1]]);
      if (serialSource) {
        const pairing = await db
          .selectFrom("jobUnitPairing")
          .select(["bookedIssueCost", "bookedCostLedgerId"])
          .where("id", "=", issued.data!.pairingId as string)
          .executeTakeFirstOrThrow();
        expect({
          ...pairing,
          bookedIssueCost: Number(pairing.bookedIssueCost)
        }).toEqual({
          bookedIssueCost: 0,
          bookedCostLedgerId: issueCost[0]!.id
        });
      }
      const scrapped = await invokePosting(
        handlesOf(company.ctx),
        "issue",
        {
          type: "scrapTrackedEntity",
          trackedEntityId: f.sources[0]!.id,
          materialId: f.jobMaterialId,
          parentTrackedEntityId: f.units[0]!.id,
          scrapReasonId: f.scrapReasonId,
          ...(serialSource
            ? { pairingId: issued.data!.pairingId as string }
            : {})
        },
        issueMaterial
      );
      expect(scrapped.error).toBeNull();
      await seed(company, (trx) =>
        trx
          .updateTable("itemCost")
          .set({ unitCost: 22 })
          .where("itemId", "=", f.compItemId)
          .where("companyId", "=", company.companyId)
          .execute()
      );

      const recovered = await invokePosting(
        handlesOf(company.ctx),
        "post-inventory-adjustment",
        {
          adjustmentType: "Unscrap",
          itemId: f.compItemId,
          trackedEntityId: f.sources[0]!.id,
          quantity: 1
        },
        postInventoryAdjustment
      );
      expect(recovered.error).toBeNull();
      const restored = await db
        .selectFrom("itemLedger as l")
        .leftJoin("costLedger as c", (join) =>
          join
            .onRef("c.documentId", "=", "l.id")
            .onRef("c.companyId", "=", "l.companyId")
        )
        .select(["l.storageUnitId", "l.quantity", "c.cost"])
        .where("l.companyId", "=", company.companyId)
        .where("l.trackedEntityId", "=", f.sources[0]!.id)
        .where("l.documentType", "=", "Scrap")
        .where("l.quantity", ">", 0)
        .execute();
      expect(
        restored.map((row) => ({
          storageUnitId: row.storageUnitId,
          quantity: Number(row.quantity),
          cost: Number(row.cost ?? 0)
        }))
      ).toEqual([{ storageUnitId: f.stagedBinId, quantity: 1, cost: 0 }]);
    }
  });

  for (const overlapping of [false, true]) {
    test(`a serial issued, given back and issued again at a new cost is unscrapped at what its last issue booked${overlapping ? ", when the reissue's transaction began before the first issue" : ""}`, async ({
      db,
      connect
    }) => {
      const company = await createCompany(db);
      const f = await createPackoutFixture(company, {
        key: overlapping ? "reissue-early" : "reissue",
        quantity: 1,
        costingMethod: "Average",
        sourceSpecs: [{ serial: "RI-1", cost: 40, bin: "staged" }]
      });
      const setCost = (unitCost: number) =>
        seed(company, (trx) =>
          trx
            .updateTable("itemCost")
            .set({ unitCost })
            .where("itemId", "=", f.compItemId)
            .where("companyId", "=", company.companyId)
            .execute()
        );
      // The reissue's transaction may begin first: its rows then carry an
      // earlier time than the issue and the undo it follows.
      const reissuer = overlapping ? await connect() : db;
      if (overlapping) {
        await sql`begin`.execute(reissuer);
        await sql`select 1`.execute(reissuer);
      }
      const first = await issueSource(f, {
        sourceId: f.sources[0]!.id,
        outputId: f.units[0]!.id
      });
      expect(first.error).toBeNull();
      const undone = await invokePosting(
        handlesOf(company.ctx),
        "issue",
        {
          type: "unconsumeTrackedEntities",
          materialId: f.jobMaterialId,
          parentTrackedEntityId: f.units[0]!.id,
          pairingId: first.data!.pairingId as string,
          children: [{ trackedEntityId: f.sources[0]!.id, quantity: 1 }]
        },
        issueMaterial
      );
      expect(undone.error).toBeNull();
      await setCost(22);
      const second = await issueSource(f, {
        sourceId: f.sources[0]!.id,
        outputId: f.units[0]!.id,
        db: reissuer
      });
      expect(second.error).toBeNull();
      if (overlapping) await sql`commit`.execute(reissuer);
      const scrapped = await invokePosting(
        handlesOf(company.ctx),
        "issue",
        {
          type: "scrapTrackedEntity",
          trackedEntityId: f.sources[0]!.id,
          materialId: f.jobMaterialId,
          parentTrackedEntityId: f.units[0]!.id,
          scrapReasonId: f.scrapReasonId,
          pairingId: second.data!.pairingId as string
        },
        issueMaterial
      );
      expect(scrapped.error).toBeNull();
      await setCost(50);

      const recovered = await invokePosting(
        handlesOf(company.ctx),
        "post-inventory-adjustment",
        {
          adjustmentType: "Unscrap",
          itemId: f.compItemId,
          trackedEntityId: f.sources[0]!.id,
          quantity: 1
        },
        postInventoryAdjustment
      );
      expect(recovered.error).toBeNull();
      const [pairings, restored] = await Promise.all([
        db
          .selectFrom("jobUnitPairing")
          .select("bookedIssueCost")
          .where("companyId", "=", company.companyId)
          .where("sourceId", "=", f.sources[0]!.id)
          .orderBy("createdAt")
          .execute(),
        db
          .selectFrom("itemLedger as l")
          .innerJoin("costLedger as c", (join) =>
            join
              .onRef("c.documentId", "=", "l.id")
              .onRef("c.companyId", "=", "l.companyId")
          )
          .select(["l.storageUnitId", "c.cost"])
          .where("l.companyId", "=", company.companyId)
          .where("l.trackedEntityId", "=", f.sources[0]!.id)
          .where("l.documentType", "=", "Scrap")
          .where("l.quantity", ">", 0)
          .execute()
      ]);
      // Issued at $40, then at $22: the unit comes back at $22, not $31.
      expect({
        booked: pairings
          .map((p) => Number(p.bookedIssueCost))
          .sort((a, b) => a - b),
        restored: restored.map((row) => ({
          storageUnitId: row.storageUnitId,
          cost: Number(row.cost)
        }))
      }).toEqual({
        booked: [22, 40],
        restored: [{ storageUnitId: f.stagedBinId, cost: 22 }]
      });
    });
  }

  for (const { job, serialSource, fitted } of [
    { job: "an ordinary", serialSource: false, fitted: false },
    { job: "a pack-out", serialSource: true, fitted: false },
    { job: "a pack-out", serialSource: true, fitted: true }
  ]) {
    test(`${job} job's output scrapped before its receipt${fitted ? " with its component fitted" : ""} never entered stock and is not unscrapped`, async ({
      db
    }) => {
      const company = await createCompany(db);
      const key = `never-${serialSource ? "packed" : "ordinary"}-${fitted ? "fit" : "bare"}`;
      const f = await createPackoutFixture(company, {
        key,
        quantity: 1,
        serialSource,
        cutover: !serialSource,
        sourceSpecs: [
          { serial: `${key.toUpperCase()}-1`, cost: 25, bin: "staged" }
        ]
      });
      const issued = fitted
        ? await issueSource(f, {
            sourceId: f.sources[0]!.id,
            outputId: f.units[0]!.id
          })
        : undefined;
      expect(issued?.error ?? null).toBeNull();
      const jobScrap = await invokePosting(
        handlesOf(company.ctx),
        "issue",
        {
          type: "jobOperationScrap",
          jobOperationId: f.operationId,
          trackedEntityId: f.units[0]!.id,
          ...(issued ? { pairingId: issued.data!.pairingId as string } : {}),
          quantity: 1,
          scrapReasonId: f.scrapReasonId
        },
        issueMaterial
      );
      expect(jobScrap.error).toBeNull();

      const unscrap = await invokePosting(
        handlesOf(company.ctx),
        "post-inventory-adjustment",
        {
          adjustmentType: "Unscrap",
          itemId: f.salesItemId,
          trackedEntityId: f.units[0]!.id,
          quantity: 1
        },
        postInventoryAdjustment
      );
      expect(unscrap.error?.message).toMatch(/without leaving stock/);
      const [unit, ledger] = await Promise.all([
        company.db
          .selectFrom("trackedEntity")
          .select("status")
          .where("id", "=", f.units[0]!.id)
          .where("companyId", "=", company.companyId)
          .executeTakeFirstOrThrow(),
        company.db
          .selectFrom("itemLedger")
          .select("id")
          .where("trackedEntityId", "=", f.units[0]!.id)
          .where("companyId", "=", company.companyId)
          .execute()
      ]);
      expect({ status: unit.status, ledger }).toEqual({
        status: "Scrapped",
        ledger: []
      });
    });
  }

  // Unscrap only changes the status, so the label check runs on that change:
  // two units in stock never share a serial number.
  test("an old stock-scrapped unit is not recovered once a newer pack-out carries its serial number", async ({
    db
  }) => {
    const company = await createCompany(db);
    const client = getTestServiceRoleClient();
    const f = await createPackoutFixture(company, {
      key: "relabel",
      quantity: 2,
      sourceSpecs: [{ serial: "RL-1", cost: 30, bin: "staged" }]
    });
    const first = await issueSource(f, {
      sourceId: f.sources[0]!.id,
      outputId: f.units[0]!.id
    });
    expect(first.error).toBeNull();
    const received = await completeJob(
      operationContext(company, client, USER),
      (await buildReceiptConfirmation(company, f.jobId, [f.units[0]!.id]))
        .payload
    );
    expect(received.error).toBeNull();
    const stockScrap = await invokePosting(
      handlesOf(company.ctx),
      "post-inventory-adjustment",
      {
        adjustmentType: "Scrap",
        itemId: f.salesItemId,
        locationId: company.locationId,
        storageUnitId: f.fgBinId,
        trackedEntityId: f.units[0]!.id,
        quantity: 1,
        scrapReasonId: f.scrapReasonId
      },
      postInventoryAdjustment
    );
    expect(stockScrap.error).toBeNull();

    // A second component labelled RL-1 is fitted into the sibling unit.
    unwrap(
      await invokePosting(
        handlesOf(company.ctx),
        "post-inventory-adjustment",
        {
          adjustmentType: "Positive Adjmt.",
          itemId: f.compItemId,
          locationId: company.locationId,
          storageUnitId: f.stagedBinId,
          quantity: 1,
          readableId: "RL-1"
        },
        postInventoryAdjustment
      )
    );
    const relabelled = await db
      .selectFrom("trackedEntity")
      .select("id")
      .where("companyId", "=", company.companyId)
      .where("itemId", "=", f.compItemId)
      .where("readableId", "=", "RL-1")
      .where("status", "=", "Available")
      .executeTakeFirstOrThrow();
    const second = await issueSource(f, {
      sourceId: relabelled.id,
      outputId: f.units[1]!.id
    });
    expect(second.error).toBeNull();
    expect(second.data!.readableId).toBe("RL-1");

    const ledgersBefore = await db
      .selectFrom("itemLedger")
      .select("id")
      .where("trackedEntityId", "=", f.units[0]!.id)
      .execute();
    const unscrap = await invokePosting(
      handlesOf(company.ctx),
      "post-inventory-adjustment",
      {
        adjustmentType: "Unscrap",
        itemId: f.salesItemId,
        trackedEntityId: f.units[0]!.id,
        quantity: 1
      },
      postInventoryAdjustment
    );
    expect(unscrap.error?.message).toBe(
      "This sales item already has a packed unit with serial RL-1."
    );
    const old = await db
      .selectFrom("trackedEntity")
      .select("status")
      .where("id", "=", f.units[0]!.id)
      .executeTakeFirstOrThrow();
    expect(old.status).toBe("Scrapped");
    expect(
      await db
        .selectFrom("itemLedger")
        .select("id")
        .where("trackedEntityId", "=", f.units[0]!.id)
        .execute()
    ).toHaveLength(ledgersBefore.length);
  });

  // A job is numbered only once its method says whether a component numbers
  // its units: a pack-out job must not spend the item's serial numbers.
  test("a kanban job of a pack-out item, and one whose method copy failed, spend no serial numbers; the next ordinary job takes the first", async ({
    db
  }) => {
    const company = await createCompany(db);
    const client = getTestServiceRoleClient();
    const f = await createPackoutFixture(company, {
      key: "kanban-num",
      quantity: 1,
      withSequence: true,
      sourceSpecs: []
    });
    const nextSerial = async () =>
      (
        await db
          .selectFrom("itemSerialSequence")
          .select("next")
          .where("itemId", "=", f.salesItemId)
          .where("companyId", "=", company.companyId)
          .executeTakeFirstOrThrow()
      ).next;
    expect(await nextSerial()).toBe(0);

    const kanbanId = `${company.prefix}-kanban-num`;
    await seed(company, async (trx) => {
      await trx
        .insertInto("kanban")
        .values({
          id: kanbanId,
          itemId: f.salesItemId,
          replenishmentSystem: "Make",
          quantity: 2,
          locationId: company.locationId,
          purchaseUnitOfMeasureCode: "EA",
          autoRelease: false,
          companyId: company.companyId,
          createdBy: USER
        })
        .execute();
    });
    const scan = await scanKanban(operationContext(company, client, USER), {
      kanbanId
    });
    expect(scan.error).toBeNull();
    expect(await nextSerial()).toBe(0);

    // The method copy failed: the job's mode is unknown, so it waits.
    const unknown = await insertJob(
      client,
      db,
      {
        itemId: f.salesItemId,
        quantity: 2,
        locationId: company.locationId,
        companyId: company.companyId,
        createdBy: USER
      },
      { skipMethod: true }
    );
    expect(unknown.error).toBeNull();
    await productionService.numberJobAfterMethodCopy(client, db, {
      jobId: unknown.data!.id,
      itemId: f.salesItemId,
      companyId: company.companyId,
      userId: USER,
      methodCopied: false
    });
    expect(await nextSerial()).toBe(0);

    await seed(company, async (trx) => {
      await trx
        .updateTable("methodMaterial")
        .set({ isSerialSource: false })
        .where("id", "=", f.methodMaterialId)
        .where("companyId", "=", company.companyId)
        .execute();
    });
    const ordinary = await insertJob(client, db, {
      itemId: f.salesItemId,
      quantity: 1,
      locationId: company.locationId,
      companyId: company.companyId,
      createdBy: USER
    });
    expect(ordinary.error).toBeNull();
    const units = await db
      .selectFrom("trackedEntity")
      .select("readableId")
      .where("companyId", "=", company.companyId)
      .where(sql<boolean>`attributes->>'Job' = ${ordinary.data!.id}`)
      .execute();
    expect(units).toEqual([{ readableId: "PKG-0001" }]);
  });

  // A job whose method copy failed waits for Get Method; until then the
  // ordinary paths must not number, release or receive it as ordinary.
  test("a job whose method copy failed is not numbered, released or received until Get Method copies its marked method", async ({
    db
  }) => {
    const company = await createCompany(db);
    const client = getTestServiceRoleClient();
    const f = await createPackoutFixture(company, {
      key: "copy-failed",
      quantity: 1,
      withSequence: true,
      sourceSpecs: []
    });
    const nextSerial = async () =>
      (
        await db
          .selectFrom("itemSerialSequence")
          .select("next")
          .where("itemId", "=", f.salesItemId)
          .where("companyId", "=", company.companyId)
          .executeTakeFirstOrThrow()
      ).next;
    const created = await insertJob(
      client,
      db,
      {
        itemId: f.salesItemId,
        quantity: 2,
        locationId: company.locationId,
        companyId: company.companyId,
        createdBy: USER
      },
      { skipMethod: true }
    );
    expect(created.error).toBeNull();
    const jobId = created.data!.id;
    await productionService.numberJobAfterMethodCopy(client, db, {
      jobId,
      itemId: f.salesItemId,
      companyId: company.companyId,
      userId: USER,
      methodCopied: false
    });

    // Ordinary numbering, as a later path runs it, spends nothing.
    expect(
      await productionService.assignJobSerialNumbers(client, db, {
        jobId,
        itemId: f.salesItemId,
        companyId: company.companyId,
        userId: USER
      })
    ).toBe(true);
    expect(await nextSerial()).toBe(0);
    const released = await releaseJobs(
      operationContext(company, client, USER),
      { jobIds: [jobId] }
    );
    expect({
      released: released.data?.released,
      failed: released.data?.failed
    }).toEqual({
      released: [],
      failed: [
        {
          jobId,
          readableId: created.data!.jobId,
          message: `its bill of material is not on it: use Get Method on the job, with the bill of material, before releasing it; no operations on ${created.data!.jobId}`
        }
      ]
    });
    const preview = await getJobReceiptPreview(db, jobId, company.companyId);
    expect(getTrackedReceiptQuantity(preview!)).toEqual({
      choice: { mode: "locked" },
      quantity: 0
    });
    const receipt = await completeJob(operationContext(company, client, USER), {
      jobId,
      quantityComplete: 1,
      locationId: company.locationId,
      storageUnitId: f.fgBinId
    });
    expect(receipt.error?.message).toBe(
      "Paired pack-out jobs require a receipt preview with confirmed unit pairings and destination."
    );

    // Get Method succeeds on a retry: the job is a pack-out job.
    const method = await productionService.upsertJobMethod(
      client,
      db,
      "itemToJob",
      {
        sourceId: f.salesItemId,
        targetId: jobId,
        companyId: company.companyId,
        userId: USER
      }
    );
    expect(method.error).toBeNull();
    await productionService.numberJobAfterMethodCopy(client, db, {
      jobId,
      itemId: f.salesItemId,
      companyId: company.companyId,
      userId: USER,
      methodCopied: true
    });
    expect(await nextSerial()).toBe(0);
    const marked = await db
      .selectFrom("jobMaterial")
      .select(["itemId", "isSerialSource"])
      .where("jobId", "=", jobId)
      .where("companyId", "=", company.companyId)
      .where("isSerialSource", "=", true)
      .execute();
    expect(marked).toEqual([{ itemId: f.compItemId, isSerialSource: true }]);
  });

  test("a job held after its method copy failed keeps its mode when its item's method is unmarked, is not released with an operation added, and is numbered once when Get Method succeeds", async ({
    db
  }) => {
    const company = await createCompany(db);
    const client = getTestServiceRoleClient();
    const ctx = operationContext(company, client, USER);
    const f = await createPackoutFixture(company, {
      key: "copy-edited",
      quantity: 1,
      withSequence: true,
      sourceSpecs: []
    });
    const created = await insertJob(
      client,
      db,
      {
        itemId: f.salesItemId,
        quantity: 2,
        locationId: company.locationId,
        companyId: company.companyId,
        createdBy: USER
      },
      { skipMethod: true }
    );
    expect(created.error).toBeNull();
    const jobId = created.data!.id;
    const state = async () => {
      const [sequence, job] = await Promise.all([
        db
          .selectFrom("itemSerialSequence")
          .select("next")
          .where("itemId", "=", f.salesItemId)
          .where("companyId", "=", company.companyId)
          .executeTakeFirstOrThrow(),
        db
          .selectFrom("job")
          .select((eb) => [
            "status",
            "serialSourceMethodPending",
            eb
              .fn<boolean>("job_requires_serial_pairing", [
                "job.id",
                "job.companyId"
              ])
              .as("packOut")
          ])
          .where("id", "=", jobId)
          .where("companyId", "=", company.companyId)
          .executeTakeFirstOrThrow()
      ]);
      return { next: sequence.next, ...job };
    };
    // The copy failed; before its handler runs, the engineer unmarks the
    // source on the item's method.
    const unmarked = await updateMethodMaterial(ctx, {
      id: f.methodMaterialId,
      makeMethodId: f.makeMethodId,
      itemId: f.compItemId,
      itemType: "Part",
      methodType: "Pull from Inventory",
      sourcingType: "Specified",
      quantity: 1,
      isSerialSource: false,
      unitOfMeasureCode: "EA",
      order: 1
    });
    expect(unmarked.error).toBeNull();
    expect(
      await productionService.numberJobAfterMethodCopy(client, db, {
        jobId,
        itemId: f.salesItemId,
        companyId: company.companyId,
        userId: USER,
        methodCopied: false
      })
    ).toBe(true);
    expect(await state()).toEqual({
      next: 0,
      status: "Draft",
      serialSourceMethodPending: true,
      packOut: true
    });
    expect(
      await productionService.assignJobSerialNumbers(client, db, {
        jobId,
        itemId: f.salesItemId,
        companyId: company.companyId,
        userId: USER
      })
    ).toBe(true);

    // A planner gives the job an operation by hand and releases it.
    const root = await db
      .selectFrom("jobMakeMethod")
      .select("id")
      .where("jobId", "=", jobId)
      .where("companyId", "=", company.companyId)
      .where("parentMaterialId", "is", null)
      .executeTakeFirstOrThrow();
    const added = await createJobOperation(ctx, {
      jobId,
      jobMakeMethodId: root.id,
      order: 1,
      operationOrder: "After Previous",
      operationType: "Assembly",
      processId: f.processId,
      workCenterId: f.workCenterId,
      description: "Assembly"
    });
    expect(added.error).toBeNull();
    const released = await releaseJobs(ctx, { jobIds: [jobId] });
    expect({
      released: released.data?.released,
      failed: released.data?.failed,
      ...(await state())
    }).toEqual({
      released: [],
      failed: [
        {
          jobId,
          readableId: created.data!.jobId,
          message:
            "its bill of material is not on it: use Get Method on the job, with the bill of material, before releasing it"
        }
      ],
      next: 0,
      status: "Draft",
      serialSourceMethodPending: true,
      packOut: true
    });

    // Get Method copies the method it now has, which marks nothing: an
    // ordinary job, numbered 1 and 2. A second Get Method spends nothing.
    const getMethod = () =>
      copyMethodToJob(ctx, {
        type: "item",
        sourceId: f.salesItemId,
        targetId: jobId,
        parts: {
          billOfMaterial: true,
          billOfProcess: true,
          parameters: true,
          tools: true,
          steps: true,
          workInstructions: true
        }
      });
    const setNext = (next: number) =>
      seed(company, (trx) =>
        trx
          .updateTable("itemSerialSequence")
          .set({ next })
          .where("itemId", "=", f.salesItemId)
          .where("companyId", "=", company.companyId)
          .execute()
      );
    // Numbering fails: the sequence cannot count past its integer ceiling.
    // The copy is reported failed and the job stays held for the retry.
    await setNext(2147483647);
    const failed = await getMethod();
    expect({
      error: failed.error?.message,
      ...(await state())
    }).toEqual({
      error:
        "The method was copied, but the job's serial numbers could not be assigned. Use Get Method on the job again.",
      next: 2147483647,
      status: "Draft",
      serialSourceMethodPending: true,
      packOut: true
    });
    await setNext(0);
    expect((await getMethod()).error).toBeNull();
    const recovered = await state();
    expect((await getMethod()).error).toBeNull();
    expect({ recovered, retried: await state() }).toEqual({
      recovered: {
        next: 2,
        status: "Draft",
        serialSourceMethodPending: false,
        packOut: false
      },
      retried: {
        next: 2,
        status: "Draft",
        serialSourceMethodPending: false,
        packOut: false
      }
    });
  });

  test("a held job is not released while Get Method is numbering it, and stays held when the numbering fails", async ({
    db,
    connect
  }) => {
    const company = await createCompany(db);
    const client = getTestServiceRoleClient();
    const ctx = operationContext(company, client, USER);
    const f = await createPackoutFixture(company, {
      key: "recovery-race",
      quantity: 1,
      withSequence: true,
      sourceSpecs: []
    });
    const created = await insertJob(
      client,
      db,
      {
        itemId: f.salesItemId,
        quantity: 2,
        locationId: company.locationId,
        companyId: company.companyId,
        createdBy: USER
      },
      { skipMethod: true }
    );
    expect(created.error).toBeNull();
    const jobId = created.data!.id;
    const unmarked = await updateMethodMaterial(ctx, {
      id: f.methodMaterialId,
      makeMethodId: f.makeMethodId,
      itemId: f.compItemId,
      itemType: "Part",
      methodType: "Pull from Inventory",
      sourcingType: "Specified",
      quantity: 1,
      isSerialSource: false,
      unitOfMeasureCode: "EA",
      order: 1
    });
    expect(unmarked.error).toBeNull();
    const state = async () => {
      const [sequence, job] = await Promise.all([
        db
          .selectFrom("itemSerialSequence")
          .select("next")
          .where("itemId", "=", f.salesItemId)
          .where("companyId", "=", company.companyId)
          .executeTakeFirstOrThrow(),
        db
          .selectFrom("job")
          .select(["status", "serialSourceMethodPending"])
          .where("id", "=", jobId)
          .where("companyId", "=", company.companyId)
          .executeTakeFirstOrThrow()
      ]);
      return { next: sequence.next, ...job };
    };
    const getMethod = (on: typeof db) =>
      copyMethodToJob(operationContext(company, client, USER, on), {
        type: "item",
        sourceId: f.salesItemId,
        targetId: jobId,
        parts: {
          billOfMaterial: true,
          billOfProcess: true,
          parameters: true,
          tools: true,
          steps: true,
          workInstructions: true
        }
      });

    // Another connection holds the serial sequence, about to leave it where
    // it cannot count: Get Method's numbering waits on it.
    const holder = await connect();
    const recoverer = await connect();
    const [holderPid, recovererPid] = await Promise.all([
      backendPid(holder),
      backendPid(recoverer)
    ]);
    await sql`begin`.execute(holder);
    await holder
      .updateTable("itemSerialSequence")
      .set({ next: 2147483647 })
      .where("itemId", "=", f.salesItemId)
      .where("companyId", "=", company.companyId)
      .execute();
    let finished = false;
    const recovering = getMethod(recoverer).finally(() => {
      finished = true;
    });
    let during: Record<string, unknown>;
    try {
      await waitUntilBlocked(db, holderPid, recovererPid, () => finished);
      const released = await releaseJobs(ctx, { jobIds: [jobId] });
      during = {
        finished,
        released: released.data?.released,
        failed: released.data?.failed.map((failure) => failure.message),
        ...(await state())
      };
    } finally {
      await sql`commit`.execute(holder);
    }
    const recovered = await recovering;
    const afterFailure = await state();
    await seed(company, (trx) =>
      trx
        .updateTable("itemSerialSequence")
        .set({ next: 0 })
        .where("itemId", "=", f.salesItemId)
        .where("companyId", "=", company.companyId)
        .execute()
    );
    const retried = await getMethod(db);
    expect({
      during,
      recovered: recovered.error?.message,
      afterFailure,
      retried: retried.error,
      afterRetry: await state()
    }).toEqual({
      during: {
        finished: false,
        released: [],
        failed: [
          expect.stringMatching(
            /^its bill of material is not on it: use Get Method on the job, with the bill of material, before releasing it/
          )
        ],
        next: 0,
        status: "Draft",
        serialSourceMethodPending: true
      },
      recovered:
        "The method was copied, but the job's serial numbers could not be assigned. Use Get Method on the job again.",
      afterFailure: {
        next: 2147483647,
        status: "Draft",
        serialSourceMethodPending: true
      },
      retried: null,
      afterRetry: { next: 2, status: "Draft", serialSourceMethodPending: false }
    });
  });

  test("a sales order's job is held from its insert, so it is not received before its marked method is copied", async ({
    db,
    connect
  }) => {
    const company = await createCompany(db);
    const client = getTestServiceRoleClient();
    const f = await createPackoutFixture(company, {
      key: "so-held",
      quantity: 1,
      withSequence: true,
      sourceSpecs: []
    });
    const orderId = `${company.prefix}-so-held`;
    const lineId = `${company.prefix}-sol-held`;
    await seed(company, async (trx) => {
      await trx
        .insertInto("salesOrder")
        .values({
          id: orderId,
          salesOrderId: "SO-HELD",
          customerId: company.customerId,
          currencyCode: "USD",
          exchangeRate: 1,
          locationId: company.locationId,
          companyId: company.companyId,
          createdBy: USER
        })
        .execute();
      await trx
        .insertInto("salesOrderLine")
        .values({
          id: lineId,
          salesOrderId: orderId,
          salesOrderLineType: "Part",
          itemId: f.salesItemId,
          saleQuantity: 2,
          unitPrice: 100,
          methodType: "Make to Order",
          unitOfMeasureCode: "EA",
          locationId: company.locationId,
          companyId: company.companyId,
          createdBy: USER
        })
        .execute();
    });
    const state = async () => {
      const [sequence, job] = await Promise.all([
        db
          .selectFrom("itemSerialSequence")
          .select("next")
          .where("itemId", "=", f.salesItemId)
          .where("companyId", "=", company.companyId)
          .executeTakeFirstOrThrow(),
        db
          .selectFrom("job")
          .select((eb) => [
            "id",
            "status",
            "serialSourceMethodPending",
            eb
              .fn<boolean>("job_requires_serial_pairing", [
                "job.id",
                "job.companyId"
              ])
              .as("packOut")
          ])
          .where("salesOrderLineId", "=", lineId)
          .where("companyId", "=", company.companyId)
          .executeTakeFirstOrThrow()
      ]);
      return { next: sequence.next, ...job };
    };

    // Create Jobs is paused after its job insert: its method copy waits on
    // the component, which another connection holds.
    const holder = await connect();
    const converter = await connect();
    const [holderPid, converterPid] = await Promise.all([
      backendPid(holder),
      backendPid(converter)
    ]);
    await sql`begin`.execute(holder);
    await holder
      .selectFrom("item")
      .select("id")
      .where("id", "=", f.compItemId)
      .where("companyId", "=", company.companyId)
      .forUpdate()
      .execute();
    let finished = false;
    const converting = convertSalesOrderLinesToJobs(
      operationContext(company, client, USER, converter),
      { orderId }
    ).finally(() => {
      finished = true;
    });
    let paused: Record<string, unknown>;
    try {
      await waitUntilBlocked(db, holderPid, converterPid, () => finished);
      if (finished) {
        throw new Error(
          `Create Jobs did not wait: ${JSON.stringify((await converting).error)}`
        );
      }
      const job = await state();
      const preview = await getJobReceiptPreview(db, job.id, company.companyId);
      const received = await completeJob(
        operationContext(company, client, USER),
        { jobId: job.id, quantityComplete: 1 }
      );
      paused = {
        finished,
        ...job,
        paired: preview?.tracking.isPairedJob,
        received: received.error?.message ?? "received"
      };
    } finally {
      await sql`commit`.execute(holder);
    }
    const converted = await converting;
    const { id: _id, ...after } = await state();
    expect({ paused, converted: converted.error, after }).toEqual({
      paused: {
        finished: false,
        id: expect.any(String),
        next: 0,
        status: "Draft",
        serialSourceMethodPending: true,
        packOut: true,
        paired: true,
        received:
          "Paired pack-out jobs require a receipt preview with confirmed unit pairings and destination."
      },
      converted: null,
      after: {
        next: 0,
        status: "Draft",
        serialSourceMethodPending: false,
        packOut: true
      }
    });
  });

  // A copy of the routing alone puts no bill of material on the job, so it
  // cannot say whether the job is pack-out.
  test("a held job stays held after Get Method copies only its routing, and spends no serial number until its bill of material is copied", async ({
    db
  }) => {
    const company = await createCompany(db);
    const client = getTestServiceRoleClient();
    const ctx = operationContext(company, client, USER);
    const f = await createPackoutFixture(company, {
      key: "routing-only",
      quantity: 1,
      withSequence: true,
      sourceSpecs: []
    });
    const created = await insertJob(
      client,
      db,
      {
        itemId: f.salesItemId,
        quantity: 2,
        locationId: company.locationId,
        companyId: company.companyId,
        createdBy: USER
      },
      { skipMethod: true }
    );
    expect(created.error).toBeNull();
    const jobId = created.data!.id;
    // The item's method is ordinary by the time Get Method runs.
    const unmarked = await updateMethodMaterial(ctx, {
      id: f.methodMaterialId,
      makeMethodId: f.makeMethodId,
      itemId: f.compItemId,
      itemType: "Part",
      methodType: "Pull from Inventory",
      sourcingType: "Specified",
      quantity: 1,
      isSerialSource: false,
      unitOfMeasureCode: "EA",
      order: 1
    });
    expect(unmarked.error).toBeNull();
    const state = async () => {
      const [sequence, job, materials, operations] = await Promise.all([
        db
          .selectFrom("itemSerialSequence")
          .select("next")
          .where("itemId", "=", f.salesItemId)
          .where("companyId", "=", company.companyId)
          .executeTakeFirstOrThrow(),
        db
          .selectFrom("job")
          .select(["status", "serialSourceMethodPending"])
          .where("id", "=", jobId)
          .where("companyId", "=", company.companyId)
          .executeTakeFirstOrThrow(),
        db
          .selectFrom("jobMaterial")
          .select("id")
          .where("jobId", "=", jobId)
          .where("companyId", "=", company.companyId)
          .execute(),
        db
          .selectFrom("jobOperation")
          .select("id")
          .where("jobId", "=", jobId)
          .where("companyId", "=", company.companyId)
          .execute()
      ]);
      return {
        next: sequence.next,
        ...job,
        materials: materials.length,
        operations: operations.length
      };
    };
    const getMethod = (billOfMaterial: boolean) =>
      copyMethodToJob(ctx, {
        type: "item",
        sourceId: f.salesItemId,
        targetId: jobId,
        parts: {
          billOfMaterial,
          billOfProcess: true,
          parameters: true,
          tools: true,
          steps: true,
          workInstructions: true
        }
      });

    const routing = await getMethod(false);
    const released = await releaseJobs(ctx, { jobIds: [jobId] });
    const afterRouting = {
      copied: routing.error,
      released: released.data?.released,
      failed: released.data?.failed.map((failure) => failure.message),
      ...(await state())
    };
    const whole = await getMethod(true);
    expect({ afterRouting, copied: whole.error, after: await state() }).toEqual(
      {
        afterRouting: {
          copied: null,
          released: [],
          failed: [
            "its bill of material is not on it: use Get Method on the job, with the bill of material, before releasing it"
          ],
          next: 0,
          status: "Draft",
          serialSourceMethodPending: true,
          materials: 0,
          operations: 1
        },
        copied: null,
        after: {
          next: 2,
          status: "Draft",
          serialSourceMethodPending: false,
          materials: 1,
          operations: 1
        }
      }
    );
  });

  // The job's mode is read from its method before the insert, but the copy
  // after it reads the method again: a line marked in between is copied.
  test("a job whose method is marked while it is being made is not received as ordinary before the copy, and is pack-out after it", async ({
    db,
    connect
  }) => {
    const company = await createCompany(db);
    const client = getTestServiceRoleClient();
    const ctx = operationContext(company, client, USER);
    const f = await createPackoutFixture(company, {
      key: "marked-midway",
      quantity: 1,
      serialSource: false,
      withSequence: true,
      sourceSpecs: []
    });
    const state = async (jobId: string) => {
      const [sequence, job] = await Promise.all([
        db
          .selectFrom("itemSerialSequence")
          .select("next")
          .where("itemId", "=", f.salesItemId)
          .where("companyId", "=", company.companyId)
          .executeTakeFirstOrThrow(),
        db
          .selectFrom("job")
          .select((eb) => [
            "status",
            "serialSourceMethodPending",
            eb
              .fn<boolean>("job_requires_serial_pairing", [
                "job.id",
                "job.companyId"
              ])
              .as("packOut")
          ])
          .where("id", "=", jobId)
          .where("companyId", "=", company.companyId)
          .executeTakeFirstOrThrow()
      ]);
      return { next: sequence.next, ...job };
    };

    // One connection holds the finished item, so the job's insert waits; a
    // second holds the component, so the method copy after it waits.
    const insertHolder = await connect();
    const copyHolder = await connect();
    const creator = await connect();
    const [insertHolderPid, copyHolderPid, creatorPid] = await Promise.all([
      backendPid(insertHolder),
      backendPid(copyHolder),
      backendPid(creator)
    ]);
    await sql`begin`.execute(insertHolder);
    await sql`begin`.execute(copyHolder);
    let finished = false;
    let creating: ReturnType<typeof insertJob> | undefined;
    let paused: Record<string, unknown>;
    try {
      await insertHolder
        .selectFrom("item")
        .select("id")
        .where("id", "=", f.salesItemId)
        .where("companyId", "=", company.companyId)
        .forUpdate()
        .execute();
      await copyHolder
        .selectFrom("item")
        .select("id")
        .where("id", "=", f.compItemId)
        .where("companyId", "=", company.companyId)
        .forUpdate()
        .execute();
      creating = insertJob(client, creator, {
        itemId: f.salesItemId,
        quantity: 2,
        locationId: company.locationId,
        companyId: company.companyId,
        createdBy: USER
      }).finally(() => {
        finished = true;
      });
      await waitUntilAnyBlocked(db, insertHolderPid, () => finished);

      // The engineer marks the component in the method editor.
      const marked = await updateMethodMaterial(ctx, {
        id: f.methodMaterialId,
        makeMethodId: f.makeMethodId,
        itemId: f.compItemId,
        itemType: "Part",
        methodType: "Pull from Inventory",
        sourcingType: "Specified",
        quantity: 1,
        isSerialSource: true,
        unitOfMeasureCode: "EA",
        order: 1
      });
      expect(marked.error).toBeNull();
      await sql`commit`.execute(insertHolder);
      await waitUntilBlocked(db, copyHolderPid, creatorPid, () => finished);
      if (finished) {
        throw new Error(
          `The method copy did not wait: ${JSON.stringify((await creating).error)}`
        );
      }

      // The fixture's own job is not the one being made.
      const job = await db
        .selectFrom("job")
        .select("id")
        .where("itemId", "=", f.salesItemId)
        .where("companyId", "=", company.companyId)
        .where("id", "!=", f.jobId)
        .executeTakeFirstOrThrow();
      const preview = await getJobReceiptPreview(db, job.id, company.companyId);
      const received = await completeJob(ctx, {
        jobId: job.id,
        quantityComplete: 1
      });
      paused = {
        finished,
        ...(await state(job.id)),
        paired: preview?.tracking.isPairedJob,
        received: received.error?.message ?? "received"
      };
    } finally {
      await sql`rollback`.execute(insertHolder);
      await sql`commit`.execute(copyHolder);
    }
    const created = await creating!;
    expect({
      paused,
      created: created.error,
      after: await state(created.data!.id)
    }).toEqual({
      // The fixture's own ordinary job took the first number.
      paused: {
        finished: false,
        next: 1,
        status: "Draft",
        serialSourceMethodPending: true,
        packOut: true,
        paired: true,
        received:
          "Paired pack-out jobs require a receipt preview with confirmed unit pairings and destination."
      },
      created: null,
      after: {
        next: 1,
        status: "Draft",
        serialSourceMethodPending: false,
        packOut: true
      }
    });
  });

  // The job was read as ordinary before its insert, but the method it failed
  // to copy was marked by then: the failure must not make it ordinary.
  test("a job whose method is marked while it is being made, and then cannot be copied, stays held and spends no serial number", async ({
    db,
    connect
  }) => {
    const company = await createCompany(db);
    const client = getTestServiceRoleClient();
    const ctx = operationContext(company, client, USER);
    const f = await createPackoutFixture(company, {
      key: "marked-failed",
      quantity: 1,
      serialSource: false,
      withSequence: true,
      sourceSpecs: []
    });
    const state = async (jobId: string) => {
      const [sequence, job] = await Promise.all([
        db
          .selectFrom("itemSerialSequence")
          .select("next")
          .where("itemId", "=", f.salesItemId)
          .where("companyId", "=", company.companyId)
          .executeTakeFirstOrThrow(),
        db
          .selectFrom("job")
          .select((eb) => [
            "status",
            "serialSourceMethodPending",
            eb
              .fn<boolean>("job_requires_serial_pairing", [
                "job.id",
                "job.companyId"
              ])
              .as("packOut")
          ])
          .where("id", "=", jobId)
          .where("companyId", "=", company.companyId)
          .executeTakeFirstOrThrow()
      ]);
      return { next: sequence.next, ...job };
    };
    const setComponentTracking = (itemTrackingType: "Serial" | "Inventory") =>
      seed(company, (trx) =>
        trx
          .updateTable("item")
          .set({ itemTrackingType })
          .where("id", "=", f.compItemId)
          .where("companyId", "=", company.companyId)
          .execute()
      );

    // One connection holds the finished item, so the job's insert waits after
    // its method was read as ordinary.
    const insertHolder = await connect();
    const insertHolderPid = await backendPid(insertHolder);
    await sql`begin`.execute(insertHolder);
    let finished = false;
    let creating: ReturnType<typeof insertJob> | undefined;
    try {
      await insertHolder
        .selectFrom("item")
        .select("id")
        .where("id", "=", f.salesItemId)
        .where("companyId", "=", company.companyId)
        .forUpdate()
        .execute();
      creating = insertJob(client, db, {
        itemId: f.salesItemId,
        quantity: 2,
        locationId: company.locationId,
        companyId: company.companyId,
        createdBy: USER
      }).finally(() => {
        finished = true;
      });
      await waitUntilAnyBlocked(db, insertHolderPid, () => finished);

      // The component is marked, then stops being serial-tracked, so the
      // marked bill of material cannot be copied.
      const marked = await updateMethodMaterial(ctx, {
        id: f.methodMaterialId,
        makeMethodId: f.makeMethodId,
        itemId: f.compItemId,
        itemType: "Part",
        methodType: "Pull from Inventory",
        sourcingType: "Specified",
        quantity: 1,
        isSerialSource: true,
        unitOfMeasureCode: "EA",
        order: 1
      });
      expect(marked.error).toBeNull();
      await setComponentTracking("Inventory");
    } finally {
      await sql`rollback`.execute(insertHolder);
    }
    const created = await creating!;
    const jobId = created.data!.id;
    const released = await releaseJobs(ctx, { jobIds: [jobId] });
    const afterFailure = {
      released: released.data?.released,
      failed: released.data?.failed.map((failure) => failure.message),
      ...(await state(jobId))
    };

    await setComponentTracking("Serial");
    const copied = await copyMethodToJob(ctx, {
      type: "item",
      sourceId: f.salesItemId,
      targetId: jobId,
      parts: {
        billOfMaterial: true,
        billOfProcess: true,
        parameters: true,
        tools: true,
        steps: true,
        workInstructions: true
      }
    });
    expect({
      created: created.error,
      afterFailure,
      copied: copied.error,
      after: await state(jobId)
    }).toEqual({
      created: null,
      // The fixture's own ordinary job took the first number.
      afterFailure: {
        released: [],
        failed: [
          expect.stringMatching(
            /^its bill of material is not on it: use Get Method on the job, with the bill of material, before releasing it/
          )
        ],
        next: 1,
        status: "Draft",
        serialSourceMethodPending: true,
        packOut: true
      },
      copied: null,
      after: {
        next: 1,
        status: "Draft",
        serialSourceMethodPending: false,
        packOut: true
      }
    });
  });

  // Create Jobs reports the failed numbering and tells the planner to use Get
  // Method again: that retry must still find the job held to number it.
  test("a sales order's ordinary job whose numbering fails after its method is copied stays held, and is numbered once by Get Method", async ({
    db
  }) => {
    const company = await createCompany(db);
    const client = getTestServiceRoleClient();
    const ctx = operationContext(company, client, USER);
    const f = await createPackoutFixture(company, {
      key: "so-numbering",
      quantity: 1,
      serialSource: false,
      withSequence: true,
      sourceSpecs: []
    });
    const orderId = `${company.prefix}-so-numbering`;
    const lineId = `${company.prefix}-sol-numbering`;
    const setNext = (next: number) =>
      seed(company, (trx) =>
        trx
          .updateTable("itemSerialSequence")
          .set({ next })
          .where("itemId", "=", f.salesItemId)
          .where("companyId", "=", company.companyId)
          .execute()
      );
    await seed(company, async (trx) => {
      await trx
        .insertInto("salesOrder")
        .values({
          id: orderId,
          salesOrderId: "SO-NUMBERING",
          customerId: company.customerId,
          currencyCode: "USD",
          exchangeRate: 1,
          locationId: company.locationId,
          companyId: company.companyId,
          createdBy: USER
        })
        .execute();
      await trx
        .insertInto("salesOrderLine")
        .values({
          id: lineId,
          salesOrderId: orderId,
          salesOrderLineType: "Part",
          itemId: f.salesItemId,
          saleQuantity: 2,
          unitPrice: 100,
          methodType: "Make to Order",
          unitOfMeasureCode: "EA",
          locationId: company.locationId,
          companyId: company.companyId,
          createdBy: USER
        })
        .execute();
    });
    const state = async () => {
      const [sequence, job] = await Promise.all([
        db
          .selectFrom("itemSerialSequence")
          .select("next")
          .where("itemId", "=", f.salesItemId)
          .where("companyId", "=", company.companyId)
          .executeTakeFirstOrThrow(),
        db
          .selectFrom("job")
          .select((eb) => [
            "id",
            "status",
            "serialSourceMethodPending",
            eb
              .selectFrom("jobMaterial")
              .select((m) => m.fn.countAll<string>().as("count"))
              .whereRef("jobMaterial.jobId", "=", "job.id")
              .whereRef("jobMaterial.companyId", "=", "job.companyId")
              .as("materials")
          ])
          .where("salesOrderLineId", "=", lineId)
          .where("companyId", "=", company.companyId)
          .executeTakeFirstOrThrow()
      ]);
      return { next: sequence.next, ...job, materials: Number(job.materials) };
    };

    // The sequence is at its ceiling: the copy succeeds, the numbering not.
    await setNext(2147483647);
    const converted = await convertSalesOrderLinesToJobs(ctx, { orderId });
    const { id: jobId, ...afterFailure } = await state();
    await setNext(1);
    const getMethod = () =>
      copyMethodToJob(ctx, {
        type: "item",
        sourceId: f.salesItemId,
        targetId: jobId,
        parts: {
          billOfMaterial: true,
          billOfProcess: true,
          parameters: true,
          tools: true,
          steps: true,
          workInstructions: true
        }
      });
    const retried = await getMethod();
    const { id: _first, ...afterRetry } = await state();
    const again = await getMethod();
    const { id: _second, ...afterAgain } = await state();
    expect({
      converted: converted.error?.message,
      afterFailure,
      retried: retried.error,
      afterRetry,
      again: again.error,
      afterAgain
    }).toEqual({
      converted: expect.stringContaining(
        "The method was copied, but the job's serial numbers could not be assigned. Use Get Method on the job again."
      ),
      afterFailure: {
        next: 2147483647,
        status: "Draft",
        serialSourceMethodPending: true,
        materials: 1
      },
      retried: null,
      afterRetry: {
        next: 3,
        status: "Draft",
        serialSourceMethodPending: false,
        materials: 1
      },
      again: null,
      afterAgain: {
        next: 3,
        status: "Draft",
        serialSourceMethodPending: false,
        materials: 1
      }
    });
  });

  // A held job's bill of material is not on it yet, so it cannot settle
  // another job's mode.
  test("Get Method refuses to copy the bill of material of a held job onto another, and copies it once the source is settled", async ({
    db
  }) => {
    const company = await createCompany(db);
    const client = getTestServiceRoleClient();
    const ctx = operationContext(company, client, USER);
    const f = await createPackoutFixture(company, {
      key: "held-source",
      quantity: 1,
      withSequence: true,
      sourceSpecs: []
    });
    const makeHeldJob = async () => {
      const created = await insertJob(
        client,
        db,
        {
          itemId: f.salesItemId,
          quantity: 2,
          locationId: company.locationId,
          companyId: company.companyId,
          createdBy: USER
        },
        { skipMethod: true }
      );
      expect(created.error).toBeNull();
      return created.data!.id;
    };
    const sourceJobId = await makeHeldJob();
    const targetJobId = await makeHeldJob();
    const state = async () => {
      const [sequence, job] = await Promise.all([
        db
          .selectFrom("itemSerialSequence")
          .select("next")
          .where("itemId", "=", f.salesItemId)
          .where("companyId", "=", company.companyId)
          .executeTakeFirstOrThrow(),
        db
          .selectFrom("job")
          .select((eb) => [
            "serialSourceMethodPending",
            eb
              .fn<boolean>("job_requires_serial_pairing", [
                "job.id",
                "job.companyId"
              ])
              .as("packOut")
          ])
          .where("id", "=", targetJobId)
          .where("companyId", "=", company.companyId)
          .executeTakeFirstOrThrow()
      ]);
      return { next: sequence.next, ...job };
    };
    const parts = {
      billOfMaterial: true,
      billOfProcess: true,
      parameters: true,
      tools: true,
      steps: true,
      workInstructions: true
    };
    const fromJob = () =>
      copyMethodToJob(ctx, {
        type: "job",
        sourceId: sourceJobId,
        targetId: targetJobId,
        parts
      });

    const refused = await fromJob();
    const afterRefusal = await state();
    const settled = await copyMethodToJob(ctx, {
      type: "item",
      sourceId: f.salesItemId,
      targetId: sourceJobId,
      parts
    });
    expect(settled.error).toBeNull();
    const copied = await fromJob();
    expect({
      refused: refused.error?.message,
      afterRefusal,
      copied: copied.error,
      after: await state()
    }).toEqual({
      refused:
        "The source job's bill of material is not on it yet: use Get Method on that job first, or copy only its bill of process.",
      afterRefusal: {
        next: 0,
        serialSourceMethodPending: true,
        packOut: true
      },
      copied: null,
      after: { next: 0, serialSourceMethodPending: false, packOut: true }
    });
  });

  // Stock issued to a held job would block the Get Method that settles it.
  test("a held job is issued no material, planned or unplanned, so Get Method can still settle it", async ({
    db
  }) => {
    const company = await createCompany(db);
    const client = getTestServiceRoleClient();
    const ctx = operationContext(company, client, USER);
    const f = await createPackoutFixture(company, {
      key: "held-issue",
      quantity: 1,
      withCarton: true,
      withSequence: true,
      sourceSpecs: []
    });
    const created = await insertJob(
      client,
      db,
      {
        itemId: f.salesItemId,
        quantity: 2,
        locationId: company.locationId,
        companyId: company.companyId,
        createdBy: USER
      },
      { skipMethod: true }
    );
    expect(created.error).toBeNull();
    const jobId = created.data!.id;
    // Held from its marked method; the method is ordinary by the time Get
    // Method copies it, so the copy numbers the job.
    const unmarked = await updateMethodMaterial(ctx, {
      id: f.methodMaterialId,
      makeMethodId: f.makeMethodId,
      itemId: f.compItemId,
      itemType: "Part",
      methodType: "Pull from Inventory",
      sourcingType: "Specified",
      quantity: 1,
      isSerialSource: false,
      unitOfMeasureCode: "EA",
      order: 1
    });
    expect(unmarked.error).toBeNull();
    const setNext = (next: number) =>
      seed(company, (trx) =>
        trx
          .updateTable("itemSerialSequence")
          .set({ next })
          .where("itemId", "=", f.salesItemId)
          .where("companyId", "=", company.companyId)
          .execute()
      );
    const getMethod = (billOfMaterial: boolean) =>
      copyMethodToJob(ctx, {
        type: "item",
        sourceId: f.salesItemId,
        targetId: jobId,
        parts: {
          billOfMaterial,
          billOfProcess: true,
          parameters: true,
          tools: true,
          steps: true,
          workInstructions: true
        }
      });
    const lines = async () => {
      const [operation, carton] = await Promise.all([
        db
          .selectFrom("jobOperation")
          .select("id")
          .where("jobId", "=", jobId)
          .where("companyId", "=", company.companyId)
          .executeTakeFirstOrThrow(),
        db
          .selectFrom("jobMaterial")
          .select("id")
          .where("jobId", "=", jobId)
          .where("itemId", "=", f.cartonItemId)
          .where("companyId", "=", company.companyId)
          .executeTakeFirst()
      ]);
      return { operationId: operation.id, cartonMaterialId: carton?.id };
    };
    const issueCarton = (operationId: string, materialId?: string) =>
      invokePosting(
        handlesOf(company.ctx),
        "issue",
        {
          type: "partToOperation",
          id: operationId,
          itemId: f.cartonItemId,
          ...(materialId ? { materialId } : {}),
          quantity: 1,
          adjustmentType: "Negative Adjmt."
        },
        issueMaterial
      );
    const state = async () => {
      const [stock, consumed, issued, sequence, job] = await Promise.all([
        db
          .selectFrom("itemLedger")
          .select(sql<number>`COALESCE(SUM(quantity), 0)::float8`.as("qty"))
          .where("itemId", "=", f.cartonItemId)
          .where("companyId", "=", company.companyId)
          .executeTakeFirstOrThrow(),
        db
          .selectFrom("itemLedger")
          .select("id")
          .where("documentId", "=", jobId)
          .where("companyId", "=", company.companyId)
          .execute(),
        db
          .selectFrom("jobMaterial")
          .select(
            sql<number>`COALESCE(SUM("quantityIssued"), 0)::float8`.as("qty")
          )
          .where("jobId", "=", jobId)
          .where("companyId", "=", company.companyId)
          .executeTakeFirstOrThrow(),
        db
          .selectFrom("itemSerialSequence")
          .select("next")
          .where("itemId", "=", f.salesItemId)
          .where("companyId", "=", company.companyId)
          .executeTakeFirstOrThrow(),
        db
          .selectFrom("job")
          .select("serialSourceMethodPending")
          .where("id", "=", jobId)
          .where("companyId", "=", company.companyId)
          .executeTakeFirstOrThrow()
      ]);
      return {
        cartonStock: stock.qty,
        jobLedgerRows: consumed.length,
        quantityIssued: issued.qty,
        next: sequence.next,
        held: job.serialSourceMethodPending
      };
    };

    // Held with only its routing: an unplanned carton is refused.
    const routing = await getMethod(false);
    const unplanned = await issueCarton((await lines()).operationId);
    const afterUnplanned = await state();

    // Held with its bill of material, its numbering having failed: a planned
    // carton is refused.
    await setNext(2147483647);
    const numberingFailed = await getMethod(true);
    const held = await lines();
    const planned = await issueCarton(held.operationId, held.cartonMaterialId);
    const afterPlanned = await state();

    await setNext(1);
    const settled = await getMethod(true);
    const afterSettled = await state();
    const ordinary = await lines();
    const issued = await issueCarton(
      ordinary.operationId,
      ordinary.cartonMaterialId
    );

    const refusal =
      "This job's bill of material is not on it yet: use Get Method on the job before issuing material or recording production on it.";
    expect({
      routing: routing.error,
      unplanned: unplanned.error?.message,
      afterUnplanned,
      numberingFailed: numberingFailed.error?.message,
      planned: planned.error?.message,
      afterPlanned,
      settled: settled.error,
      afterSettled,
      issued: issued.error,
      afterIssue: await state()
    }).toEqual({
      routing: null,
      unplanned: refusal,
      // The fixture's own job is pack-out and spent no number; its three
      // cartons are in stock.
      afterUnplanned: {
        cartonStock: 3,
        jobLedgerRows: 0,
        quantityIssued: 0,
        next: 0,
        held: true
      },
      numberingFailed: expect.stringContaining(
        "The method was copied, but the job's serial numbers could not be assigned."
      ),
      planned: refusal,
      afterPlanned: {
        cartonStock: 3,
        jobLedgerRows: 0,
        quantityIssued: 0,
        next: 2147483647,
        held: true
      },
      settled: null,
      afterSettled: {
        cartonStock: 3,
        jobLedgerRows: 0,
        quantityIssued: 0,
        next: 3,
        held: false
      },
      issued: null,
      afterIssue: {
        cartonStock: 2,
        jobLedgerRows: 1,
        quantityIssued: 1,
        next: 3,
        held: false
      }
    });
  });

  // A copy without materials takes none of the source's marked lines, so it
  // cannot have dropped one.
  test("Get Method copies only the routing of a marked item or job onto a held job, which stays held until its bill of material is copied", async ({
    db
  }) => {
    const company = await createCompany(db);
    const client = getTestServiceRoleClient();
    const ctx = operationContext(company, client, USER);
    const f = await createPackoutFixture(company, {
      key: "routing-marked",
      quantity: 1,
      withSequence: true,
      sourceSpecs: []
    });
    const makeHeldJob = async () => {
      const created = await insertJob(
        client,
        db,
        {
          itemId: f.salesItemId,
          quantity: 2,
          locationId: company.locationId,
          companyId: company.companyId,
          createdBy: USER
        },
        { skipMethod: true }
      );
      expect(created.error).toBeNull();
      return created.data!.id;
    };
    const fromItemId = await makeHeldJob();
    const fromJobId = await makeHeldJob();
    const state = async (jobId: string) => {
      const [sequence, job] = await Promise.all([
        db
          .selectFrom("itemSerialSequence")
          .select("next")
          .where("itemId", "=", f.salesItemId)
          .where("companyId", "=", company.companyId)
          .executeTakeFirstOrThrow(),
        db
          .selectFrom("job")
          .select((eb) => [
            "serialSourceMethodPending",
            eb
              .selectFrom("jobMaterial")
              .select((m) => m.fn.countAll<string>().as("count"))
              .whereRef("jobMaterial.jobId", "=", "job.id")
              .whereRef("jobMaterial.companyId", "=", "job.companyId")
              .as("materials"),
            eb
              .selectFrom("jobOperation")
              .select((o) => o.fn.countAll<string>().as("count"))
              .whereRef("jobOperation.jobId", "=", "job.id")
              .whereRef("jobOperation.companyId", "=", "job.companyId")
              .as("operations")
          ])
          .where("id", "=", jobId)
          .where("companyId", "=", company.companyId)
          .executeTakeFirstOrThrow()
      ]);
      return {
        next: sequence.next,
        held: job.serialSourceMethodPending,
        materials: Number(job.materials),
        operations: Number(job.operations)
      };
    };
    const parts = (billOfMaterial: boolean) => ({
      billOfMaterial,
      billOfProcess: true,
      parameters: true,
      tools: true,
      steps: true,
      workInstructions: true
    });

    const fromItem = await copyMethodToJob(ctx, {
      type: "item",
      sourceId: f.salesItemId,
      targetId: fromItemId,
      parts: parts(false)
    });
    // The fixture's own job is marked and settled.
    const fromJob = await copyMethodToJob(ctx, {
      type: "job",
      sourceId: f.jobId,
      targetId: fromJobId,
      parts: parts(false)
    });
    const afterRouting = {
      fromItem: await state(fromItemId),
      fromJob: await state(fromJobId)
    };
    const whole = await copyMethodToJob(ctx, {
      type: "job",
      sourceId: f.jobId,
      targetId: fromJobId,
      parts: parts(true)
    });
    expect({
      fromItem: fromItem.error,
      fromJob: fromJob.error,
      afterRouting,
      whole: whole.error,
      after: await state(fromJobId)
    }).toEqual({
      fromItem: null,
      fromJob: null,
      afterRouting: {
        fromItem: { next: 0, held: true, materials: 0, operations: 1 },
        fromJob: { next: 0, held: true, materials: 0, operations: 1 }
      },
      whole: null,
      after: { next: 0, held: false, materials: 1, operations: 1 }
    });
  });

  // A tracked component or a scrap posted to a held job's reserved output
  // would block the Get Method that settles it.
  test("a held job's reserved output is fitted no tracked component and records no scrap, so Get Method can still settle it", async ({
    db
  }) => {
    const company = await createCompany(db);
    const client = getTestServiceRoleClient();
    const ctx = operationContext(company, client, USER);
    const f = await createPackoutFixture(company, {
      key: "held-output",
      quantity: 1,
      withSequence: true,
      stagePicks: false,
      sourceSpecs: [{ serial: "HO-1", cost: 20, bin: "stock" }]
    });
    const makeHeldJob = async () => {
      const created = await insertJob(
        client,
        db,
        {
          itemId: f.salesItemId,
          quantity: 1,
          locationId: company.locationId,
          companyId: company.companyId,
          createdBy: USER
        },
        { skipMethod: true }
      );
      expect(created.error).toBeNull();
      return created.data!.id;
    };
    const fittedJobId = await makeHeldJob();
    const scrappedJobId = await makeHeldJob();
    // Held from its marked method; the method is ordinary by the time Get
    // Method copies it, so the copy numbers the job.
    const unmarked = await updateMethodMaterial(ctx, {
      id: f.methodMaterialId,
      makeMethodId: f.makeMethodId,
      itemId: f.compItemId,
      itemType: "Part",
      methodType: "Pull from Inventory",
      sourcingType: "Specified",
      quantity: 1,
      isSerialSource: false,
      unitOfMeasureCode: "EA",
      order: 1
    });
    expect(unmarked.error).toBeNull();
    const setNext = (next: number) =>
      seed(company, (trx) =>
        trx
          .updateTable("itemSerialSequence")
          .set({ next })
          .where("itemId", "=", f.salesItemId)
          .where("companyId", "=", company.companyId)
          .execute()
      );
    const getMethod = (jobId: string, billOfMaterial: boolean) =>
      copyMethodToJob(ctx, {
        type: "item",
        sourceId: f.salesItemId,
        targetId: jobId,
        parts: {
          billOfMaterial,
          billOfProcess: true,
          parameters: true,
          tools: true,
          steps: true,
          workInstructions: true
        }
      });
    const lines = async (jobId: string) => {
      const [operation, component, output] = await Promise.all([
        db
          .selectFrom("jobOperation")
          .select("id")
          .where("jobId", "=", jobId)
          .where("companyId", "=", company.companyId)
          .executeTakeFirstOrThrow(),
        db
          .selectFrom("jobMaterial")
          .select("id")
          .where("jobId", "=", jobId)
          .where("itemId", "=", f.compItemId)
          .where("companyId", "=", company.companyId)
          .executeTakeFirst(),
        db
          .selectFrom("trackedEntity")
          .select("id")
          .where("companyId", "=", company.companyId)
          .where(sql<boolean>`attributes->>'Job' = ${jobId}`)
          .executeTakeFirstOrThrow()
      ]);
      return {
        operationId: operation.id,
        componentMaterialId: component?.id,
        outputId: output.id
      };
    };
    const state = async (jobId: string) => {
      const [source, consumed, issued, scrapped, job] = await Promise.all([
        db
          .selectFrom("trackedEntity")
          .select("status")
          .where("id", "=", f.sources[0]!.id)
          .where("companyId", "=", company.companyId)
          .executeTakeFirstOrThrow(),
        db
          .selectFrom("itemLedger")
          .select("id")
          .where("documentId", "=", jobId)
          .where("companyId", "=", company.companyId)
          .execute(),
        db
          .selectFrom("jobMaterial")
          .select(
            sql<number>`COALESCE(SUM("quantityIssued"), 0)::float8`.as("qty")
          )
          .where("jobId", "=", jobId)
          .where("companyId", "=", company.companyId)
          .executeTakeFirstOrThrow(),
        db
          .selectFrom("productionQuantity")
          .innerJoin(
            "jobOperation",
            "jobOperation.id",
            "productionQuantity.jobOperationId"
          )
          .select("productionQuantity.id")
          .where("jobOperation.jobId", "=", jobId)
          .where("productionQuantity.companyId", "=", company.companyId)
          .execute(),
        db
          .selectFrom("job")
          .select("serialSourceMethodPending")
          .where("id", "=", jobId)
          .where("companyId", "=", company.companyId)
          .executeTakeFirstOrThrow()
      ]);
      return {
        source: source.status,
        jobLedgerRows: consumed.length,
        quantityIssued: issued.qty,
        productionRows: scrapped.length,
        held: job.serialSourceMethodPending
      };
    };

    // Held with its bill of material, its numbering having failed: the
    // component is refused on the job's reserved output.
    await setNext(2147483647);
    const numberingFailed = await getMethod(fittedJobId, true);
    const fitted = await lines(fittedJobId);
    const fit = await invokePosting(
      handlesOf(company.ctx),
      "issue",
      {
        type: "trackedEntitiesToOperation",
        jobOperationId: fitted.operationId,
        materialId: fitted.componentMaterialId,
        parentTrackedEntityId: fitted.outputId,
        children: [{ trackedEntityId: f.sources[0]!.id, quantity: 1 }]
      },
      issueMaterial
    );
    const afterFit = await state(fittedJobId);

    // Held with only its routing: scrapping the reserved output is refused,
    // though there is nothing to backflush.
    const routing = await getMethod(scrappedJobId, false);
    const scrappedLines = await lines(scrappedJobId);
    const scrap = await invokePosting(
      handlesOf(company.ctx),
      "issue",
      {
        type: "jobOperationScrap",
        jobOperationId: scrappedLines.operationId,
        trackedEntityId: scrappedLines.outputId,
        quantity: 1,
        scrapReasonId: f.scrapReasonId
      },
      issueMaterial
    );
    const afterScrap = await state(scrappedJobId);

    await setNext(1);
    const fittedSettled = await getMethod(fittedJobId, true);
    const scrappedSettled = await getMethod(scrappedJobId, true);

    const refusal =
      "This job's bill of material is not on it yet: use Get Method on the job before issuing material or recording production on it.";
    expect({
      numberingFailed: numberingFailed.error?.message,
      componentOnJob: fitted.componentMaterialId !== undefined,
      fit: fit.error?.message,
      afterFit,
      routing: routing.error,
      scrap: scrap.error?.message,
      afterScrap,
      fittedSettled: fittedSettled.error,
      afterFittedSettled: await state(fittedJobId),
      scrappedSettled: scrappedSettled.error,
      afterScrappedSettled: await state(scrappedJobId)
    }).toEqual({
      numberingFailed: expect.stringContaining(
        "The method was copied, but the job's serial numbers could not be assigned."
      ),
      componentOnJob: true,
      fit: refusal,
      afterFit: {
        source: "Available",
        jobLedgerRows: 0,
        quantityIssued: 0,
        productionRows: 0,
        held: true
      },
      routing: null,
      scrap: refusal,
      afterScrap: {
        source: "Available",
        jobLedgerRows: 0,
        quantityIssued: 0,
        productionRows: 0,
        held: true
      },
      fittedSettled: null,
      afterFittedSettled: {
        source: "Available",
        jobLedgerRows: 0,
        quantityIssued: 0,
        productionRows: 0,
        held: false
      },
      scrappedSettled: null,
      afterScrappedSettled: {
        source: "Available",
        jobLedgerRows: 0,
        quantityIssued: 0,
        productionRows: 0,
        held: false
      }
    });
  });

  // Production recorded on a held job would block the Get Method that
  // settles it, whichever screen records it.
  test("a held job records no production event or quantity, from the ERP or the MES, so Get Method can still settle it", async ({
    db
  }) => {
    const company = await createCompany(db);
    const client = getTestServiceRoleClient();
    const ctx = operationContext(company, client, USER);
    const f = await createPackoutFixture(company, {
      key: "held-production",
      quantity: 1,
      withSequence: true,
      sourceSpecs: []
    });
    const makeHeldJob = async () => {
      const created = await insertJob(
        client,
        db,
        {
          itemId: f.salesItemId,
          quantity: 2,
          locationId: company.locationId,
          companyId: company.companyId,
          createdBy: USER
        },
        { skipMethod: true }
      );
      expect(created.error).toBeNull();
      return created.data!.id;
    };
    const heldJobId = await makeHeldJob();
    const draftJobId = await makeHeldJob();
    const getMethod = (jobId: string, billOfMaterial: boolean) =>
      copyMethodToJob(ctx, {
        type: "item",
        sourceId: f.salesItemId,
        targetId: jobId,
        parts: {
          billOfMaterial,
          billOfProcess: true,
          parameters: true,
          tools: true,
          steps: true,
          workInstructions: true
        }
      });
    const operationOf = async (jobId: string) =>
      (
        await db
          .selectFrom("jobOperation")
          .select("id")
          .where("jobId", "=", jobId)
          .where("companyId", "=", company.companyId)
          .executeTakeFirstOrThrow()
      ).id;
    const production = async (jobId: string) => {
      const [events, quantities, job] = await Promise.all([
        db
          .selectFrom("productionEvent")
          .innerJoin(
            "jobOperation",
            "jobOperation.id",
            "productionEvent.jobOperationId"
          )
          .select("productionEvent.id")
          .where("jobOperation.jobId", "=", jobId)
          .where("productionEvent.companyId", "=", company.companyId)
          .execute(),
        db
          .selectFrom("productionQuantity")
          .innerJoin(
            "jobOperation",
            "jobOperation.id",
            "productionQuantity.jobOperationId"
          )
          .select("productionQuantity.id")
          .where("jobOperation.jobId", "=", jobId)
          .where("productionQuantity.companyId", "=", company.companyId)
          .execute(),
        db
          .selectFrom("job")
          .select(["status", "serialSourceMethodPending"])
          .where("id", "=", jobId)
          .where("companyId", "=", company.companyId)
          .executeTakeFirstOrThrow()
      ]);
      return {
        events: events.length,
        quantities: quantities.length,
        status: job.status,
        held: job.serialSourceMethodPending
      };
    };
    const event = (jobOperationId: string) =>
      createProductionEvent(ctx, {
        jobOperationId,
        type: "Labor",
        employeeId: USER,
        startTime: "2026-12-01T08:00:00.000Z",
        endTime: "2026-12-01T09:00:00.000Z"
      });
    const quantity = (jobOperationId: string) =>
      createProductionQuantity(ctx, {
        jobOperationId,
        type: "Production",
        quantity: 1
      });

    // One job held with only its routing; the other settled, an ordinary
    // Draft.
    const routing = await getMethod(heldJobId, false);
    const draftSettled = await getMethod(draftJobId, true);
    const heldOperationId = await operationOf(heldJobId);
    const draftOperationId = await operationOf(draftJobId);

    const heldEvent = await event(heldOperationId);
    const heldQuantity = await quantity(heldOperationId);
    // The MES Log completed insert, whatever the backflush mode.
    const mesCompletion = await insertProductionQuantityIfCurrent(
      db,
      {
        jobOperationId: heldOperationId,
        companyId: company.companyId,
        createdBy: USER,
        quantity: 1
      },
      0
    ).then(
      () => null,
      (err: Error) => err.message
    );
    // Back-office entry on the ordinary Draft stands, and cannot be moved
    // onto the held job.
    const draftEvent = await event(draftOperationId);
    const draftQuantity = await quantity(draftOperationId);
    const moved = await updateProductionQuantity(ctx, {
      id: draftQuantity.data!.id,
      jobOperationId: heldOperationId,
      type: "Production",
      quantity: 1
    });
    const afterRefusals = {
      held: await production(heldJobId),
      draft: await production(draftJobId)
    };
    const settled = await getMethod(heldJobId, true);

    const refusal =
      "This job's bill of material is not on it yet: use Get Method on the job before issuing material or recording production on it.";
    const refused = (title: string) =>
      expect.objectContaining({
        category: "validation",
        title,
        reason: expect.objectContaining({
          values: expect.objectContaining({ text: refusal })
        })
      });
    expect({
      routing: routing.error,
      draftSettled: draftSettled.error,
      heldEvent: heldEvent.error,
      heldQuantity: heldQuantity.error,
      mesCompletion,
      draftEvent: draftEvent.error,
      draftQuantity: draftQuantity.error,
      moved: moved.error,
      afterRefusals,
      settled: settled.error,
      afterSettled: await production(heldJobId)
    }).toEqual({
      routing: null,
      draftSettled: null,
      heldEvent: refused("Failed to insert production event"),
      heldQuantity: refused("Failed to insert production quantity"),
      mesCompletion: refusal,
      draftEvent: null,
      draftQuantity: null,
      moved: refused("Failed to update production quantity"),
      afterRefusals: {
        held: { events: 0, quantities: 0, status: "Draft", held: true },
        draft: { events: 1, quantities: 1, status: "Draft", held: false }
      },
      settled: null,
      afterSettled: { events: 0, quantities: 0, status: "Draft", held: false }
    });
  });

  test("a job made from a marked Draft method that Get Method cannot copy is not made, and spends no serial number", async ({
    db
  }) => {
    const company = await createCompany(db);
    const client = getTestServiceRoleClient();
    const f = await createPackoutFixture(company, {
      key: "draft-only",
      quantity: 1,
      withSequence: true,
      sourceSpecs: []
    });
    // No Active revision: Get Method copies the Draft, whose marked component
    // is not serial-tracked and so cannot be copied.
    await seed(company, async (trx) => {
      await trx
        .updateTable("makeMethod")
        .set({ status: "Draft" })
        .where("id", "=", f.makeMethodId)
        .where("companyId", "=", company.companyId)
        .execute();
      await trx
        .updateTable("item")
        .set({ itemTrackingType: "Inventory" })
        .where("id", "=", f.compItemId)
        .where("companyId", "=", company.companyId)
        .execute();
    });
    const jobsOfItem = async () =>
      (
        await db
          .selectFrom("job")
          .select("id")
          .where("itemId", "=", f.salesItemId)
          .where("companyId", "=", company.companyId)
          .execute()
      ).length;
    const before = await jobsOfItem();
    const created = await insertJob(client, db, {
      itemId: f.salesItemId,
      quantity: 2,
      locationId: company.locationId,
      companyId: company.companyId,
      createdBy: USER
    });
    const sequence = await db
      .selectFrom("itemSerialSequence")
      .select("next")
      .where("itemId", "=", f.salesItemId)
      .where("companyId", "=", company.companyId)
      .executeTakeFirstOrThrow();
    expect({
      error: created.error?.message ?? null,
      made: (await jobsOfItem()) - before,
      next: sequence.next
    }).toEqual({ error: expect.any(String), made: 0, next: 0 });
  });

  test("an ordinary job made from an empty method stays ordinary when its item's method is marked afterwards", async ({
    db
  }) => {
    const company = await createCompany(db);
    const client = getTestServiceRoleClient();
    const f = await createPackoutFixture(company, {
      key: "empty-method",
      quantity: 1,
      serialSource: false,
      withSequence: true,
      sourceSpecs: []
    });
    const emptied = () =>
      seed(company, async (trx) => {
        await trx
          .deleteFrom("methodMaterial")
          .where("makeMethodId", "=", f.makeMethodId)
          .where("companyId", "=", company.companyId)
          .execute();
        await trx
          .deleteFrom("methodOperation")
          .where("makeMethodId", "=", f.makeMethodId)
          .where("companyId", "=", company.companyId)
          .execute();
      });
    await emptied();
    const created = await insertJob(client, db, {
      itemId: f.salesItemId,
      quantity: 1,
      locationId: company.locationId,
      companyId: company.companyId,
      createdBy: USER
    });
    expect(created.error).toBeNull();
    const jobId = created.data!.id;
    const look = async () => {
      const preview = await getJobReceiptPreview(db, jobId, company.companyId);
      const { packOut } = await db
        .selectNoFrom((eb) =>
          eb
            .fn<boolean>("job_requires_serial_pairing", [
              eb.val(jobId),
              eb.val(company.companyId)
            ])
            .as("packOut")
        )
        .executeTakeFirstOrThrow();
      return {
        packOut,
        paired: preview?.tracking.isPairedJob,
        receipt: getTrackedReceiptQuantity(preview!)
      };
    };
    const before = await look();

    // Only the item's method changes: a marked line is added to it.
    await seed(company, (trx) =>
      trx
        .insertInto("methodMaterial")
        .values({
          id: `${f.methodMaterialId}-late`,
          makeMethodId: f.makeMethodId,
          itemId: f.compItemId,
          itemType: "Part",
          methodType: "Pull from Inventory",
          sourcingType: "Specified",
          quantity: 1,
          unitOfMeasureCode: "EA",
          order: 1,
          isSerialSource: true,
          companyId: company.companyId,
          createdBy: USER
        })
        .execute()
    );
    expect({ before, after: await look() }).toEqual({
      before: {
        packOut: false,
        paired: false,
        receipt: before.receipt
      },
      after: before
    });
    expect(before.receipt?.choice.mode).toBe("serials");
  });

  test("a serial-source line saved without its flag at quantity 2 is refused, in the method and in the table", async ({
    db
  }) => {
    const company = await createCompany(db);
    const client = getTestServiceRoleClient();
    const f = await createPackoutFixture(company, {
      key: "qty-two",
      quantity: 1,
      sourceSpecs: []
    });
    // An edit that sends only the quantity, as the API may.
    const saved = await updateMethodMaterial(
      operationContext(company, client, USER),
      {
        id: f.methodMaterialId,
        makeMethodId: f.makeMethodId,
        itemId: f.compItemId,
        itemType: "Part",
        methodType: "Pull from Inventory",
        sourcingType: "Specified",
        quantity: 2,
        unitOfMeasureCode: "EA",
        order: 1
      }
    );
    expect(saved.error?.message).toBe(
      "The serial source component must have an effective quantity of 1 per finished unit."
    );
    await expect(
      db
        .updateTable("jobMaterial")
        .set({ quantity: 2 })
        .where("id", "=", f.jobMaterialId)
        .where("companyId", "=", company.companyId)
        .execute()
    ).rejects.toThrow(/serial_source_quantity_one/);
    const line = await db
      .selectFrom("methodMaterial")
      .select(["quantity", "isSerialSource"])
      .where("id", "=", f.methodMaterialId)
      .executeTakeFirstOrThrow();
    expect(line).toEqual({ quantity: 1, isSerialSource: true });
  });

  test("the serial-source material of a job cannot change part while a unit carries its serial number", async ({
    db
  }) => {
    const company = await createCompany(db);
    const client = getTestServiceRoleClient();
    const f = await createPackoutFixture(company, {
      key: "sku-swap",
      quantity: 1,
      sourceSpecs: [{ serial: "SKU-1", cost: 10, bin: "staged" }]
    });
    const issued = await issueSource(f, {
      sourceId: f.sources[0]!.id,
      outputId: f.units[0]!.id
    });
    expect(issued.error).toBeNull();

    const changed = await updateJobMaterial(
      operationContext(company, client, USER),
      {
        id: f.jobMaterialId,
        jobId: f.jobId,
        jobMakeMethodId: f.jobMakeMethodId,
        jobOperationId: f.operationId,
        itemId: f.cartonItemId,
        itemType: "Part",
        methodType: "Pull from Inventory",
        description: "Packout Carton",
        kit: false,
        order: 1,
        quantity: 1,
        requiresBatchTracking: false,
        requiresSerialTracking: false,
        unitCost: 0,
        unitOfMeasureCode: "EA"
      }
    );
    expect(changed.error?.message).toMatch(/carries this component's serial/);
    await expect(
      db
        .updateTable("jobMaterial")
        .set({ itemId: f.cartonItemId })
        .where("id", "=", f.jobMaterialId)
        .where("companyId", "=", company.companyId)
        .execute()
    ).rejects.toThrow(/carries this component's serial/);
    const line = await db
      .selectFrom("jobMaterial")
      .select("itemId")
      .where("id", "=", f.jobMaterialId)
      .executeTakeFirstOrThrow();
    expect(line.itemId).toBe(f.compItemId);
  });

  test("rework sent for a unit whose component was refitted since the inspection is refused", async ({
    db
  }) => {
    const company = await createCompany(db);
    const client = getTestServiceRoleClient();
    const f = await createPackoutFixture(company, {
      key: "stale-rework",
      quantity: 1,
      sourceSpecs: [
        { serial: "SR-1", cost: 10, bin: "staged" },
        { serial: "SR-2", cost: 10, bin: "staged" }
      ]
    });
    const seen = await issueSource(f, {
      sourceId: f.sources[0]!.id,
      outputId: f.units[0]!.id
    });
    expect(seen.error).toBeNull();
    const seenPairing = seen.data!.pairingId as string;
    expect(
      (
        await invokePosting(
          handlesOf(company.ctx),
          "issue",
          {
            type: "unconsumeTrackedEntities",
            materialId: f.jobMaterialId,
            parentTrackedEntityId: f.units[0]!.id,
            pairingId: seenPairing,
            children: [{ trackedEntityId: f.sources[0]!.id, quantity: 1 }]
          },
          issueMaterial
        )
      ).error
    ).toBeNull();
    const refit = await issueSource(f, {
      sourceId: f.sources[1]!.id,
      outputId: f.units[0]!.id
    });
    expect(refit.error).toBeNull();

    const operationsBefore = await db
      .selectFrom("jobOperation")
      .select("id")
      .where("jobId", "=", f.jobId)
      .execute();
    await expect(
      productionService.triggerRework(operationContext(company, client, USER), {
        jobId: f.jobId,
        triggeredAtJobOperationId: f.operationId,
        targetJobOperationId: f.operationId,
        reason: "Loose fitting",
        quantity: 1,
        trackedEntityIds: [f.units[0]!.id],
        observedPairings: { [f.units[0]!.id]: seenPairing }
      })
    ).rejects.toThrow(/packed component has changed/);
    expect(
      await db
        .selectFrom("jobOperation")
        .select("id")
        .where("jobId", "=", f.jobId)
        .execute()
    ).toHaveLength(operationsBefore.length);
  });

  for (const firstIn of ["ERP receipt", "MES completion"] as const) {
    test(`the ERP receipt and the MES completion of one unit post it once when the ${firstIn} takes the unit first`, async ({
      db,
      connect
    }) => {
      const company = await createCompany(db);
      const client = getTestServiceRoleClient();
      const f = await createPackoutFixture(company, {
        key: firstIn === "ERP receipt" ? "race-erp" : "race-mes",
        quantity: 1,
        sourceSpecs: [{ serial: "RACE-1", cost: 35, bin: "staged" }]
      });
      const issued = await issueSource(f, {
        sourceId: f.sources[0]!.id,
        outputId: f.units[0]!.id
      });
      expect(issued.error).toBeNull();
      const conf = await buildReceiptConfirmation(company, f.jobId, [
        f.units[0]!.id
      ]);
      const mesConnection = await connect();
      const erp = () =>
        completeJob(operationContext(company, client, USER), conf.payload);
      const mes = () =>
        invokePosting(
          { ...handlesOf(company.ctx), db: mesConnection },
          "issue",
          {
            type: "jobOperationSerialComplete",
            jobOperationId: f.operationId,
            trackedEntityId: f.units[0]!.id,
            pairingId: issued.data!.pairingId as string,
            quantity: 1
          },
          issueMaterial
        );
      const [winner, loser] =
        firstIn === "ERP receipt"
          ? await inTurnBehindUnitLock(connect, db, f.units[0]!.id, erp, mes)
          : await inTurnBehindUnitLock(connect, db, f.units[0]!.id, mes, erp);
      expect(winner.error).toBeNull();
      // The second reads what the first committed and refuses.
      expect(loser.error?.message).toMatch(
        firstIn === "ERP receipt"
          ? /job is already completed/
          : /available for this receipt changed/
      );
      expect(await jobReceipts(f)).toEqual([
        { trackedEntityId: f.units[0]!.id, quantity: 1 }
      ]);
      expect(await jobState(f)).toEqual({
        status: "Completed",
        quantityReceivedToInventory: 1
      });
    });
  }

  for (const firstIn of ["shipment", "downstream issue"] as const) {
    test(`a received unit both shipped and issued to another job leaves once when the ${firstIn} takes it first`, async ({
      db,
      connect
    }) => {
      const company = await createCompany(db);
      const f = await receivedPackedUnit(
        company,
        firstIn === "shipment" ? "ship-first" : "issue-first"
      );
      const unitId = f.units[0]!.id;
      const shipment = await draftStockShipment(f, unitId, `${f.jobId}-race`);

      // Another job takes the finished part as a component of its own unit.
      const next = await createPackoutFixture(company, {
        key: firstIn === "shipment" ? "ship-first-next" : "issue-first-next",
        quantity: 1,
        serialSource: false,
        cutover: false,
        sourceSpecs: []
      });
      const downstreamMaterialId = `${next.jobId}-takes-finished`;
      await seed(company, async (trx) => {
        await trx
          .insertInto("jobMaterial")
          .values({
            id: downstreamMaterialId,
            jobId: next.jobId,
            jobMakeMethodId: next.jobMakeMethodId,
            jobOperationId: next.operationId,
            itemId: f.salesItemId,
            itemType: "Part",
            methodType: "Pull from Inventory",
            description: "Boxed Sales Part",
            quantity: 1,
            unitOfMeasureCode: "EA",
            companyId: company.companyId,
            createdBy: USER
          })
          .execute();
      });

      const [shipConnection, issueConnection] = await Promise.all([
        connect(),
        connect()
      ]);
      const ship = () =>
        postStockShipment(f, shipment.shipmentId, shipConnection);
      const issue = () =>
        invokePosting(
          { ...handlesOf(company.ctx), db: issueConnection },
          "issue",
          {
            type: "trackedEntitiesToOperation",
            jobOperationId: next.operationId,
            materialId: downstreamMaterialId,
            parentTrackedEntityId: next.units[0]!.id,
            children: [{ trackedEntityId: unitId, quantity: 1 }]
          },
          issueMaterial
        );
      const [winner, loser] =
        firstIn === "shipment"
          ? await inTurnBehindUnitLock(connect, db, unitId, ship, issue)
          : await inTurnBehindUnitLock(connect, db, unitId, issue, ship);
      expect(winner.error).toBeNull();
      expect(loser.error?.message).toBe(
        firstIn === "shipment"
          ? "Tracked entities are not available"
          : "ISSUE-FIRST-1 has no stock to ship at this location"
      );

      const movements = await db
        .selectFrom("itemLedger")
        .select(["documentType", "quantity"])
        .where("companyId", "=", company.companyId)
        .where("trackedEntityId", "=", unitId)
        .where("quantity", "<", 0)
        .execute();
      expect(movements).toEqual([
        firstIn === "shipment"
          ? { documentType: "Sales Shipment", quantity: -1 }
          : { documentType: "Job Consumption", quantity: -1 }
      ]);
    });
  }
});
