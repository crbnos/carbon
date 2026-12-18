// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

/**
 * Receipts of card charges matched to Carbon's purchase orders, when another
 * system holds Ramp's accounting connection.
 *
 * That system books the charge: Ramp sends it there, coded by a person in
 * Ramp. Carbon keeps only the receipt file, in the order's files beside its
 * bills' files, and books nothing, so stock bought by card and received
 * against the order is counted once.
 *
 * A person matches a charge to an order in Ramp, and the order lists it. Ramp
 * leaves out the charges that paid one of the order's bills, so a card-paid
 * bill's receipt does not arrive twice.
 */

import { round } from "@carbon/database/precision";
import { createMappingService } from "@carbon/ee/accounting";
import {
  isRampInboundFamilyEnabled,
  RAMP_CARD_RECEIPT_ENTITY,
  type RampClient,
  type RampPurchaseOrder,
  type RampReceipt,
  rampOwnsCodingSurface,
  rampReceiptFileName
} from "@carbon/ee/ramp.server";
import { getLogger } from "@carbon/logger";
import { chunkArray } from "@carbon/utils/arrays";
import { now } from "@internationalized/date";
import { downloadRampFile, storeRampFile } from "./ramp-sync-files";
import { recordRampFamilyError } from "./ramp-sync-observability";
import { isRampEntityInScope, rampEntityQuery } from "./ramp-sync-policy";
import {
  clearSettledRampRows,
  documentTypeForFile,
  type FailItem,
  type FamilyResult,
  type RampSyncContext,
  recordRampFamilyFailure,
  recordRampSyncFailures,
  resolveRampFamilyFailure
} from "./ramp-sync-shared";

const logger = getLogger("jobs", "ramp-sync");

/** How far back orders are read, by the day Ramp created them. */
const ORDER_LOOKBACK_DAYS = 180;

const lookbackStart = () =>
  now("UTC").subtract({ days: ORDER_LOOKBACK_DAYS }).toAbsoluteString();

/** A Carbon order that Ramp lists card charges on. */
type ChargedOrder = {
  orderId: string;
  readableId: string;
  /** Its folder is the order's files, shared with its bills' files. */
  supplierInteractionId: string;
  transactionIds: string[];
};

/** The Carbon orders behind one page of Ramp's orders, if they have charges. */
async function loadChargedOrders(
  ctx: RampSyncContext,
  orders: RampPurchaseOrder[]
): Promise<ChargedOrder[]> {
  const charged = new Map(
    orders.flatMap((order) =>
      order.transaction_ids?.length
        ? [[order.id, order.transaction_ids] as const]
        : []
    )
  );
  if (charged.size === 0) return [];
  const rows = await ctx.db
    .selectFrom("externalIntegrationMapping as mapping")
    .innerJoin("purchaseOrder as order", (join) =>
      join
        .onRef("order.id", "=", "mapping.entityId")
        .onRef("order.companyId", "=", "mapping.companyId")
    )
    .select([
      "mapping.externalId as remoteId",
      "order.id",
      "order.purchaseOrderId",
      "order.supplierInteractionId"
    ])
    .where("mapping.companyId", "=", ctx.companyId)
    .where("mapping.integration", "=", "ramp")
    .where("mapping.entityType", "=", "purchaseOrder")
    .where("mapping.externalId", "in", [...charged.keys()])
    .execute();
  return rows.map((row) => ({
    orderId: row.id,
    readableId: row.purchaseOrderId,
    supplierInteractionId: row.supplierInteractionId,
    transactionIds: [...new Set(charged.get(row.remoteId!) ?? [])]
  }));
}

/** Of these receipts, the ones Carbon already stored, by their Ramp id. */
async function loadStoredReceiptIds(
  ctx: RampSyncContext,
  receiptIds: string[]
): Promise<Set<string>> {
  const stored = new Set<string>();
  for (const batch of chunkArray([...new Set(receiptIds)], 100)) {
    const rows = await ctx.db
      .selectFrom("externalIntegrationMapping")
      .select("externalId")
      .where("companyId", "=", ctx.companyId)
      .where("integration", "=", "ramp")
      .where("entityType", "=", RAMP_CARD_RECEIPT_ENTITY)
      .where("externalId", "in", batch)
      .execute();
    for (const row of rows) stored.add(row.externalId!);
  }
  return stored;
}

/** One charge's receipts. Ramp's filter is checked, not trusted. */
async function readChargeReceipts(
  ramp: RampClient,
  transactionId: string
): Promise<RampReceipt[]> {
  const receipts: RampReceipt[] = [];
  for await (const page of ramp.listReceipts({
    transaction_id: transactionId
  })) {
    receipts.push(
      ...page.filter((receipt) => receipt.transaction_id === transactionId)
    );
  }
  return receipts;
}

