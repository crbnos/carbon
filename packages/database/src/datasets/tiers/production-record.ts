// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  insertProductionRecordVersion,
  loadProductionRecord
} from "../../production-record-reads.ts";
import { resolveDate, resolveTimestamp } from "../dates.ts";
import { insertId, insertRow, kyselyOn, maybeOne, need, rows } from "../sql.ts";
import type {
  Ctx,
  DayOffset,
  GenealogyAssemblySpec,
  ProductionData
} from "../types.ts";

/**
 * As-built genealogy for the first satellite off the in-progress job.
 *
 * The traceability graph is drawn from activities, not from entities: each
 * consumed component is the INPUT of a Consume activity whose OUTPUT is the
 * parent being built. Seeding entities alone leaves the graph empty, which is
 * what it was.
 */
export async function seedGenealogy(
  ctx: Ctx,
  data: ProductionData,
  genealogyJobKey: string,
  assembly: GenealogyAssemblySpec
): Promise<void> {
  const jobId = need(ctx.refs.documents, `job:${genealogyJobKey}`);
  const satellite = need(ctx.refs.items, assembly.item, "item");

  const assemblyOperation = await rows<{ id: string }>(
    ctx.client,
    `SELECT jo.id
     FROM "jobOperation" jo
     JOIN "jobMakeMethod" jmm ON jmm.id = jo."jobMakeMethodId"
     WHERE jo."jobId" = $1 AND jmm."parentMaterialId" IS NULL
       AND jo."companyId" = $2
     ORDER BY jo."order"
     LIMIT 1`,
    [jobId, ctx.companyId]
  );
  const operationId = assemblyOperation[0]?.id;
  if (!operationId) return;

  ctx.log("as-built genealogy");

  const serialId = await insertId(ctx, "trackedEntity", {
    quantity: assembly.serial.quantity,
    status: assembly.serial.status,
    sourceDocument: assembly.serial.sourceDocument,
    sourceDocumentId: jobId,
    sourceDocumentReadableId: assembly.serial.sourceDocumentReadableId,
    readableId: assembly.serial.readableId,
    itemId: satellite.id,
    attributes: JSON.stringify({ Job: jobId }),
    updatedBy: ctx.userId
  });
  ctx.refs.documents[assembly.ref] = serialId;

  // The unit exists because the operation produced it.
  const produceId = await insertId(ctx, "trackedActivity", {
    type: assembly.produce.type,
    sourceDocument: assembly.produce.sourceDocument,
    sourceDocumentId: operationId,
    sourceDocumentReadableId: assembly.produce.sourceDocumentReadableId,
    attributes: JSON.stringify({
      "Job Operation": operationId,
      Employee: ctx.userId,
      Quantity: assembly.produce.quantity
    }),
    updatedBy: ctx.userId
  });
  await insertRow(ctx, "trackedActivityOutput", {
    trackedActivityId: produceId,
    trackedEntityId: serialId,
    quantity: assembly.produce.quantity,
    updatedBy: ctx.userId
  });

  for (const input of data.genealogyInputs) {
    const item = need(ctx.refs.items, input.item, "item");

    // Purchased: consume the entity tier 05's receipt minted. Otherwise a
    // historical lot/serial with no purchase history, created consumed.
    const childId =
      input.receipt !== undefined
        ? await consumeReceivedLot(
            ctx,
            jobId,
            input,
            0,
            assembly.consume.entityStatus
          )
        : await insertId(ctx, "trackedEntity", {
            quantity: input.quantity,
            status: assembly.consume.entityStatus,
            sourceDocument: assembly.consume.entitySourceDocument,
            sourceDocumentId: item.id,
            sourceDocumentReadableId: item.readableId,
            readableId: input.readableId,
            itemId: item.id,
            attributes: JSON.stringify({ Job: jobId }),
            updatedBy: ctx.userId
          });

    const consumeId = await insertConsumeActivity(ctx, {
      jobId,
      jobMaterialId: null,
      item,
      entityId: childId,
      quantity: input.quantity,
      type: assembly.consume.type,
      sourceDocument: assembly.consume.sourceDocument
    });
    await insertRow(ctx, "trackedActivityOutput", {
      trackedActivityId: consumeId,
      trackedEntityId: serialId,
      quantity: assembly.consume.parentQuantity,
      updatedBy: ctx.userId
    });
  }
}

/**
 * Takes `quantity` of a lot a receipt minted off its shelf, as a tracked Job
 * Consumption does: drained to 0 it is Consumed, a partial draw stays as it was.
 */
