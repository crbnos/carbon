// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import type { Kysely, KyselyDatabase } from "@carbon/database/client";
import { round } from "@carbon/database/precision";
import { getLogger } from "@carbon/logger";
import type { RemoteCreateKey } from "../../../core/create-key";
import type { PaymentPushContext } from "../../../core/payment-syncer";
import { JournalEntrySyncError } from "../../../core/posting";
import type { Qbo, QboCreatePayload } from "../models";
import type { QboCreateRetry, QboProvider } from "../provider";

const logger = getLogger("ee", "accounting", "quickbooks");

/** Payment mapping metadata key holding the adjustment entry's QuickBooks id. */
export const ADJUSTMENT_ENTRY_KEY = "qboAdjustmentEntryId";

/**
 * Send a settlement's discount and write-off as a journal entry against the
 * customer's or vendor's A/R or A/P, which the payment then applies beside
 * the document. QuickBooks payments have no discount or write-off of their
 * own, so cash alone would leave the document open for the adjusted amount.
 * @returns the entry's QuickBooks id
 * @throws UNSUPPORTED_REIMBURSEMENT_PAYMENT for a reimbursement, and
 * UNMAPPED_ACCOUNTS when an account the entry needs has no QuickBooks account
 */
export async function pushSettlementAdjustment(args: {
  provider: QboProvider;
  database: Kysely<KyselyDatabase>;
  companyId: string;
  accountRefs: Map<string, Qbo.Ref>;
  context: PaymentPushContext;
  counterparty: Qbo.Ref;
  key: RemoteCreateKey;
  retry: QboCreateRetry | undefined;
}): Promise<string> {
  const { context } = args;
  if (context.targetEntityType === "reimbursement") {
    throw new JournalEntrySyncError({
      errorCode: "UNSUPPORTED_REIMBURSEMENT_PAYMENT",
      message:
        "A discount or write-off on a reimbursement payment is not sent to QuickBooks Online: settle the reimbursement in full, or record the adjustment there",
      warning: true,
      metadata: { targetDocumentId: context.targetDocumentId }
    });
  }
  const defaults = await args.database
    .selectFrom("accountDefault")
    .select([
      "receivablesAccount",
      "payablesAccount",
      "customerPaymentDiscountAccount",
      "customerWriteOffAccount",
      "supplierPaymentDiscountAccount",
      "supplierWriteOffAccount"
    ])
    .where("companyId", "=", args.companyId)
    .executeTakeFirst();
  const carbonAccounts =
    context.family === "ar"
      ? {
          control: defaults?.receivablesAccount,
          discount: defaults?.customerPaymentDiscountAccount,
          writeOff: defaults?.customerWriteOffAccount
        }
      : {
          control: defaults?.payablesAccount,
          discount: defaults?.supplierPaymentDiscountAccount,
          writeOff: defaults?.supplierWriteOffAccount
        };
  const refs = args.accountRefs;
  const needed: Array<["control" | "discount" | "writeOff", string]> = [
    ["control", "receivables or payables"],
    ...(context.discount > 0
      ? [["discount", "payment discount"] as ["discount", string]]
      : []),
    ...(context.writeOff > 0
      ? [["writeOff", "write-off"] as ["writeOff", string]]
      : [])
  ];
  const unmapped = needed.filter(([role]) => {
    const id = carbonAccounts[role];
    return !id || !refs.has(id);
  });
  if (unmapped.length > 0) {
    throw new JournalEntrySyncError({
      errorCode: "UNMAPPED_ACCOUNTS",
      message: `The ${unmapped
        .map(([, label]) => label)
        .join(
          " and "
        )} account is not mapped to a QuickBooks Online account — map it on the integration settings page, then retry`,
      warning: true,
      metadata: { accountIds: unmapped.map(([role]) => carbonAccounts[role]) }
    });
  }
  const refOf = (role: "control" | "discount" | "writeOff") => {
    const id = carbonAccounts[role];
    return id ? (refs.get(id) ?? null) : null;
  };
  const created = await args.provider.createJournalEntry(
    qboSettlementAdjustmentEntry({
      family: context.family,
      discount: context.discount,
      writeOff: context.writeOff,
      accounts: {
        control: refOf("control")!,
        discount: refOf("discount"),
        writeOff: refOf("writeOff")
      },
      counterparty: args.counterparty,
      date: context.paidDate,
      note: `Carbon payment ${context.reference ?? context.carbonPaymentId}: discount and write-off`
    }),
    args.key,
    args.retry
  );
  return created.Id;
}