/**
 * Store one receipt in the order's files. The file goes in first, then its
 * document and the mapping that marks the receipt stored, together. A run that
 * stops after the file stores it again under the same name, and a document
 * never stands without its mapping.
 */
async function storeReceipt(
  ctx: RampSyncContext,
  order: ChargedOrder,
  receipt: RampReceipt
): Promise<void> {
  const file = await downloadRampFile(receipt.receipt_url);
  const name = rampReceiptFileName(receipt, file.contentType);
  const path = `${ctx.companyId}/supplier-interaction/${order.supplierInteractionId}/${name}`;
  await storeRampFile(ctx, path, file.bytes, file.contentType ?? undefined);

  const companyGroups = ctx.companyGroupId ? [ctx.companyGroupId] : [];
  await ctx.db.transaction().execute(async (trx) => {
    const document = await trx
      .insertInto("document")
      .values({
        path,
        name,
        type: documentTypeForFile(name),
        // Documents shows a size in kilobytes and links by the source's type.
        size: round(file.bytes.byteLength / 1024, 0),
        sourceDocument: "Purchase Order",
        sourceDocumentId: order.orderId,
        companyId: ctx.companyId,
        createdBy: "system",
        readGroups: companyGroups,
        writeGroups: companyGroups
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    await createMappingService(trx, ctx.companyId).link(
      RAMP_CARD_RECEIPT_ENTITY,
      document.id,
      "ramp",
      receipt.id,
      {
        createdBy: ctx.createdBy,
        metadata: { transactionId: receipt.transaction_id ?? null }
      }
    );
  });
}

/**
 * Store the receipts of card charges matched to Carbon's purchase orders in
 * Ramp, in each order's files. Off unless its switch is on.
 *
 * A receipt Carbon stored once is never stored again, even after a person
 * deletes its file in Carbon. A receipt removed in Ramp, or a charge unmatched
 * from the order, leaves the file Carbon stored.
 */
export async function syncRampOrderCardReceipts(
  ctx: RampSyncContext,
  ramp: RampClient,
  entityId: string | undefined
): Promise<FamilyResult> {
  const result: FamilyResult = { created: 0, reconfirmed: 0, failed: 0 };
  if (
    rampOwnsCodingSurface(ctx.metadata) ||
    !isRampInboundFamilyEnabled("receipts", ctx.metadata)
  ) {
    return result;
  }

  const failed: FailItem[] = [];
  try {
    for await (const page of ramp.listPurchaseOrders({
      from_created_at: lookbackStart(),
      ...rampEntityQuery(entityId)
    })) {
      const orders = await loadChargedOrders(
        ctx,
        page.filter((order) => isRampEntityInScope(entityId, order.entity_id))
      );
      const found: { order: ChargedOrder; receipt: RampReceipt }[] = [];
      for (const order of orders) {
        for (const transactionId of order.transactionIds) {
          for (const receipt of await readChargeReceipts(ramp, transactionId)) {
            found.push({ order, receipt });
          }
        }
      }
      const stored = await loadStoredReceiptIds(
        ctx,
        found.map(({ receipt }) => receipt.id)
      );
      for (const { order, receipt } of found) {
        if (stored.has(receipt.id)) {
          result.reconfirmed += 1;
          continue;
        }
        try {
          await storeReceipt(ctx, order, receipt);
          stored.add(receipt.id);
          result.created += 1;
        } catch (error) {
          logger.error("Ramp card receipt was not stored", {
            companyId: ctx.companyId,
            receiptId: receipt.id,
            purchaseOrderId: order.orderId,
            error
          });
          failed.push({
            id: receipt.id,
            message: `The receipt of a card charge on purchase order ${order.readableId} was not stored: ${
              error instanceof Error ? error.message : String(error)
            }`
          });
        }
      }
    }
    await clearSettledRampRows(
      ctx,
      RAMP_CARD_RECEIPT_ENTITY,
      failed.map((item) => item.id)
    );
    await resolveRampFamilyFailure(ctx, "receipts");
  } catch (familyError) {
    logger.error("Ramp card receipts stopped", {
      companyId: ctx.companyId,
      error: familyError
    });
    recordRampFamilyError(result, familyError);
    await recordRampFamilyFailure(ctx, "receipts", familyError);
  }

  if (failed.length > 0) {
    await recordRampSyncFailures(ctx, {
      entityType: RAMP_CARD_RECEIPT_ENTITY,
      direction: "pull-from-accounting",
      failures: failed
    });
  }
  result.failed += failed.length;
  return result;
}
