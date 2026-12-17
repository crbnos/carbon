// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

/**
 * The bill adjustment a QuickBooks journal sends instead of itself, when
 * another system posted the journal's bill (`core/bill-adjustment.ts`).
 */

import type { Kysely, KyselyDatabase } from "@carbon/database/client";
import { round } from "@carbon/database/precision";
import {
  type BillCodingLine,
  bookedAmounts,
  buildBillAdjustmentLines,
  type ExternalBill,
  isBookedBillCurrent,
  loadExternalBill,
  readRemoteAccountKey,
  recordBookedBill
} from "../../../core/bill-adjustment";
import { JournalEntrySyncError } from "../../../core/posting";
import type { Accounting } from "../../../core/types";
import type { Qbo } from "../models";
import type { QboProvider } from "../provider";

/** What a journal pushes instead of itself, and the bill it adjusts to. */
export type QboBillAdjustment = {
  bill: ExternalBill;
  journal: Accounting.JournalEntry;
};

type BillAdjustmentAccounts = {
  payablesAccount: string;
  intercompanyPayablesAccount: string | null;
  realizedExchangeGainAccount: string;
  realizedExchangeLossAccount: string;
};

/**
 * The bill adjustments of one syncer's journals. Each is worked out once per
 * journal: shouldSync and mapToRemote both need it, and for a foreign bill it
 * reads the bill from QuickBooks and records what it found.
 */
export class QboBillAdjustments {
  private accountsPromise?: Promise<BillAdjustmentAccounts>;
  private readonly adjustments = new Map<
    string,
    Promise<QboBillAdjustment | null>
  >();

  constructor(
    private readonly deps: {
      database: Kysely<KyselyDatabase>;
      companyId: string;
      provider: QboProvider;
      accountRefsById: () => Promise<ReadonlyMap<string, Qbo.Ref>>;
    }
  ) {}

  /**
   * The adjustment a journal pushes instead of itself, or null when no other
   * system posted its bill.
   */
  get(journal: Accounting.JournalEntry): Promise<QboBillAdjustment | null> {
    const key = `${journal.id}:${journal.reversal ? "reversal" : "original"}`;
    let adjustment = this.adjustments.get(key);
    if (!adjustment) {
      adjustment = this.load(journal);
      this.adjustments.set(key, adjustment);
      // A failed one is worked out again by the next push of the journal.
      adjustment.catch(() => this.adjustments.delete(key));
    }
    return adjustment;
  }

  private async load(
    journal: Accounting.JournalEntry
  ): Promise<QboBillAdjustment | null> {
    if (journal.sourceType !== "Purchase Invoice") return null;
    const bill = await loadExternalBill(this.deps.database, {
      companyId: this.deps.companyId,
      journalId: journal.id
    });
    return bill
      ? { bill, journal: await this.toAdjustment(journal, bill) }
      : null;
  }

  private getAccounts(): Promise<BillAdjustmentAccounts> {
    this.accountsPromise ??= this.deps.database
      .selectFrom("accountDefault")
      .select([
        "payablesAccount",
        "intercompanyPayablesAccount",
        "realizedExchangeGainAccount",
        "realizedExchangeLossAccount"
      ])
      .where("companyId", "=", this.deps.companyId)
      .executeTakeFirstOrThrow();
    return this.accountsPromise;
  }

  /**
   * Carbon's lines, with the payables replaced by credits to the accounts the
   * other system coded the bill to.
   */
  private async toAdjustment(
    journal: Accounting.JournalEntry,
    bill: ExternalBill
  ): Promise<Accounting.JournalEntry> {
    const defaults = await this.getAccounts();
    const payablesAccountIds = new Set(
      [defaults.payablesAccount, defaults.intercompanyPayablesAccount].filter(
        (id): id is string => !!id
      )
    );
    const payables = Math.abs(
      journal.lines
        .filter(
          (line) => line.accountId && payablesAccountIds.has(line.accountId)
        )
        .reduce((sum, line) => sum + line.amount, 0)
    );
    const decimalPlaces = bill.baseCurrencyDecimalPlaces;
    const foreign = bill.currencyCode !== bill.baseCurrencyCode;
    const coding = foreign
      ? await this.getBookedForeignBill(bill, payables)
      : bill.coding;
    // Gone before any adjustment for it was sent: nothing to take back.
    if (!coding) return { ...journal, lines: [] };
    const uncoded = coding.filter((line) => !line.accountId);
    if (uncoded.length > 0) {
      throw unknownDifference(
        bill,
        `${uncoded.length} line(s) of the bill behind ${bill.readableId} had no account when Carbon read it`
      );
    }
    const refs = await this.deps.accountRefsById();
    const amounts = foreign
      ? coding.map((line) => line.amount)
      : bookedAmounts(coding, payables, decimalPlaces);
    return {
      ...journal,
      description: `${bill.readableId}: difference from the bill in QuickBooks Online`,
      lines: buildBillAdjustmentLines({
        lines: journal.lines,
        payablesAccountIds,
        remoteAccountOf: (accountId) => refs.get(accountId)?.value,
        booked: coding.map((line, index) => ({
          accountId: line.accountId!,
          amount: amounts[index]!,
          description: `Bill ${bill.supplierReference || bill.readableId} as coded there${line.accountName ? `: ${line.accountName}` : ""}`
        })),
        exchange: foreign
          ? {
              gainAccountId: defaults.realizedExchangeGainAccount,
              lossAccountId: defaults.realizedExchangeLossAccount
            }
          : null,
        decimalPlaces
      })
    };
  }

