// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

/**
 * What the order-bill sync shares with its follow-ups: invoices a person linked
 * to their Ramp bill, and bill adjustments that wait for something Ramp sends
 * after Carbon posted.
 */

import type { Database } from "@carbon/database";
import { accountingSyncOperationStatus } from "@carbon/database/lifecycle";
import { BILL_ADJUSTMENT_PROVIDERS } from "@carbon/ee/accounting";
import {
  type ImportedRampBill,
  importedRampBillMetadata,
  RAMP_BILL_ENTITY,
  RAMP_VOIDED_BILL_ENTITY,
  type RampBill,
  type RampClient,
  rampBillCurrency,
  rampBillFingerprint,
  rampBillLines,
  rampLineAccount
} from "@carbon/ee/ramp.server";
import { datetime } from "@carbon/utils/datetime";
import { sql } from "kysely";
import { MAX_REDRIVE_ATTEMPTS } from "./accounting-sync-operations";
import { type DatedSyncItem, postRampInvoice } from "./ramp-sync-bill";
import { stageOrResumeRampBill } from "./ramp-sync-bill-stage";
import {
  type FailItem,
  getRampCurrencyDecimals,
  getRampExchangeRate,
  invoiceDeepLinkUrl,
  normalizeVerifiedMinorAmount,
  type RampSyncContext
} from "./ramp-sync-shared";

export type OrderBillRun = {
  ctx: RampSyncContext;
  ramp: RampClient;
  /** Null when Carbon cannot read the accounting system's account ids. */
  accountsByRemoteId: ReadonlyMap<string, string> | null;
  /** The accounting integration that holds Ramp's accounting connection. */
  accountingIntegrationId: string | undefined;
  /**
   * Foreign bills that reached the accounting system after Carbon read them:
   * the bill's id there, by its id in Ramp.
   */
  arrived: Map<string, string>;
};

export type BilledOrder = {
  id: string;
  readableId: string;
  supplierId: string;
  /** The supplier's vendor in Ramp, when Carbon knows it. */
  rampVendorId: string | null;
};

export type BillOutcome =
  | { ok: DatedSyncItem }
  | { skip: DatedSyncItem }
  | { fail: FailItem }
  /** Not a bill Carbon brings in. */
  | null;

/** A Carbon invoice that stands for a Ramp bill. */
export type KnownBill = {
  billId: string;
  invoiceRowId: string;
  readableId: string;
  status: Database["public"]["Enums"]["purchaseInvoiceStatus"];
  imported: ImportedRampBill | null;
  linkedByHand: boolean;
};

/**
 * The bill's currency and its total in that currency.
 *
 * @throws when Ramp sent no currency or a total Carbon cannot verify.
 */
export async function readBillTotal(
  ctx: RampSyncContext,
  bill: RampBill
): Promise<{ currencyCode: string; total: number }> {
  const currencyCode = rampBillCurrency(bill);
  if (!currencyCode) throw new Error("Ramp bill has no verified currency");
  const total = await normalizeVerifiedMinorAmount(
    ctx,
    bill.amount,
    currencyCode,
    "Bill total"
  );
  if (!total.ok) throw new Error(total.error);
  return { currencyCode, total: total.value };
}

/**
 * Each line of a bill with its amount and the account Ramp coded it to, in the
 * order of {@link rampBillLines}.
 *
 * @throws when a line's amount cannot be verified.
 */
export async function readBillCoding(
  ctx: RampSyncContext,
  bill: RampBill,
  currencyCode: string
) {
  const lines = [];
  for (const item of rampBillLines(bill)) {
    const amount = await normalizeVerifiedMinorAmount(
      ctx,
      item.amount,
      currencyCode,
      "Bill line amount"
    );
    if (!amount.ok) throw new Error(amount.error);
    const account = rampLineAccount(item.accounting_field_selections);
    const coding: ImportedRampBill["coding"][number] = {
      accountId: account?.id ?? null,
      accountName: account?.name ?? null,
      amount: amount.value
    };
    lines.push({ item, coding });
  }
  return lines;
}

/** The accounting integration that takes bill adjustments, if one does. */
const adjustedIntegration = ({ ctx, accountingIntegrationId }: OrderBillRun) =>
  ctx.metadata.sync.pushBillAdjustments &&
  accountingIntegrationId &&
  BILL_ADJUSTMENT_PROVIDERS.has(accountingIntegrationId)
    ? accountingIntegrationId
    : null;

/** Journals that went out with this reason and are to be sent again. */
const sendJournalsAgain = (
  ctx: RampSyncContext,
  integration: string,
  errorCode: "FAMILY_OFF" | "DEPENDENCY_FAILED"
) =>
  ctx.db
    .updateTable("accountingSyncOperation")
    .set({
      status: "Pending",
      errorCode: null,
      errorMessage: null,
      updatedBy: "system",
      updatedAt: datetime.timestamp()
    })
    .where("companyId", "=", ctx.companyId)
    .where("integration", "=", integration)
    .where("entityType", "=", "journalEntry")
    .where("direction", "=", "push-to-accounting")
    .where("status", "in", accountingSyncOperationStatus.from("Pending"))
    .where("errorCode", "=", errorCode);

/**
 * Send the adjustment of an invoice posted before it was linked to its bill.
 * Its journal was recorded as excluded, because payables are Ramp's to post,
 * and a journal with an outcome is not planned again.
 */
