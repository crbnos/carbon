// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Builders for a job's Production Record: the rows its postings leave, made
// through the real postings where one exists and seeded as their writers leave
// them where none does (scrap, picks, custom fields).

import { loadProductionRecord } from "@carbon/database/production-record-reads";
import { sql } from "kysely";
import {
  issueMaterial,
  postReceipt
} from "~/modules/inventory/inventory.service";
import { invokeCreate, invokePosting } from "~/modules/shared/shared.service";
import { type Company, createJob, seedBatch, unwrap, USER } from "./company";
import { testId } from "./database";
import { handlesOf } from "./handles";

type TrackingType = "Inventory" | "Non-Inventory" | "Batch" | "Serial";

/** An item of the company; its readable id is the prefix and the key in capitals. */
export async function createItem(
  f: Company,
  key: string,
  name: string,
  {
    itemTrackingType = "Inventory",
    unitOfMeasureCode = "EA",
    replenishmentSystem = "Buy",
    unitCost
  }: {
    itemTrackingType?: TrackingType;
    unitOfMeasureCode?: string;
    replenishmentSystem?: "Buy" | "Make";
    unitCost?: number;
  } = {}
) {
  const id = `${f.prefix}-${key}`;
  const readableId = `${f.prefix}-${key.toUpperCase()}`;
  await seedBatch(f, async (trx) => {
    await trx
      .insertInto("item")
      .values({
        id,
        readableId,
        name,
        type: "Part",
        itemTrackingType,
        unitOfMeasureCode,
        replenishmentSystem,
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
    if (unitCost !== undefined) {
      await trx
        .updateTable("itemCost")
        .set({ unitCost })
        .where("itemId", "=", id)
        .where("companyId", "=", f.companyId)
        .execute();
    }
  });
  return { id, readableId };
}

/** A unit of measure of the company. */
export async function createUnitOfMeasure(
  f: Company,
  code: string,
  name: string
) {
  await seedBatch(f, (trx) =>
    trx
      .insertInto("unitOfMeasure")
      .values({ code, name, companyId: f.companyId, createdBy: USER })
      .execute()
  );
  return code;
}

// An item's tracking type can change once the job is done; the record reads
// what the job's writers recorded, so it must not depend on the type now.
export const retrackItem = (
  f: Company,
  itemId: string,
  itemTrackingType: "Inventory" | "Batch"
) =>
  seedBatch(f, (trx) =>
    trx
      .updateTable("item")
      .set({ itemTrackingType })
      .where("id", "=", itemId)
      .where("companyId", "=", f.companyId)
      .execute()
  );

/** A material line on the job's make method, at its first operation unless given. */
export async function addMaterialLine(
  f: Company,
  job: { jobId: string; operationId: string },
  line: {
    itemId: string;
    description: string;
    jobOperationId?: string;
    quantityIssued?: number;
    unitOfMeasureCode?: string | null;
    methodType?: "Pull from Inventory" | "Make to Order";
    substitutedFromItemId?: string;
  }
) {
  const makeMethod = await f.db
    .selectFrom("jobMakeMethod")
    .select("id")
    .where("jobId", "=", job.jobId)
    .where("companyId", "=", f.companyId)
    .executeTakeFirstOrThrow();
  const material = await f.db
    .insertInto("jobMaterial")
    .values({
      jobId: job.jobId,
      jobMakeMethodId: makeMethod.id,
      jobOperationId: job.operationId,
      itemType: "Part",
      methodType: "Pull from Inventory",
      quantity: 1,
      estimatedQuantity: 1,
      unitOfMeasureCode: "EA",
      companyId: f.companyId,
      createdBy: USER,
      ...line
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  return material.id;
}

/** `quantity` of an untracked item on hand at the company's location. */
export const stockItem = (f: Company, itemId: string, quantity: number) =>
  seedBatch(f, (trx) =>
    trx
      .insertInto("itemLedger")
      .values({
        entryType: "Positive Adjmt.",
        documentType: "Inventory Receipt",
        itemId,
        locationId: f.locationId,
        quantity,
        companyId: f.companyId,
        createdBy: USER
      })
      .execute()
  );

/** Issues (Negative Adjmt.) or returns (Positive Adjmt.) untracked stock at an operation. */
export const issueUntracked = (
  f: Company,
  operationId: string,
  itemId: string,
  quantity: number,
  adjustmentType: "Negative Adjmt." | "Positive Adjmt.",
  materialId?: string
) =>
  invokePosting(
    handlesOf(f.ctx),
    "issue",
    {
      type: "partToOperation",
      id: operationId,
      itemId,
      quantity,
      adjustmentType,
      ...(materialId ? { materialId } : {})
    },
    issueMaterial
  ).then(unwrap);

/** An untracked Job Consumption row as an issue (negative) or return writes it. */
export const seedConsumption = (
  f: Company,
  jobId: string,
  itemId: string,
  quantity: number,
  operationId: string | null
) =>
  seedBatch(f, (trx) =>
    trx
      .insertInto("itemLedger")
      .values({
        entryType: "Consumption",
        documentType: "Job Consumption",
        documentId: jobId,
        documentLineId: operationId,
        itemId,
        locationId: f.locationId,
        quantity,
        companyId: f.companyId,
        createdBy: USER
      })
      .execute()
  );

/** A lot or serial of `itemId`, as a split or a receipt leaves it. */
export const seedTrackedEntity = (
  f: Company,
  id: string,
  readableId: string,
  itemId: string,
  quantity: number
) =>
  seedBatch(f, (trx) =>
    trx
      .insertInto("trackedEntity")
      .values({
        id,
        readableId,
        quantity,
        status: "Available",
        sourceDocument: "Item",
        sourceDocumentId: itemId,
        itemId,
        companyId: f.companyId,
        createdBy: USER
      })
      .execute()
  );

/** A tracked activity with one input or output edge. */
export async function seedActivity(
  f: Company,
  type: "Consume" | "Scrap" | "Unscrap",
  attributes: Record<string, string>,
  edge: { input: string } | { output: string },
  { quantity = 1, createdAt }: { quantity?: number; createdAt?: string } = {}
) {
  const id = testId();
  await seedBatch(f, async (trx) => {
    await trx
      .insertInto("trackedActivity")
      .values({
        id,
        type,
        attributes,
        companyId: f.companyId,
        createdBy: USER,
        ...(createdAt ? { createdAt } : {})
      })
      .execute();
    const link = {
      trackedActivityId: id,
      quantity,
      companyId: f.companyId,
      createdBy: USER
    };
    if ("input" in edge) {
      await trx
        .insertInto("trackedActivityInput")
        .values({ ...link, trackedEntityId: edge.input })
        .execute();
    } else {
      await trx
        .insertInto("trackedActivityOutput")
        .values({ ...link, trackedEntityId: edge.output })
        .execute();
    }
  });
  return id;
}

/** A scrap reason of the company. */
export async function createScrapReason(f: Company, name: string) {
  const id = `${f.prefix}-sr-${name.toLowerCase()}`;
  await seedBatch(f, (trx) =>
    trx
      .insertInto("scrapReason")
      .values({ id, name, companyId: f.companyId, createdBy: USER })
      .execute()
  );
  return id;
}

/** Receives `quantity` of a batch item as batch `batch` on a new purchase order. */
export async function receiveLot(
  f: Company,
  itemId: string,
  { key, batch, quantity }: { key: string; batch: string; quantity: number }
) {
  const purchaseOrderId = `${f.prefix}-po-${key}`;
  await seedBatch(f, async (trx) => {
    const interaction = await trx
      .insertInto("supplierInteraction")
      .values({ supplierId: f.supplierId, companyId: f.companyId })
      .returning("id")
      .executeTakeFirstOrThrow();
    await trx
      .insertInto("purchaseOrder")
      .values({
        id: purchaseOrderId,
        purchaseOrderId: `PO-${key}`,
        supplierId: f.supplierId,
        supplierInteractionId: interaction.id,
        currencyCode: "USD",
        exchangeRate: 1,
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("purchaseOrderDelivery")
      .values({
        id: purchaseOrderId,
        locationId: f.locationId,
        companyId: f.companyId
      })
      .execute();
    await trx
      .insertInto("purchaseOrderLine")
      .values({
        purchaseOrderId,
        purchaseOrderLineType: "Part",
        itemId,
        purchaseQuantity: quantity,
        supplierUnitPrice: 10,
        exchangeRate: 1,
        conversionFactor: 1,
        inventoryUnitOfMeasureCode: "EA",
        locationId: f.locationId,
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
  });
  const created = unwrap(
    await invokeCreate(handlesOf(f.ctx), {
      type: "receiptFromPurchaseOrder",
      purchaseOrderId,
      locationId: f.locationId
    })
  );
  const line = await f.db
    .selectFrom("receiptLine")
    .select("id")
    .where("receiptId", "=", created.id)
    .where("companyId", "=", f.companyId)
    .executeTakeFirstOrThrow();
  await sql`SELECT update_receipt_line_batch_tracking(
      ${line.id}, ${created.id}, ${batch}, ${quantity}
    )`.execute(f.db);
  unwrap(
    await invokePosting(
      handlesOf(f.ctx),
      "post-receipt",
      { type: "post", receiptId: created.id },
      postReceipt
    )
  );
  const receipt = await f.db
    .selectFrom("receipt")
    .select("receiptId")
    .where("id", "=", created.id)
    .where("companyId", "=", f.companyId)
    .executeTakeFirstOrThrow();
  const lot = await f.db
    .selectFrom("trackedEntity")
    .select("id")
    .where(sql<boolean>`attributes ->> 'Receipt' = ${created.id}`)
    .where("companyId", "=", f.companyId)
    .executeTakeFirstOrThrow();
  return {
    lotId: lot.id,
    receipt: receipt.receiptId,
    purchaseOrder: `PO-${key}`
  };
}

/** A job with a batch-tracked material line of `item` and the unit it builds. */
export async function createJobWithLotLine(
  f: Company,
  key: string,
  quantity: number,
  item: { id: string; name: string }
) {
  const job = await createJob(f, key);
  const makeMethod = await f.db
    .selectFrom("jobMakeMethod")
    .select("id")
    .where("jobId", "=", job.jobId)
    .where("companyId", "=", f.companyId)
    .executeTakeFirstOrThrow();
  const material = await f.db
    .insertInto("jobMaterial")
    .values({
      jobId: job.jobId,
      jobMakeMethodId: makeMethod.id,
      jobOperationId: job.operationId,
      itemId: item.id,
      itemType: "Part",
      methodType: "Pull from Inventory",
      description: item.name,
      quantity,
      estimatedQuantity: quantity,
      requiresBatchTracking: true,
      unitOfMeasureCode: "EA",
      companyId: f.companyId,
      createdBy: USER
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  const unitId = `${f.prefix}-unit-${key}`;
  await seedBatch(f, (trx) =>
    trx
      .insertInto("trackedEntity")
      .values({
        id: unitId,
        quantity: 1,
        status: "Reserved",
        sourceDocument: "Item",
        sourceDocumentId: f.assemblyId,
        itemId: f.assemblyId,
        companyId: f.companyId,
        createdBy: USER
      })
      .execute()
  );
  return { jobId: job.jobId, materialId: material.id, unitId };
}

/** Consumes a lot into the line's unit, or gives it back, through the `issue` posting. */
export const postLotIssue = (
  f: Company,
  type: "trackedEntitiesToOperation" | "unconsumeTrackedEntities",
  line: { materialId: string; unitId: string },
  trackedEntityId: string,
  quantity: number
) =>
  invokePosting(
    handlesOf(f.ctx),
    "issue",
    {
      type,
      materialId: line.materialId,
      parentTrackedEntityId: line.unitId,
      children: [{ trackedEntityId, quantity }],
      ...(type === "trackedEntitiesToOperation" ? { allowOverIssue: true } : {})
    },
    issueMaterial
  );

/** The job's Production Record as the loader builds it, in UTC. */
export const recordOf = async (f: Company, jobId: string) =>
  (await loadProductionRecord(f.db, f.companyId, jobId, {
    timeZone: "UTC"
  }))!.record;
