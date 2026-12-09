// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import type { KyselyTx } from "@carbon/database/client";
import { round } from "@carbon/database/precision";
import {
  type CardChargeSource,
  chargeLineDescription,
  loadCardChargeSources,
  validateChargeAccountMapping
} from "../../../core/card-charge-source";
import {
  type ChargeCostingResult,
  loadChargeCostingLines,
  toTransactionCurrencyLines
} from "../../../core/document-costing";
import {
  CHARGE_CREDIT_PROVIDERS,
  JournalEntrySyncError,
  toPostingDateString
} from "../../../core/posting";
import { SyncFactory } from "../../../core/sync";
import type { ShouldSyncContext } from "../../../core/types";
import { parseSageTimestamp, type Sage } from "../models";
import { SageTransactionSyncer, toSageAmount } from "./shared";

type SageChargeWire = {
  remote?: Sage.OtherPayment;
  payload?: Sage.OtherPaymentPayload;
};

export type SageChargeCosting = Pick<
  ChargeCostingResult,
  | "lines"
  | "documentTotal"
  | "decimalPlaces"
  | "postingDate"
  | "transactionDate"
  | "exchangeRate"
  | "cardAccountId"
>;

/**
 * Pure mapper from a Carbon card charge/refund + posted costing lines -> Sage
 * `/other_payments` (`OTHER_PAYMENT` for Charge, `OTHER_RECEIPT` for Credit).
 */
export function mapChargeToSageOtherPayment(args: {
  charge: CardChargeSource;
  costing: SageChargeCosting;
  vendorRemoteId: string;
  bankAccountId: string;
  accountIdsById: ReadonlyMap<string, string>;
  paymentMethodId?: string;
  zeroTaxRateId?: string;
}): Sage.OtherPaymentPayload {
  const { charge, costing, accountIdsById, zeroTaxRateId } = args;

  validateChargeAccountMapping({
    charge,
    costing,
    accountsById: accountIdsById,
    providerName: "Sage Accounting"
  });

  const isCredit = charge.type === "Credit";
  const transactionLines = toTransactionCurrencyLines(costing.lines, costing);
  const paymentLines: Sage.OtherPaymentLinePayload[] = transactionLines.map(
    (line) => {
      const amount = toSageAmount(
        isCredit ? -line.amount : line.amount,
        costing.decimalPlaces
      );
      const details = chargeLineDescription(charge, line);
      return {
        ledger_account_id: accountIdsById.get(line.accountId!)!,
        ...(details ? { details: details.slice(0, 255) } : {}),
        net_amount: amount,
        ...(zeroTaxRateId ? { tax_rate_id: zeroTaxRateId } : {}),
        total_amount: amount
      };
    }
  );

  const totalAmount = round(
    paymentLines.reduce((sum, line) => sum + line.total_amount, 0),
    costing.decimalPlaces
  );

  return {
    transaction_type_id:
      charge.type === "Credit" ? "OTHER_RECEIPT" : "OTHER_PAYMENT",
    bank_account_id: args.bankAccountId,
    contact_id: args.vendorRemoteId,
    ...(args.paymentMethodId
      ? { payment_method_id: args.paymentMethodId }
      : {}),
    date: toPostingDateString(costing.transactionDate ?? costing.postingDate),
    reference: charge.chargeId,
    total_amount: totalAmount,
    payment_lines: paymentLines
  };
}

/**
 * SageChargeSyncer — Carbon card charges & refunds -> Sage `/other_payments`
 * (`OTHER_PAYMENT` / `OTHER_RECEIPT`). Mirrors `isDocBackedCharge`.
 */
export class SageChargeSyncer extends SageTransactionSyncer<
  CardChargeSource,
  SageChargeWire
