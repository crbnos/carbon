// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Finished output is received while its job stays open, and a job whose
// remaining units are rejected for good can still be completed and closed.

import { Permissions } from "@carbon/database/access";
import type { KyselyDatabase } from "@carbon/database/client";
import { SCALE } from "@carbon/database/precision";
import {
  cancelManualInspection,
  createManualInspection,
  dispositionInspection,
  upsertInspectionSample
} from "@carbon/database/quality";
import { loadBuildable } from "@packages/planning/src/promising/buildable";
import {
  callersOf,
  keyCaller,
  type TwoCompanies
} from "@tests/helpers/callers";
import {
  type Company,
  createJob,
  createWorkCenter,
  expectPostedJournals,
  journalLinesOf,
  newJournals,
  seedBatch,
  stampCutover,
  USER,
  unwrap
} from "@tests/helpers/company";
import type { Connect, Db } from "@tests/helpers/database";
import { stockPart } from "@tests/helpers/documents";
import { handlesOf, systemServiceOf } from "@tests/helpers/handles";
import { holdUnits, raiseIssue, serialJob } from "@tests/helpers/job-unit-hold";
import { addPart, setMethod } from "@tests/helpers/method";
import { createBin, createPickingList } from "@tests/helpers/picking";
import { createProjectCompany } from "@tests/helpers/project";
import {
  backendPid,
  waitUntilAnyBlockedBy
} from "@tests/helpers/row-lock-race";
import { employeeSession } from "@tests/helpers/session";
import {
  getTestServiceRoleClient,
  operationContext
} from "@tests/helpers/supabase";
import { expect, test } from "@tests/helpers/test";
import { sql, type Transaction } from "kysely";
import { describe, vi } from "vitest";
import {
  assignShipmentLineEntity,
  correctStockMovement,
  postShipment as postDraft,
  updateTrackedEntityExpiry
} from "~/modules/inventory/inventory.server";
import {
  issueMaterial,
  postInventoryAdjustment,
  postPicking,
  postShipment
} from "~/modules/inventory/inventory.service";
import {
  closeJob,
  completeJob,
  deleteProductionQuantity,
  receiveJobOutput,
  reopenJob,
  releaseJobs,
  setJobFields,
  setJobItem,
  updateJobDetails,
  updateProductionQuantity
} from "~/modules/production/production.server";
import {
  getJobReceiptHolds,
  getJobReceiptPreview,
  triggerCorrection,
  triggerRework
} from "~/modules/production/production.service";
import {
  getEarlyReceiptConfirmation,
  getEarlyReceiptSummary,
  getReceiptConfirmation,
  getTrackedReceiptQuantity,
  isSerialReceiptBlockedByHolds
} from "~/modules/production/ui/Jobs/job-complete-logic";
import { closeIssue } from "~/modules/quality/quality.service";
import { updateProductionSettings } from "~/modules/settings/settings.server";
import { invokeCreate, invokePosting } from "~/modules/shared/shared.service";

type Rejection = "Scrap" | "Return to Supplier";
type OpenJob = { jobId: string; operationId: string; materialId: string };
type Scope = { db: Db; companyId: string; groupId: string };

const contextOf = (company: Scope) =>
  operationContext(company, getTestServiceRoleClient(), USER);

const receive = (
  company: Scope,
  input: Parameters<typeof receiveJobOutput>[1]
) => receiveJobOutput(contextOf(company), input);

const complete = (company: Scope, input: Parameters<typeof completeJob>[1]) =>
  completeJob(contextOf(company), input);

const unit = (company: Company, number: number) =>
  `${company.prefix}-unit-${number}`;

const upTo = (count: number) =>
  Array.from({ length: count }, (_, index) => index + 1);

/**
 * An In Progress job for `quantity` whose one operation, its final one, is
 * open for all of them and has reported nothing. Each unit takes one part, at
 * 10. Its units are serials SN-001… unless `serial` is false. The company
 * holds units with open issues.
 */
async function openJob(
  company: Company,
  quantity: number,
  { serial = true }: { serial?: boolean } = {}
): Promise<OpenJob> {
  await stockPart(company, 40);
  const job = serial
    ? await serialJob(company, quantity)
    : await createJob(company, "open", quantity);
  await holdUnits(company, true);
  await seedBatch(company, async (trx) => {
    await trx
      .updateTable("job")
      .set({ status: "In Progress" })
      .where("id", "=", job.jobId)
      .where("companyId", "=", company.companyId)
      .execute();
    await trx
      .updateTable("jobOperation")
      .set({
        status: "In Progress",
        quantityComplete: 0,
        targetQuantity: quantity,
        operationQuantity: quantity
      })
      .where("id", "=", job.operationId)
      .where("companyId", "=", company.companyId)
      .execute();
    await trx
      .updateTable("jobMaterial")
      .set({ quantity: 1, estimatedQuantity: quantity })
      .where("id", "=", job.materialId)
      .where("companyId", "=", company.companyId)
      .execute();
  });
  return job;
}

/** One more operation on the job's routing: after `after`, or beside the
 *  job's own when none is named. */