  /**
   * What QuickBooks holds for a foreign bill, in its home currency. The other
   * system converts the bill at a rate it does not pass on, so only the bill
   * itself says. Null when the bill went away before it was ever adjusted.
   */
  private async getBookedForeignBill(
    bill: ExternalBill,
    payables: number
  ): Promise<readonly BillCodingLine[] | null> {
    if (bill.booked) return bill.booked;
    if (bill.voided) return null;
    const remote = bill.remoteBillId
      ? await this.deps.provider.getBill(bill.remoteBillId)
      : null;
    if (!remote) {
      throw waitsForBill(
        bill,
        `The bill behind ${bill.readableId} is not in QuickBooks Online yet. Carbon sends the difference after it arrives.`
      );
    }
    const decimalPlaces = bill.baseCurrencyDecimalPlaces;
    const held = readQboHeldBill(remote, bill.currencyCode);
    const rate = held.exchangeRate ?? 1;
    if (
      !isBookedBillCurrent({
        held: held.total,
        exchangeRate: held.exchangeRate,
        coding: bill.coding,
        payables,
        decimalPlaces
      })
    ) {
      throw waitsForBill(
        bill,
        `The bill behind ${bill.readableId} is ${round(held.total * rate, decimalPlaces)} ${bill.baseCurrencyCode} in QuickBooks Online and ${round(payables, decimalPlaces)} in Carbon, not the bill as it is now. Carbon sends the difference after the bill there is up to date.`
      );
    }
    const tax = round(held.tax * rate, decimalPlaces);
    if (tax !== 0) {
      throw unknownDifference(
        bill,
        `The bill behind ${bill.readableId} carries ${tax} ${bill.baseCurrencyCode} of tax outside its lines in QuickBooks Online, booked to an account Carbon does not see`
      );
    }
    const booked = held.lines.map((line) => ({
      ...line,
      amount: round(line.amount * rate, decimalPlaces)
    }));
    await recordBookedBill(this.deps.database, {
      companyId: this.deps.companyId,
      mappingId: bill.mappingId,
      booked
    });
    return booked;
  }
}

/**
 * What a QuickBooks bill holds, in the currency it holds the bill in. With
 * multicurrency off, or a bill entered in the home currency, that is the home
 * currency at a rate QuickBooks does not give: `exchangeRate` is null.
 *
 * @param currencyCode - The bill's own currency.
 * @returns The lines as QuickBooks debits them, the total with tax, and the
 * tax QuickBooks books outside the lines.
 */
export function readQboHeldBill(
  remote: Qbo.Bill,
  currencyCode: string
): {
  exchangeRate: number | null;
  total: number;
  tax: number;
  lines: BillCodingLine[];
} {
  const lines = remote.Line.map((line) => ({
    accountId: line.AccountBasedExpenseLineDetail?.AccountRef?.value ?? null,
    accountName: line.AccountBasedExpenseLineDetail?.AccountRef?.name ?? null,
    amount: line.Amount
  }));
  const lineTotal = lines.reduce((sum, line) => sum + line.amount, 0);
  const total =
    remote.TotalAmt ??
    lineTotal +
      (remote.GlobalTaxCalculation === "TaxExcluded"
        ? (remote.TxnTaxDetail?.TotalTax ?? 0)
        : 0);
  const rate = remote.ExchangeRate;
  const inBillCurrency =
    rate !== undefined &&
    (remote.CurrencyRef?.value ?? currencyCode) === currencyCode;
  return {
    exchangeRate: inBillCurrency ? rate : null,
    total,
    tax: total - lineTotal,
    lines
  };
}

/**
 * Account refs that also resolve the accounts only QuickBooks knows, which an
 * adjustment's lines name with `remoteAccountKey`.
 */
export function withRemoteAccountRefs(
  refs: ReadonlyMap<string, Qbo.Ref>,
  lines: readonly Accounting.JournalEntryLine[]
): Map<string, Qbo.Ref> {
  const all = new Map(refs);
  for (const { accountId } of lines) {
    const remoteId = readRemoteAccountKey(accountId);
    if (accountId && remoteId) all.set(accountId, { value: remoteId });
  }
  return all;
}

function waitsForBill(bill: ExternalBill, message: string) {
  return new JournalEntrySyncError({
    errorCode: "DEPENDENCY_FAILED",
    message,
    warning: true,
    metadata: { invoiceId: bill.readableId }
  });
}

/** A person enters the adjustment: Carbon cannot tell what it is. */
function unknownDifference(bill: ExternalBill, reason: string) {
  return new JournalEntrySyncError({
    errorCode: "UNMAPPED_ACCOUNTS",
    message: `${reason}, so the difference from Carbon's posting is not known. Enter the adjustment in QuickBooks Online.`,
    warning: true,
    metadata: { invoiceId: bill.readableId }
  });
}
