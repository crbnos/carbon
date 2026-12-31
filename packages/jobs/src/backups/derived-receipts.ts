// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { KyselyDatabase } from "@carbon/database/client";
import { type Kysely, sql } from "kysely";

/**
 * A backup can predate the repair for zero-cost FIFO and LIFO output. Use
 * the migration's proof after all ledgers load. The view excludes issued
 * units, paid jobs and receipts that already have a layer.
 */
export async function restoreZeroCostJobReceipts(
  trx: Kysely<KyselyDatabase>,
  companyId: string
): Promise<void> {
  await sql`
    INSERT INTO "costLedger" (
      "companyId", "documentId", "itemId", "projectId", "postingDate", "createdAt",
      "trackedEntityId", "externalDocumentId", quantity, "remainingQuantity", cost,
      "documentType", "itemLedgerType", "costLedgerType", adjustment
    )
    SELECT r."companyId", r."documentId", r."itemId", r."projectId", r."postingDate",
           r."createdAt", r."trackedEntityId", r.id, r.quantity, r.quantity, 0,
           'Job Receipt', 'Positive Adjmt.', 'Direct Cost', false
    FROM util.unlayered_zero_cost_job_receipts r
    WHERE r."companyId" = ${companyId}
      AND NOT EXISTS (
        SELECT 1 FROM "costLedger" cl
        WHERE cl."companyId" = r."companyId" AND cl."documentId" = r."documentId"
          AND cl."documentType" = 'Job Receipt' AND cl."externalDocumentId" = r.id
      )
  `.execute(trx);
}

/**
 * Recomputes `receipt.inspectionStatus` and `receipt.rejectedAtInspection` for
 * every receipt of the company that has inspection lots, after a load. The
 * refresh normally runs from an interceptor on `inspection`, which a load with
 * triggers off never fires, and an inspection has no foreign key to its
 * receipt, so with triggers on a lot can load before its receipt. A backup
 * taken before `rejectedAtInspection` existed carries no value for it at all.
 * Idempotent.
 */
export async function refreshReceiptInspectionStatuses(
  trx: Kysely<KyselyDatabase>,
  companyId: string
): Promise<void> {
  await sql`
    SELECT public.refresh_receipt_inspection_status(r."id")
    FROM "receipt" r
    WHERE r."companyId" = ${companyId}
      AND EXISTS (
        SELECT 1 FROM "inspection" i
        WHERE i."sourceDocument" = 'Receipt'
          AND i."sourceDocumentId" = r."id"
          AND i."companyId" = ${companyId}
      )
    ORDER BY r."id"
  `.execute(trx);
}