> {
  protected readonly entityLabel = "Card charge";

  private bankAccountsPromise?: Promise<Sage.BankAccount[]>;
  private paymentMethodsPromise?: Promise<Sage.PaymentMethod[]>;

  protected override isVoided(local: CardChargeSource): boolean {
    return local.status === "Voided";
  }

  protected override async deleteRemote(remoteId: string): Promise<void> {
    await this.sageProvider.deleteOtherPayment(remoteId);
  }

  private getBankAccounts(): Promise<Sage.BankAccount[]> {
    this.bankAccountsPromise ??= this.sageProvider.listBankAccounts();
    return this.bankAccountsPromise;
  }

  private getPaymentMethods(): Promise<Sage.PaymentMethod[]> {
    this.paymentMethodsPromise ??= this.sageProvider.listPaymentMethods();
    return this.paymentMethodsPromise;
  }

  protected async fetchLocal(id: string): Promise<CardChargeSource | null> {
    return (await this.fetchLocalBatch([id])).get(id) ?? null;
  }

  protected async fetchLocalBatch(
    ids: string[]
  ): Promise<Map<string, CardChargeSource>> {
    return loadCardChargeSources(this.database, {
      ids,
      companyId: this.companyId,
      integration: this.provider.id
    });
  }

  protected async fetchRemote(id: string): Promise<SageChargeWire | null> {
    const remote = await this.sageProvider.getOtherPayment(id);
    return remote ? { remote } : null;
  }

  protected override async shouldSync(
    context: ShouldSyncContext<CardChargeSource, SageChargeWire>
  ): Promise<boolean | string> {
    if (context.direction === "pull") {
      return "Card charges are push-only for Sage Accounting";
    }
    const local = context.localEntity;
    if (!local) return "Card charge could not be loaded";
    if (local.status !== "Posted") {
      return `Card charge must be posted before syncing (current status: ${local.status})`;
    }
    if (!local.supplierId) {
      return "Card charge has no merchant supplier — syncs as a journal entry";
    }
    if (local.type === "Charge") return true;
    if (
      local.type === "Credit" &&
      CHARGE_CREDIT_PROVIDERS.has(this.provider.id)
    ) {
      return true;
    }
    return `Charge type ${local.type} syncs as a journal entry`;
  }

  private async ensureVendorRemoteId(local: CardChargeSource): Promise<string> {
    if (local.supplierExternalId) return local.supplierExternalId;
    const existing = await this.mappingService.getExternalId(
      "vendor",
      local.supplierId!,
      this.provider.id
    );
    if (existing) return existing;

    const vendorSyncer = SyncFactory.getSyncer({
      ...this.context,
      entityType: "vendor",
      config: this.provider.getSyncConfig("vendor")
    });
    const pushed = await vendorSyncer.pushToAccounting(local.supplierId!);
    if (pushed.status === "success" && pushed.remoteId) {
      return pushed.remoteId;
    }
    throw new Error(
      `Failed to sync supplier ${local.supplierId} to Sage before pushing charge: ${String(
        pushed.error ?? "unknown error"
      )}`
    );
  }

  protected async mapToRemote(
    local: CardChargeSource
  ): Promise<SageChargeWire> {
    const [
      vendorRemoteId,
      costing,
      accountIdsById,
      bankAccounts,
      paymentMethods,
      tax
    ] = await Promise.all([
      this.ensureVendorRemoteId(local),
      loadChargeCostingLines(this.database, {
        companyId: this.companyId,
        chargeId: local.id
      }),
      this.getAccountIdsById(),
      this.getBankAccounts(),
      this.getPaymentMethods(),
      this.getTaxContext()
    ]);

    const mappedCardLedgerId = accountIdsById.get(costing.cardAccountId);
    const bankAccount = mappedCardLedgerId
      ? bankAccounts.find(
          (b) =>
            b.ledger_account?.id === mappedCardLedgerId ||
            b.id === mappedCardLedgerId
        )
      : undefined;

    if (!bankAccount) {
      throw new JournalEntrySyncError({
        errorCode: "UNMAPPED_ACCOUNTS",
        warning: true,
        message:
          "Cannot sync card charge: the card account is not mapped to a Sage bank/credit-card account. Map it under the integration's Accounts tab, then retry.",
        metadata: {
          chargeId: local.id,
          unmappedAccountIds: [costing.cardAccountId]
        }
      });
    }

    const paymentMethodId =
      paymentMethods.find((m) => m.id === "CREDIT_DEBIT")?.id ??
      paymentMethods.find((m) => m.id === "ELECTRONIC")?.id ??
      paymentMethods[0]?.id;
    const taxDir = local.type === "Credit" ? "sales" : "purchase";
    const zeroTaxRateId = tax.options.find(
      (o) => o.direction === taxDir && o.rate === 0
    )?.id;

    return {
      payload: mapChargeToSageOtherPayment({
        charge: local,
        costing,
        vendorRemoteId,
        bankAccountId: bankAccount.id,
        accountIdsById,
        paymentMethodId,
        zeroTaxRateId
      })
    };
  }

  protected async mapToLocal(): Promise<Partial<CardChargeSource>> {
    throw new Error("Card charges are push-only for Sage Accounting");
  }

  protected getRemoteUpdatedAt(wire: SageChargeWire): Date | null {
    return parseSageTimestamp(wire.remote?.updated_at);
  }

  protected async upsertLocal(
    _tx: KyselyTx,
    _data: Partial<CardChargeSource>,
    _remoteId: string
  ): Promise<string> {
    throw new Error("Card charges are push-only for Sage Accounting");
  }

  protected async upsertRemote(
    wire: SageChargeWire,
    localId: string
  ): Promise<string> {
    const created = await this.sageProvider.createOtherPayment(
      wire.payload!,
      this.createKey(localId)
    );
    return created.id;
  }
}