async function consumeReceivedLot(
  ctx: Ctx,
  jobId: string,
  input: { item: string; readableId: string; quantity: number },
  postingOffset: DayOffset,
  consumedStatus: string
): Promise<string> {
  const item = need(ctx.refs.items, input.item, "item");
  const entityId = need(
    ctx.refs.misc,
    `te:${input.readableId}`,
    "tracked entity"
  );
  await ctx.client.query(
    `UPDATE "trackedEntity"
     SET quantity = GREATEST(quantity - $1, 0),
         status = CASE WHEN quantity - $1 <= 0 THEN $2 ELSE status END,
         "updatedBy" = $3
     WHERE id = $4 AND "companyId" = $5`,
    [input.quantity, consumedStatus, ctx.userId, entityId, ctx.companyId]
  );
  await insertRow(ctx, "itemLedger", {
    entryType: "Consumption",
    documentType: "Job Consumption",
    documentId: jobId,
    itemId: item.id,
    locationId: ctx.refs.locations.Plant ?? ctx.locationId,
    storageUnitId: need(
      ctx.refs.misc,
      `teShelf:${input.readableId}`,
      "tracked entity shelf"
    ),
    quantity: -input.quantity,
    trackedEntityId: entityId,
    postingDate: resolveDate(ctx.anchor, postingOffset),
    companyId: ctx.companyId,
    createdBy: ctx.userId
  });
  return entityId;
}

/** A Consume activity with the consumed entity as its input; returns its id. */
async function insertConsumeActivity(
  ctx: Ctx,
  args: {
    jobId: string;
    jobMaterialId: string | null;
    item: { id: string; readableId: string };
    entityId: string;
    quantity: number;
    type: string;
    sourceDocument: string;
  }
): Promise<string> {
  const consumeId = await insertId(ctx, "trackedActivity", {
    type: args.type,
    sourceDocument: args.sourceDocument,
    sourceDocumentId: args.jobMaterialId ?? args.jobId,
    sourceDocumentReadableId: args.item.readableId,
    attributes: JSON.stringify({
      Job: args.jobId,
      ...(args.jobMaterialId ? { "Job Material": args.jobMaterialId } : {}),
      Employee: ctx.userId
    }),
    updatedBy: ctx.userId
  });
  await insertRow(ctx, "trackedActivityInput", {
    trackedActivityId: consumeId,
    trackedEntityId: args.entityId,
    quantity: args.quantity,
    updatedBy: ctx.userId
  });
  return consumeId;
}

/**
 * The production record job's purchased lots, each issued against its
 * jobMaterial on the day the job completed, so the record's Material
 * Purchases trace them to their receipt and PO.
 */
export async function seedProductionRecordInputs(
  ctx: Ctx,
  data: ProductionData,
  recordJobKey: string
): Promise<void> {
  if (data.productionRecordInputs.length === 0) return;
  const spec = data.jobs.find((job) => job.key === recordJobKey);
  const jobId = need(ctx.refs.documents, `job:${recordJobKey}`);
  ctx.log("production record job consumption");
  for (const input of data.productionRecordInputs) {
    const item = need(ctx.refs.items, input.item, "item");
    const material = await maybeOne<{ id: string }>(
      ctx.client,
      `SELECT id FROM "jobMaterial"
       WHERE "jobId" = $1 AND "itemId" = $2 AND "companyId" = $3
       ORDER BY "order", id
       LIMIT 1`,
      [jobId, item.id, ctx.companyId]
    );
    if (!material) {
      throw new Error(
        `Seed: production record input "${input.readableId}": item "${input.item}" is not a jobMaterial of job "${recordJobKey}"`
      );
    }
    const entityId = await consumeReceivedLot(
      ctx,
      jobId,
      input,
      spec?.completedDateOffset ?? 0,
      "Consumed"
    );
    await insertConsumeActivity(ctx, {
      jobId,
      jobMaterialId: material.id,
      item,
      entityId,
      quantity: input.quantity,
      type: "Consume",
      sourceDocument: "Job Material"
    });
  }
}

/**
 * Version 1, Confirmed, built with the ERP's own loader and builder so its hash
 * matches the live record. Tier 12 calls it last, after every row it reads exists.
 */
export async function seedProductionRecord(ctx: Ctx): Promise<void> {
  const key = ctx.dataset.production.productionRecordJobKey;
  if (!key) return;
  const spec = ctx.dataset.production.jobs.find((job) => job.key === key);
  if (!spec || spec.completedDateOffset === undefined) {
    throw new Error(
      `Seed: production record job "${key}" has no completed date`
    );
  }
  const jobId = need(ctx.refs.documents, `job:${key}`);
  const db = kyselyOn(ctx.client);
  const live = await loadProductionRecord(db, ctx.companyId, jobId, {
    timeZone: ctx.timeZone
  });
  if (!live) {
    throw new Error(`Seed: production record job "${key}" was not found`);
  }
  const reviewedOn = spec.completedDateOffset + 1;
  await insertProductionRecordVersion(db, {
    companyId: ctx.companyId,
    jobId,
    version: 1,
    status: "Confirmed",
    live,
    reviewedBy: ctx.userId,
    reviewedAt: resolveTimestamp(ctx.anchor, reviewedOn, "15:00:00"),
    confirmedBy: ctx.userId,
    confirmedAt: resolveTimestamp(ctx.anchor, reviewedOn, "16:00:00"),
    createdBy: ctx.userId
  });
}