async function addOperation(
  company: Company,
  job: OpenJob,
  { after, quantity }: { after?: string; quantity: number }
) {
  const first = await company.db
    .selectFrom("jobOperation")
    .select(["processId", "jobMakeMethodId"])
    .where("id", "=", job.operationId)
    .where("companyId", "=", company.companyId)
    .executeTakeFirstOrThrow();
  return seedBatch(company, async (trx) => {
    const added = await trx
      .insertInto("jobOperation")
      .values({
        jobId: job.jobId,
        jobMakeMethodId: first.jobMakeMethodId,
        processId: first.processId,
        description: "Inspect",
        status: "In Progress",
        order: 2,
        operationQuantity: quantity,
        targetQuantity: quantity,
        companyId: company.companyId,
        createdBy: USER
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    if (after) {
      await trx
        .insertInto("jobOperationDependency")
        .values({
          jobId: job.jobId,
          operationId: added.id,
          dependsOnId: after,
          companyId: company.companyId
        })
        .execute();
    }
    return added.id;
  });
}

/** A rework branch that sent units back from the job's operation and has
 *  finished `quantity` of them at its own last operation, which it returns. */
async function addReworkBranch(
  company: Company,
  job: OpenJob,
  quantity: number
) {
  const operationId = await addOperation(company, job, { quantity });
  await seedBatch(company, async (trx) => {
    const branch = await trx
      .insertInto("rework")
      .values({
        jobId: job.jobId,
        triggeredAtJobOperationId: job.operationId,
        targetJobOperationId: job.operationId,
        reason: "Burr",
        quantity,
        requestedById: USER,
        companyId: company.companyId
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    await trx
      .updateTable("jobOperation")
      .set({ reworkId: branch.id, quantityComplete: quantity })
      .where("id", "=", operationId)
      .where("companyId", "=", company.companyId)
      .execute();
  });
  return operationId;
}

/** The floor completes these units at an operation: the job's own unless
 *  one is named. */
async function finishUnits(
  company: Company,
  job: OpenJob,
  numbers: number[],
  operationId = job.operationId
) {
  for (const number of numbers) {
    const posted = await invokePosting(
      handlesOf(company.ctx),
      "issue",
      {
        type: "jobOperationSerialComplete",
        trackedEntityId: unit(company, number),
        quantity: 1,
        jobOperationId: operationId
      },
      issueMaterial
    );
    expect(posted.error).toBeNull();
  }
}

/** The floor sends a unit back from the job's operation to do it again. The
 *  rework's own operation is returned. */
async function sendToRework(company: Company, job: OpenJob, number: number) {
  const dispatched = await triggerRework(
    systemServiceOf(company.ctx, company.groupId),
    {
      jobId: job.jobId,
      triggeredAtJobOperationId: job.operationId,
      targetJobOperationId: job.operationId,
      reason: "Burr",
      quantity: 1,
      trackedEntityIds: [unit(company, number)]
    }
  );
  return dispatched.clonedOperationIds[0]!;
}

/** The floor reports `quantity` good at an operation, with no serial: the
 *  job's own unless one is named. */
const reportFinished = (
  company: Company,
  job: OpenJob,
  quantity: number,
  operationId = job.operationId
) =>
  company.db
    .insertInto("productionQuantity")
    .values({
      jobOperationId: operationId,
      quantity,
      type: "Production",
      companyId: company.companyId,
      createdBy: USER
    })
    .execute();

/** The MES Finish of the job's operation. */
const finishOperation = (company: Company, job: OpenJob) =>
  getTestServiceRoleClient().rpc("finish_mes_job_operation", {
    p_job_operation_id: job.operationId,
    p_company_id: company.companyId,
    p_user_id: USER
  });

/** Quality closes the issue with one disposition for each of its units. */
async function closeIssueWith(
  company: Company,
  issueId: string,
  decisions: [unit: number, disposition: Rejection | "Use As Is"][]
) {
  await seedBatch(company, async (trx) => {
    await trx
      .updateTable("nonConformance")
      .set({ status: "In Progress" })
      .where("id", "=", issueId)
      .where("companyId", "=", company.companyId)
      .execute();
    for (const [number, disposition] of decisions) {
      const row = await trx
        .insertInto("nonConformanceItem")
        .values({
          nonConformanceId: issueId,
          itemId: company.assemblyId,
          disposition,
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
          trackedEntityId: unit(company, number),
          quantity: 1,
          companyId: company.companyId,
          createdBy: USER
        })
        .execute();
    }
  });
  const closed = await closeIssue(getTestServiceRoleClient(), company.db, {
    nonConformanceId: issueId,
    companyId: company.companyId,
    userId: USER
  });
  expect(closed.error).toBeNull();
}

/** Quality raises an issue on each unit and closes it as `disposition`. */
async function rejectUnits(
  company: Company,
  numbers: number[],
  disposition: Rejection
) {
  for (const number of numbers) {
    const issueId = await raiseIssue(company, number);
    await closeIssueWith(company, issueId, [[number, disposition]]);
  }
}

/** Each stock row the job's receipts posted, in the order posted. */
async function receipts(company: Company, jobId: string) {
  const rows = await company.db
    .selectFrom("itemLedger")
    .select(["trackedEntityId", "quantity"])
    .where("companyId", "=", company.companyId)
    .where("documentType", "=", "Job Receipt")
    .where("documentId", "=", jobId)
    .orderBy("entryNumber")
    .execute();
  return rows.map((row) => ({
    unit: row.trackedEntityId
      ? Number(row.trackedEntityId.split("-unit-")[1])
      : null,
    quantity: Number(row.quantity)
  }));
}

/** The unit of each receipt row: a unit received twice is there twice. */
const receivedUnits = async (company: Company, jobId: string) =>
  (await receipts(company, jobId))
    .map((row) => row.unit)
    .sort((a, b) => Number(a) - Number(b));

/** The quantity of each receipt row, in the order posted. */
const receivedQuantities = async (company: Company, jobId: string) =>
  (await receipts(company, jobId)).map((row) => row.quantity);

async function jobState(company: Company, jobId: string) {
  const job = await company.db
    .selectFrom("job")
    .select(["status", "quantityComplete", "quantityReceivedToInventory"])
    .where("id", "=", jobId)
    .where("companyId", "=", company.companyId)
    .executeTakeFirstOrThrow();
  return {
    status: job.status,
    quantityComplete: Number(job.quantityComplete),
    quantityReceivedToInventory: Number(job.quantityReceivedToInventory)
  };
}

/**
 * What the job's receipts posted beside the stock rows: each output cost
 * layer, each journal that moved WIP to stock, the material issued and the WIP
 * still on the job.
 */
async function valuation(company: Company, job: OpenJob) {
  const [layers, discharges, material, wip] = await Promise.all([
    company.db
      .selectFrom("costLedger")
      .select(["quantity", "cost", "remainingQuantity"])
      .where("companyId", "=", company.companyId)
      .where("documentType", "=", "Job Receipt")
      .where("documentId", "=", job.jobId)
      .orderBy("entryNumber")
      .execute(),
    company.db
      .selectFrom("journal")
      .select("description")
      .where("companyId", "=", company.companyId)
      .where("sourceType", "=", "Job Receipt")
      .where((eb) =>
        eb.exists(
          eb
            .selectFrom("journalLine")
            .select("journalLine.id")
            .whereRef("journalLine.journalId", "=", "journal.id")
            .where("journalLine.documentId", "=", job.jobId)
        )
      )
      .orderBy("journalEntryId")
      .execute(),
    company.db
      .selectFrom("jobMaterial")
      .select("quantityIssued")
      .where("id", "=", job.materialId)
      .where("companyId", "=", company.companyId)
      .executeTakeFirstOrThrow(),
    sql<{
      balance: string;
    }>`SELECT job_wip_balance(${job.jobId}, ${company.companyId}) AS balance`.execute(
      company.db
    )
  ]);
  return {
    layers: layers.map((layer) => ({
      quantity: Number(layer.quantity),
      cost: Number(layer.cost),
      remaining: Number(layer.remainingQuantity)
    })),
    discharges: discharges.map((journal) => journal.description),
    issued: Number(material.quantityIssued),
    wip: Number(wip.rows[0]!.balance)
  };
}

/** The account and amount of each line of `journals`. */
const linesOf = async (
  company: Company,
  journals: Awaited<ReturnType<typeof newJournals>>
) =>
  (await journalLinesOf(company, journals)).map(({ accountId, amount }) => ({
    accountId,
    amount
  }));

async function previewOf(company: Company, jobId: string) {
  const preview = await getJobReceiptPreview(
    company.db,
    jobId,
    company.companyId
  );
  if (!preview) throw new Error("Missing job receipt preview");
  return preview;
}

/** What the preview says an early receipt may take. */
async function readiness(company: Company, jobId: string) {
  const { tracking } = await previewOf(company, jobId);
  return {
    finished: tracking.trackedEntities
      .filter((entity) => entity.finishedAtTerminal)
      .map((entity) => Number(entity.id.split("-unit-")[1])),
    reported: tracking.reportedFinishedQuantity,
    unattributable: tracking.unattributablePriorQuantity,
    inconsistent: tracking.finishedSerialsInconsistent
  };
}

/** What a receive dialog opened now would submit for a total of
 *  `quantityComplete`: its snapshot, and the finished serials it shows. */
async function receiveConfirmation(
  company: Company,
  jobId: string,
  quantityComplete: number
) {
  const preview = await previewOf(company, jobId);
  const ready = preview.tracking.trackedEntities.filter(
    (entity) =>
      entity.finishedAtTerminal && !entity.held && entity.received === null
  );
  return {
    jobId,
    quantityComplete,
    expectedReceiptPreview: preview.earlyReceiptPreview,
    expectedUnitIds: ready
      .slice(0, quantityComplete - preview.quantityReceivedToInventory)
      .map((entity) => entity.id)
  };
}

/** What the Complete dialog opened now would submit for a total of
 *  `quantityComplete`. */
async function completeConfirmation(
  company: Company,
  jobId: string,
  quantityComplete: number
) {
  const preview = await previewOf(company, jobId);
  const choice = getTrackedReceiptQuantity(preview)?.choice;
  const newUnits = quantityComplete - preview.quantityReceivedToInventory;
  return {
    jobId,
    quantityComplete,
    ...getReceiptConfirmation(
      preview,
      choice?.mode === "serials" ? choice.serials.slice(0, newUnits) : undefined
    )
  };
}

/**
 * Starts `first`, then `second`, while another connection holds `row`, and
 * lets the row go once both wait: on the row, or behind the call that does.
 * A call that waits on one of the job's units has the job already, so `first`
 * goes first.
 */
async function queuedBehind<A, B>(
  connect: Connect,
  row: { table: "job" | "trackedEntity"; id: string },
  first: () => PromiseLike<A>,
  second: () => PromiseLike<B>
): Promise<[A, B]> {
  const holder = await connect();
  const monitor = await connect();
  const pid = await backendPid(holder);
  const waiting = (count: number) =>
    vi.waitUntil(
      async () => {
        const { rows } = await sql<{ count: number }>`
          WITH direct AS (
            SELECT pid FROM pg_stat_activity
            WHERE ${pid} = ANY(pg_blocking_pids(pid))
          )
          SELECT count(*)::int AS count FROM pg_stat_activity a
          WHERE a.pid IN (SELECT pid FROM direct)
            OR pg_blocking_pids(a.pid) && (SELECT array_agg(pid) FROM direct)
        `.execute(monitor);
        return rows[0]!.count === count;
      },
      { timeout: 15_000, interval: 20 }
    );
  let a: Promise<A> | undefined;
  let b: Promise<B> | undefined;
  try {
    await holder.transaction().execute(async (trx) => {
      await sql`SELECT 1 FROM ${sql.table(row.table)} WHERE "id" = ${row.id} FOR UPDATE`.execute(
        trx
      );
      a = Promise.resolve(first());
      await waiting(1);
      b = Promise.resolve(second());
      await waiting(2);
    });
    return [await a!, await b!];
  } finally {
    await Promise.allSettled([a, b]);
  }
}

/**
 * A four-unit serial job with 100 of labor not yet in the ledger. Units 1 and
 * 2 are finished.
 */
async function costedJob(company: Company) {
  const job = await openJob(company, 4);
  const workCenterId = await createWorkCenter(company);
  await seedBatch(company, (trx) =>
    trx
      .updateTable("accountDefault")
      .set({ laborAbsorptionAccount: company.account("labor-absorption") })
      .where("companyId", "=", company.companyId)
      .execute()
  );
  const costed = { ...job, workCenterId };
  // 100 minutes at 60 an hour.
  await addLabor(company, costed, "08:00", "09:40");
  await finishUnits(company, job, [1, 2]);
  return costed;
}

/** Labor on the job's operation that no journal holds yet. */
const addLabor = (
  company: Company,
  job: OpenJob & { workCenterId: string },
  from: string,
  to: string
) =>
  company.db
    .insertInto("productionEvent")
    .values({
      jobOperationId: job.operationId,
      type: "Labor",
      employeeId: USER,
      workCenterId: job.workCenterId,
      startTime: `2026-12-01T${from}:00Z`,
      endTime: `2026-12-01T${to}:00Z`,
      companyId: company.companyId,
      createdBy: USER
    })
    .execute();

/** The material is issued once, before any receipts. The whole job costs $2,000. */
async function fundedJob(
  company: Company,
  method: "FIFO" | "Average",
  serial = false
) {
  const periodId = await stampCutover(company);
  await seedBatch(company, async (trx) => {
    await trx
      .updateTable("itemCost")
      .set({ unitCost: 100 })
      .where("companyId", "=", company.companyId)
      .where("itemId", "=", company.partId)
      .execute();
    await trx
      .updateTable("itemCost")
      .set({ costingMethod: method })
      .where("companyId", "=", company.companyId)
      .where("itemId", "=", company.assemblyId)
      .execute();
    await trx
      .updateTable("accountDefault")
      .set({ materialVarianceAccount: company.account("adjustment-variance") })
      .where("companyId", "=", company.companyId)
      .execute();
  });
  const job = await openJob(company, 20, { serial });
  const issues = await newJournals(company, async () => {
    unwrap(
      await invokePosting(
        handlesOf(company.ctx),
        "issue",
        {
          type: "partToOperation",
          id: job.operationId,
          itemId: company.partId,
          materialId: job.materialId,
          quantity: 20,
          adjustmentType: "Negative Adjmt."
        },
        issueMaterial
      )
    );
  });
  expect(await linesOf(company, issues)).toEqual([
    { accountId: company.account("inventory"), amount: -2000 },
    { accountId: company.account("wip"), amount: 2000 }
  ]);
  expect(await valuation(company, job)).toMatchObject({
    issued: 20,
    wip: 2000
  });
  return { ...job, periodId };
}

async function outputCost(company: Company) {
  const row = await company.db
    .selectFrom("itemCost")
    .select("unitCost")
    .where("companyId", "=", company.companyId)
    .where("itemId", "=", company.assemblyId)
    .executeTakeFirstOrThrow();
  return row.unitCost;
}

/** Link a customer order before production so the shipment draws from this job. */
async function orderOutput(company: Company, job: OpenJob, quantity: number) {
  const { companyId, assemblyId, locationId, customerId } = company;
  const salesOrderId = `${company.prefix}-order`;
  const salesOrderLineId = `${company.prefix}-line`;
  await seedBatch(company, async (trx) => {
    await trx
      .insertInto("salesOrder")
      .values({
        id: salesOrderId,
        salesOrderId: "SO-1",
        customerId,
        currencyCode: "USD",
        exchangeRate: 1,
        status: "To Ship and Invoice",
        locationId,
        companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("salesOrderShipment")
      .values({ id: salesOrderId, companyId })
      .execute();
    await trx
      .insertInto("salesOrderLine")
      .values({
        id: salesOrderLineId,
        salesOrderId,
        salesOrderLineType: "Part",
        itemId: assemblyId,
        saleQuantity: quantity,
        unitPrice: 150,
        methodType: "Make to Order",
        unitOfMeasureCode: "EA",
        locationId,
        companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .updateTable("job")
      .set({ salesOrderId, salesOrderLineId })
      .where("id", "=", job.jobId)
      .where("companyId", "=", companyId)
      .execute();
  });
  return { salesOrderId, salesOrderLineId };
}

/** Ship `quantity` for the order. The draft offers `drafted`; when that is
 *  less, a person raises it to include stock the job did not make. */
async function shipOutput(
  company: Company,
  salesOrderId: string,
  periodId: string,
  quantity: number,
  cost: number,
  drafted = quantity
) {
  const { id: shipmentId } = unwrap(
    await invokeCreate(handlesOf(company.ctx), {
      type: "shipmentFromSalesOrder",
      salesOrderId,
      locationId: company.locationId
    })
  );
  const line = company.db
    .updateTable("shipmentLine")
    .where("companyId", "=", company.companyId)
    .where("shipmentId", "=", shipmentId);
  if (drafted !== quantity)
    expect(
      await line
        .set({ shippedQuantity: quantity })
        .where("shippedQuantity", "=", drafted)
        .returning("shippedQuantity")
        .execute()
    ).toEqual([{ shippedQuantity: quantity }]);
  const journals = await newJournals(company, async () => {
    unwrap(
      await invokePosting(
        handlesOf(company.ctx),
        "post-shipment",
        { type: "post", shipmentId },
        postShipment
      )
    );
  });
  await expectPostedJournals(company, journals, "Sales Shipment", periodId);
  expect(await linesOf(company, journals)).toEqual([
    { accountId: company.account("cogs"), amount: cost },
    { accountId: company.account("finished-goods"), amount: -cost }
  ]);
  const sale = await company.db
    .selectFrom("costLedger")
    .select(["quantity", "cost"])
    .where("companyId", "=", company.companyId)
    .where("itemId", "=", company.assemblyId)
    .where("documentType", "=", "Sales Shipment")
    .where("documentId", "=", shipmentId)
    .execute();
  expect(sale).toEqual([{ quantity: -quantity, cost: -cost }]);
  return shipmentId;
}

test("a cost-free early receipt and its completion open layers at no cost and keep the item cost", async ({
  company
}) => {
  const job = await openJob(company, 10, { serial: false });
  await seedBatch(company, async (trx) => {
    await trx
      .updateTable("jobMaterial")
      .set({ quantity: 0, estimatedQuantity: 0 })
      .where("companyId", "=", company.companyId)
      .where("id", "=", job.materialId)
      .execute();
    await trx
      .updateTable("itemCost")
      .set({ costingMethod: "FIFO", unitCost: 50 })
      .where("companyId", "=", company.companyId)
      .where("itemId", "=", company.assemblyId)
      .execute();
  });
  await reportFinished(company, job, 6);
  expect(
    await receive(company, { jobId: job.jobId, quantityComplete: 6 })
  ).toBeOk();
  const layers = [
    { quantity: 6, cost: 0, remaining: 6 },
    { quantity: 4, cost: 0, remaining: 4 }
  ];
  expect.soft(await outputCost(company)).toBe(50);
  expect
    .soft((await valuation(company, job)).layers)
    .toEqual(layers.slice(0, 1));

  await reportFinished(company, job, 4);
  expect(
    await complete(company, { jobId: job.jobId, quantityComplete: 10 })
  ).toBeOk();
  expect(await receivedQuantities(company, job.jobId)).toEqual([6, 4]);
  expect.soft(await outputCost(company)).toBe(50);
  expect((await valuation(company, job)).layers).toEqual(layers);
});

test.for(["FIFO", "LIFO", "Average"] as const)(
  "20 units sell for the 1,200 their job cost when 15 were received before any of it under %s",
  async (method, { company }) => {
    const periodId = await stampCutover(company);
    const job = await openJob(company, 20, { serial: false });
    const { jobId } = job;
    const workCenterId = await createWorkCenter(company);
    await seedBatch(company, async (trx) => {
      await trx
        .updateTable("jobMaterial")
        .set({ quantity: 0, estimatedQuantity: 0 })
        .where("companyId", "=", company.companyId)
        .where("id", "=", job.materialId)
        .execute();
      await trx
        .updateTable("itemCost")
        .set({ costingMethod: method, unitCost: 90 })
        .where("companyId", "=", company.companyId)
        .where("itemId", "=", company.assemblyId)
        .execute();
      await trx
        .updateTable("accountDefault")
        .set({ laborAbsorptionAccount: company.account("labor-absorption") })
        .where("companyId", "=", company.companyId)
        .execute();
    });
    const { salesOrderId } = await orderOutput(company, job, 20);
    await reportFinished(company, job, 15);
    expect(await receive(company, { jobId, quantityComplete: 15 })).toBeOk();
    // 20 hours at 60 an hour, logged after the receipt.
    await addLabor(company, { ...job, workCenterId }, "00:00", "20:00");
    await reportFinished(company, job, 5);
    expect(await complete(company, { jobId, quantityComplete: 20 })).toBeOk();
    await shipOutput(company, salesOrderId, periodId, 20, 1200);
  }
);

test.for(["FIFO", "LIFO", "Average"] as const)(
  "a receipt at no cost keeps the last unit cost when earlier sales took stock below zero under %s",
  async (method, { company }) => {
    const periodId = await stampCutover(company);
    const job = await openJob(company, 20, { serial: false });
    const { jobId } = job;
    await seedBatch(company, async (trx) => {
      await trx
        .updateTable("jobMaterial")
        .set({ quantity: 0, estimatedQuantity: 0 })
        .where("companyId", "=", company.companyId)
        .where("id", "=", job.materialId)
        .execute();
      await trx
        .updateTable("itemCost")
        .set({ costingMethod: method, unitCost: 60 })
        .where("companyId", "=", company.companyId)
        .where("itemId", "=", company.assemblyId)
        .execute();
      await trx
        .insertInto("itemLedger")
        .values({
          companyId: company.companyId,
          itemId: company.assemblyId,
          locationId: company.locationId,
          quantity: -5,
          entryType: "Negative Adjmt.",
          postingDate: company.today,
          createdBy: USER
        })
        .execute();
    });
    const { salesOrderId } = await orderOutput(company, job, 20);
    await reportFinished(company, job, 15);
    expect(await receive(company, { jobId, quantityComplete: 15 })).toBeOk();
    // As after Complete and Reopen: no layer at zero, which the units that
    // already left would use up, and no Average cost below zero.
    expect((await valuation(company, job)).layers).toEqual([]);
    expect(await outputCost(company)).toBe(60);
    await shipOutput(company, salesOrderId, periodId, 15, 900);
  }
);

describe("proportional job receipt cost", () => {
  async function setProportionalCost(as: TwoCompanies["as"], enabled: boolean) {
    const admin = as.employee({ "settings.production": "all" });
    expect(
      await updateProductionSettings(admin, {
        proportionalJobReceiptCost: enabled
      })
    ).toBeOk();
  }

  async function draftOutput(company: Company, salesOrderId: string) {
    const { id } = unwrap(
      await invokeCreate(handlesOf(company.ctx), {
        type: "shipmentFromSalesOrder",
        salesOrderId,
        locationId: company.locationId
      })
    );
    return company.db
      .selectFrom("shipmentLine")
      .select(["shipmentId", "shippedQuantity"])
      .where("companyId", "=", company.companyId)
      .where("shipmentId", "=", id)
      .executeTakeFirstOrThrow();
  }

  const moveOutput = (
    company: Company,
    shipmentId: string,
    type: "post" | "void"
  ) =>
    invokePosting(
      handlesOf(company.ctx),
      "post-shipment",
      { type, shipmentId },
      postShipment
    );

  test.for(
    (["FIFO", "Average"] as const).flatMap((method) =>
      [true, false].map((proportional) => ({ method, proportional }))
    )
  )(
    "voiding a corrected shipment restores only the sale under $method (proportional $proportional)",
    async ({ method, proportional }, { company, as }) => {
      const { db, companyId, assemblyId } = company;
      const job = await fundedJob(company, method);
      const { jobId, periodId } = job;
      const { salesOrderId } = await orderOutput(company, job, 20);
      await setProportionalCost(as, proportional);
      await reportFinished(company, job, 10);
      expect(await receive(company, { jobId, quantityComplete: 10 })).toBeOk();

      const cost = proportional ? 1000 : 2000;
      const shipmentId = await shipOutput(
        company,
        salesOrderId,
        periodId,
        10,
        cost
      );
      const { id } = await db
        .selectFrom("itemLedger")
        .select("id")
        .where("companyId", "=", companyId)
        .where("itemId", "=", assemblyId)
        .where("documentId", "=", shipmentId)
        .where("quantity", "=", -10)
        .executeTakeFirstOrThrow();

      // The two corrections share the shipment ID and cancel one another.
      for (const correctedQuantity of [-9, -10]) {
        expect(
          await correctStockMovement(contextOf(company), {
            itemLedgerId: id,
            correctedQuantity
          })
        ).toBeOk();
      }
      const balances = async () => {
        const { rows } = await sql`
          SELECT sum(quantity) AS units, sum(cost) AS value,
            sum("remainingQuantity") AS remaining,
            (SELECT sum(quantity) FROM "itemLedger"
              WHERE "companyId" = ${companyId} AND "itemId" = ${assemblyId}) AS stock,
            (SELECT sum(amount) FROM "journalLine"
              WHERE "companyId" = ${companyId} AND "accountId" = ${company.account("cogs")}) AS cogs,
            (SELECT sum(amount) FROM "journalLine"
              WHERE "companyId" = ${companyId} AND "accountId" = ${company.account("finished-goods")}) AS goods,
            job_wip_balance(${jobId}, ${companyId}) AS wip
          FROM "costLedger"
          WHERE "companyId" = ${companyId} AND "itemId" = ${assemblyId}
        `.execute(db);
        return rows[0];
      };
      expect(await balances()).toMatchObject({ stock: 0, units: 0, value: 0 });
      unwrap(await moveOutput(company, shipmentId, "void"));
      expect.soft(await balances()).toMatchObject({
        stock: 10,
        units: 10,
        value: cost,
        goods: cost,
        cogs: 0,
        ...(method === "FIFO" && { remaining: 10 })
      });
      expect(await complete(company, { jobId, quantityComplete: 20 })).toBeOk();
      expect(await closeJob(contextOf(company), { jobId })).toBeOk();
      expect.soft(await balances()).toMatchObject({
        stock: 20,
        units: 20,
        value: 2000,
        goods: 2000,
        wip: 0
      });
      await shipOutput(company, salesOrderId, periodId, 20, 2000);
      expect(await balances()).toMatchObject({
        stock: 0,
        units: 0,
        value: 0,
        goods: 0,
        cogs: 2000,
        wip: 0,
        ...(method === "FIFO" && { remaining: 0 })
      });
    }
  );

  test.for(
    (["FIFO", "Average"] as const).flatMap((method) =>
      [true, false].map((proportional) => ({ method, proportional }))
    )
  )(
    "a stock warning cannot ship unreceived production under $method (proportional $proportional)",
    async ({ method, proportional }, { company, as }) => {
      const job = await fundedJob(company, method);
      const { jobId, periodId } = job;
      const { salesOrderId } = await orderOutput(company, job, 20);
      await setProportionalCost(as, proportional);
      await reportFinished(company, job, 15);
      expect(await receive(company, { jobId, quantityComplete: 10 })).toBeOk();
      const draft = await draftOutput(company, salesOrderId);
      expect.soft(draft.shippedQuantity).toBe(10);
      const { shipmentId } = draft;
      const change = (shippedQuantity: number) =>
        company.db
          .updateTable("shipmentLine")
          .set({ shippedQuantity })
          .where("companyId", "=", company.companyId)
          .where("shipmentId", "=", shipmentId)
          .execute();
      await change(15);
      const refused = await postDraft(contextOf(company), {
        shipmentId,
        acknowledged: true
      });
      expect(refused).toBeRefused({
        message: expect.stringMatching(/stock|receiv/i)
      });
      expect(
        await company.db
          .selectFrom("itemLedger")
          .select("quantity")
          .where("companyId", "=", company.companyId)
          .where("documentId", "=", shipmentId)
          .execute()
      ).toEqual([]);
      await change(10);
      const first = await newJournals(company, async () => {
        unwrap(await moveOutput(company, shipmentId, "post"));
      });
      const cost = proportional ? 1000 : 2000;
      expect(await linesOf(company, first)).toEqual([
        { accountId: company.account("cogs"), amount: cost },
        { accountId: company.account("finished-goods"), amount: -cost }
      ]);
      if (proportional) {
        const workCenterId = await createWorkCenter(company);
        await seedBatch(company, (trx) =>
          trx
            .updateTable("accountDefault")
            .set({
              laborAbsorptionAccount: company.account("labor-absorption")
            })
            .where("companyId", "=", company.companyId)
            .execute()
        );
        await addLabor(company, { ...job, workCenterId }, "10:00", "11:00");
      }
      await reportFinished(company, job, 5);
      expect(await complete(company, { jobId, quantityComplete: 20 })).toBeOk();
      expect(await closeJob(contextOf(company), { jobId })).toBeOk();
      const last = await draftOutput(company, salesOrderId);
      expect(last.shippedQuantity).toBe(10);
      const posted = await newJournals(company, async () => {
        unwrap(await moveOutput(company, last.shipmentId, "post"));
      });
      if (proportional) {
        await expectPostedJournals(company, posted, "Sales Shipment", periodId);
        expect(await linesOf(company, posted)).toEqual([
          { accountId: company.account("cogs"), amount: 1060 },
          { accountId: company.account("finished-goods"), amount: -1060 }
        ]);
      } else
        expect(await linesOf(company, posted)).toEqual([
          { accountId: company.account("cogs"), amount: 0 },
          { accountId: company.account("finished-goods"), amount: 0 }
        ]);
      const totals = await company.db
        .selectFrom("costLedger")
        .where("companyId", "=", company.companyId)
        .where("itemId", "=", company.assemblyId)
        .select([
          sql<number>`sum(cost)`.as("cost"),
          sql<number>`sum(quantity)`.as("quantity")
        ])
        .executeTakeFirstOrThrow();
      expect(totals).toEqual({ cost: 0, quantity: 0 });
      const value = await valuation(company, job);
      expect(value.wip).toBe(0);
      if (method === "FIFO")
        expect(value.layers.map((layer) => layer.remaining)).toEqual([0, 0]);
    }
  );

  test.for(["post", "void"] as const)(
    "a shipment %s waiting on a floor report preserves the new production",
    async (type, { company, connect }) => {
      const job = await fundedJob(company, "FIFO");
      const { jobId } = job;
      const { salesOrderId } = await orderOutput(company, job, 20);
      await reportFinished(company, job, 15);
      expect(await receive(company, { jobId, quantityComplete: 15 })).toBeOk();
      const { shipmentId } = await draftOutput(company, salesOrderId);
      if (type === "void")
        unwrap(await moveOutput(company, shipmentId, "post"));
      const floor = { ...company, db: await connect() };
      const [, result] = await queuedBehind(
        connect,
        { table: "job", id: jobId },
        () => reportFinished(floor, job, 3),
        () => moveOutput(company, shipmentId, type)
      );
      unwrap(result);
      expect(await receive(company, { jobId, quantityComplete: 18 })).toBeOk();
      const counts = await company.db
        .selectFrom("job as j")
        .innerJoin("jobOperation as op", "op.jobId", "j.id")
        .select([
          "op.quantityComplete as reported",
          "j.quantityComplete as good",
          "j.quantityReceivedToInventory as received",
          "j.quantityShipped as shipped"
        ])
        .where("j.companyId", "=", company.companyId)
        .where("j.id", "=", jobId)
        .executeTakeFirstOrThrow();
      expect.soft(counts).toEqual({
        reported: 18,
        good: 18,
        received: 18,
        shipped: type === "post" ? 15 : 0
      });
      expect((await draftOutput(company, salesOrderId)).shippedQuantity).toBe(
        type === "post" ? 3 : 18
      );
    }
  );

  test("two jobs on one order line each draft what they put in stock", async ({
    company,
    as
  }) => {
    const { companyId, assemblyId, db, locationId } = company;
    const first = await fundedJob(company, "FIFO");
    await setProportionalCost(as, true);
    const { salesOrderId, salesOrderLineId } = await orderOutput(
      company,
      first,
      35
    );
    const second = await createJob(company, "second", 10);
    await seedBatch(company, async (trx) => {
      await trx
        .updateTable("job")
        .set({ salesOrderId, salesOrderLineId, status: "In Progress" })
        .where("companyId", "=", companyId)
        .where("id", "=", second.jobId)
        .execute();
      await trx
        .updateTable("jobOperation")
        .set({
          status: "In Progress",
          quantityComplete: 0,
          operationQuantity: 10,
          targetQuantity: 10
        })
        .where("companyId", "=", companyId)
        .where("id", "=", second.operationId)
        .execute();
      await trx
        .updateTable("itemCost")
        .set({ unitCost: 100 })
        .where("companyId", "=", companyId)
        .where("itemId", "=", assemblyId)
        .execute();
    });
    await stockPart({ ...company, partId: assemblyId }, 5);
    await reportFinished(company, first, 15);
    await reportFinished(company, second, 6);
    expect(
      await receive(company, { jobId: first.jobId, quantityComplete: 10 })
    ).toBeOk();
    expect(
      await receive(company, { jobId: second.jobId, quantityComplete: 5 })
    ).toBeOk();
    const { id } = unwrap(
      await invokeCreate(handlesOf(company.ctx), {
        type: "shipmentFromSalesOrderLine",
        salesOrderLineId,
        locationId
      })
    );
    const drafted = async (shipmentId: string) =>
      (
        await db
          .selectFrom("shipmentLine")
          .where("companyId", "=", companyId)
          .where("shipmentId", "=", shipmentId)
          .select(sql<number>`sum("shippedQuantity")`.as("total"))
          .executeTakeFirstOrThrow()
      ).total;
    expect(await drafted(id)).toBe(15);
    unwrap(await moveOutput(company, id, "post"));
    const left = async () => {
      const { rows } = await sql<{
        stock: number;
        production: number;
        uncovered: number;
      }>`
        SELECT inv."quantityOnHand" AS stock, inv."quantityOnProductionOrder" AS production,
               line."quantityToSend" AS uncovered
        FROM get_inventory_quantities(${companyId}, ${locationId}, ${assemblyId}) inv
        JOIN "openSalesOrderLines" line ON line."itemId" = inv.id
        WHERE line.id = ${salesOrderLineId} AND line."companyId" = ${companyId}
      `.execute(db);
      return rows[0];
    };
    expect(await left()).toEqual({ stock: 5, production: 15, uncovered: 5 });
    unwrap(await moveOutput(company, id, "void"));
    expect(await left()).toEqual({ stock: 20, production: 15, uncovered: 20 });
    const next = await draftOutput(company, salesOrderId);
    expect(await drafted(next.shipmentId)).toBe(15);
    unwrap(await moveOutput(company, next.shipmentId, "post"));
    expect(
      await complete(company, { jobId: first.jobId, quantityComplete: 20 })
    ).toBeOk();
    expect(
      await complete(company, { jobId: second.jobId, quantityComplete: 10 })
    ).toBeOk();
    expect(await left()).toEqual({ stock: 20, production: 0, uncovered: 20 });
    const last = await draftOutput(company, salesOrderId);
    expect(await drafted(last.shipmentId)).toBe(15);
    unwrap(await moveOutput(company, last.shipmentId, "post"));
    unwrap(await moveOutput(company, last.shipmentId, "void"));
    expect((await jobState(company, first.jobId)).status).toBe("Completed");
    expect((await jobState(company, second.jobId)).status).toBe("Completed");
  });

  test.for([
    { action: "receive", quantity: 15 },
    { action: "complete", quantity: 20 }
  ] as const)(
    "all $quantity units a job put in stock can ship when earlier sales left the location short ($action)",
    async ({ action, quantity }, { company }) => {
      const job = await fundedJob(company, "FIFO");
      const { jobId } = job;
      const { salesOrderId } = await orderOutput(company, job, 20);
      await company.db
        .insertInto("itemLedger")
        .values({
          companyId: company.companyId,
          itemId: company.assemblyId,
          locationId: company.locationId,
          quantity: -5,
          entryType: "Negative Adjmt.",
          postingDate: company.today,
          createdBy: USER
        })
        .execute();
      await reportFinished(company, job, quantity);
      const post = action === "receive" ? receive : complete;
      expect(
        await post(company, { jobId, quantityComplete: quantity })
      ).toBeOk();
      const draft = await draftOutput(company, salesOrderId);
      expect.soft(draft.shippedQuantity).toBe(quantity);
      unwrap(await moveOutput(company, draft.shipmentId, "post"));
    }
  );

  test("a job that has received nothing ships what the floor reported, and completes once all of it has", async ({
    company
  }) => {
    const job = await fundedJob(company, "FIFO");
    const { jobId } = job;
    const { salesOrderId } = await orderOutput(company, job, 20);
    await reportFinished(company, job, 8);
    const first = await draftOutput(company, salesOrderId);
    expect(first.shippedQuantity).toBe(8);
    unwrap(await moveOutput(company, first.shipmentId, "post"));
    expect(await jobState(company, jobId)).toEqual({
      status: "In Progress",
      quantityComplete: 8,
      quantityReceivedToInventory: 0
    });
    const rest = await draftOutput(company, salesOrderId);
    expect(rest.shippedQuantity).toBe(0);
    await company.db
      .updateTable("shipmentLine")
      .set({ shippedQuantity: 12 })
      .where("companyId", "=", company.companyId)
      .where("shipmentId", "=", rest.shipmentId)
      .execute();
    unwrap(await moveOutput(company, rest.shipmentId, "post"));
    expect((await jobState(company, jobId)).status).toBe("Completed");
    unwrap(await moveOutput(company, rest.shipmentId, "void"));
    expect((await jobState(company, jobId)).status).toBe("In Progress");
  });

  test.for([
    { method: "FIFO", lastCost: 100, first: 1000, rest: 1000 },
    { method: "Average", lastCost: 50, first: 500, rest: 1500 }
  ] as const)(
    "$method: a job that shipped units it never received refuses an early receipt, and one completion books all 2,000",
    async ({ method, lastCost, first, rest }, { company }) => {
      const job = await fundedJob(company, method);
      const { jobId, periodId } = job;
      await company.db
        .updateTable("itemCost")
        .set({ unitCost: lastCost })
        .where("companyId", "=", company.companyId)
        .where("itemId", "=", company.assemblyId)
        .execute();
      const { salesOrderId } = await orderOutput(company, job, 20);
      await reportFinished(company, job, 10);
      await shipOutput(company, salesOrderId, periodId, 10, first);

      expect(
        await receive(company, { jobId, quantityComplete: 10 })
      ).toBeRefused({
        message: expect.stringContaining(
          "shipped units that were never received"
        )
      });
      expect((await valuation(company, job)).wip).toBe(2000);

      await reportFinished(company, job, 10);
      expect(await jobState(company, jobId)).toMatchObject({
        status: "Completed",
        quantityReceivedToInventory: 20
      });
      await shipOutput(company, salesOrderId, periodId, 10, rest);
    }
  );

  const allocationCases = [
    { first: true, next: true, costs: [1500, 300, 200] },
    { first: false, next: false, costs: [2000, 0, 0] },
    { first: true, next: false, costs: [1500, 500, 0] },
    { first: false, next: true, costs: [2000, 0, 0] }
  ] as const;
  test.for(
    (["FIFO", "Average"] as const).flatMap((method) =>
      allocationCases.map((allocation) => ({ method, ...allocation }))
    )
  )(
    "$method ships all 20 units for the 2,000 issued upfront (proportional $first then $next)",
    async ({ method, first, next, costs }, { as, company }) => {
      const job = await fundedJob(company, method);
      const { jobId, periodId } = job;
      const { salesOrderId } = await orderOutput(company, job, 20);
      await setProportionalCost(as, first);
      const journals = await newJournals(company, async () => {
        await reportFinished(company, job, 15);
        expect(
          await receive(company, { jobId, quantityComplete: 15 })
        ).toBeOk();
        expect((await valuation(company, job)).wip).toBe(first ? 500 : 0);
        expect(await outputCost(company)).toBeCloseTo(costs[0] / 15, SCALE);
        await setProportionalCost(as, next);
        await reportFinished(company, job, 3);
        expect(
          await receive(company, { jobId, quantityComplete: 18 })
        ).toBeOk();
        expect((await valuation(company, job)).wip).toBe(
          first && next ? 200 : 0
        );
        expect(await outputCost(company)).toBeCloseTo(
          // A receipt at no cost leaves the FIFO unit cost at the last one paid.
          method === "Average"
            ? (costs[0] + costs[1]) / 18
            : costs[1] / 3 || costs[0] / 15,
          SCALE
        );
        expect(
          await complete(company, { jobId, quantityComplete: 20 })
        ).toBeOk();
      });
      await expectPostedJournals(company, journals, "Job Receipt", periodId);
      // A zero-value receipt changes the cost basis without posting an empty journal.
      const transfers = costs.filter((cost) => cost > 0);
      expect(await linesOf(company, journals)).toEqual([
        ...transfers
          .map((amount) => ({
            accountId: company.account("finished-goods"),
            amount
          }))
          .reverse(),
        ...transfers.map((amount) => ({
          accountId: company.account("wip"),
          amount: -amount
        }))
      ]);
      expect(await receivedQuantities(company, jobId)).toEqual([15, 3, 2]);
      const layers = [
        { quantity: 15, cost: costs[0], remaining: 15 },
        { quantity: 3, cost: costs[1], remaining: 3 },
        { quantity: 2, cost: costs[2], remaining: 2 }
      ];
      expect(await valuation(company, job)).toMatchObject({
        layers,
        issued: 20,
        wip: 0
      });
      expect(await outputCost(company)).toBeCloseTo(
        method === "Average"
          ? 100
          : costs[2] / 2 || costs[1] / 3 || costs[0] / 15,
        SCALE
      );
      await shipOutput(company, salesOrderId, periodId, 20, 2000);
      if (method === "FIFO") {
        expect((await valuation(company, job)).layers).toEqual(
          layers.map((layer) => ({ ...layer, remaining: 0 }))
        );
      }
    }
  );

  test("shipping every early serial still leaves the job waiting for an open issue", async ({
    company,
    as
  }) => {
    const job = await fundedJob(company, "FIFO", true);
    const { jobId, periodId } = job;
    const { salesOrderId } = await orderOutput(company, job, 2);
    await setProportionalCost(as, true);
    await finishUnits(company, job, [1, 2]);
    expect(await receive(company, { jobId, quantityComplete: 2 })).toBeOk();
    await shipOutput(company, salesOrderId, periodId, 2, 200);
    const issue = await raiseIssue(company, 3);
    const confirmation = await completeConfirmation(company, jobId, 2);
    expect(await complete(company, confirmation)).toBeRefused({
      message: expect.stringMatching(/blocked by a quality issue/)
    });
    expect(await jobState(company, jobId)).toMatchObject({
      status: "In Progress",
      quantityReceivedToInventory: 2
    });
    await closeIssueWith(company, issue, [[3, "Scrap"]]);
    expect(
      await complete(company, await completeConfirmation(company, jobId, 2))
    ).toBeOk();
    expect(await receivedUnits(company, jobId)).toEqual([1, 2]);
  });

  test.for(["FIFO", "Average"] as const)(
    "15 good serials, three accepted and two scrapped leave 1,800 in COGS and 200 in variance under %s",
    async (method, { as, company }) => {
      const job = await fundedJob(company, method, true);
      const { jobId, periodId } = job;
      const { salesOrderId } = await orderOutput(company, job, 18);
      await setProportionalCost(as, true);
      await finishUnits(company, job, upTo(15));
      const held = [16, 17, 18, 19, 20];
      const issues = await Promise.all(
        held.map((number) => raiseIssue(company, number))
      );
      const first = await receiveConfirmation(company, jobId, 15);
      expect(first.expectedUnitIds.sort()).toEqual(
        upTo(15)
          .map((number) => unit(company, number))
          .sort()
      );
      const firstPosting = await newJournals(company, async () => {
        expect(await receive(company, first)).toBeOk();
        expect(await receive(company, first)).toBeRefused(STALE_RECEIPT);
        expect(
          await receive(company, { jobId, quantityComplete: 15 })
        ).toBeOk();
      });
      await expectPostedJournals(
        company,
        firstPosting,
        "Job Receipt",
        periodId
      );
      expect(await linesOf(company, firstPosting)).toEqual([
        { accountId: company.account("finished-goods"), amount: 1500 },
        { accountId: company.account("wip"), amount: -1500 }
      ]);
      expect(await receivedUnits(company, jobId)).toEqual(upTo(15));
      expect((await jobState(company, jobId)).status).toBe("In Progress");
      expect((await valuation(company, job)).wip).toBe(500);
      expect(
        (await getJobReceiptHolds(company.db, jobId, company.companyId)).map(
          (entry) => entry.id
        )
      ).toEqual(held.map((number) => unit(company, number)));

      for (const [index, number] of held.entries()) {
        await closeIssueWith(company, issues[index]!, [
          [number, number <= 18 ? "Use As Is" : "Scrap"]
        ]);
      }
      await finishUnits(company, job, [16, 17, 18]);
      const secondPosting = await newJournals(company, async () => {
        expect(
          await receive(company, await receiveConfirmation(company, jobId, 18))
        ).toBeOk();
      });
      await expectPostedJournals(
        company,
        secondPosting,
        "Job Receipt",
        periodId
      );
      expect(await linesOf(company, secondPosting)).toEqual([
        { accountId: company.account("finished-goods"), amount: 300 },
        { accountId: company.account("wip"), amount: -300 }
      ]);
      expect(
        await complete(company, await completeConfirmation(company, jobId, 18))
      ).toBeOk();
      expect(await valuation(company, job)).toMatchObject({
        issued: 20,
        wip: 200,
        layers: [
          { quantity: 15, cost: 1500, remaining: 15 },
          { quantity: 3, cost: 300, remaining: 3 }
        ]
      });
      const closing = await newJournals(company, async () => {
        expect(await closeJob(contextOf(company), { jobId })).toBeOk();
      });
      await expectPostedJournals(company, closing, "Job Close", periodId);
      expect(await linesOf(company, closing)).toEqual([
        { accountId: company.account("adjustment-variance"), amount: 200 },
        { accountId: company.account("wip"), amount: -200 }
      ]);
      expect(await jobState(company, jobId)).toEqual({
        status: "Closed",
        quantityComplete: 18,
        quantityReceivedToInventory: 18
      });
      expect(await receivedUnits(company, jobId)).toEqual(upTo(18));
      const shipmentId = await shipOutput(
        company,
        salesOrderId,
        periodId,
        18,
        1800
      );
      const shipped = await company.db
        .selectFrom("itemLedger")
        .select(["trackedEntityId", "quantity"])
        .where("companyId", "=", company.companyId)
        .where("documentType", "=", "Sales Shipment")
        .where("documentId", "=", shipmentId)
        .orderBy("trackedEntityId")
        .execute();
      expect(shipped).toEqual(
        upTo(18)
          .map((number) => unit(company, number))
          .sort()
          .map((trackedEntityId) => ({ trackedEntityId, quantity: -1 }))
      );
      const final = await valuation(company, job);
      expect(final.wip).toBe(0);
      if (method === "FIFO")
        expect(final.layers.map((layer) => layer.remaining)).toEqual([0, 0]);
      const units = await company.db
        .selectFrom("trackedEntity")
        .select(["id", "status"])
        .where("companyId", "=", company.companyId)
        .where(
          "id",
          "in",
          upTo(20).map((n) => unit(company, n))
        )
        .execute();
      expect(units).toHaveLength(20);
      expect(units).toEqual(
        expect.arrayContaining(
          upTo(20).map((n) => ({
            id: unit(company, n),
            status: n <= 18 ? "Consumed" : "Rejected"
          }))
        )
      );
    }
  );

  test.for(["FIFO", "Average"] as const)(
    "a void restores the value of the shipped output beside another receipt under %s",
    async (method, { company }) => {
      const job = await fundedJob(company, method);
      const { jobId, periodId } = job;
      const { salesOrderId } = await orderOutput(company, job, 20);
      await reportFinished(company, job, 15);
      expect(await receive(company, { jobId, quantityComplete: 15 })).toBeOk();
      const shipmentId = await shipOutput(
        company,
        salesOrderId,
        periodId,
        15,
        2000
      );
      // With 17 units back on hand the restored rate repeats. Rounding it
      // before the last receipt changes what the next shipment relieves.
      await reportFinished(company, job, 2);
      expect(await receive(company, { jobId, quantityComplete: 17 })).toBeOk();
      unwrap(
        await invokePosting(
          handlesOf(company.ctx),
          "post-shipment",
          { type: "void", shipmentId },
          postShipment
        )
      );
      const sale = await company.db
        .selectFrom("costLedger")
        .select(["quantity", "cost"])
        .where("companyId", "=", company.companyId)
        .where("documentType", "=", "Sales Shipment")
        .where("documentId", "=", shipmentId)
        .orderBy("entryNumber")
        .execute();
      expect(sale).toEqual([
        { quantity: -15, cost: -2000 },
        { quantity: 15, cost: 2000 }
      ]);
      if (method === "Average") {
        expect(await outputCost(company)).toBeCloseTo(2000 / 17, SCALE);
      }
      expect(await complete(company, { jobId, quantityComplete: 20 })).toBeOk();
      await shipOutput(company, salesOrderId, periodId, 20, 2000);
    }
  );

  test.for(
    (["FIFO", "Average"] as const).flatMap((method) =>
      [0, 5].map((existing) => ({ method, existing }))
    )
  )(
    "shipping and voiding 15 units with $existing already in stock preserves unreceived supply under $method",
    async ({ method, existing }, { company, as }) => {
      const job = await fundedJob(company, method);
      const { jobId, periodId } = job;
      const { salesOrderId, salesOrderLineId } = await orderOutput(
        company,
        job,
        20 + existing
      );
      const remaining = 5 + existing;
      if (existing) {
        await setProportionalCost(as, true);
        await company.db
          .updateTable("itemCost")
          .set({ unitCost: 100 })
          .where("companyId", "=", company.companyId)
          .where("itemId", "=", company.assemblyId)
          .execute();
        await stockPart({ ...company, partId: company.assemblyId }, existing);
      }
      const supply = async () => {
        const result = await sql<{
          stock: number;
          production: number;
          outstanding: number;
          uncovered: number;
          forecast: number;
        }>`
        SELECT inv."quantityOnHand" AS stock, inv."quantityOnProductionOrder" AS production,
               inv."quantityOnSalesOrder" AS outstanding, line."quantityToSend" AS uncovered,
               line."quantityToConsume" AS forecast
        FROM get_inventory_quantities(${company.companyId}, ${company.locationId}, ${company.assemblyId}) inv
        JOIN "openSalesOrderLines" line ON line."itemId" = inv.id
        WHERE line.id = ${salesOrderLineId} AND line."companyId" = ${company.companyId}
      `.execute(company.db);
        return result.rows[0];
      };
      await reportFinished(company, job, 15);
      expect(
        await receive(company, { jobId, quantityComplete: 15 - existing })
      ).toBeOk();
      const before = {
        stock: 15,
        production: remaining,
        outstanding: 20 + existing,
        uncovered: 15,
        forecast: 20 + existing
      };
      expect(await supply()).toEqual(before);
      const shipmentId = await shipOutput(
        company,
        salesOrderId,
        periodId,
        15,
        existing ? 1500 : 2000,
        15 - existing
      );
      expect((await jobState(company, jobId)).status).toBe("In Progress");
      expect.soft(await supply()).toEqual({
        stock: 0,
        production: remaining,
        outstanding: remaining,
        uncovered: 0,
        forecast: remaining
      });
      // Another job consuming this assembly sees the same outstanding supply.
      const parentItem = await addPart(company, "parent", { make: true });
      const parent = await createJob(company, "parent");
      await seedBatch(company, async (trx) => {
        await trx
          .updateTable("job")
          .set({ itemId: parentItem })
          .where("companyId", "=", company.companyId)
          .where("id", "=", parent.jobId)
          .execute();
        await trx
          .updateTable("jobMaterial")
          .set({ itemId: company.assemblyId })
          .where("companyId", "=", company.companyId)
          .where("id", "=", parent.materialId)
          .execute();
      });
      const availability = await sql<{ quantityOnProductionOrder: number }>`
      SELECT "quantityOnProductionOrder" FROM get_job_quantity_on_hand(${parent.jobId}, ${company.companyId}, ${company.locationId})
      WHERE "jobMaterialItemId" = ${company.assemblyId}
    `.execute(company.db);
      expect
        .soft(availability.rows)
        .toEqual([{ quantityOnProductionOrder: remaining }]);
      const buildable = await loadBuildable(company.db, {
        companyId: company.companyId,
        itemId: company.assemblyId,
        locationId: company.locationId
      });
      expect.soft(buildable?.quantityInProduction).toBe(remaining);
      const reversal = await newJournals(company, async () => {
        unwrap(
          await invokePosting(
            handlesOf(company.ctx),
            "post-shipment",
            { type: "void", shipmentId },
            postShipment
          )
        );
      });
      expect(await linesOf(company, reversal)).toEqual([
        {
          accountId: company.account("cogs"),
          amount: existing ? -1500 : -2000
        },
        {
          accountId: company.account("finished-goods"),
          amount: existing ? 1500 : 2000
        }
      ]);
      expect(await supply()).toEqual(before);
      expect(await complete(company, { jobId, quantityComplete: 20 })).toBeOk();
      expect(await supply()).toEqual({
        stock: 20 + existing,
        production: 0,
        outstanding: 20 + existing,
        uncovered: 20 + existing,
        forecast: 20 + existing
      });
      await shipOutput(
        company,
        salesOrderId,
        periodId,
        20 + existing,
        2000 + existing * 100,
        20
      );
    }
  );

  test("overlapping cumulative receipts allocate only the newly received serials", async ({
    as,
    company,
    connect
  }) => {
    const job = await openJob(company, 4);
    await finishUnits(company, job, [1, 2]);
    await setProportionalCost(as, true);
    const { jobId } = job;
    // Both callers see two finished units. The second wants two in total.
    const [one, two] = await queuedBehind(
      connect,
      { table: "job", id: jobId },
      () => receive(company, { jobId, quantityComplete: 1 }),
      () => receive(company, { jobId, quantityComplete: 2 })
    );
    expect(one).toBeOk();
    expect(two).toBeOk();
    expect(await receivedUnits(company, jobId)).toEqual([1, 2]);
    // The first takes 1/4 of $20. The second takes 1/3 of the $15 left.
    expect(await valuation(company, job)).toEqual({
      layers: [
        { quantity: 1, cost: 5, remaining: 1 },
        { quantity: 1, cost: 5, remaining: 1 }
      ],
      discharges: ["Job Receipt J-hold", "Job Receipt J-hold"],
      issued: 2,
      wip: 10
    });
  });

  test.for([
    { method: "FIFO", expected: 15 },
    { method: "Average", expected: 10 }
  ] as const)(
    "turning allocation off mid-job leaves the earlier layer intact and updates the $method unit cost",
    async ({ method, expected }, { as, company }) => {
      const job = await openJob(company, 4);
      const { jobId } = job;
      await seedBatch(company, (trx) =>
        trx
          .updateTable("itemCost")
          .set({ costingMethod: method })
          .where("itemId", "=", company.assemblyId)
          .where("companyId", "=", company.companyId)
          .execute()
      );
      const unitCost = () =>
        company.db
          .selectFrom("itemCost")
          .select("unitCost")
          .where("itemId", "=", company.assemblyId)
          .where("companyId", "=", company.companyId)
          .executeTakeFirstOrThrow();

      await finishUnits(company, job, [1, 2]);
      await setProportionalCost(as, true);
      expect(await receive(company, { jobId, quantityComplete: 1 })).toBeOk();
      expect((await unitCost()).unitCost).toBe(5);

      // The first unit keeps $5. The second takes all $15 still on the job.
      // FIFO shows the last receipt's unit cost. Average blends both units.
      await setProportionalCost(as, false);
      expect(await receive(company, { jobId, quantityComplete: 2 })).toBeOk();
      expect((await unitCost()).unitCost).toBe(expected);
      expect(await valuation(company, job)).toEqual({
        layers: [
          { quantity: 1, cost: 5, remaining: 1 },
          { quantity: 1, cost: 15, remaining: 1 }
        ],
        discharges: ["Job Receipt J-hold", "Job Receipt J-hold"],
        issued: 2,
        wip: 0
      });
    }
  );

  test("an early receipt above the remaining plan transfers at most the outstanding WIP", async ({
    as,
    company
  }) => {
    const job = await openJob(company, 4, { serial: false });
    const { jobId } = job;
    await setProportionalCost(as, true);
    await reportFinished(company, job, 2);
    expect(await receive(company, { jobId, quantityComplete: 2 })).toBeOk();

    // Three reworked units finish with only two left on the plan. The
    // receipt can take the $10 left plus $30 of new material, never $60.
    await addReworkBranch(company, job, 3);
    expect(await receive(company, { jobId, quantityComplete: 5 })).toBeOk();
    expect(await receivedQuantities(company, jobId)).toEqual([2, 3]);
    expect(await valuation(company, job)).toEqual({
      layers: [
        { quantity: 2, cost: 10, remaining: 2 },
        { quantity: 3, cost: 40, remaining: 3 }
      ],
      discharges: ["Job Receipt J-open", "Job Receipt J-open"],
      issued: 5,
      wip: 0
    });
  });

  test("each receipt takes its share of the remaining WIP and close clears the scrapped unit's share", async ({
    as,
    company
  }) => {
    const job = await costedJob(company);
    const { jobId } = job;
    await setProportionalCost(as, true);

    // Receiving two of four takes half of 100 labor and 20 material.
    const journals = await newJournals(company, async () => {
      expect(await receive(company, { jobId, quantityComplete: 2 })).toBeOk();
    });
    expect(
      await linesOf(
        company,
        journals.filter((j) => j.sourceType === "Job Receipt")
      )
    ).toEqual([
      { accountId: company.account("finished-goods"), amount: 60 },
      { accountId: company.account("wip"), amount: -60 }
    ]);
    const first = { quantity: 2, cost: 60, remaining: 2 };
    expect(await valuation(company, job)).toEqual({
      layers: [first],
      discharges: ["Job Receipt J-hold"],
      issued: 2,
      wip: 60
    });

    // Another 30 labor and 10 material bring WIP to 100. One of the
    // two remaining units takes 50. A retry must leave the other 50 alone.
    await addLabor(company, job, "10:00", "10:30");
    await finishUnits(company, job, [3]);
    expect(await receive(company, { jobId, quantityComplete: 3 })).toBeOk();
    expect(await receive(company, { jobId, quantityComplete: 3 })).toBeOk();
    const posted = {
      layers: [first, { quantity: 1, cost: 50, remaining: 1 }],
      discharges: ["Job Receipt J-hold", "Job Receipt J-hold"],
      issued: 3,
      wip: 50
    };
    expect(await valuation(company, job)).toEqual(posted);

    await rejectUnits(company, [4], "Scrap");
    expect(await complete(company, { jobId, quantityComplete: 3 })).toBeOk();
    expect(await valuation(company, job)).toEqual(posted);
    const closing = await newJournals(company, async () => {
      expect(await closeJob(contextOf(company), { jobId })).toBeOk();
    });
    expect(await linesOf(company, closing)).toEqual([
      { accountId: company.account("filler"), amount: 50 },
      { accountId: company.account("wip"), amount: -50 }
    ]);
    // The labor calculation divides 100 minutes by 60. Close rounds the
    // variance posting to ledger precision, leaving a fraction below that precision.
    expect(await valuation(company, job)).toEqual({
      ...posted,
      wip: expect.closeTo(0, SCALE)
    });
  });

  test("MES Finish takes the balance when production stops short after a fractional receipt", async ({
    as,
    company
  }) => {
    const job = await openJob(company, 4, { serial: false });
    const { jobId } = job;
    await setProportionalCost(as, true);
    await reportFinished(company, job, 1.5);
    expect(await receive(company, { jobId, quantityComplete: 1.5 })).toBeOk();
    // The receipt takes 1.5/4 of $15. Finish takes the $9.375 left on
    // the job plus another $15 of material, even with one unit unmade.
    expect((await valuation(company, job)).wip).toBe(9.375);
    await reportFinished(company, job, 1.5);
    expect((await finishOperation(company, job)).error).toBeNull();
    expect(await jobState(company, jobId)).toEqual({
      status: "Completed",
      quantityComplete: 3,
      quantityReceivedToInventory: 3
    });
    expect(await receivedQuantities(company, jobId)).toEqual([1.5, 1.5]);
    expect(await valuation(company, job)).toEqual({
      layers: [
        { quantity: 1.5, cost: 5.625, remaining: 1.5 },
        { quantity: 1.5, cost: 24.375, remaining: 1.5 }
      ],
      discharges: ["Job Receipt J-open", "Job Completion J-open"],
      issued: 3,
      wip: 0
    });
  });

  test("a short completion takes all remaining WIP including rounding left by an untracked receipt", async ({
    as,
    company
  }) => {
    const job = await openJob(company, 3, { serial: false });
    const { jobId } = job;
    await setProportionalCost(as, true);

    // One third of the first part's 10 goes to stock. Complete at two
    // takes the balance and the second part's 10, even though three were planned.
    await reportFinished(company, job, 1);
    expect(await receive(company, { jobId, quantityComplete: 1 })).toBeOk();
    expect((await valuation(company, job)).wip).toBe(6.66667);
    expect(await complete(company, { jobId, quantityComplete: 2 })).toBeOk();
    expect(await valuation(company, job)).toEqual({
      layers: [
        { quantity: 1, cost: 3.33333, remaining: 1 },
        { quantity: 1, cost: 16.66667, remaining: 1 }
      ],
      discharges: ["Job Receipt J-open", "Job Completion J-open"],
      issued: 2,
      wip: 0
    });
  });
});

// A receipt books finished units into stock. Whether the job is done is a
// separate decision, so the receipt closes nothing the floor still works on.
test("a receipt of finished units leaves the job and its operations open", async ({
  company
}) => {
  const job = await costedJob(company);
  const timer = await company.db
    .insertInto("productionEvent")
    .values({
      jobOperationId: job.operationId,
      type: "Machine",
      workCenterId: job.workCenterId,
      startTime: "2026-12-01T10:00:00Z",
      companyId: company.companyId,
      createdBy: USER
    })
    .returning("id")
    .executeTakeFirstOrThrow();

  // The floor is one unit ahead of the receipt.
  await finishUnits(company, job, [3]);

  const journals = await newJournals(company, async () => {
    expect(
      await receive(company, { jobId: job.jobId, quantityComplete: 2 })
    ).toBeOk({ jobId: job.jobId });
  });

  const [row, operation, running] = await Promise.all([
    company.db
      .selectFrom("job")
      .select(["status", "completedDate", "quantityComplete"])
      .where("id", "=", job.jobId)
      .where("companyId", "=", company.companyId)
      .executeTakeFirstOrThrow(),
    company.db
      .selectFrom("jobOperation")
      .select(["status", "quantityComplete"])
      .where("id", "=", job.operationId)
      .where("companyId", "=", company.companyId)
      .executeTakeFirstOrThrow(),
    company.db
      .selectFrom("productionEvent")
      .select("endTime")
      .where("id", "=", timer.id)
      .where("companyId", "=", company.companyId)
      .executeTakeFirstOrThrow()
  ]);
  expect({ row, operation, running }).toEqual({
    // The three the floor finished, not the two received: the count is the
    // floor's while the job is open.
    row: { status: "In Progress", completedDate: null, quantityComplete: 3 },
    operation: { status: "In Progress", quantityComplete: 3 },
    running: { endTime: null }
  });
  expect(await receivedUnits(company, job.jobId)).toEqual([1, 2]);

  // The floor issued a part, at 10, for each of the three units it finished:
  // 30 of material beside the 100 of labor. A receipt takes the job's whole
  // WIP, as a completion does, so all 130 goes to the two units in stock.
  expect(
    await linesOf(
      company,
      journals.filter((journal) => journal.sourceType === "Job Receipt")
    )
  ).toEqual([
    { accountId: company.account("finished-goods"), amount: 130 },
    { accountId: company.account("wip"), amount: -130 }
  ]);
  expect(await valuation(company, job)).toEqual({
    layers: [{ quantity: 2, cost: 130, remaining: 2 }],
    discharges: ["Job Receipt J-hold"],
    issued: 3,
    wip: 0
  });
});

// The quantity is cumulative, so the completion takes what is left: a unit
// in stock twice would overstate inventory and understate WIP.
test("a unit received early is not received again when the job is completed (serial)", async ({
  company
}) => {
  const job = await openJob(company, 4);
  await finishUnits(company, job, [1, 2]);
  expect(
    await receive(company, { jobId: job.jobId, quantityComplete: 2 })
  ).toBeOk();
  expect(await receivedUnits(company, job.jobId)).toEqual([1, 2]);

  expect(
    await complete(company, { jobId: job.jobId, quantityComplete: 4 })
  ).toBeOk({ jobId: job.jobId, warning: null });

  expect(await receivedUnits(company, job.jobId)).toEqual([1, 2, 3, 4]);
  expect(await jobState(company, job.jobId)).toEqual({
    status: "Completed",
    quantityComplete: 4,
    quantityReceivedToInventory: 4
  });
});

test("a quantity received early is not received again when the job is completed (untracked)", async ({
  company
}) => {
  const job = await openJob(company, 4, { serial: false });
  await reportFinished(company, job, 1.5);

  expect(
    await receive(company, { jobId: job.jobId, quantityComplete: 1 })
  ).toBeOk();
  expect(
    await receive(company, { jobId: job.jobId, quantityComplete: 1.5 })
  ).toBeOk();
  expect(await receivedQuantities(company, job.jobId)).toEqual([1, 0.5]);

  // The job completes at what is in stock: nothing is left to receive.
  expect(
    await complete(company, { jobId: job.jobId, quantityComplete: 1.5 })
  ).toBeOk({ jobId: job.jobId, warning: null });
  expect(await receivedQuantities(company, job.jobId)).toEqual([1, 0.5]);
  expect(await jobState(company, job.jobId)).toEqual({
    status: "Completed",
    quantityComplete: 1.5,
    quantityReceivedToInventory: 1.5
  });
});

describe("a repeated receipt of the same quantity receives nothing", () => {
  // A retry after a timeout sends the same total again. It must not issue
  // material or move cost a second time.
  test.for([
    {
      tracking: "a serial job",
      serial: true,
      rows: [
        { unit: 1, quantity: 1 },
        { unit: 2, quantity: 1 }
      ],
      readable: "J-hold"
    },
    {
      tracking: "an untracked job",
      serial: false,
      rows: [{ unit: null, quantity: 2 }],
      readable: "J-open"
    }
  ])("on $tracking", async ({ serial, rows, readable }, { company }) => {
    const job = await openJob(company, 4, { serial });
    if (serial) await finishUnits(company, job, [1, 2]);
    else await reportFinished(company, job, 2);
    const once = {
      receipts: rows,
      // Two units took two parts at 10.
      valuation: {
        layers: [{ quantity: 2, cost: 20, remaining: 2 }],
        discharges: [`Job Receipt ${readable}`],
        issued: 2,
        wip: 0
      }
    };
    const posted = async () => ({
      // One receipt writes the rows of its units in no set order.
      receipts: (await receipts(company, job.jobId)).sort(
        (a, b) => Number(a.unit) - Number(b.unit)
      ),
      valuation: await valuation(company, job)
    });

    expect(
      await receive(company, { jobId: job.jobId, quantityComplete: 2 })
    ).toBeOk();
    expect(await posted()).toEqual(once);

    expect(
      await receive(company, { jobId: job.jobId, quantityComplete: 2 })
    ).toBeOk({ jobId: job.jobId });
    expect(await posted()).toEqual(once);
  });
});

/** A 20-unit serial job with 15 units finished and none received. */
async function fifteenOfTwenty(company: Company) {
  const job = await openJob(company, 20);
  await finishUnits(company, job, upTo(15));
  return job;
}

// 15 units took 15 parts at 10.
const FIFTEEN_ONCE = {
  layers: [{ quantity: 15, cost: 150, remaining: 15 }],
  discharges: ["Job Receipt J-hold"],
  issued: 15,
  wip: 0
};

const STALE_RECEIPT = {
  message: expect.stringMatching(/Reopen the Receive finished units dialog/)
};

describe("two receipts at the same time post each unit one time", () => {
  // A double click and a second tab both send the same total. The second call
  // must see what the first one took, not the units both saw before it.
  test("when both ask for the same total", async ({ company, connect }) => {
    const job = await fifteenOfTwenty(company);
    const connections = [await connect(), await connect()] as const;
    const receiveOn = (db: Db) =>
      sql`SELECT receive_finished_job_output(
        p_job_id := ${job.jobId}, p_quantity_complete := 15::numeric,
        p_company_id := ${company.companyId}, p_user_id := ${USER}
      )`.execute(db);

    await queuedBehind(
      connect,
      { table: "job", id: job.jobId },
      () => receiveOn(connections[0]),
      () => receiveOn(connections[1])
    );

    expect(await receivedUnits(company, job.jobId)).toEqual(upTo(15));
    expect(await valuation(company, job)).toEqual(FIFTEEN_ONCE);
    expect(await jobState(company, job.jobId)).toEqual({
      status: "In Progress",
      quantityComplete: 15,
      quantityReceivedToInventory: 15
    });
  });

  test("when both confirm the same dialog", async ({ company, connect }) => {
    const job = await fifteenOfTwenty(company);
    const confirmed = await receiveConfirmation(company, job.jobId, 15);

    const results = await queuedBehind(
      connect,
      { table: "job", id: job.jobId },
      () => receive(company, confirmed),
      () => receive(company, confirmed)
    );

    const [won, lost] = results.sort(
      (a, b) => Number(b.isOk()) - Number(a.isOk())
    );
    expect(won).toBeOk({ jobId: job.jobId });
    expect(lost).toBeRefused(STALE_RECEIPT);
    expect(await receivedUnits(company, job.jobId)).toEqual(upTo(15));
    expect(await valuation(company, job)).toEqual(FIFTEEN_ONCE);
  });
});

describe("a receipt at the same time as an MES Finish posts each unit one time", () => {
  // The Finish receives the units the final operation named. They are the
  // units the receipt takes, so whichever comes second must find them taken.
  test("when the receipt is first, the Finish completes the job with nothing to receive", async ({
    company,
    connect
  }) => {
    const job = await fifteenOfTwenty(company);

    const [received, finished] = await queuedBehind(
      connect,
      { table: "trackedEntity", id: unit(company, 1) },
      () => receive(company, { jobId: job.jobId, quantityComplete: 15 }),
      () => finishOperation(company, job)
    );

    expect(received).toBeOk({ jobId: job.jobId });
    expect(finished.error).toBeNull();
    expect(await receivedUnits(company, job.jobId)).toEqual(upTo(15));
    expect(await valuation(company, job)).toEqual(FIFTEEN_ONCE);
    expect(await jobState(company, job.jobId)).toEqual({
      status: "Completed",
      quantityComplete: 15,
      quantityReceivedToInventory: 15
    });
  });

  test("when the Finish is first, the receipt is refused", async ({
    company,
    connect
  }) => {
    const job = await fifteenOfTwenty(company);
    const confirmed = await receiveConfirmation(company, job.jobId, 15);

    const [finished, received] = await queuedBehind(
      connect,
      { table: "trackedEntity", id: unit(company, 1) },
      () => finishOperation(company, job),
      () => receive(company, confirmed)
    );

    expect(finished.error).toBeNull();
    expect(received).toBeRefused(STALE_RECEIPT);
    expect(await receivedUnits(company, job.jobId)).toEqual(upTo(15));
    expect(await jobState(company, job.jobId)).toEqual({
      status: "Completed",
      quantityComplete: 15,
      quantityReceivedToInventory: 15
    });
  });
});

describe("a receipt at the same time as an ERP Complete posts each unit one time", () => {
  const COMPLETED = {
    status: "Completed",
    quantityComplete: 20,
    quantityReceivedToInventory: 20
  };

  // The Complete dialog listed all 20 units. After the receipt took 15 of
  // them, what it listed is no longer what a completion would receive.
  test("when the receipt is first, a Complete confirmed before it is refused until its dialog is reopened", async ({
    company,
    connect
  }) => {
    const job = await fifteenOfTwenty(company);
    const confirmed = await completeConfirmation(company, job.jobId, 20);

    const [received, completed] = await queuedBehind(
      connect,
      { table: "trackedEntity", id: unit(company, 1) },
      () => receive(company, { jobId: job.jobId, quantityComplete: 15 }),
      () => complete(company, confirmed)
    );

    expect(received).toBeOk({ jobId: job.jobId });
    expect(completed).toBeRefused({
      message: expect.stringMatching(/Reopen the Complete dialog/)
    });
    expect(await receivedUnits(company, job.jobId)).toEqual(upTo(15));

    expect(
      await complete(
        company,
        await completeConfirmation(company, job.jobId, 20)
      )
    ).toBeOk({ jobId: job.jobId, warning: null });
    expect(await receivedUnits(company, job.jobId)).toEqual(upTo(20));
    expect(await jobState(company, job.jobId)).toEqual(COMPLETED);
  });

  test("when the receipt is first, a Complete with no dialog receives what is left", async ({
    company,
    connect
  }) => {
    const job = await fifteenOfTwenty(company);

    const [received, completed] = await queuedBehind(
      connect,
      { table: "trackedEntity", id: unit(company, 1) },
      () => receive(company, { jobId: job.jobId, quantityComplete: 15 }),
      () => complete(company, { jobId: job.jobId, quantityComplete: 20 })
    );

    expect(received).toBeOk({ jobId: job.jobId });
    expect(completed).toBeOk({ jobId: job.jobId, warning: null });
    expect(await receivedUnits(company, job.jobId)).toEqual(upTo(20));
    // The receipt's 15 units carry their 15 parts. The completion issues
    // the other 5 parts and puts them on the 5 units it receives.
    expect(await valuation(company, job)).toEqual({
      layers: [
        { quantity: 15, cost: 150, remaining: 15 },
        { quantity: 5, cost: 50, remaining: 5 }
      ],
      discharges: ["Job Receipt J-hold", "Job Completion J-hold"],
      issued: 20,
      wip: 0
    });
    expect(await jobState(company, job.jobId)).toEqual(COMPLETED);
  });

  test("when the Complete is first, the receipt is refused and the job stays Completed", async ({
    company,
    connect
  }) => {
    const job = await fifteenOfTwenty(company);
    const confirmed = await receiveConfirmation(company, job.jobId, 15);

    const [completed, received] = await queuedBehind(
      connect,
      { table: "trackedEntity", id: unit(company, 1) },
      () => complete(company, { jobId: job.jobId, quantityComplete: 20 }),
      () => receive(company, confirmed)
    );

    expect(completed).toBeOk({ jobId: job.jobId, warning: null });
    expect(received).toBeRefused(STALE_RECEIPT);
    expect(await receivedUnits(company, job.jobId)).toEqual(upTo(20));
    expect(await jobState(company, job.jobId)).toEqual(COMPLETED);
  });
});

// A unit Quality holds is not stock yet, whoever asks for it and whenever
// the issue was raised.
test("a unit on hold stays out of an early receipt", async ({ company }) => {
  const job = await openJob(company, 20);
  await finishUnits(company, job, upTo(15));
  // Five units wait on Quality before the final operation. Unit 15 is put
  // on hold after it.
  for (const number of [16, 17, 18, 19, 20, 15]) {
    await raiseIssue(company, number);
  }

  expect(
    await receive(company, { jobId: job.jobId, quantityComplete: 15 })
  ).toBeRefused({
    message: expect.stringMatching(
      /Only 14 finished serial unit\(s\) are ready/
    )
  });
  expect(await receivedUnits(company, job.jobId)).toEqual([]);

  expect(
    await receive(company, { jobId: job.jobId, quantityComplete: 14 })
  ).toBeOk();
  expect(await receivedUnits(company, job.jobId)).toEqual(upTo(14));
});

test("the floor can log the scrap of a serial Quality rejected while issue holds are off", async ({
  company
}) => {
  const { companyId, db } = company;
  const job = await openJob(company, 3);
  await finishUnits(company, job, [1]);
  await rejectUnits(company, [2, 3], "Scrap");
  const { id: scrapReasonId } = await db
    .insertInto("scrapReason")
    .values({ name: "Cracked", companyId, createdBy: USER })
    .returning("id")
    .executeTakeFirstOrThrow();
  const log = async (
    entry:
      | { type: "jobOperationScrap"; scrapReasonId: string }
      | { type: "jobOperationSerialComplete" }
  ) =>
    (
      await invokePosting(
        handlesOf(company.ctx),
        "issue",
        {
          ...entry,
          jobOperationId: job.operationId,
          trackedEntityId: unit(company, 2),
          quantity: 1
        },
        issueMaterial
      )
    ).error?.message;
  const finish = { type: "jobOperationSerialComplete" } as const;
  const scrap = { type: "jobOperationScrap", scrapReasonId } as const;
  const onHold = expect.stringMatching(/on hold for issue .* \(Scrap\)/);
  expect(await log(scrap)).toEqual(onHold);
  await holdUnits(company, false);
  expect(await log(finish)).toEqual(onHold);
  expect(await log(scrap)).toBeUndefined();
  expect(
    await db
      .selectFrom("trackedEntity")
      .select("status")
      .where("companyId", "=", companyId)
      .where("id", "=", unit(company, 2))
      .executeTakeFirst()
  ).toEqual({ status: "Scrapped" });
});

describe("a manual inspection holds a finished serial independently of issue holds", () => {
  async function twoFinished(company: Company) {
    const job = await openJob(company, 4);
    await finishUnits(company, job, [1, 2]);
    await seedBatch(company, (trx) =>
      trx
        .insertInto("sequence")
        .values({
          table: "inspection",
          name: "Inspection",
          prefix: "INS-",
          companyId: company.companyId
        })
        .onConflict((oc) => oc.doNothing())
        .execute()
    );
    return job;
  }

  const startInspection = (company: Company, db = company.db) =>
    createManualInspection(db, {
      trackedEntityIds: [unit(company, 1)],
      companyId: company.companyId,
      userId: USER
    });

  async function inspectFirst(company: Company, job?: OpenJob) {
    const current = job ?? (await twoFinished(company));
    const lot = await startInspection(company);
    expect(lot.error).toBeNull();
    return { job: current, lot: lot.data! };
  }

  async function passFirst(company: Company, inspectionId: string) {
    const sample = await upsertInspectionSample(company.db, {
      inspectionId,
      trackedEntityId: unit(company, 1),
      status: "Passed",
      companyId: company.companyId,
      inspectedBy: USER
    });
    expect(sample.error).toBeNull();
  }

  async function acceptFirst(company: Company, inspectionId: string) {
    const decision = await dispositionInspection(company.db, {
      id: inspectionId,
      decision: "Accept",
      companyId: company.companyId,
      dispositionedBy: USER,
      requireSource: ["Manual"]
    });
    expect(decision.error).toBeNull();
  }

  const firstState = (company: Company) =>
    company.db
      .selectFrom("inspectionTrackedEntity as link")
      .innerJoin("inspection as lot", "lot.id", "link.inspectionId")
      .innerJoin("trackedEntity as te", "te.id", "link.trackedEntityId")
      .select(["lot.status as inspection", "te.status as serial"])
      .where("link.companyId", "=", company.companyId)
      .where("link.trackedEntityId", "=", unit(company, 1))
      .executeTakeFirstOrThrow();

  test.for(["Receive", "ERP", "MES"])(
    "overlapping quality holds: %s excludes a scrapped serial after a manual acceptance",
    async (finish, { company }) => {
      const { job, lot } = await inspectFirst(company);
      if (finish === "Receive") await holdUnits(company, false);
      await rejectUnits(company, [1], "Scrap");
      await passFirst(company, lot.id);
      await acceptFirst(company, lot.id);
      expect(await firstState(company)).toEqual({
        inspection: "Passed",
        serial: "Rejected"
      });
      // Turning off the open issue rule cannot undo a final rejection.
      await holdUnits(company, false);
      expect(
        getEarlyReceiptSummary(await previewOf(company, job.jobId))
      ).toMatchObject({
        maxReceive: 1,
        finishedUnits: [{ id: unit(company, 2) }]
      });
      if (finish === "Receive") {
        expect(
          await receive(company, { jobId: job.jobId, quantityComplete: 2 })
        ).toBeRefused({
          message: expect.stringMatching(/Only 1 finished serial/)
        });
        expect(
          await receive(company, { jobId: job.jobId, quantityComplete: 1 })
        ).toBeOk();
      } else if (finish === "ERP") {
        expect(
          await complete(company, { jobId: job.jobId, quantityComplete: 4 })
        ).toBeOk();
      } else {
        expect((await finishOperation(company, job)).error).toBeNull();
      }
      expect(await receivedUnits(company, job.jobId)).toEqual(
        finish === "ERP" ? [2, 3, 4] : [2]
      );
    }
  );

  async function readyToShip(company: Company, holdFirst = false) {
    const job = await twoFinished(company);
    const { salesOrderId } = await orderOutput(company, job, 2);
    expect(
      await receive(company, await receiveConfirmation(company, job.jobId, 2))
    ).toBeOk();
    if (holdFirst) await raiseIssue(company, 1);
    const { id: shipmentId } = unwrap(
      await invokeCreate(handlesOf(company.ctx), {
        type: "shipmentFromSalesOrder",
        salesOrderId,
        locationId: company.locationId
      })
    );
    return {
      job,
      post: () =>
        invokePosting(
          handlesOf(company.ctx),
          "post-shipment",
          { type: "post", shipmentId },
          postShipment
        ),
      shipments: () =>
        company.db
          .selectFrom("itemLedger")
          .select(["quantity", "trackedEntityId"])
          .where("companyId", "=", company.companyId)
          .where("documentType", "=", "Sales Shipment")
          .where("documentId", "=", shipmentId)
          .orderBy("trackedEntityId")
          .execute()
    };
  }

  test("overlapping quality holds: a fresh shipment draft skips a serial with an open issue", async ({
    company
  }) => {
    const { post, shipments } = await readyToShip(company, true);
    expect((await post()).error).toBeNull();
    expect(await shipments()).toEqual([
      { quantity: -1, trackedEntityId: unit(company, 2) }
    ]);
  });

  test.for([false, true])(
    "overlapping quality holds: Use As Is leaves a manual inspection in control of a drafted serial (issue holds %s)",
    async (enabled, { company }) => {
      const { job, post, shipments } = await readyToShip(company);
      await holdUnits(company, enabled);
      const { lot } = await inspectFirst(company, job);
      await closeIssueWith(company, await raiseIssue(company, 1), [
        [1, "Use As Is"]
      ]);
      expect(await firstState(company)).toEqual({
        inspection: "Pending",
        serial: "On Hold"
      });
      expect((await post()).error?.message).toMatch(/unavailable|on hold/i);
      expect(await shipments()).toEqual([]);
      await passFirst(company, lot.id);
      await acceptFirst(company, lot.id);
      expect((await post()).error).toBeNull();
      expect(await shipments()).toEqual(
        [1, 2].map((number) => ({
          quantity: -1,
          trackedEntityId: unit(company, number)
        }))
      );
    }
  );

  test("overlapping quality holds: accepting a manual lot cannot bypass a separate issue on a shipment", async ({
    company
  }) => {
    const { job, post, shipments } = await readyToShip(company);
    const { lot } = await inspectFirst(company, job);
    const issue = await raiseIssue(company, 1);
    await passFirst(company, lot.id);
    await acceptFirst(company, lot.id);
    expect((await post()).error?.message).toMatch(/unavailable|on hold/i);
    expect(await shipments()).toEqual([]);
    await closeIssueWith(company, issue, [[1, "Use As Is"]]);
    expect((await post()).error).toBeNull();
    expect(await shipments()).toHaveLength(2);
  });

  test.for(["Scrap", "Return to Supplier"] as const)(
    "overlapping quality holds: turning off open issue holds cannot revive a serial rejected as %s",
    async (decision, { company }) => {
      const job = await twoFinished(company);
      await rejectUnits(company, [1], decision);
      // Older inspection acceptances could set a rejected serial to Available.
      await seedBatch(company, (trx) =>
        trx
          .updateTable("trackedEntity")
          .set({ status: "Available" })
          .where("companyId", "=", company.companyId)
          .where("id", "=", unit(company, 1))
          .execute()
      );
      await holdUnits(company, false);
      expect(
        await receive(company, { jobId: job.jobId, quantityComplete: 1 })
      ).toBeOk();
      expect(await receivedUnits(company, job.jobId)).toEqual([2]);
    }
  );

  test("overlapping quality holds: shipment rechecks its serial after waiting on an inspection", async ({
    company,
    connect
  }) => {
    const { post, shipments } = await readyToShip(company);
    const inspectionDb = await connect();
    const [inspection, shipment] = await queuedBehind(
      connect,
      { table: "trackedEntity", id: unit(company, 1) },
      () => startInspection(company, inspectionDb),
      post
    );
    expect(inspection.error).toBeNull();
    expect(shipment.error?.message).toMatch(/unavailable|on hold/i);
    expect(await firstState(company)).toEqual({
      inspection: "Pending",
      serial: "On Hold"
    });
    expect(await shipments()).toEqual([]);
  });

  test("overlapping quality holds: the inspection refuses a serial the shipment locked and consumed first", async ({
    company,
    connect
  }) => {
    const { post, shipments } = await readyToShip(company);
    const inspectionDb = await connect();
    const [shipment, inspection] = await queuedBehind(
      connect,
      { table: "trackedEntity", id: unit(company, 1) },
      post,
      () => startInspection(company, inspectionDb)
    );
    expect(shipment.error).toBeNull();
    expect(inspection.error?.message).toContain("Only Available or On Hold");
    expect(await shipments()).toHaveLength(2);
  });

  test("an inspection started while confirming invalidates the selection and cancelling it leaves a separate issue hold", async ({
    company,
    connect
  }) => {
    const job = await twoFinished(company);
    const selection = await receiveConfirmation(company, job.jobId, 2);
    const [{ lot }, posting] = await queuedBehind(
      connect,
      { table: "trackedEntity", id: unit(company, 1) },
      () => inspectFirst(company, job),
      () => receive(company, selection)
    );
    expect(posting).toBeRefused(STALE_RECEIPT);
    expect(await receivedUnits(company, job.jobId)).toEqual([]);
    await raiseIssue(company, 1);
    expect(
      (await previewOf(company, job.jobId)).tracking.serialReceiptCapacity?.held
    ).toBe(1);
    const cancelled = await cancelManualInspection(company.db, {
      inspectionId: lot.id,
      companyId: company.companyId,
      userId: USER
    });
    expect(cancelled.error).toBeNull();
    expect(
      await getJobReceiptHolds(company.db, job.jobId, company.companyId)
    ).toMatchObject([{ id: unit(company, 1), issues: ["NCR-1"] }]);
    expect(
      getEarlyReceiptSummary(await previewOf(company, job.jobId))
    ).toMatchObject({
      maxReceive: 1,
      finishedUnits: [{ id: unit(company, 2) }]
    });
  });

  test.for([true, false])(
    "the receipt only offers the other serial until acceptance (issue holds %s)",
    async (enabled, { company }) => {
      const { job, lot } = await inspectFirst(company);
      await holdUnits(company, enabled);
      const { jobId } = job;
      const preview = await previewOf(company, jobId);
      expect(getEarlyReceiptSummary(preview)).toMatchObject({
        maxReceive: 1,
        finishedUnits: [{ id: unit(company, 2) }]
      });
      expect(preview.tracking.serialReceiptCapacity).toEqual({
        held: 1,
        openHeld: 1,
        receivable: 3
      });
      expect(
        await getJobReceiptHolds(company.db, jobId, company.companyId)
      ).toEqual([
        {
          id: unit(company, 1),
          serial: "SN-001",
          issues: [lot.inspectionId],
          rejected: false
        }
      ]);

      // Confirm exactly what the fresh dialog offers. The lot still owns its unit.
      const summary = getEarlyReceiptSummary(preview)!;
      const confirmation = getEarlyReceiptConfirmation(
        preview,
        summary.maxReceive
      )!;
      expect(
        await receive(company, {
          jobId,
          quantityComplete: confirmation.quantityComplete,
          expectedReceiptPreview: confirmation.expectedReceiptPreview,
          expectedUnitIds: confirmation.units!.map((serial) => serial.id)
        })
      ).toBeOk();
      expect(await receivedUnits(company, jobId)).toEqual([2]);
      expect(await firstState(company)).toEqual({
        inspection: "Pending",
        serial: "On Hold"
      });
      await passFirst(company, lot.id);
      // Recording a sample moves the lot to In Progress. Only the verdict releases it.
      expect(
        (await previewOf(company, jobId)).tracking.serialReceiptCapacity
          ?.openHeld
      ).toBe(1);
      await acceptFirst(company, lot.id);
      expect(
        getEarlyReceiptSummary(await previewOf(company, jobId))
      ).toMatchObject({
        maxReceive: 1,
        finishedUnits: [{ id: unit(company, 1) }]
      });
      expect(
        await receive(company, await receiveConfirmation(company, jobId, 2))
      ).toBeOk();
      expect(await receivedUnits(company, jobId)).toEqual([1, 2]);
    }
  );

  test("a caller without a preview cannot take the inspected unit", async ({
    company
  }) => {
    const { job } = await inspectFirst(company);
    await holdUnits(company, false);
    expect(
      await receive(company, { jobId: job.jobId, quantityComplete: 2 })
    ).toBeRefused({
      message: expect.stringMatching(/Only 1 finished serial/)
    });
    expect(await receivedUnits(company, job.jobId)).toEqual([]);
  });

  test.for(["ERP", "MES"])(
    "%s completion excludes a manual inspection with issue holds off",
    async (finish, { company }) => {
      const { job } = await inspectFirst(company);
      await holdUnits(company, false);
      if (finish === "MES") {
        expect((await finishOperation(company, job)).error).toBeNull();
        expect(await receivedUnits(company, job.jobId)).toEqual([2]);
      } else {
        expect(
          await complete(company, { jobId: job.jobId, quantityComplete: 4 })
        ).toBeOk();
        expect(await receivedUnits(company, job.jobId)).toEqual([2, 3, 4]);
      }
    }
  );
});

describe("an early receipt receives only finished output", () => {
  const NOT_IDENTIFIED = {
    message:
      "The final operations do not identify the serials for every completed unit"
  };
  const marker = (operationId: string) => `Operation ${operationId}`;

  // A unit part-way through the routing is still work in progress.
  test("a serial unit is finished when it has passed the last operation", async ({
    company
  }) => {
    const job = await openJob(company, 2);
    const last = await addOperation(company, job, {
      after: job.operationId,
      quantity: 2
    });
    await finishUnits(company, job, [1]);

    expect((await readiness(company, job.jobId)).finished).toEqual([]);
    expect(
      await receive(company, { jobId: job.jobId, quantityComplete: 1 })
    ).toBeRefused({
      message: expect.stringMatching(
        /Only 0 finished serial unit\(s\) are ready/
      )
    });

    await finishUnits(company, job, [1], last);
    expect((await readiness(company, job.jobId)).finished).toEqual([1]);
    expect(
      await receive(company, { jobId: job.jobId, quantityComplete: 1 })
    ).toBeOk();
    expect(await receivedUnits(company, job.jobId)).toEqual([1]);
  });

  test("a serial unit is finished when it has passed every final operation that runs beside another", async ({
    company
  }) => {
    const job = await openJob(company, 2);
    const beside = await addOperation(company, job, { quantity: 2 });
    await finishUnits(company, job, [1]);

    expect(
      await receive(company, { jobId: job.jobId, quantityComplete: 1 })
    ).toBeRefused({
      message: expect.stringMatching(
        /Only 0 finished serial unit\(s\) are ready/
      )
    });

    await finishUnits(company, job, [1], beside);
    expect(
      await receive(company, { jobId: job.jobId, quantityComplete: 1 })
    ).toBeOk();
    expect(await receivedUnits(company, job.jobId)).toEqual([1]);
  });

  test("an untracked job gives up to the quantity its final operation reports", async ({
    company
  }) => {
    const job = await openJob(company, 4, { serial: false });

    expect(
      await receive(company, { jobId: job.jobId, quantityComplete: 1 })
    ).toBeRefused({
      message: expect.stringMatching(/Only 0 finished unit\(s\) are ready/)
    });

    await reportFinished(company, job, 2);
    expect(
      await receive(company, { jobId: job.jobId, quantityComplete: 3 })
    ).toBeRefused({
      message: expect.stringMatching(/Only 2 finished unit\(s\) are ready/)
    });
    expect(await receivedQuantities(company, job.jobId)).toEqual([]);

    expect(
      await receive(company, { jobId: job.jobId, quantityComplete: 2 })
    ).toBeOk();
    expect(await receivedQuantities(company, job.jobId)).toEqual([2]);
  });

  // Final operations beside one another each see every unit, so the one
  // that reports least sets what is finished. A rework branch finishes its
  // own units on top of that.
  test.for([
    {
      routing: "final operations beside one another report 3 and 2",
      ready: 2,
      async arrange(company: Company, job: OpenJob) {
        const beside = await addOperation(company, job, { quantity: 4 });
        await reportFinished(company, job, 3);
        await reportFinished(company, job, 2, beside);
      }
    },
    {
      routing:
        "the final operation beside the one reporting 3 was closed with no quantity",
      ready: 3,
      async arrange(company: Company, job: OpenJob) {
        const beside = await addOperation(company, job, { quantity: 4 });
        await seedBatch(company, (trx) =>
          trx
            .updateTable("jobOperation")
            .set({ status: "Done" })
            .where("id", "=", beside)
            .where("companyId", "=", company.companyId)
            .execute()
        );
        await reportFinished(company, job, 3);
      }
    },
    {
      routing: "the final operation reports 2 and a rework branch 1",
      ready: 3,
      async arrange(company: Company, job: OpenJob) {
        await reportFinished(company, job, 2);
        await addReworkBranch(company, job, 1);
      }
    }
  ])(
    "an untracked job gives $ready when $routing",
    async ({ ready, arrange }, { company }) => {
      const job = await openJob(company, 4, { serial: false });
      await arrange(company, job);

      expect((await readiness(company, job.jobId)).reported).toBe(ready);
      expect(
        await receive(company, {
          jobId: job.jobId,
          quantityComplete: ready + 1
        })
      ).toBeRefused({
        message: expect.stringMatching(
          new RegExp(`Only ${ready} finished unit\\(s\\) are ready`)
        )
      });
      expect(
        await receive(company, { jobId: job.jobId, quantityComplete: ready })
      ).toBeOk();
      expect(await receivedQuantities(company, job.jobId)).toEqual([ready]);
    }
  );

  // The receipt names every serial it takes. When the final operations'
  // records disagree it cannot say which units are finished, so it takes none.
  test.for([
    {
      evidence: "a final operation reports fewer units than it names",
      async arrange(company: Company, job: OpenJob) {
        await finishUnits(company, job, [1, 2]);
        await seedBatch(company, (trx) =>
          trx
            .updateTable("jobOperation")
            .set({ quantityComplete: 1 })
            .where("id", "=", job.operationId)
            .where("companyId", "=", company.companyId)
            .execute()
        );
      }
    },
    {
      evidence: "final operations beside one another name different serials",
      async arrange(company: Company, job: OpenJob) {
        const beside = await addOperation(company, job, { quantity: 3 });
        await finishUnits(company, job, [1]);
        await finishUnits(company, job, [2], beside);
      }
    },
    {
      evidence: "a rework branch and the final operation both name a serial",
      async arrange(company: Company, job: OpenJob) {
        await finishUnits(company, job, [1]);
        const rework = await addReworkBranch(company, job, 1);
        await seedBatch(company, (trx) =>
          sql`UPDATE "trackedEntity"
            SET attributes = attributes || jsonb_build_object(${marker(rework)}::text, 1)
            WHERE id = ${unit(company, 1)} AND "companyId" = ${company.companyId}`.execute(
            trx
          )
        );
      }
    }
  ])(
    "no serial is finished when $evidence",
    async ({ arrange }, { company }) => {
      const job = await openJob(company, 3);
      await arrange(company, job);

      const { finished, inconsistent } = await readiness(company, job.jobId);
      expect({ finished, inconsistent }).toEqual({
        finished: [],
        inconsistent: true
      });
      expect(
        await receive(company, { jobId: job.jobId, quantityComplete: 1 })
      ).toBeRefused(NOT_IDENTIFIED);
      expect(await receivedUnits(company, job.jobId)).toEqual([]);
    }
  );
});

// A unit sent back for rework is on the floor again, whatever the final
// operation recorded for it before it was sent.
describe("a finished unit sent to rework is not received early while its rework is open", () => {
  /** Units 1 and 2 of four are finished, and the dialog is open on them. */
  async function twoFinished(company: Company) {
    const job = await openJob(company, 4);
    await finishUnits(company, job, [1, 2]);
    return {
      job,
      confirmed: await receiveConfirmation(company, job.jobId, 2)
    };
  }

  test("it leaves the units a receipt offers, and a receipt confirmed before it was sent is refused", async ({
    company
  }) => {
    const { job, confirmed } = await twoFinished(company);
    await sendToRework(company, job, 1);

    expect(await readiness(company, job.jobId)).toEqual({
      finished: [2],
      reported: 2,
      unattributable: 0,
      inconsistent: false
    });
    expect(await receive(company, confirmed)).toBeRefused(STALE_RECEIPT);
    expect(
      await receive(company, { jobId: job.jobId, quantityComplete: 2 })
    ).toBeRefused({
      message: expect.stringMatching(
        /Only 1 finished serial unit\(s\) are ready/
      )
    });
    expect(await receivedUnits(company, job.jobId)).toEqual([]);
  });

  test("the unit finished beside it is received", async ({ company }) => {
    const { job } = await twoFinished(company);
    await sendToRework(company, job, 1);

    expect(
      await receive(company, await receiveConfirmation(company, job.jobId, 1))
    ).toBeOk({ jobId: job.jobId });
    expect(await receivedUnits(company, job.jobId)).toEqual([2]);
  });

  test.for(["confirmed", "direct"])(
    "a %s completion cannot finish open rework or receive its serial after a partial receipt",
    async (path, { company }) => {
      const job = await openJob(company, 4);
      const { jobId } = job;
      const last = await addOperation(company, job, {
        after: job.operationId,
        quantity: 4
      });
      await finishUnits(company, job, [1, 2]);
      await finishUnits(company, job, [1, 2], last);
      const { clonedOperationIds } = await triggerRework(
        systemServiceOf(company.ctx, company.groupId),
        {
          jobId,
          triggeredAtJobOperationId: last,
          targetJobOperationId: job.operationId,
          quantity: 1,
          reason: "Burr",
          trackedEntityIds: [unit(company, 1)]
        }
      );
      const operations = () =>
        company.db
          .selectFrom("jobOperation")
          .select(["status", "quantityComplete"])
          .where("companyId", "=", company.companyId)
          .where("jobId", "=", jobId)
          .where("id", "in", clonedOperationIds)
          .orderBy("order")
          .execute();
      const pending = await operations();
      expect(pending.map((row) => row.status)).toEqual(["Ready", "Waiting"]);
      expect(
        await receive(company, await receiveConfirmation(company, jobId, 1))
      ).toBeOk();
      expect(await operations()).toEqual(pending);
      expect(await receivedUnits(company, jobId)).toEqual([2]);
      const confirmation = await completeConfirmation(company, jobId, 2);
      expect
        .soft(confirmation.expectedUnitIds ?? [])
        .not.toContain(unit(company, 1));
      const result = await complete(
        company,
        path === "confirmed" ? confirmation : { jobId, quantityComplete: 2 }
      );
      expect.soft(await receivedUnits(company, jobId)).toEqual([2]);
      expect.soft(await operations()).toEqual(pending);
      expect
        .soft(await jobState(company, jobId))
        .toMatchObject({ status: "In Progress" });
      expect(result).toBeRefused({ message: expect.stringMatching(/rework/i) });

      // Only the floor can finish those operations. The serial then belongs
      // to the next completion, without receiving its peer a second time.
      for (const operationId of clonedOperationIds) {
        await finishUnits(company, job, [1], operationId);
      }
      const fresh = await completeConfirmation(company, jobId, 2);
      expect(fresh.expectedUnitIds).toEqual([unit(company, 1)]);
      expect(await complete(company, fresh)).toBeOk();
      expect(await receivedUnits(company, jobId)).toEqual([1, 2]);
    }
  );

  // The final operation and the rework branch now both name unit 1. The floor
  // counts it twice, so no receipt takes it on those records: the job's
  // completion receives it, one time.
  test("its rework is then finished, and the unit is received one time", async ({
    company
  }) => {
    const { job } = await twoFinished(company);
    const rework = await sendToRework(company, job, 1);
    expect(
      await receive(company, { jobId: job.jobId, quantityComplete: 1 })
    ).toBeOk();

    await finishUnits(company, job, [1], rework);
    expect(
      await company.db
        .selectFrom("jobOperation")
        .select(["status", "quantityComplete"])
        .where("id", "=", rework)
        .where("companyId", "=", company.companyId)
        .executeTakeFirstOrThrow()
    ).toEqual({ status: "Done", quantityComplete: 1 });
    expect(await readiness(company, job.jobId)).toEqual({
      finished: [],
      reported: 3,
      unattributable: 0,
      inconsistent: true
    });
    expect(
      await receive(company, { jobId: job.jobId, quantityComplete: 2 })
    ).toBeRefused({
      message:
        "The final operations do not identify the serials for every completed unit"
    });
    expect(await receivedUnits(company, job.jobId)).toEqual([2]);

    expect(
      await complete(company, { jobId: job.jobId, quantityComplete: 2 })
    ).toBeOk({ jobId: job.jobId, warning: null });
    expect(await receivedUnits(company, job.jobId)).toEqual([1, 2]);
  });
});

// The receipt marks its serials, and the holds of the job's next completion
// rest on that mark. Each of these writes the serial's attributes too.
test.for([
  "put on a shipment line",
  "taken off a shipment line",
  "given an expiry date"
] as const)(
  "a serial received early while it is %s still holds the completion for an open issue",
  async (change, { company, connect }) => {
    const { companyId, db } = company;
    const job = await openJob(company, 4);
    const { jobId } = job;
    await finishUnits(company, job, [1]);
    const spare = `${company.prefix}-spare`;
    const shipmentId = `${company.prefix}-shipment`;
    const shipmentLineId = `${company.prefix}-shipment-line`;
    await seedBatch(company, async (trx) => {
      await trx
        .insertInto("trackedEntity")
        .values({
          id: spare,
          readableId: "SPARE",
          quantity: 1,
          status: "Available",
          sourceDocument: "Item",
          sourceDocumentId: company.assemblyId,
          itemId: company.assemblyId,
          attributes: {},
          companyId,
          createdBy: USER
        })
        .execute();
      await trx
        .insertInto("shipment")
        .values({
          id: shipmentId,
          shipmentId: "SHP-1",
          status: "Draft",
          locationId: company.locationId,
          companyId,
          createdBy: USER
        })
        .execute();
      await trx
        .insertInto("shipmentLine")
        .values({
          id: shipmentLineId,
          shipmentId,
          itemId: company.assemblyId,
          orderQuantity: 1,
          outstandingQuantity: 1,
          shippedQuantity: 1,
          requiresSerialTracking: true,
          unitOfMeasure: "EA",
          unitPrice: 150,
          companyId,
          createdBy: USER
        })
        .execute();
    });
    const assign = (trackedEntityId: string) =>
      assignShipmentLineEntity(contextOf(company), {
        trackingType: "serial",
        shipmentId,
        shipmentLineId,
        trackedEntityId,
        index: 0
      });
    if (change === "taken off a shipment line") {
      expect(await assign(unit(company, 1))).toBeOk();
    }
    const confirmation = await receiveConfirmation(company, jobId, 1);

    const [received, changed] = await queuedBehind(
      connect,
      { table: "trackedEntity", id: unit(company, 1) },
      () => receive(company, confirmation),
      async () =>
        change === "given an expiry date"
          ? updateTrackedEntityExpiry(contextOf(company), {
              trackedEntityId: unit(company, 1),
              expirationDate: "2030-01-31",
              reason: "Re-tested"
            })
          : assign(
              change === "put on a shipment line" ? unit(company, 1) : spare
            )
    );
    expect(received).toBeOk();
    expect(changed).toBeOk();
    const { attributes, expirationDate } = await db
      .selectFrom("trackedEntity")
      .select(["attributes", "expirationDate"])
      .where("id", "=", unit(company, 1))
      .where("companyId", "=", companyId)
      .executeTakeFirstOrThrow();
    // The change itself is kept.
    expect({
      line: (attributes as Record<string, unknown>)["Shipment Line"],
      expirationDate
    }).toEqual({
      line: change === "put on a shipment line" ? shipmentLineId : undefined,
      expirationDate: change === "given an expiry date" ? "2030-01-31" : null
    });

    await raiseIssue(company, 3);
    expect(
      await complete(company, await completeConfirmation(company, jobId, 1))
    ).toBeRefused({
      message: expect.stringMatching(/blocked by a quality issue/i)
    });
    expect(await jobState(company, jobId)).toMatchObject({
      status: "In Progress"
    });
    expect(await receivedUnits(company, jobId)).toEqual([1]);
  }
);

const RECEIVED_UNIT =
  "A unit has already been received to inventory for this job";

/** What sending units back writes on the job: each rework, each operation
 *  added for one, and the quantity the job's operation counts as reworked. */
async function sentBack(company: Company, job: OpenJob) {
  const [reworks, operations, source] = await Promise.all([
    company.db
      .selectFrom("rework")
      .select("quantity")
      .where("jobId", "=", job.jobId)
      .where("companyId", "=", company.companyId)
      .execute(),
    company.db
      .selectFrom("jobOperation")
      .select("id")
      .where("jobId", "=", job.jobId)
      .where("companyId", "=", company.companyId)
      .where("id", "<>", job.operationId)
      .execute(),
    company.db
      .selectFrom("jobOperation")
      .select("quantityReworked")
      .where("id", "=", job.operationId)
      .where("companyId", "=", company.companyId)
      .executeTakeFirstOrThrow()
  ]);
  return {
    reworks: reworks.map((rework) => Number(rework.quantity)),
    operations: operations.length,
    reworked: Number(source.quantityReworked)
  };
}

const NOTHING_SENT = { reworks: [], operations: 0, reworked: 0 };
const ONE_UNIT_SENT = { reworks: [1], operations: 1, reworked: 1 };

type Removal = "Negative Adjmt." | "Scrap";

/** Stock control takes received unit `number` out of stock again: written
 *  off, or scrapped. */
async function takeOutOfStock(
  company: Company,
  number: number,
  adjustmentType: Removal = "Negative Adjmt."
) {
  const trackedEntityId = unit(company, number);
  const receipt = await company.db
    .selectFrom("itemLedger")
    .select(["locationId", "storageUnitId"])
    .where("companyId", "=", company.companyId)
    .where("documentType", "=", "Job Receipt")
    .where("trackedEntityId", "=", trackedEntityId)
    .executeTakeFirstOrThrow();
  const scrapReason =
    adjustmentType === "Scrap"
      ? await company.db
          .insertInto("scrapReason")
          .values({
            name: "Dropped",
            companyId: company.companyId,
            createdBy: USER
          })
          .returning("id")
          .executeTakeFirstOrThrow()
      : undefined;
  const posted = await invokePosting(
    handlesOf(company.ctx),
    "post-inventory-adjustment",
    {
      adjustmentType,
      itemId: company.assemblyId,
      locationId: receipt.locationId ?? undefined,
      storageUnitId: receipt.storageUnitId ?? undefined,
      trackedEntityId,
      readableId: `SN-00${number}`,
      scrapReasonId: scrapReason?.id,
      quantity: 1
    },
    postInventoryAdjustment
  );
  expect(posted.error).toBeNull();
}

// A received unit is in stock. The floor refuses to complete a serial the job
// has received, so operations added for one could never be finished.
describe("a unit the job has received is not sent to rework or to a correction", () => {
  type Sent = OpenJob & { correctionId: string };
  type Send = (
    company: Company,
    job: Sent,
    numbers: number[]
  ) => Promise<unknown>;

  /** Units 1 and 2 of four are finished and unit 1 is received. The job has
   *  one correction. */
  async function oneReceived(company: Company): Promise<Sent> {
    const job = await openJob(company, 4);
    await finishUnits(company, job, [1, 2]);
    const operation = await company.db
      .selectFrom("jobOperation")
      .select(["jobMakeMethodId", "processId"])
      .where("id", "=", job.operationId)
      .where("companyId", "=", company.companyId)
      .executeTakeFirstOrThrow();
    const correctionId = `${company.prefix}-repair`;
    await seedBatch(company, (trx) =>
      trx
        .insertInto("jobCorrection")
        .values({
          id: correctionId,
          jobId: job.jobId,
          jobMakeMethodId: operation.jobMakeMethodId!,
          name: "Repair",
          returnTo: "Continue",
          definition: {
            version: 1,
            operations: [
              {
                key: "repair",
                operation: {
                  description: "Repair",
                  processId: operation.processId
                },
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
        .execute()
    );
    expect(
      await receive(company, { jobId: job.jobId, quantityComplete: 1 })
    ).toBeOk();
    expect(await receivedUnits(company, job.jobId)).toEqual([1]);
    return { ...job, correctionId };
  }

  const sending = (company: Company, job: Sent, numbers: number[]) => ({
    jobId: job.jobId,
    triggeredAtJobOperationId: job.operationId,
    reason: "Burr",
    quantity: numbers.length,
    trackedEntityIds: numbers.map((number) => unit(company, number))
  });

  const toRework: Send = (company, job, numbers) =>
    triggerRework(systemServiceOf(company.ctx, company.groupId), {
      ...sending(company, job, numbers),
      targetJobOperationId: job.operationId
    });

  const toCorrection: Send = (company, job, numbers) =>
    triggerCorrection(systemServiceOf(company.ctx, company.groupId), {
      ...sending(company, job, numbers),
      jobCorrectionId: job.correctionId
    });

  test.for<[string, Send]>([
    ["rework", toRework],
    ["a correction", toCorrection]
  ])(
    "to %s: alone or with a unit still on the job, and that unit is then sent",
    async ([, send], { company }) => {
      const job = await oneReceived(company);

      await expect(send(company, job, [1])).rejects.toThrow(RECEIVED_UNIT);
      await expect(send(company, job, [1, 2])).rejects.toThrow(RECEIVED_UNIT);
      expect(await sentBack(company, job)).toEqual(NOTHING_SENT);

      expect(await send(company, job, [2])).toMatchObject({ success: true });
      expect(await sentBack(company, job)).toEqual(ONE_UNIT_SENT);
    }
  );

  // A unit written off after its receipt holds no stock. The job still
  // received it, and the floor has nothing to work on.
  test.for<[string, Send]>([
    ["rework", toRework],
    ["a correction", toCorrection]
  ])(
    "to %s, once stock control has taken it out of stock",
    async ([, send], { company }) => {
      const job = await oneReceived(company);
      await takeOutOfStock(company, 1);

      await expect(send(company, job, [1])).rejects.toThrow(RECEIVED_UNIT);
      expect(await sentBack(company, job)).toEqual(NOTHING_SENT);
    }
  );

  test("and the unit finished beside it is still received", async ({
    company
  }) => {
    const job = await oneReceived(company);
    await expect(toRework(company, job, [1])).rejects.toThrow(RECEIVED_UNIT);

    expect(
      await receive(company, await receiveConfirmation(company, job.jobId, 2))
    ).toBeOk({ jobId: job.jobId });
    expect(await receivedUnits(company, job.jobId)).toEqual([1, 2]);
  });

  // The floor finishes a batch part by quantity, so its rework can be done.
  test("but a received lot of a batch-tracked part is still sent to rework", async ({
    company
  }) => {
    const job = await oneReceived(company);
    await seedBatch(company, (trx) =>
      trx
        .updateTable("jobMakeMethod")
        .set({ requiresSerialTracking: false, requiresBatchTracking: true })
        .where("jobId", "=", job.jobId)
        .where("companyId", "=", company.companyId)
        .execute()
    );

    expect(await toRework(company, job, [1])).toMatchObject({ success: true });
    expect(await sentBack(company, job)).toEqual(ONE_UNIT_SENT);
  });
});

// The receipt and the dispatch both take the job, then the unit. Whichever
// comes second must see what the first did with the unit.
describe("a receipt at the same time as a rework of the same unit leaves the unit in one place", () => {
  test("when the receipt is first, the rework is refused and the unit beside it is still received", async ({
    company,
    connect
  }) => {
    const job = await openJob(company, 4);
    await finishUnits(company, job, [1, 2]);

    const [received] = await queuedBehind(
      connect,
      { table: "job", id: job.jobId },
      () => receive(company, { jobId: job.jobId, quantityComplete: 1 }),
      () => expect(sendToRework(company, job, 1)).rejects.toThrow(RECEIVED_UNIT)
    );

    expect(received).toBeOk({ jobId: job.jobId });
    expect(await receivedUnits(company, job.jobId)).toEqual([1]);
    expect(await sentBack(company, job)).toEqual(NOTHING_SENT);
    expect(
      await receive(company, await receiveConfirmation(company, job.jobId, 2))
    ).toBeOk({ jobId: job.jobId });
    expect(await receivedUnits(company, job.jobId)).toEqual([1, 2]);
  });

  test("when the rework is first, a receipt confirmed before it is refused and the unit stays on the floor", async ({
    company,
    connect
  }) => {
    const job = await openJob(company, 4);
    await finishUnits(company, job, [1, 2]);
    const confirmed = await receiveConfirmation(company, job.jobId, 1);
    expect(confirmed.expectedUnitIds).toEqual([unit(company, 1)]);

    const [, received] = await queuedBehind(
      connect,
      { table: "job", id: job.jobId },
      () => sendToRework(company, job, 1),
      () => receive(company, confirmed)
    );

    expect(received).toBeRefused(STALE_RECEIPT);
    expect(await receivedUnits(company, job.jobId)).toEqual([]);
    expect(await sentBack(company, job)).toEqual(ONE_UNIT_SENT);
  });
});

// Stock control can take a received unit out of stock again. Its row then
// holds nothing, but the job made that unit and received it: the receipt is
// the record, not what the row holds now.
describe("a unit received and then taken out of stock is still a unit the job made", () => {
  const BLOCKED = /blocked by a quality issue/;
  const ONE_RECEIVED = { quantityComplete: 1, quantityReceivedToInventory: 1 };

  /** A completion can number a unit that no row holds yet. */
  const addSerialSequence = (company: Company) =>
    seedBatch(company, (trx) =>
      trx
        .insertInto("itemSerialSequence")
        .values({
          itemId: company.assemblyId,
          prefix: "NEW-",
          suffix: "",
          size: 3,
          next: 0,
          step: 1,
          companyId: company.companyId,
          createdBy: USER
        })
        .execute()
    );

  /** Unit 1 is finished, received and out of stock again. */
  async function firstUnitGone(
    company: Company,
    job: OpenJob,
    removal: Removal = "Negative Adjmt."
  ) {
    await finishUnits(company, job, [1]);
    expect(
      await receive(company, { jobId: job.jobId, quantityComplete: 1 })
    ).toBeOk();
    await takeOutOfStock(company, 1, removal);
  }

  /** A two-unit job whose part has a serial sequence. Unit 1 is gone from
   *  stock, and an open issue holds unit 2, which is not finished. */
  async function oneGoneOneOnHold(
    company: Company,
    removal: Removal = "Negative Adjmt."
  ) {
    const job = await openJob(company, 2);
    await addSerialSequence(company);
    const issueId = await raiseIssue(company, 2);
    await firstUnitGone(company, job, removal);
    return { job, issueId };
  }

  // Its record at the final operation no longer names a unit in stock. That
  // must not put the records of the units beside it in doubt. The floor
  // records some completions by the marker on the unit alone.
  test.for<[string, (company: Company) => Promise<unknown>]>([
    ["its completion record", async () => undefined],
    [
      "the marker on the unit alone",
      (company) =>
        seedBatch(company, (trx) =>
          trx
            .deleteFrom("trackedActivityOutput")
            .where("companyId", "=", company.companyId)
            .where("trackedEntityId", "=", unit(company, 1))
            .execute()
        )
    ]
  ])(
    "the unit finished beside it is still received early (the final operation names the unit gone by %s)",
    async ([, arrange], { company }) => {
      const job = await openJob(company, 4);
      await finishUnits(company, job, [2]);
      await firstUnitGone(company, job);
      await arrange(company);

      expect(await readiness(company, job.jobId)).toEqual({
        finished: [1, 2],
        reported: 2,
        unattributable: 0,
        inconsistent: false
      });
      expect(
        await receive(company, await receiveConfirmation(company, job.jobId, 2))
      ).toBeOk({ jobId: job.jobId });
      expect(await receivedUnits(company, job.jobId)).toEqual([1, 2]);
    }
  );

  // Counted as a unit nobody has made yet, it would stand in for the unit on
  // hold: the job would complete around the hold, or number a third unit.
  test.for<Removal>(["Negative Adjmt.", "Scrap"])(
    "the ERP's Complete still waits for the unit on hold, and makes no unit in its place (%s)",
    async (removal, { company }) => {
      const { job, issueId } = await oneGoneOneOnHold(company, removal);

      const preview = await previewOf(company, job.jobId);
      expect(preview.tracking.serialReceiptCapacity).toEqual({
        held: 1,
        openHeld: 1,
        receivable: 0
      });
      expect(getTrackedReceiptQuantity(preview)?.choice).toEqual({
        mode: "locked"
      });
      for (const quantityComplete of [1, 2]) {
        expect(
          await complete(company, { jobId: job.jobId, quantityComplete })
        ).toBeRefused({ message: expect.stringMatching(BLOCKED) });
      }
      expect(await jobState(company, job.jobId)).toEqual({
        status: "In Progress",
        ...ONE_RECEIVED
      });

      await closeIssueWith(company, issueId, [[2, "Scrap"]]);
      expect(
        await complete(company, { jobId: job.jobId, quantityComplete: 2 })
      ).toBeOk({ jobId: job.jobId, warning: null });
      expect(await jobState(company, job.jobId)).toEqual({
        status: "Completed",
        ...ONE_RECEIVED
      });
      expect(await receivedUnits(company, job.jobId)).toEqual([1]);
    }
  );

  test("the MES Finish still waits for the unit on hold", async ({
    company
  }) => {
    const { job, issueId } = await oneGoneOneOnHold(company);

    const refused = await finishOperation(company, job);
    expect(refused.error?.message).toMatch(BLOCKED);
    expect(await jobState(company, job.jobId)).toEqual({
      status: "In Progress",
      ...ONE_RECEIVED
    });

    await closeIssueWith(company, issueId, [[2, "Scrap"]]);
    expect((await finishOperation(company, job)).error).toBeNull();
    expect(await jobState(company, job.jobId)).toEqual({
      status: "Completed",
      ...ONE_RECEIVED
    });
    expect(await receivedUnits(company, job.jobId)).toEqual([1]);
  });

  // What is left of the job quantity is the units no row holds yet. A
  // completion makes those, from the part's serial sequence or on the seed.
  test.for([
    {
      source: "the serial sequence",
      quantity: 2,
      // Unit 2 is the one unit left of two.
      short: /has 1 serial unit\(s\) left to receive, fewer than the 2 being/,
      rest: { unit: 2, quantity: 1 },
      arrange: (company: Company) => addSerialSequence(company)
    },
    {
      source: "a seed",
      quantity: 4,
      // The seed holds two units and no row holds the fourth: three are left.
      short: /has 3 serial unit\(s\) left to receive, fewer than the 4 being/,
      rest: { unit: 2, quantity: 3 },
      // Set after the receipt: finishing a unit on the floor makes the next.
      arrange: (company: Company) =>
        seedBatch(company, async (trx) => {
          await trx
            .deleteFrom("trackedEntity")
            .where("companyId", "=", company.companyId)
            .where("id", "in", [unit(company, 3), unit(company, 4)])
            .execute();
          await trx
            .updateTable("trackedEntity")
            .set({ quantity: 2, status: "Reserved" })
            .where("id", "=", unit(company, 2))
            .where("companyId", "=", company.companyId)
            .execute();
        })
    }
  ])(
    "a completion does not make it again from $source",
    async ({ quantity, short, rest, arrange }, { company }) => {
      const job = await openJob(company, quantity);
      await firstUnitGone(company, job);
      await arrange(company);

      expect(
        await complete(company, {
          jobId: job.jobId,
          quantityComplete: quantity + 1
        })
      ).toBeRefused({ message: expect.stringMatching(short) });
      expect(
        await complete(company, {
          jobId: job.jobId,
          quantityComplete: quantity
        })
      ).toBeOk({ jobId: job.jobId, warning: null });
      expect(await receipts(company, job.jobId)).toEqual([
        { unit: 1, quantity: 1 },
        rest
      ]);
    }
  );

  // Deleted, the quantity would take the unit's completion with it and leave
  // the receipt of a unit the job no longer says it finished.
  test.for<Removal>(["Negative Adjmt.", "Scrap"])(
    "the quantity that completed it is still not deleted (%s)",
    async (removal, { company }) => {
      const job = await openJob(company, 2);
      await firstUnitGone(company, job, removal);
      const completed = await company.db
        .selectFrom("productionQuantity")
        .select("id")
        .where("jobOperationId", "=", job.operationId)
        .where("companyId", "=", company.companyId)
        .executeTakeFirstOrThrow();

      expect(
        await deleteProductionQuantity(company.service, {
          productionQuantityId: completed.id
        })
      ).toBeRefused({
        message: expect.stringMatching(/already received to inventory/)
      });
      expect(await readiness(company, job.jobId)).toEqual({
        finished: [1],
        reported: 1,
        unattributable: 0,
        inconsistent: false
      });
    }
  );

  // The dialogs read the same record as the receipt. The Receive dialog
  // keeps what the job received, and offers no unit in place of the unit
  // gone or of the unit on hold.
  test.for<Removal>(["Negative Adjmt.", "Scrap"])(
    "the Receive dialog offers the unit finished beside it, and the receipt takes that unit (%s)",
    async (removal, { company }) => {
      const job = await openJob(company, 4);
      await finishUnits(company, job, [2, 3]);
      await raiseIssue(company, 3);
      await firstUnitGone(company, job, removal);

      const preview = await previewOf(company, job.jobId);
      expect(getEarlyReceiptSummary(preview)).toMatchObject({
        tracking: "serial",
        maxReceive: 1,
        priorReceived: 1,
        inconsistent: false,
        unattributablePrior: false
      });
      const confirmed = getEarlyReceiptConfirmation(preview, 1);
      const expectedUnitIds = confirmed?.units?.map((entity) => entity.id);
      expect(expectedUnitIds).toEqual([unit(company, 2)]);

      expect(
        await receive(company, {
          jobId: job.jobId,
          quantityComplete: confirmed!.quantityComplete,
          expectedReceiptPreview: confirmed!.expectedReceiptPreview,
          expectedUnitIds
        })
      ).toBeOk({ jobId: job.jobId });
      expect(await receivedUnits(company, job.jobId)).toEqual([1, 2]);
      expect(await jobState(company, job.jobId)).toMatchObject({
        status: "In Progress",
        quantityReceivedToInventory: 2
      });
      expect(
        getEarlyReceiptSummary(await previewOf(company, job.jobId))
      ).toMatchObject({ maxReceive: 0, priorReceived: 2 });
    }
  );

  // The Complete dialog's quantity is cumulative: the receipt of the unit
  // gone, and the unit finished since. A unit with no serial number keeps the
  // dialog locked to that quantity.
  test.for(
    (["Negative Adjmt.", "Scrap"] as const).flatMap((removal) => [
      { removal, third: "has a serial number", mode: "serials" },
      { removal, third: "has no serial number yet", mode: "locked" }
    ])
  )(
    "the Complete dialog opens at the unit finished beside it, and the completion receives that unit ($removal, the unit not started $third)",
    async ({ removal, mode }, { company }) => {
      const job = await openJob(company, 3);
      await seedBatch(company, (trx) =>
        trx
          .updateTable("trackedEntity")
          .set({
            status: "Reserved",
            ...(mode === "locked" ? { readableId: null } : {})
          })
          .where("id", "=", unit(company, 3))
          .where("companyId", "=", company.companyId)
          .execute()
      );
      await firstUnitGone(company, job, removal);
      await finishUnits(company, job, [2]);

      const dialog = getTrackedReceiptQuantity(
        await previewOf(company, job.jobId)
      );
      expect(dialog).toMatchObject({ choice: { mode }, quantity: 2 });
      expect(
        await complete(
          company,
          await completeConfirmation(company, job.jobId, dialog!.quantity)
        )
      ).toBeOk({ jobId: job.jobId, warning: null });
      expect(await receivedUnits(company, job.jobId)).toEqual([1, 2]);
      expect(await jobState(company, job.jobId)).toMatchObject({
        status: "Completed",
        quantityReceivedToInventory: 2
      });
    }
  );
});

/** The company requires tracked parts issued, the job's part is batch-tracked
 *  and `quantityIssued` of it is issued. */
const trackedPartIssued = (
  company: Company,
  job: OpenJob,
  quantityIssued: number
) =>
  seedBatch(company, async (trx) => {
    await trx
      .updateTable("companySettings")
      .set({ requireTrackedMaterialsIssued: true })
      .where("id", "=", company.companyId)
      .execute();
    await trx
      .updateTable("jobMaterial")
      .set({ requiresBatchTracking: true, quantityIssued })
      .where("id", "=", job.materialId)
      .where("companyId", "=", company.companyId)
      .execute();
  });

/** The published RPC, called by a signed-in employee who holds `level` on
 *  jobs and nothing else, with no operation in front of it. Its error. */
async function receiveThroughTheApi(
  company: Company,
  job: OpenJob,
  level: "View" | "Edit",
  quantityComplete: number
) {
  const employee = await employeeSession(company, [
    { module: "Production", page: "production.jobs", level }
  ]);
  const called = await employee.client.rpc("receive_finished_job_output", {
    p_job_id: job.jobId,
    p_quantity_complete: quantityComplete,
    p_company_id: company.companyId,
    p_user_id: employee.userId
  });
  return called.error;
}

// The receipt backflushes the parts its units took. A tracked part nobody
// scanned would be issued from stock with no serial or lot.
test("an early receipt refuses when the required tracked parts are not scanned in", async ({
  company
}) => {
  const job = await openJob(company, 4, { serial: false });
  await reportFinished(company, job, 2);
  await trackedPartIssued(company, job, 0);

  expect(
    await receive(company, { jobId: job.jobId, quantityComplete: 2 })
  ).toBeRefused({
    message: expect.stringMatching(/^Scan in these parts first:/)
  });
  expect(await receivedQuantities(company, job.jobId)).toEqual([]);
});

// The API publishes the RPC, so a caller reaches it without the operation and
// its check. Each unit takes one part: 2 of the job's 4 units need 2 issued.
test.for([
  { job: "an untracked job", serial: false, posted: [2] },
  { job: "a serial job", serial: true, posted: [1, 1] }
])(
  "the receipt's RPC refuses the same parts when it is called without the operation ($job)",
  async ({ serial, posted }, { company }) => {
    const job = await openJob(company, 4, { serial });
    await (serial
      ? finishUnits(company, job, [1, 2])
      : reportFinished(company, job, 2));
    await trackedPartIssued(company, job, 0);

    expect(await receiveThroughTheApi(company, job, "Edit", 2)).toMatchObject({
      message: `Scan in these parts first: ${company.prefix}-PART (0 of 2)`
    });
    expect(await receivedQuantities(company, job.jobId)).toEqual([]);

    await trackedPartIssued(company, job, 2);
    expect(await receiveThroughTheApi(company, job, "Edit", 2)).toBeNull();
    expect(await receivedQuantities(company, job.jobId)).toEqual(posted);
  }
);

// A receipt moves stock and posts cost, as a completion does.
test("an early receipt needs the same permission as Complete", async ({
  as,
  company
}) => {
  const job = await openJob(company, 2, { serial: false });
  await reportFinished(company, job, 1);
  const input = { jobId: job.jobId, quantityComplete: 1 };
  const viewer = () => as.employee({ "production.jobs": ["view"] });

  expect(await completeJob(viewer(), input)).toBeRefused({
    category: "forbidden"
  });
  expect(await receiveJobOutput(viewer(), input)).toBeRefused({
    category: "forbidden"
  });
  expect(await receivedQuantities(company, job.jobId)).toEqual([]);

  expect(
    await receiveJobOutput(
      as.employee({ "production.jobs": ["view", "update"] }),
      input
    )
  ).toBeOk({ jobId: job.jobId });
  expect(await receivedQuantities(company, job.jobId)).toEqual([1]);
});

// The operation is not the only way in: the API publishes the RPC, and View
// on jobs must not be enough to move stock through it.
test("the receipt's RPC needs the same permission when it is called without the operation", async ({
  company
}) => {
  const job = await openJob(company, 2, { serial: false });
  await reportFinished(company, job, 1);

  expect(await receiveThroughTheApi(company, job, "View", 1)).toMatchObject({
    code: "42501",
    message: "Not authorized for this company"
  });
  expect(await receivedQuantities(company, job.jobId)).toEqual([]);

  expect(await receiveThroughTheApi(company, job, "Edit", 1)).toBeNull();
  expect(await receivedQuantities(company, job.jobId)).toEqual([1]);
});

test.for(["View", "other company", "Edit"] as const)(
  "receive_finished_job_output requires Jobs Edit in the job's company (API key: %s)",
  async (access, { company, otherCompany }) => {
    const job = await openJob(company, 2, { serial: false });
    await reportFinished(company, job, 1);
    const key = await keyCaller(
      access === "other company" ? otherCompany : company,
      access === "View"
        ? Permissions.Production.Jobs.View
        : Permissions.Production.Jobs.Edit
    );
    const result = await key.rpc("receive_finished_job_output", {
      p_job_id: job.jobId,
      p_quantity_complete: 1,
      p_company_id: company.companyId,
      p_user_id: USER
    });
    if (access === "Edit") {
      expect(result.error).toBeNull();
      expect(await receivedQuantities(company, job.jobId)).toEqual([1]);
    } else {
      expect(result.error).toMatchObject({
        code: "42501",
        message: "Not authorized for this company"
      });
      expect(await receivedQuantities(company, job.jobId)).toEqual([]);
      expect(await valuation(company, job)).toMatchObject({
        layers: [],
        discharges: [],
        issued: 0,
        wip: 0
      });
      expect(
        (await jobState(company, job.jobId)).quantityReceivedToInventory
      ).toBe(0);
    }
  }
);

// The total is what the job has received once the call returns, so it is
// above zero, whole for serials, and never below what is already in stock.
test("an early receipt needs a total the job can reach from what it has received", async ({
  company
}) => {
  const job = await openJob(company, 4);
  await finishUnits(company, job, [1, 2]);
  const receiveTotal = (quantityComplete: number) =>
    receive(company, { jobId: job.jobId, quantityComplete });

  expect(await receiveTotal(0)).toBeRefused({
    message: expect.stringMatching(/must be greater than 0/)
  });
  expect(await receiveTotal(1.5)).toBeRefused({
    message: expect.stringMatching(/must be a whole number/)
  });
  expect(await receiveTotal(2)).toBeOk();
  expect(await receiveTotal(1)).toBeRefused({
    message: expect.stringMatching(
      /cannot be lower than the 2 already received/
    )
  });
  expect(await receivedUnits(company, job.jobId)).toEqual([1, 2]);
});

// The RPC reads past row-level security, so its company filter is what keeps
// another company's job out of reach.
test("an early receipt of another company's job is refused", async ({
  company,
  otherCompany
}) => {
  const job = await openJob(otherCompany, 2, { serial: false });
  await reportFinished(otherCompany, job, 1);

  expect(
    await receive(company, { jobId: job.jobId, quantityComplete: 1 })
  ).toBeRefused({
    message: expect.stringMatching(/does not belong to company/)
  });
  expect(await receivedQuantities(otherCompany, job.jobId)).toEqual([]);
});

// The RPC runs as its owner, so it checks the caller's company itself. The
// hold view reads its rejection list from a schema the caller's role cannot
// name, and must still answer that role.
test("an employee receives for their own company only, and still reads which units are rejected", async ({
  company
}) => {
  const job = await openJob(company, 3);
  await finishUnits(company, job, [1, 2]);
  await rejectUnits(company, [3], "Scrap");
  const employee = crypto.randomUUID();

  await expect(
    company.db.transaction().execute(async (trx) => {
      await sql`INSERT INTO "user" (id, email) VALUES (${employee}, ${employee + "@example.test"})`.execute(
        trx
      );
      await sql`INSERT INTO "userToCompany" ("userId", "companyId", role) VALUES (${employee}, ${company.companyId}, 'employee')`.execute(
        trx
      );
      await trx
        .insertInto("permission")
        .values(
          (
            [
              ["Production", "production.jobs", "Edit"],
              ["Quality", "quality.issues", "View"]
            ] as const
          ).map(([module, page, level]) => ({
            companyId: company.companyId,
            userId: employee,
            module,
            page,
            level,
            createdBy: USER
          }))
        )
        .execute();
      await sql`SELECT set_config('request.jwt.claims', ${JSON.stringify({ sub: employee, role: "authenticated" })}, true)`.execute(
        trx
      );
      await sql`SET LOCAL ROLE authenticated`.execute(trx);
      const receiveFor = (companyId: string) =>
        sql`SELECT receive_finished_job_output(
          p_job_id := ${job.jobId}, p_quantity_complete := 2::numeric,
          p_company_id := ${companyId}, p_user_id := ${employee}
        )`.execute(trx);

      await sql`SAVEPOINT other_company`.execute(trx);
      await expect(receiveFor("unrelated-company")).rejects.toThrow(
        /not authorized/i
      );
      await sql`ROLLBACK TO SAVEPOINT other_company`.execute(trx);
      await receiveFor(company.companyId);
      const held = await sql<{
        trackedEntityId: string;
        disposition: string | null;
      }>`SELECT "trackedEntityId", disposition FROM "unitQualityHold"
         WHERE "companyId" = ${company.companyId}`.execute(trx);
      await sql`RESET ROLE`.execute(trx);

      expect(held.rows).toEqual([
        { trackedEntityId: unit(company, 3), disposition: "Scrap" }
      ]);
      const posted = await trx
        .selectFrom("itemLedger")
        .select("trackedEntityId")
        .where("companyId", "=", company.companyId)
        .where("documentType", "=", "Job Receipt")
        .where("documentId", "=", job.jobId)
        .orderBy("trackedEntityId")
        .execute();
      expect(posted).toEqual([
        { trackedEntityId: unit(company, 1) },
        { trackedEntityId: unit(company, 2) }
      ]);
      throw new Error("roll back the employee's receipt");
    })
  ).rejects.toThrow("roll back the employee's receipt");
});

// Picked material, the kanban and the completion notice belong to the end of
// the job. A receipt part-way leaves the job as the floor still needs it.
test("an early receipt does not return picked material, does not unlink a kanban and does not send the completion notice", async ({
  company
}) => {
  const job = await openJob(company, 2, { serial: false });
  const lineside = await createBin(company, "lineside");
  const { pickingListId, lineIds } = await createPickingList(company, job, {
    quantities: [2],
    from: null,
    to: lineside
  });
  unwrap(
    await invokePosting(
      handlesOf(company.ctx),
      "post-picking",
      {
        type: "inventory",
        pickingListId,
        pickingListLineId: lineIds[0]!,
        quantity: 2,
        locationId: company.locationId
      },
      postPicking
    )
  );
  const kanbanId = `${company.prefix}-kanban`;
  await seedBatch(company, async (trx) => {
    await trx
      .insertInto("kanban")
      .values({
        id: kanbanId,
        itemId: company.assemblyId,
        replenishmentSystem: "Make",
        quantity: 2,
        locationId: company.locationId,
        jobId: job.jobId,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    // The completion notice goes to the job's assignee.
    await trx
      .updateTable("job")
      .set({ assignee: USER })
      .where("id", "=", job.jobId)
      .where("companyId", "=", company.companyId)
      .execute();
  });
  await reportFinished(company, job, 1);

  // The notice is queued in the transaction that completes the job and sent
  // after it commits, so it is read here from the queue and rolled back.
  await expect(
    company.db.transaction().execute(async (trx) => {
      await sql`DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM vault.secrets WHERE name = 'inngest_event_url') THEN
          PERFORM vault.create_secret('http://127.0.0.1:9/e/test', 'inngest_event_url');
        END IF;
      EXCEPTION WHEN unique_violation THEN NULL;
      END $$`.execute(trx);
      const notices = async () => {
        const { rows } = await sql<{ count: number }>`
          SELECT count(*)::int AS count
          FROM net.http_request_queue q,
               LATERAL (SELECT convert_from(q.body, 'UTF8')::jsonb AS event) sent
          WHERE sent.event ->> 'name' = 'carbon/notify'
            AND sent.event -> 'data' ->> 'event' = 'job-completed'
            AND sent.event -> 'data' ->> 'documentId' = ${job.jobId}
        `.execute(trx);
        return rows[0]!.count;
      };

      await sql`SELECT receive_finished_job_output(
        p_job_id := ${job.jobId}, p_quantity_complete := 1::numeric,
        p_company_id := ${company.companyId}, p_user_id := ${USER}
      )`.execute(trx);
      const afterReceipt = await notices();
      await sql`SELECT complete_job_to_inventory(
        p_job_id := ${job.jobId}, p_quantity_complete := 1::numeric,
        p_company_id := ${company.companyId}, p_user_id := ${USER}
      )`.execute(trx);
      expect({ afterReceipt, afterComplete: await notices() }).toEqual({
        afterReceipt: 0,
        afterComplete: 1
      });
      throw new Error("roll back the notice check");
    })
  ).rejects.toThrow("roll back the notice check");

  const end = async () => {
    const [row, kanban, line] = await Promise.all([
      company.db
        .selectFrom("job")
        .select("status")
        .where("id", "=", job.jobId)
        .where("companyId", "=", company.companyId)
        .executeTakeFirstOrThrow(),
      company.db
        .selectFrom("kanban")
        .select("jobId")
        .where("id", "=", kanbanId)
        .where("companyId", "=", company.companyId)
        .executeTakeFirstOrThrow(),
      company.db
        .selectFrom("pickingListLine")
        .select("quantityReturned")
        .where("id", "=", lineIds[0]!)
        .where("companyId", "=", company.companyId)
        .executeTakeFirstOrThrow()
    ]);
    return {
      status: row.status,
      kanbanLinked: kanban.jobId === job.jobId,
      returned: Number(line.quantityReturned)
    };
  };

  expect(
    await receive(company, { jobId: job.jobId, quantityComplete: 1 })
  ).toBeOk();
  expect(await end()).toEqual({
    status: "In Progress",
    kanbanLinked: true,
    returned: 0
  });

  expect(
    await complete(company, { jobId: job.jobId, quantityComplete: 1 })
  ).toBeOk({ jobId: job.jobId, warning: null });
  // One unit took one of the two parts picked: the other goes back.
  expect(await end()).toEqual({
    status: "Completed",
    kanbanLinked: false,
    returned: 1
  });
});

describe("a job completes with nothing left to receive when every unit that is not received is rejected, then closes", () => {
  const DONE = {
    status: "Completed",
    quantityComplete: 2,
    quantityReceivedToInventory: 2
  };
  const completesAndCloses = async (company: Company, jobId: string) => {
    expect(await complete(company, { jobId, quantityComplete: 2 })).toBeOk({
      jobId,
      warning: null
    });
    expect(await jobState(company, jobId)).toEqual(DONE);
    expect(await receivedUnits(company, jobId)).toEqual([1, 2]);
    expect(await closeJob(contextOf(company), { jobId })).toBeOk({
      jobId,
      status: "Closed",
      warning: null
    });
  };

  // Without this a job whose good units are in stock and whose other units
  // Quality rejected can never leave In Progress, so its WIP is never closed.
  test.for(["Scrap", "Return to Supplier"] as const)(
    "after Complete and Reopen, with the rest closed as %s",
    async (disposition, { company }) => {
      await stockPart(company, 20);
      const { jobId } = await serialJob(company, 4);
      await holdUnits(company, true);
      const issues = [
        await raiseIssue(company, 3),
        await raiseIssue(company, 4)
      ];

      // Units 3 and 4 are on hold, so a completion of all four receives two.
      expect(await complete(company, { jobId, quantityComplete: 4 })).toBeOk({
        jobId,
        warning: null
      });
      expect(await receivedUnits(company, jobId)).toEqual([1, 2]);
      expect(await reopenJob(contextOf(company), { jobId })).toBeOk();

      await closeIssueWith(company, issues[0]!, [[3, disposition]]);
      await closeIssueWith(company, issues[1]!, [[4, disposition]]);

      await completesAndCloses(company, jobId);
    }
  );

  test.for(["Scrap", "Return to Supplier"] as const)(
    "after an early receipt, with the rest closed as %s",
    async (disposition, { company }) => {
      const job = await openJob(company, 4);
      await finishUnits(company, job, [1, 2]);
      expect(
        await receive(company, { jobId: job.jobId, quantityComplete: 2 })
      ).toBeOk();
      await rejectUnits(company, [3, 4], disposition);

      await completesAndCloses(company, job.jobId);
    }
  );

  // Inspection can reject or scrap a unit with no issue raised against it.
  test("after an early receipt, with the rest Rejected and Scrapped by inspection", async ({
    company
  }) => {
    const job = await openJob(company, 4);
    await finishUnits(company, job, [1, 2]);
    expect(
      await receive(company, { jobId: job.jobId, quantityComplete: 2 })
    ).toBeOk();
    await seedBatch(company, async (trx) => {
      for (const [number, status] of [
        [3, "Rejected"],
        [4, "Scrapped"]
      ] as const) {
        await trx
          .updateTable("trackedEntity")
          .set({ status })
          .where("id", "=", unit(company, number))
          .where("companyId", "=", company.companyId)
          .execute();
      }
    });

    await completesAndCloses(company, job.jobId);
  });
});

describe("a completion is still refused when a unit that is not received has an open quality issue", () => {
  const BLOCKED = /blocked by a quality issue/;
  const WAITING = {
    status: "In Progress",
    quantityComplete: 2,
    quantityReceivedToInventory: 2
  };
  const DONE = { ...WAITING, status: "Completed" };

  /** Units 1 and 2 are in stock. An open issue holds each of `held`. */
  async function waitingOnQuality(company: Company, held: number[]) {
    const job = await openJob(company, 4);
    await finishUnits(company, job, [1, 2]);
    expect(
      await receive(company, { jobId: job.jobId, quantityComplete: 2 })
    ).toBeOk();
    const issues: string[] = [];
    for (const number of held) issues.push(await raiseIssue(company, number));
    return { job, issues };
  }

  test.for(["ERP", "confirmed ERP", "MES"])(
    "%s cannot complete at the early receipt total with one open hold and another unit unworked",
    async (path, { company }) => {
      const { job } = await waitingOnQuality(company, [3]);
      const { jobId } = job;
      const { tracking } = await previewOf(company, jobId);
      expect(tracking.serialReceiptCapacity).toEqual({
        held: 1,
        openHeld: 1,
        receivable: 1
      });
      expect.soft(isSerialReceiptBlockedByHolds(tracking, 2)).toBe(true);
      expect(isSerialReceiptBlockedByHolds(tracking, 3)).toBe(false);
      if (path === "MES") {
        expect
          .soft((await finishOperation(company, job)).error?.message)
          .toMatch(BLOCKED);
      } else {
        const input =
          path === "ERP"
            ? { jobId, quantityComplete: 2 }
            : await completeConfirmation(company, jobId, 2);
        expect.soft(await complete(company, input)).toBeRefused({
          message: expect.stringMatching(BLOCKED)
        });
      }
      expect(await receivedUnits(company, jobId)).toEqual([1, 2]);
      expect(await jobState(company, jobId)).toEqual(WAITING);
    }
  );

  // Completing now would close the job around units nobody has decided on:
  // accepted later, they could never be received.
  test("by the ERP's Complete, until Quality rejects the units", async ({
    company
  }) => {
    const { job, issues } = await waitingOnQuality(company, [3, 4]);

    expect(
      await complete(company, { jobId: job.jobId, quantityComplete: 2 })
    ).toBeRefused({ message: expect.stringMatching(BLOCKED) });
    expect(await jobState(company, job.jobId)).toEqual(WAITING);

    await closeIssueWith(company, issues[0]!, [[3, "Scrap"]]);
    await closeIssueWith(company, issues[1]!, [[4, "Return to Supplier"]]);
    expect(
      await complete(company, { jobId: job.jobId, quantityComplete: 2 })
    ).toBeOk({ jobId: job.jobId, warning: null });
    expect(await jobState(company, job.jobId)).toEqual(DONE);
    expect(await receivedUnits(company, job.jobId)).toEqual([1, 2]);
  });

  test("by the MES Finish, until Quality rejects the units", async ({
    company
  }) => {
    const { job, issues } = await waitingOnQuality(company, [3, 4]);

    const refused = await finishOperation(company, job);
    expect(refused.error?.message).toMatch(BLOCKED);
    expect(await jobState(company, job.jobId)).toEqual(WAITING);

    await closeIssueWith(company, issues[0]!, [[3, "Scrap"]]);
    await closeIssueWith(company, issues[1]!, [[4, "Return to Supplier"]]);
    expect((await finishOperation(company, job)).error).toBeNull();
    expect(await jobState(company, job.jobId)).toEqual(DONE);
    expect(await receivedUnits(company, job.jobId)).toEqual([1, 2]);
  });

  // One decision does not settle the other unit: the job waits for the
  // issue that is still open, and says it waits for one unit, not two.
  test("by both, while one issue is open beside a unit Quality already rejected", async ({
    company
  }) => {
    const { job, issues } = await waitingOnQuality(company, [3, 4]);
    await closeIssueWith(company, issues[0]!, [[3, "Scrap"]]);
    const ONE_OPEN = /: 1 unit\(s\) are blocked by a quality issue/;

    expect(
      await complete(company, { jobId: job.jobId, quantityComplete: 2 })
    ).toBeRefused({ message: expect.stringMatching(ONE_OPEN) });
    expect((await finishOperation(company, job)).error?.message).toMatch(
      ONE_OPEN
    );
    expect(await jobState(company, job.jobId)).toEqual(WAITING);

    await closeIssueWith(company, issues[1]!, [[4, "Return to Supplier"]]);
    expect((await finishOperation(company, job)).error).toBeNull();
    expect(await jobState(company, job.jobId)).toEqual(DONE);
    expect(await receivedUnits(company, job.jobId)).toEqual([1, 2]);
  });

  // A hold keeps its own unit out. It does not stop the units beside it.
  test("and a unit with no issue is received beside the one on hold", async ({
    company
  }) => {
    const { job } = await waitingOnQuality(company, [3]);

    expect(
      await complete(company, { jobId: job.jobId, quantityComplete: 4 })
    ).toBeOk({ jobId: job.jobId, warning: null });
    expect(await receivedUnits(company, job.jobId)).toEqual([1, 2, 4]);
    expect(await jobState(company, job.jobId)).toEqual({
      status: "Completed",
      quantityComplete: 3,
      quantityReceivedToInventory: 3
    });
  });
});

// Before a first receipt the Finish keeps the rule it had: it names the units
// it worked, and an issue on a unit it never worked does not stop it.
test("the MES Finish with nothing to receive completes a job that has received nothing, with an issue open on a unit it did not work", async ({
  company
}) => {
  const job = await openJob(company, 2);
  await finishUnits(company, job, [1]);
  await seedBatch(company, (trx) =>
    trx
      .updateTable("trackedEntity")
      .set({ status: "Rejected" })
      .where("id", "=", unit(company, 1))
      .where("companyId", "=", company.companyId)
      .execute()
  );
  await raiseIssue(company, 2);

  expect((await finishOperation(company, job)).error).toBeNull();
  expect(await jobState(company, job.jobId)).toEqual({
    status: "Completed",
    quantityComplete: 0,
    quantityReceivedToInventory: 0
  });
  expect(await receivedUnits(company, job.jobId)).toEqual([]);
});

// Cost that reaches the job after its units are in stock has no unit left to
// carry it. Close writes it off, or it stays in WIP for good.
test("close after early receipts posts the remaining WIP as variance", async ({
  company
}) => {
  const job = await costedJob(company);
  const { jobId } = job;
  // 100 of labor and 20 of material: the receipt of two units takes it all.
  const swept = {
    layers: [{ quantity: 2, cost: 120, remaining: 2 }],
    discharges: ["Job Receipt J-hold"],
    issued: 2,
    wip: 0
  };
  expect(await receive(company, { jobId, quantityComplete: 2 })).toBeOk();
  expect(await valuation(company, job)).toEqual(swept);
  expect(await receive(company, { jobId, quantityComplete: 2 })).toBeOk();
  expect(await valuation(company, job)).toEqual(swept);

  // 45 minutes more is 45 of labor. Units 3 and 4 are scrapped, so the
  // completion receives nothing and the 45 stays in WIP.
  await addLabor(company, job, "10:00", "10:45");
  await rejectUnits(company, [3, 4], "Scrap");
  expect(await complete(company, { jobId, quantityComplete: 2 })).toBeOk({
    jobId,
    warning: null
  });
  expect(await valuation(company, job)).toEqual({ ...swept, wip: 45 });

  const closing = await newJournals(company, async () => {
    expect(await closeJob(contextOf(company), { jobId })).toBeOk({
      jobId,
      status: "Closed",
      warning: null
    });
  });
  expect(await linesOf(company, closing)).toEqual([
    { accountId: company.account("filler"), amount: 45 },
    { accountId: company.account("wip"), amount: -45 }
  ]);
  expect(await valuation(company, job)).toEqual(swept);
});

describe("MES Finish completes the job with no receipt when every worked unit is already received", () => {
  const DONE = {
    status: "Completed",
    quantityComplete: 2,
    quantityReceivedToInventory: 2
  };

  // The operator closes the last operation after the good units went to
  // stock. The Finish has nothing to add, and must not hold the job open.
  test("on a serial job", async ({ company }) => {
    const job = await openJob(company, 4);
    await finishUnits(company, job, [1, 2]);
    expect(
      await receive(company, { jobId: job.jobId, quantityComplete: 2 })
    ).toBeOk();

    expect((await finishOperation(company, job)).error).toBeNull();
    expect(await jobState(company, job.jobId)).toEqual(DONE);
    expect(await receivedUnits(company, job.jobId)).toEqual([1, 2]);
  });

  // Unit 3 passed the last operation and then left the job for good: the
  // Finish names it, and must not wait for a unit that will never be stock.
  test.for<[string, (company: Company) => Promise<unknown>]>([
    [
      "scrapped by inspection",
      (company) =>
        seedBatch(company, (trx) =>
          trx
            .updateTable("trackedEntity")
            .set({ status: "Scrapped" })
            .where("id", "=", unit(company, 3))
            .where("companyId", "=", company.companyId)
            .execute()
        )
    ],
    [
      "closed by Quality as Scrap",
      (company) => rejectUnits(company, [3], "Scrap")
    ],
    [
      "closed by Quality as Return to Supplier",
      (company) => rejectUnits(company, [3], "Return to Supplier")
    ]
  ])(
    "on a serial job whose other worked unit was %s",
    async ([, reject], { company }) => {
      const job = await openJob(company, 4);
      await finishUnits(company, job, [1, 2, 3]);
      expect(
        await receive(company, { jobId: job.jobId, quantityComplete: 2 })
      ).toBeOk();
      await reject(company);

      expect((await finishOperation(company, job)).error).toBeNull();
      expect(await jobState(company, job.jobId)).toEqual(DONE);
      expect(await receivedUnits(company, job.jobId)).toEqual([1, 2]);
    }
  );

  test("on an untracked job", async ({ company }) => {
    const job = await openJob(company, 4, { serial: false });
    await reportFinished(company, job, 2);
    expect(
      await receive(company, { jobId: job.jobId, quantityComplete: 2 })
    ).toBeOk();

    expect((await finishOperation(company, job)).error).toBeNull();
    expect(await jobState(company, job.jobId)).toEqual(DONE);
    expect(await receivedQuantities(company, job.jobId)).toEqual([2]);
  });
});

describe("posted job receipts survive production corrections", () => {
  async function sixGood(company: Company) {
    const job = await openJob(company, 10, { serial: false });
    await reportFinished(company, job, 6);
    const row = await company.db
      .selectFrom("productionQuantity")
      .select("id")
      .where("jobOperationId", "=", job.operationId)
      .where("companyId", "=", company.companyId)
      .executeTakeFirstOrThrow();
    return { ...job, productionQuantityId: row.id };
  }

  const receiveSix = (company: Company, job: OpenJob) =>
    receive(company, { jobId: job.jobId, quantityComplete: 6 });

  const saveItem = (
    company: Company,
    id: string,
    itemId: string,
    locationId = company.locationId,
    ctx: Parameters<typeof updateJobDetails>[0] = contextOf(company)
  ) =>
    updateJobDetails(ctx, {
      id,
      itemId,
      locationId,
      quantity: 10,
      scrapQuantity: 0,
      deadlineType: "No Deadline",
      unitOfMeasureCode: "EA",
      consumeToProject: false,
      receiveToProjectStock: false
    });

  test.for(["MES", "ERP"])(
    "a change to Scrap cannot erase the six units already received before %s completion",
    async (finish, { company }) => {
      const job = await sixGood(company);
      const { jobId } = job;
      expect(await receiveSix(company, job)).toBeOk();
      const reason = await company.db
        .insertInto("scrapReason")
        .values({
          name: "Dropped",
          companyId: company.companyId,
          createdBy: USER
        })
        .returning("id")
        .executeTakeFirstOrThrow();
      const edit = await updateProductionQuantity(contextOf(company), {
        id: job.productionQuantityId,
        jobOperationId: job.operationId,
        type: "Scrap",
        scrapReasonId: reason.id,
        quantity: 6
      });
      expect(edit).toBeRefused({
        message: expect.stringMatching(/already received/i)
      });
      expect((await readiness(company, jobId)).reported).toBe(6);
      if (finish === "MES") {
        expect((await finishOperation(company, job)).error).toBeNull();
      } else {
        expect(
          await complete(company, { jobId, quantityComplete: 6 })
        ).toBeOk();
      }
      expect(await jobState(company, jobId)).toEqual({
        status: "Completed",
        quantityComplete: 6,
        quantityReceivedToInventory: 6
      });
      expect(await receivedQuantities(company, jobId)).toEqual([6]);
    }
  );

  test("a correction may reduce surplus good output down to the receipt but not below it", async ({
    company
  }) => {
    const job = await sixGood(company);
    await reportFinished(company, job, 2);
    expect(await receiveSix(company, job)).toBeOk();
    const edit = (quantity: number) =>
      updateProductionQuantity(contextOf(company), {
        id: job.productionQuantityId,
        jobOperationId: job.operationId,
        type: "Production",
        quantity
      });
    expect(await edit(4)).toBeOk();
    expect(await edit(3)).toBeRefused({
      message: expect.stringMatching(/already received/i)
    });
    expect(
      await deleteProductionQuantity(company.service, {
        productionQuantityId: job.productionQuantityId
      })
    ).toBeRefused({ message: expect.stringMatching(/already received/i) });
    expect((await readiness(company, job.jobId)).reported).toBe(6);
  });

  test.for(["Complete", "Produce"] as const)(
    "an unreceived serial cannot stand in for a received serial on a %s correction",
    async (activity, { company }) => {
      const job = await openJob(company, 4);
      await finishUnits(company, job, [1]);
      // An operation run with other jobs identifies its serial outputs with
      // Produce. Both it and the individual Complete credit the named unit.
      if (activity === "Produce") {
        await seedBatch(company, (trx) =>
          trx
            .updateTable("trackedActivity")
            .set({ type: activity })
            .where("companyId", "=", company.companyId)
            .where("sourceDocument", "=", "Job Operation")
            .where("sourceDocumentId", "=", job.operationId)
            .where("type", "=", "Complete")
            .execute()
        );
      }
      const row = await company.db
        .selectFrom("productionQuantity")
        .select("id")
        .where("jobOperationId", "=", job.operationId)
        .where("companyId", "=", company.companyId)
        .executeTakeFirstOrThrow();
      expect(
        await receive(company, { jobId: job.jobId, quantityComplete: 1 })
      ).toBeOk();
      await finishUnits(company, job, [2]);
      expect(
        await updateProductionQuantity(contextOf(company), {
          id: row.id,
          jobOperationId: job.operationId,
          type: "Production",
          quantity: 0
        })
      ).toBeRefused({ message: expect.stringMatching(/already received/i) });
      expect(await readiness(company, job.jobId)).toMatchObject({
        finished: [1, 2],
        reported: 2,
        inconsistent: false
      });
    }
  );

  test.for(
    (["received", "unreceived"] as const).flatMap((unitState) =>
      (["a reduction", "Scrap", "deletion"] as const).map((action) => ({
        unitState,
        action
      }))
    )
  )(
    "after employee reassignment the $unitState serial keeps its identity through $action",
    async ({ unitState, action }, { company }) => {
      const job = await openJob(company, 4);
      const { jobId, operationId } = job;
      await finishUnits(company, job, [1]);
      expect(await receive(company, { jobId, quantityComplete: 1 })).toBeOk();
      await finishUnits(company, job, [2]);
      const { id } = await company.db
        .selectFrom("productionQuantity")
        .select("id")
        .where("jobOperationId", "=", operationId)
        .where("companyId", "=", company.companyId)
        .orderBy("createdAt", unitState === "received" ? "asc" : "desc")
        .executeTakeFirstOrThrow();
      const employee = await employeeSession(company, [
        { module: "Production", page: "production.jobs", level: "Edit" }
      ]);
      const correction = { id, jobOperationId: operationId };
      expect(
        await updateProductionQuantity(contextOf(company), {
          ...correction,
          type: "Production",
          quantity: 1,
          createdBy: employee.userId
        })
      ).toBeOk();
      const assigned = await company.db
        .selectFrom("productionQuantity")
        .select("createdBy")
        .where("companyId", "=", company.companyId)
        .where("id", "=", id)
        .executeTakeFirstOrThrow();
      expect(assigned.createdBy).toBe(employee.userId);
      const remove = () =>
        deleteProductionQuantity(company.service, { productionQuantityId: id });
      if (action !== "deletion") {
        const reason =
          action === "Scrap"
            ? await company.db
                .insertInto("scrapReason")
                .values({
                  name: "Dropped",
                  companyId: company.companyId,
                  createdBy: USER
                })
                .returning("id")
                .executeTakeFirstOrThrow()
            : null;
        expect(
          await updateProductionQuantity(contextOf(company), {
            ...correction,
            type: reason ? "Scrap" : "Production",
            scrapReasonId: reason?.id,
            quantity: reason ? 1 : 0
          })
        ).toBeRefused({
          message: expect.stringMatching(
            unitState === "received" ? /already received/i : /delete.*quantity/i
          )
        });
      }
      if (unitState === "received" && action === "deletion") {
        expect(await remove()).toBeRefused({
          message: expect.stringMatching(/already received/i)
        });
      } else if (unitState === "unreceived") {
        // Only the serial-aware deletion undoes the completion and its marker.
        expect(await remove()).toBeOk();
        expect(await readiness(company, jobId)).toMatchObject({
          finished: [1],
          reported: 1,
          inconsistent: false
        });
        await finishUnits(company, job, [2]);
      }
      expect(await readiness(company, jobId)).toMatchObject({
        finished: [1, 2],
        reported: 2,
        inconsistent: false
      });
      expect(
        await receive(company, await receiveConfirmation(company, jobId, 2))
      ).toBeOk();
      if (action === "Scrap") {
        expect(
          await complete(company, { jobId, quantityComplete: 2 })
        ).toBeOk();
      } else {
        expect((await finishOperation(company, job)).error).toBeNull();
      }
      expect(await receivedUnits(company, jobId)).toEqual([1, 2]);
      expect(await jobState(company, jobId)).toEqual({
        status: "Completed",
        quantityComplete: 2,
        quantityReceivedToInventory: 2
      });
    }
  );

  test("a serial report cannot be detached from its production activity by changing the timestamp", async ({
    company
  }) => {
    const job = await openJob(company, 4);
    const posted = await invokePosting(
      handlesOf(company.ctx),
      "issue",
      {
        type: "jobOperationBatchComplete",
        trackedEntityId: unit(company, 1),
        quantity: 1,
        jobOperationId: job.operationId
      },
      issueMaterial
    );
    expect(posted.error).toBeNull();
    const { id } = await company.db
      .selectFrom("productionQuantity")
      .select("id")
      .where("jobOperationId", "=", job.operationId)
      .where("companyId", "=", company.companyId)
      .executeTakeFirstOrThrow();
    await expect(
      company.db
        .updateTable("productionQuantity")
        .set({ createdAt: sql`"createdAt" + interval '1 microsecond'` })
        .where("id", "=", id)
        .where("companyId", "=", company.companyId)
        .returning("id")
        .executeTakeFirstOrThrow()
    ).rejects.toThrow(/creation timestamp/);
    expect(
      await deleteProductionQuantity(company.service, {
        productionQuantityId: id
      })
    ).toBeOk();
    expect(await readiness(company, job.jobId)).toMatchObject({
      finished: [],
      reported: 0,
      inconsistent: false
    });
    await finishUnits(company, job, [1]);
    expect(
      await receive(company, { jobId: job.jobId, quantityComplete: 1 })
    ).toBeOk();
    expect(await receivedUnits(company, job.jobId)).toEqual([1]);
  });

  test("a correction cannot move a received report to a different operation", async ({
    company
  }) => {
    const job = await sixGood(company);
    expect(await receiveSix(company, job)).toBeOk();
    const other = await createJob(company, "other");
    expect(
      await updateProductionQuantity(contextOf(company), {
        id: job.productionQuantityId,
        jobOperationId: other.operationId,
        type: "Production",
        quantity: 6
      })
    ).toBeRefused({ message: expect.stringMatching(/operation/i) });
  });

  test("a finished parallel operation still backs a receipt when the other operation has surplus output", async ({
    company
  }) => {
    const job = await sixGood(company);
    const other = await addOperation(company, job, { quantity: 10 });
    await reportFinished(company, job, 8, other);
    expect((await finishOperation(company, job)).error).toBeNull();
    expect(await receiveSix(company, job)).toBeOk();
    expect(
      await deleteProductionQuantity(company.service, {
        productionQuantityId: job.productionQuantityId
      })
    ).toBeRefused({ message: expect.stringMatching(/already received/i) });
    expect((await readiness(company, job.jobId)).reported).toBe(6);
  });

  test.for([0, 6])(
    "MES Finish keeps a prior receipt when a reopened operation reports zero good and %i scrap",
    async (scrap, { company }) => {
      const job = await sixGood(company);
      expect(await receiveSix(company, job)).toBeOk();
      // Old jobs can already have a zero report. Neither the plan nor a
      // fully scrapped outcome can replace the receipt they posted.
      await seedBatch(company, (trx) =>
        trx
          .updateTable("jobOperation")
          .set({ quantityComplete: 0, quantityScrapped: scrap })
          .where("id", "=", job.operationId)
          .where("companyId", "=", company.companyId)
          .execute()
      );
      expect((await finishOperation(company, job)).error).toBeNull();
      expect(await jobState(company, job.jobId)).toEqual({
        status: "Completed",
        quantityComplete: 6,
        quantityReceivedToInventory: 6
      });
      expect(await receivedQuantities(company, job.jobId)).toEqual([6]);
    }
  );

  test.for(["Complete and Reopen", "an early receipt"])(
    "MES Finish with no count on an added last operation receives the rest of the plan after %s",
    async (first, { company }) => {
      const job = await openJob(company, 10, { serial: false });
      const { jobId } = job;
      await reportFinished(company, job, 4);
      if (first === "an early receipt") {
        expect(await receive(company, { jobId, quantityComplete: 4 })).toBeOk();
      } else {
        expect(
          await complete(company, { jobId, quantityComplete: 4 })
        ).toBeOk();
        expect(await reopenJob(contextOf(company), { jobId })).toBeOk();
      }
      const last = await addOperation(company, job, {
        after: job.operationId,
        quantity: 10
      });
      await reportFinished(company, job, 6);
      expect(
        (await finishOperation(company, { ...job, operationId: last })).error
      ).toBeNull();
      expect(await jobState(company, jobId)).toEqual({
        status: "Completed",
        quantityComplete: 10,
        quantityReceivedToInventory: 10
      });
      expect(await receivedQuantities(company, jobId)).toEqual([4, 6]);
    }
  );

  test.for(["edit", "deletion"])(
    "a receipt that commits while a production %s waits protects its reported quantity",
    async (correction, { company, connect }) => {
      const job = await sixGood(company);
      const [receipt, change] = await queuedBehind(
        connect,
        { table: "job", id: job.jobId },
        () => receiveSix(company, job),
        async () =>
          correction === "edit"
            ? await updateProductionQuantity(contextOf(company), {
                id: job.productionQuantityId,
                jobOperationId: job.operationId,
                type: "Production",
                quantity: 5
              })
            : await deleteProductionQuantity(company.service, {
                productionQuantityId: job.productionQuantityId
              })
      );
      expect(receipt).toBeOk();
      expect(change).toBeRefused({
        message: expect.stringMatching(/already received/i)
      });
      expect((await readiness(company, job.jobId)).reported).toBe(6);
    }
  );

  const jobItems = (company: Company, jobId: string) =>
    company.db
      .selectFrom("job")
      .innerJoin("jobMakeMethod as method", "method.jobId", "job.id")
      .select(["job.itemId as job", "method.itemId as method"])
      .where("job.id", "=", jobId)
      .where("job.companyId", "=", company.companyId)
      .where("method.parentMaterialId", "is", null)
      .executeTakeFirstOrThrow();

  test.for([
    { path: "details", tracking: "Serial" },
    { path: "picker", tracking: "Serial" },
    { path: "details", tracking: "Inventory" },
    { path: "picker", tracking: "Inventory" }
  ] as const)(
    "a replacement item in the $path changes the root and receives as $tracking",
    async ({ path, tracking }, { company }) => {
      const serial = tracking === "Serial";
      const itemId = await addPart(company, "replacement", { make: true });
      await stockPart(company, 40);
      await setMethod(company, itemId, {
        operation: "Other",
        uses: [{ itemId: company.partId, quantity: 1 }]
      });
      // The original job and the replacement take opposite tracking types.
      await seedBatch(company, async (trx) => {
        await trx
          .updateTable("item")
          .set({ itemTrackingType: "Serial" })
          .where("companyId", "=", company.companyId)
          .where("id", "=", serial ? itemId : company.assemblyId)
          .execute();
        if (serial) {
          await trx
            .insertInto("itemSerialSequence")
            .values({
              itemId,
              prefix: "NEW-",
              suffix: "",
              size: 3,
              next: 0,
              step: 1,
              serialNumberTiming: "jobRelease",
              companyId: company.companyId,
              createdBy: USER
            })
            .execute();
        }
      });
      const job = await createJob(company, "change", 10);
      const { jobId } = job;
      const changed =
        path === "details"
          ? await saveItem(company, jobId, itemId)
          : await setJobItem(contextOf(company), { ids: [jobId], itemId });
      expect(changed).toBeOk();
      expect(await jobItems(company, jobId)).toEqual({
        job: itemId,
        method: itemId
      });
      const released = await releaseJobs(contextOf(company), {
        jobIds: [jobId]
      });
      expect(released.unwrap().released).toMatchObject([{ jobId }]);
      const operation = await company.db
        .selectFrom("jobOperation")
        .select("id")
        .where("jobId", "=", jobId)
        .where("companyId", "=", company.companyId)
        .executeTakeFirstOrThrow();
      const preview = await previewOf(company, jobId);
      expect(preview.tracking.requiresSerialTracking).toBe(serial);
      const trackedEntityId = serial
        ? preview.tracking.trackedEntities[0]!.id
        : null;
      if (trackedEntityId) {
        const posted = await invokePosting(
          handlesOf(company.ctx),
          "issue",
          {
            type: "jobOperationSerialComplete",
            trackedEntityId,
            quantity: 1,
            jobOperationId: operation.id
          },
          issueMaterial
        );
        expect(posted.error).toBeNull();
      } else {
        await reportFinished(company, job, 1, operation.id);
      }
      expect(await receive(company, { jobId, quantityComplete: 1 })).toBeOk();
      const rows = await company.db
        .selectFrom("itemLedger as receipt")
        .leftJoin("trackedEntity as unit", "receipt.trackedEntityId", "unit.id")
        .select([
          "receipt.itemId",
          "receipt.trackedEntityId",
          "unit.itemId as serialItem"
        ])
        .where("receipt.documentId", "=", jobId)
        .where("receipt.documentType", "=", "Job Receipt")
        .where("receipt.companyId", "=", company.companyId)
        .execute();
      expect(rows).toEqual([
        { itemId, trackedEntityId, serialItem: serial ? itemId : null }
      ]);
    }
  );

  test("a moved job drops its old bin in the field picker and refuses a mismatched one", async ({
    company
  }) => {
    const { jobId } = await createJob(company, "move", 10);
    const storageUnitId = await createBin(company, "old-bin");
    const ctx = contextOf(company);
    const ids = [jobId];
    expect(await setJobFields(ctx, { ids, storageUnitId })).toBeOk();
    expect(
      await setJobFields(ctx, { ids, locationId: company.otherLocationId })
    ).toBeOk();
    expect((await previewOf(company, jobId)).tracking.storageUnitId).toBeNull();
    expect(await setJobFields(ctx, { ids, storageUnitId })).toBeRefused();
  });

  test("a replacement item must belong to the employee's company", async ({
    company,
    otherCompany,
    client
  }) => {
    const { jobId } = await createJob(company, "foreign", 10);
    const itemId = otherCompany.assemblyId;
    const editor = async (scope: Company) => {
      const employee = await employeeSession(scope, [
        { module: "Production", page: "production.jobs", level: "Edit" }
      ]);
      return callersOf(scope, client).employee(
        { "production.jobs": ["view", "update"] },
        { caller: employee.client, userId: employee.userId }
      );
    };
    const owner = await editor(company);
    const outsider = await editor(otherCompany);
    expect(await setJobItem(owner, { ids: [jobId], itemId })).toBeRefused();
    expect(
      await saveItem(company, jobId, itemId, company.locationId, owner)
    ).toBeRefused();
    expect(
      await saveItem(
        otherCompany,
        jobId,
        itemId,
        otherCompany.locationId,
        outsider
      )
    ).toBeRefused();
    expect(
      await saveItem(
        company,
        jobId,
        company.assemblyId,
        company.locationId,
        owner
      )
    ).toBeOk();
    expect(await jobItems(company, jobId)).toEqual({
      job: company.assemblyId,
      method: company.assemblyId
    });
  });

  test.for(["intermediate", "scrap"])(
    "a replacement item waiting on %s production rechecks the whole method",
    async (kind, { company, connect }) => {
      const job = await openJob(company, 10, { serial: false });
      const itemId = await addPart(company, "replacement", { make: true });
      if (kind === "intermediate")
        await addOperation(company, job, {
          after: job.operationId,
          quantity: 10
        });
      const holder = await connect();
      const monitor = await connect();
      const pid = await backendPid(holder);
      let edit!: ReturnType<typeof saveItem>;
      await holder.transaction().execute(async (trx) => {
        await trx
          .selectFrom("job")
          .select("id")
          .where("id", "=", job.jobId)
          .forUpdate()
          .execute();
        edit = saveItem(company, job.jobId, itemId);
        await waitUntilAnyBlockedBy(monitor, pid, () => false);
        await trx
          .insertInto("productionQuantity")
          .values({
            jobOperationId: job.operationId,
            quantity: 1,
            type: kind === "scrap" ? "Scrap" : "Production",
            companyId: company.companyId,
            createdBy: USER
          })
          .execute();
      });
      expect(await edit).toBeRefused({
        message: expect.stringMatching(/production|recorded/i)
      });
      expect(await jobItems(company, job.jobId)).toEqual({
        job: company.assemblyId,
        method: company.assemblyId
      });
    }
  );

  test("a stale root method cannot receive a serialized item as untracked stock", async ({
    company
  }) => {
    const job = await openJob(company, 10, { serial: false });
    await seedBatch(company, (trx) =>
      trx
        .updateTable("item")
        .set({ itemTrackingType: "Serial" })
        .where("id", "=", company.assemblyId)
        .where("companyId", "=", company.companyId)
        .execute()
    );
    await reportFinished(company, job, 1);
    expect(
      await receive(company, { jobId: job.jobId, quantityComplete: 1 })
    ).toBeRefused();
    expect(await receivedQuantities(company, job.jobId)).toEqual([]);
  });

  test("a stale root serial belonging to a different item stays out of inventory", async ({
    company
  }) => {
    const job = await openJob(company, 2);
    await finishUnits(company, job, [1]);
    await seedBatch(company, (trx) =>
      trx
        .updateTable("trackedEntity")
        .set({ itemId: company.partId })
        .where("id", "=", unit(company, 1))
        .where("companyId", "=", company.companyId)
        .execute()
    );
    expect(
      await receive(company, { jobId: job.jobId, quantityComplete: 1 })
    ).toBeRefused({
      message: expect.stringMatching(/serials must belong/)
    });
    expect(await receivedQuantities(company, job.jobId)).toEqual([]);
  });

  test.for(["receive", "complete"])(
    "a moved job cannot %s into its former bin even with an explicit location",
    async (action, { company }) => {
      const job = await openJob(company, 10, { serial: false });
      const { jobId } = job;
      const { salesOrderLineId } = await orderOutput(company, job, 10);
      const storageUnitId = await createBin(company, "old-bin");
      const locationId = company.otherLocationId;
      expect(
        await setJobFields(contextOf(company), { ids: [jobId], storageUnitId })
      ).toBeOk();
      expect(
        await saveItem(company, jobId, company.assemblyId, locationId)
      ).toBeOk();
      const { tracking } = await previewOf(company, jobId);
      expect(tracking).toMatchObject({
        salesOrderLineId,
        locationId,
        storageUnitId: null
      });
      await reportFinished(company, job, 5);
      const post = action === "receive" ? receive : complete;
      const input = { jobId, quantityComplete: 5 };
      expect(
        await post(company, { ...input, locationId, storageUnitId })
      ).toBeRefused();
      expect(await receivedQuantities(company, jobId)).toEqual([]);
      expect(
        await post(company, {
          ...input,
          locationId:
            action === "receive"
              ? (tracking.locationId ?? undefined)
              : undefined,
          storageUnitId: tracking.storageUnitId ?? undefined
        })
      ).toBeOk();
      const receipts = await company.db
        .selectFrom("itemLedger")
        .select(["locationId", "storageUnitId"])
        .where("companyId", "=", company.companyId)
        .where("documentType", "=", "Job Receipt")
        .where("documentId", "=", jobId)
        .execute();
      expect(receipts).toEqual([{ locationId, storageUnitId: null }]);
    }
  );

  test.for([
    { action: "receive", bin: "job" },
    { action: "receive", bin: "item" },
    { action: "complete", bin: "job" },
    { action: "report the last unit of", bin: "job" }
  ] as const)(
    "can $action a job moved before its bin was cleared (the $bin's default is at the old site)",
    async ({ action, bin }, { company }) => {
      const job = await openJob(company, 5, { serial: false });
      const { jobId } = job;
      const { companyId, assemblyId, otherLocationId: locationId } = company;
      const oldBin = await createBin(company, "old-bin");
      await seedBatch(company, async (trx) => {
        await trx
          .updateTable("job")
          .set({ locationId, storageUnitId: bin === "job" ? oldBin : null })
          .where("companyId", "=", companyId)
          .where("id", "=", jobId)
          .execute();
        if (bin === "item")
          await trx
            .insertInto("pickMethod")
            .values({
              itemId: assemblyId,
              locationId,
              defaultStorageUnitId: oldBin,
              companyId,
              createdBy: USER
            })
            .onConflict((oc) =>
              oc
                .columns(["itemId", "locationId"])
                .doUpdateSet({ defaultStorageUnitId: oldBin })
            )
            .execute();
      });
      if (action === "report the last unit of") {
        await reportFinished(company, job, 5);
      } else {
        await reportFinished(company, job, 4);
        // What the dialogs send.
        const sent = { locationId, storageUnitId: oldBin };
        const post = action === "receive" ? receive : complete;
        expect(
          await post(company, { jobId, quantityComplete: 4, ...sent })
        ).toBeOk();
      }
      expect(
        await company.db
          .selectFrom("itemLedger")
          .select(["locationId", "storageUnitId", "quantity"])
          .where("companyId", "=", companyId)
          .where("documentType", "=", "Job Receipt")
          .where("documentId", "=", jobId)
          .execute()
      ).toEqual([
        {
          locationId,
          storageUnitId: null,
          quantity: action === "report the last unit of" ? 5 : 4
        }
      ]);
    }
  );

  test("a moved job can receive at a second location of its company with a matching bin", async ({
    company,
    otherCompany
  }) => {
    const job = await openJob(company, 2, { serial: false });
    await reportFinished(company, job, 1);
    const input = { jobId: job.jobId, quantityComplete: 1 };
    const foreign = await createBin(otherCompany, "foreign-bin");
    expect(
      await receive(company, {
        ...input,
        locationId: otherCompany.locationId,
        storageUnitId: foreign
      })
    ).toBeRefused();
    const locationId = company.otherLocationId;
    const storageUnitId = await createBin({ ...company, locationId }, "shelf");
    expect(
      await receive(company, { ...input, locationId, storageUnitId })
    ).toBeOk();
    expect(await receivedQuantities(company, job.jobId)).toEqual([1]);
  });

  test("the item picker still changes an unstarted job and its root method together", async ({
    company
  }) => {
    const job = await createJob(company, "changeable", 10);
    const other = await addPart(company, "other-assembly", { make: true });
    await setMethod(company, other, {
      operation: "Other",
      uses: [{ itemId: company.partId, quantity: 1 }]
    });
    expect(
      await setJobItem(contextOf(company), { ids: [job.jobId], itemId: other })
    ).toBeOk();
    expect(await jobItems(company, job.jobId)).toEqual({
      job: other,
      method: other
    });
  });

  test("the details form allows an item change before production and refuses it once production is recorded", async ({
    company
  }) => {
    const job = await openJob(company, 10, { serial: false });
    const other = await addPart(company, "other-assembly", { make: true });
    expect(await saveItem(company, job.jobId, other)).toBeOk();
    await reportFinished(company, job, 1);
    expect(await saveItem(company, job.jobId, company.assemblyId)).toBeRefused({
      message: expect.stringMatching(/recorded/i)
    });
  });

  test("job details recheck the finished item if production starts while the save waits", async ({
    company,
    connect
  }) => {
    const job = await openJob(company, 10, { serial: false });
    const other = await addPart(company, "other-assembly", { make: true });
    const reporter = await connect();
    const [, edit] = await queuedBehind(
      connect,
      { table: "job", id: job.jobId },
      () => reportFinished({ ...company, db: reporter }, job, 1),
      () => saveItem(company, job.jobId, other)
    );
    expect(edit).toBeRefused({
      message: expect.stringMatching(/production|recorded/i)
    });
    expect(await jobItems(company, job.jobId)).toEqual({
      job: company.assemblyId,
      method: company.assemblyId
    });
  });

  test.for(["details", "item picker"])(
    "an item change in the %s waiting on a receipt preserves both job and method",
    async (path, { company, connect }) => {
      const job = await openJob(company, 10, { serial: false });
      const other = await addPart(company, "other-assembly", { make: true });
      // A job with operation totals but no productionQuantity rows. A check
      // for production records alone cannot see the receipt in flight.
      await seedBatch(company, (trx) =>
        trx
          .updateTable("jobOperation")
          .set({ quantityComplete: 6 })
          .where("id", "=", job.operationId)
          .where("companyId", "=", company.companyId)
          .execute()
      );
      const [receipt, edit] = await queuedBehind(
        connect,
        { table: "job", id: job.jobId },
        () => receiveSix(company, job),
        async () =>
          path === "details"
            ? await saveItem(company, job.jobId, other)
            : await setJobItem(contextOf(company), {
                ids: [job.jobId],
                itemId: other
              })
      );
      expect(receipt).toBeOk();
      expect(edit).toBeRefused({ message: expect.stringMatching(/received/i) });
      expect(await jobItems(company, job.jobId)).toEqual({
        job: company.assemblyId,
        method: company.assemblyId
      });
      expect(
        await setJobItem(contextOf(company), {
          ids: [job.jobId],
          itemId: other
        })
      ).toBeRefused({
        message: expect.stringMatching(/received/i)
      });
    }
  );

  test("saving job details cannot change the item between receipt and completion", async ({
    company
  }) => {
    const job = await sixGood(company);
    const { jobId } = job;
    const other = await addPart(company, "other-assembly", { make: true });
    expect(await receiveSix(company, job)).toBeOk();
    expect(await saveItem(company, jobId, company.assemblyId)).toBeOk();
    const refusal = { message: expect.stringMatching(/recorded|received/i) };
    expect(
      await setJobItem(contextOf(company), { ids: [jobId], itemId: other })
    ).toBeRefused(refusal);
    expect(await saveItem(company, jobId, other)).toBeRefused(refusal);
    expect(await complete(company, { jobId, quantityComplete: 10 })).toBeOk();
    const rows = await company.db
      .selectFrom("itemLedger as receipt")
      .innerJoin("job", "job.id", "receipt.documentId")
      .select([
        "job.itemId as job",
        "receipt.itemId as output",
        "receipt.quantity"
      ])
      .where("receipt.documentType", "=", "Job Receipt")
      .where("job.id", "=", jobId)
      .where("receipt.companyId", "=", company.companyId)
      .orderBy("receipt.entryNumber")
      .execute();
    expect(rows).toEqual([
      { job: company.assemblyId, output: company.assemblyId, quantity: 6 },
      { job: company.assemblyId, output: company.assemblyId, quantity: 4 }
    ]);
  });
});

describe("an early receipt refuses batch-tracked, fixed-asset, consume-to-project, non-inventory, and locked jobs", () => {
  type Arrange = (
    trx: Transaction<KyselyDatabase>,
    company: Company,
    job: OpenJob
  ) => Promise<unknown>;
  const withStatus =
    (status: "Completed" | "Cancelled" | "Closed"): Arrange =>
    (trx, company, job) =>
      trx
        .updateTable("job")
        .set({ status })
        .where("id", "=", job.jobId)
        .where("companyId", "=", company.companyId)
        .execute();
  const STAYS_OPEN = /cannot be received while it stays open/;

  // The cost of these jobs goes to an asset, a project or an expense when the
  // job completes, a batch's lot is decided then, and a locked job is done.
  test.for<[string, RegExp, Arrange]>([
    [
      "a batch-tracked job",
      /not supported for batch-tracked jobs/,
      (trx, company, job) =>
        trx
          .updateTable("jobMakeMethod")
          .set({ requiresBatchTracking: true })
          .where("jobId", "=", job.jobId)
          .where("companyId", "=", company.companyId)
          .execute()
    ],
    [
      "a job that completes to a fixed asset",
      /completes to a fixed asset/,
      async (trx, company, job) => {
        const fixedAssetClassId = `${company.prefix}-class`;
        const account = company.account("filler");
        await trx
          .insertInto("fixedAssetClass")
          .values({
            id: fixedAssetClassId,
            name: "Machines",
            assetAccountId: account,
            accumulatedDepreciationAccountId: account,
            depreciationExpenseAccountId: account,
            writeOffAccountId: account,
            writeDownAccountId: account,
            lossOnDisposalAccountId: account,
            gainOnDisposalAccountId: account,
            companyId: company.companyId,
            createdBy: USER
          })
          .execute();
        await trx
          .updateTable("job")
          .set({ fixedAssetClassId })
          .where("id", "=", job.jobId)
          .where("companyId", "=", company.companyId)
          .execute();
      }
    ],
    [
      "a job for an item that is not stocked",
      /makes an item that is not stocked/,
      (trx, company) =>
        trx
          .updateTable("item")
          .set({ itemTrackingType: "Non-Inventory" })
          .where("id", "=", company.assemblyId)
          .where("companyId", "=", company.companyId)
          .execute()
    ],
    ["a Completed job", STAYS_OPEN, withStatus("Completed")],
    ["a Cancelled job", STAYS_OPEN, withStatus("Cancelled")],
    ["a Closed job", STAYS_OPEN, withStatus("Closed")]
  ])("%s", async ([, message, arrange], { company }) => {
    const job = await openJob(company, 4, { serial: false });
    await reportFinished(company, job, 2);
    await seedBatch(company, (trx) => arrange(trx, company, job));

    expect(
      await receive(company, { jobId: job.jobId, quantityComplete: 2 })
    ).toBeRefused({ message: expect.stringMatching(message) });
    expect(await receivedQuantities(company, job.jobId)).toEqual([]);
  });

  test("a job that consumes to a project", async ({ db }) => {
    const f = await createProjectCompany(db);
    const { itemId, locationId } = await f.addStockedItem("bolt", {
      quantity: 10,
      unitCost: 10
    });
    const job = await f.addConsumeToProjectJob("a", {
      locationId,
      materialItemId: itemId,
      quantityPerParent: 1,
      jobQuantity: 2
    });
    await seedBatch(f, (trx) =>
      trx
        .updateTable("job")
        .set({ status: "In Progress" })
        .where("id", "=", job.jobId)
        .where("companyId", "=", f.companyId)
        .execute()
    );

    expect(
      await receive(f, { jobId: job.jobId, quantityComplete: 1 })
    ).toBeRefused({
      message: expect.stringMatching(/consumes to a project/)
    });
  });
});

describe("stale preview refuses an early receipt when eligibility changes", () => {
  /** Units 1 and 2 of four are finished, and the dialog is open on them. */
  async function dialogOpen(company: Company) {
    const job = await openJob(company, 4);
    await finishUnits(company, job, [1, 2]);
    return {
      job,
      confirmed: await receiveConfirmation(company, job.jobId, 2)
    };
  }

  // The dialog shows the operator which serials go to stock. What they
  // confirm is what is posted, or nothing is.
  test.for([
    {
      change: "Quality puts a finished unit on hold",
      received: [],
      async make(company: Company, _job: OpenJob) {
        await raiseIssue(company, 1);
      }
    },
    {
      change: "the floor finishes another unit",
      received: [],
      make: (company: Company, job: OpenJob) => finishUnits(company, job, [3])
    },
    {
      change: "another receipt takes a unit",
      received: [1],
      async make(company: Company, job: OpenJob) {
        expect(
          await receive(company, { jobId: job.jobId, quantityComplete: 1 })
        ).toBeOk();
      }
    }
  ])(
    "when $change after the dialog opened",
    async ({ make, received }, { company }) => {
      const { job, confirmed } = await dialogOpen(company);
      await make(company, job);

      expect(await receive(company, confirmed)).toBeRefused(STALE_RECEIPT);
      expect(await receivedUnits(company, job.jobId)).toEqual(received);
    }
  );

  test("when the floor reports more on an untracked job after the dialog opened", async ({
    company
  }) => {
    const job = await openJob(company, 4, { serial: false });
    await reportFinished(company, job, 2);
    const confirmed = await receiveConfirmation(company, job.jobId, 2);
    await reportFinished(company, job, 1);

    expect(await receive(company, confirmed)).toBeRefused(STALE_RECEIPT);
    expect(await receivedQuantities(company, job.jobId)).toEqual([]);
  });

  test("when the serials confirmed are not the ones the receipt would take", async ({
    company
  }) => {
    const { job } = await dialogOpen(company);

    expect(
      await receive(company, {
        jobId: job.jobId,
        quantityComplete: 1,
        expectedUnitIds: [unit(company, 2)]
      })
    ).toBeRefused(STALE_RECEIPT);
    expect(await receivedUnits(company, job.jobId)).toEqual([]);
  });

  test("and the serials the dialog showed are received when nothing changed", async ({
    company
  }) => {
    const { job, confirmed } = await dialogOpen(company);

    expect(await receive(company, confirmed)).toBeOk({ jobId: job.jobId });
    expect(await receivedUnits(company, job.jobId)).toEqual([1, 2]);
  });
});

describe("the Complete dialog and the Receive dialog each confirm what their own action reads", () => {
  const STALE_COMPLETE = {
    message: expect.stringMatching(/Reopen the Complete dialog/)
  };

  /** What both dialogs, opened now, would submit: a completion of the whole
   *  job, and a receipt of `receiving` more units. */
  async function bothOpen(company: Company, jobId: string, receiving: number) {
    const preview = await previewOf(company, jobId);
    return {
      completing: {
        jobId,
        quantityComplete: preview.tracking.quantity,
        expectedReceiptPreview: preview.receiptPreview
      },
      receiving: await receiveConfirmation(
        company,
        jobId,
        preview.quantityReceivedToInventory + receiving
      )
    };
  }

  // A completion takes units whether or not the final operations name them,
  // so what the floor reports there changes nothing a Complete dialog showed.
  // A receipt takes only what they name.
  test("a Complete confirmed before the floor finishes a unit at another final operation is still good, and a receipt confirmed then is not", async ({
    company
  }) => {
    const job = await openJob(company, 4);
    const beside = await addOperation(company, job, { quantity: 4 });
    await finishUnits(company, job, [1, 2]);
    await finishUnits(company, job, [1], beside);
    const { completing, receiving } = await bothOpen(company, job.jobId, 1);

    await finishUnits(company, job, [2], beside);

    expect(await receive(company, receiving)).toBeRefused(STALE_RECEIPT);
    expect(await receivedUnits(company, job.jobId)).toEqual([]);
    expect(await complete(company, completing)).toBeOk({
      jobId: job.jobId,
      warning: null
    });
    expect(await receivedUnits(company, job.jobId)).toEqual([1, 2, 3, 4]);
  });

  // Both actions read the holds, so a decision by Quality after either dialog
  // opened sends the operator back to it.
  test.for<[string, (company: Company, issueId: string) => Promise<unknown>]>([
    ["puts a finished unit on hold", (company) => raiseIssue(company, 1)],
    [
      "releases a unit it held",
      (company, issueId) => closeIssueWith(company, issueId, [[3, "Use As Is"]])
    ],
    [
      "rejects a unit it held",
      (company, issueId) => closeIssueWith(company, issueId, [[3, "Scrap"]])
    ]
  ])("neither is good after Quality %s", async ([, decide], { company }) => {
    const job = await openJob(company, 4);
    await finishUnits(company, job, [1, 2]);
    const issueId = await raiseIssue(company, 3);
    const { completing, receiving } = await bothOpen(company, job.jobId, 2);

    await decide(company, issueId);

    expect(await receive(company, receiving)).toBeRefused(STALE_RECEIPT);
    expect(await complete(company, completing)).toBeRefused(STALE_COMPLETE);
    expect(await receivedUnits(company, job.jobId)).toEqual([]);
  });
});

// A receipt booked against a multi-unit seed names no serial. Naming serials
// after it could put a unit of that receipt in stock a second time.
test("an early receipt refuses a serial job with unattributable grouped prior receipts and subsequent MES Finish preserves exact cumulative quantity", async ({
  company
}) => {
  const job = await openJob(company, 3);
  const seedId = unit(company, 1);
  const singles = await company.db
    .selectFrom("trackedEntity")
    .selectAll()
    .where("companyId", "=", company.companyId)
    .where("id", "in", [unit(company, 2), unit(company, 3)])
    .execute();
  await seedBatch(company, async (trx) => {
    await trx
      .deleteFrom("trackedEntity")
      .where("companyId", "=", company.companyId)
      .where(
        "id",
        "in",
        singles.map((single) => single.id)
      )
      .execute();
    await trx
      .updateTable("trackedEntity")
      .set({ quantity: 3, status: "Reserved" })
      .where("id", "=", seedId)
      .where("companyId", "=", company.companyId)
      .execute();
  });
  // Two of the seed's three units go to stock in one row.
  await sql`SELECT complete_job_to_inventory(
    p_job_id := ${job.jobId}, p_quantity_complete := 2::numeric,
    p_company_id := ${company.companyId}, p_user_id := ${USER}
  )`.execute(company.db);
  await seedBatch(company, async (trx) => {
    await trx
      .updateTable("job")
      .set({ status: "In Progress" })
      .where("id", "=", job.jobId)
      .where("companyId", "=", company.companyId)
      .execute();
    await trx
      .updateTable("jobOperation")
      .set({
        status: "In Progress",
        quantityComplete: 0,
        operationQuantity: 3,
        targetQuantity: 3
      })
      .where("id", "=", job.operationId)
      .where("companyId", "=", company.companyId)
      .execute();
    await trx
      .updateTable("trackedEntity")
      .set({ quantity: 1 })
      .where("id", "=", seedId)
      .where("companyId", "=", company.companyId)
      .execute();
    await trx.insertInto("trackedEntity").values(singles).execute();
  });
  await finishUnits(company, job, [1, 2]);

  // The seed's row accounts for one serial of the two received.
  expect(await readiness(company, job.jobId)).toEqual({
    finished: [],
    reported: 2,
    unattributable: 1,
    inconsistent: false
  });
  expect(
    await receive(company, { jobId: job.jobId, quantityComplete: 3 })
  ).toBeRefused({ message: expect.stringMatching(/grouped prior receipts/i) });
  expect(await receipts(company, job.jobId)).toEqual([
    { unit: 1, quantity: 2 }
  ]);

  // The third unit closes the operation: the Finish receives the one unit the
  // job still owes.
  await finishUnits(company, job, [3]);
  expect(await jobState(company, job.jobId)).toEqual({
    status: "Completed",
    quantityComplete: 3,
    quantityReceivedToInventory: 3
  });
  expect(await receipts(company, job.jobId)).toEqual([
    { unit: 1, quantity: 2 },
    { unit: 2, quantity: 1 }
  ]);
});