/**
 * Create the payment that applies the adjustment entry. Applied by nothing,
 * the entry would be an open credit on the customer or vendor, so a failed
 * create removes it. The removal is best effort: QuickBooks refuses to delete
 * an entry a payment that did land applies.
 * @throws the create's own error
 */
export async function createApplyingAdjustment<T>(
  provider: QboProvider,
  adjustmentEntryId: string | null,
  create: () => Promise<T>
): Promise<T> {
  try {
    return await create();
  } catch (error) {
    if (adjustmentEntryId) {
      await provider
        .removeTransaction("journalentry", adjustmentEntryId)
        .catch((removeError) =>
          logger.warning("Failed to remove an unapplied adjustment entry", {
            companyId: provider.config.companyId,
            adjustmentEntryId,
            error: removeError
          })
        );
    }
    throw error;
  }
}

/**
 * Remove a voided payment from QuickBooks, then the adjustment entry it
 * applied: left behind, the entry would be an open credit on the customer or
 * vendor. The entry goes only once the payment no longer applies it.
 * @throws QuickBooks' refusal of either removal
 */
export async function removeQboPayment(
  provider: QboProvider,
  payment: { resource: "payment" | "billpayment"; remoteId: string },
  metadata: Record<string, unknown> | null
): Promise<void> {
  await provider.removeTransaction(payment.resource, payment.remoteId);
  const adjustmentEntryId = metadata?.[ADJUSTMENT_ENTRY_KEY];
  if (typeof adjustmentEntryId === "string") {
    await provider.removeTransaction("journalentry", adjustmentEntryId);
  }
}

/**
 * The QuickBooks journal entry carrying a settlement's discount and write-off:
 * on A/R the discount and write-off accounts are debited and the customer's
 * receivable credited; on A/P the payable is debited and the accounts
 * credited. Applied in the payment beside the document, it closes the
 * document for the cash plus the adjustment, as Carbon's settlement does.
 */
export function qboSettlementAdjustmentEntry(args: {
  family: "ar" | "ap";
  discount: number;
  writeOff: number;
  accounts: {
    control: Qbo.Ref;
    discount: Qbo.Ref | null;
    writeOff: Qbo.Ref | null;
  };
  counterparty: Qbo.Ref;
  date: string;
  note: string;
}): QboCreatePayload<Qbo.JournalEntry> {
  const toAccounts = args.family === "ar" ? "Debit" : "Credit";
  const toControl = args.family === "ar" ? "Credit" : "Debit";
  const line = (
    amount: number,
    postingType: "Debit" | "Credit",
    account: Qbo.Ref,
    description: string,
    entity?: Qbo.JournalEntryLineDetail["Entity"]
  ): Qbo.JournalEntryLine => ({
    Description: description,
    Amount: round(amount),
    DetailType: "JournalEntryLineDetail",
    JournalEntryLineDetail: {
      PostingType: postingType,
      AccountRef: account,
      ...(entity ? { Entity: entity } : {})
    }
  });
  return {
    TxnDate: args.date,
    PrivateNote: args.note,
    Line: [
      ...(args.discount > 0 && args.accounts.discount
        ? [
            line(
              args.discount,
              toAccounts,
              args.accounts.discount,
              "Payment discount"
            )
          ]
        : []),
      ...(args.writeOff > 0 && args.accounts.writeOff
        ? [line(args.writeOff, toAccounts, args.accounts.writeOff, "Write-off")]
        : []),
      line(
        args.discount + args.writeOff,
        toControl,
        args.accounts.control,
        "Settled by payment",
        {
          Type: args.family === "ar" ? "Customer" : "Vendor",
          EntityRef: args.counterparty
        }
      )
    ]
  };
}

/**
 * The lines of a QuickBooks payment: each settled document for its cash plus
 * its adjustment, and the adjustment entry for all of them, so the payment's
 * total stays the cash that moved.
 */
export function qboSettlementPaymentLines(args: {
  documents: { remoteId: string; cash: number; adjustment: number }[];
  documentType: "Invoice" | "Bill";
  adjustmentEntryId: string | null;
}): Qbo.PaymentLine[] {
  const { adjustmentEntryId } = args;
  return [
    ...args.documents.map((document) => ({
      Amount: round(
        document.cash + (adjustmentEntryId ? document.adjustment : 0)
      ),
      LinkedTxn: [{ TxnId: document.remoteId, TxnType: args.documentType }]
    })),
    ...(adjustmentEntryId
      ? [
          {
            Amount: round(
              args.documents.reduce((sum, one) => sum + one.adjustment, 0)
            ),
            LinkedTxn: [{ TxnId: adjustmentEntryId, TxnType: "JournalEntry" }]
          }
        ]
      : [])
  ];
}