async function sendLinkedBillAdjustment(
  run: OrderBillRun,
  invoiceRowId: string
): Promise<void> {
  const { ctx } = run;
  const integration = adjustedIntegration(run);
  if (!integration) return;
  await sendJournalsAgain(ctx, integration, "FAMILY_OFF")
    .where("entityId", "in", (eb) =>
      eb
        .selectFrom("journalLine")
        .select("journalLine.journalId")
        .where("journalLine.companyId", "=", ctx.companyId)
        .where("journalLine.documentType", "=", "Invoice")
        .where("journalLine.documentId", "=", invoiceRowId)
    )
    .execute();
}

/**
 * Send the adjustments of foreign bills that waited for the bill itself. Ramp
 * puts a bill in the accounting system after it is approved, often after
 * Carbon posted it, and only the bill there says what it was converted to. One
 * that went away meanwhile is released too, to record that nothing is due.
 */
export async function sendWaitingBillAdjustments(
  run: OrderBillRun
): Promise<void> {
  const { ctx, arrived } = run;
  const integration = adjustedIntegration(run);
  if (!integration) return;
  if (arrived.size > 0) {
    const bills = sql.join(
      [...arrived].map(
        ([billId, remoteBillId]) =>
          sql`(${billId}::text, ${remoteBillId}::text)`
      )
    );
    await sql`
      UPDATE "externalIntegrationMapping" AS mapping
      SET "metadata" = jsonb_set(mapping."metadata", '{importedBill,remoteBillId}', to_jsonb(arrived."remoteBillId"))
      FROM (VALUES ${bills}) AS arrived ("billId", "remoteBillId")
      WHERE mapping."companyId" = ${ctx.companyId}
        AND mapping."integration" = 'ramp'
        AND mapping."entityType" = ${RAMP_BILL_ENTITY}
        AND mapping."externalId" = arrived."billId"
        AND mapping."metadata"->'importedBill' IS NOT NULL`.execute(ctx.db);
  }
  await sendJournalsAgain(ctx, integration, "DEPENDENCY_FAILED")
    .where("attemptCount", "<", MAX_REDRIVE_ATTEMPTS)
    .where("entityId", "in", (eb) =>
      eb
        .selectFrom("journalLine")
        .innerJoin("externalIntegrationMapping as mapping", (join) =>
          join
            .onRef("mapping.entityId", "=", "journalLine.documentId")
            .onRef("mapping.companyId", "=", "journalLine.companyId")
        )
        .select("journalLine.journalId")
        .where("journalLine.companyId", "=", ctx.companyId)
        .where("journalLine.documentType", "=", "Invoice")
        .where("mapping.integration", "=", "ramp")
        .where((on) =>
          on.or([
            on("mapping.entityType", "=", RAMP_VOIDED_BILL_ENTITY),
            on.and([
              on("mapping.entityType", "=", RAMP_BILL_ENTITY),
              sql<boolean>`"mapping"."metadata"->'importedBill'->>'remoteBillId' IS NOT NULL`
            ])
          ])
        )
    )
    .execute();
}

/** The supplier a bill with no Carbon order belongs to, when that is certain. */
async function findBillSupplier(
  ctx: RampSyncContext,
  bill: RampBill
): Promise<string | null> {
  const { vendor } = bill;
  if (vendor?.id) {
    const mapped = await ctx.mapping.getEntityId("ramp", vendor.id, "vendor");
    if (mapped) return mapped;
  }
  if (!vendor?.name) return null;
  const matches = await ctx.db
    .selectFrom("supplier")
    .select("id")
    .where("companyId", "=", ctx.companyId)
    .where(sql`lower("name")`, "=", vendor.name.trim().toLowerCase())
    .limit(2)
    .execute();
  return matches.length === 1 ? matches[0]!.id : null;
}

/**
 * Accept an invoice a person linked to this bill: staging compares supplier,
 * currency, number and total, and replaces the link's marker.
 */
export async function acceptHandLink(
  run: OrderBillRun,
  bill: RampBill,
  order: BilledOrder | undefined
): Promise<Exclude<BillOutcome, null>> {
  const { ctx } = run;
  const supplierId = order?.supplierId ?? (await findBillSupplier(ctx, bill));
  if (!supplierId) {
    throw new Error("The bill's vendor is not one supplier in Carbon");
  }
  const { currencyCode, total } = await readBillTotal(ctx, bill);
  const coding = (await readBillCoding(ctx, bill, currencyCode)).map(
    (line) => line.coding
  );
  const staged = await stageOrResumeRampBill(ctx.db, {
    companyId: ctx.companyId,
    sourceId: bill.id,
    supplierId,
    supplierReference: (bill.invoice_number ?? "").trim(),
    currencyCode,
    exchangeRate: await getRampExchangeRate(ctx, currencyCode),
    decimals: await getRampCurrencyDecimals(ctx, currencyCode),
    totalAmount: total,
    dateIssued: null,
    dateDue: null,
    lines: coding.map((line) => ({
      accountId: null,
      costCenterId: null,
      projectId: null,
      amount: line.amount,
      description: null
    })),
    mappingMetadata: importedRampBillMetadata({
      fingerprint: rampBillFingerprint(bill),
      currencyCode,
      coding,
      remoteBillId: bill.remote_id
    })
  });
  const posted = await postRampInvoice(ctx, staged.invoiceRowId);
  if ("fail" in posted) throw new Error(posted.fail);
  await sendLinkedBillAdjustment(run, staged.invoiceRowId);
  return {
    skip: {
      id: bill.id,
      referenceId: posted.readableId,
      deepLinkUrl: invoiceDeepLinkUrl(staged.invoiceRowId)
    }
  };
}
