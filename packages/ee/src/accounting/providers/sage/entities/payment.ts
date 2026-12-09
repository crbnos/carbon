// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { datetime } from "@carbon/utils/datetime";
import type { NormalizedPayment } from "../../../core/payment-application";
import {
  PAYMENT_TARGET_LABELS,
  type PaymentPushContext,
  PaymentSyncerBase
} from "../../../core/payment-syncer";
import {
  JournalEntrySyncError,
  toPostingDateString
} from "../../../core/posting";
import { EMPLOYEE_VENDOR_ENTITY_TYPE } from "../../../core/reimbursement-source";
import type { ShouldSyncContext } from "../../../core/types";
import {
  getSageBillPaymentSyncEntityId,
  getSagePaymentSyncEntityId,
  parseSagePaymentSyncEntityId,
  parseSageTimestamp,
  type Sage
} from "../models";
import type { SageAccountingProvider } from "../provider";
import {
  loadSageAccountIdsById,
  loadSageCompanyBaseCurrency,
  loadSageCurrencyDecimalPlaces,
  toSageAmount
} from "./shared";

/**
 * Normalize a Sage `/contact_payments` record + composite entity id into
 * Carbon's family-agnostic `NormalizedPayment`.
 */
export function normalizeSagePayment(
  remote: Sage.ContactPayment,
  entityId: string
): NormalizedPayment {
  const parsed = parseSagePaymentSyncEntityId(entityId);
  if (!parsed) {
    throw new Error(
      `Invalid Sage payment sync entity id "${entityId}" — expected "<invoiceId>:<paymentId>" or "bill:<billId>:<paymentId>"`
    );
  }

  const allocation = (remote.allocated_artefacts ?? []).find(
    (entry) => entry.artefact?.id === parsed.documentRemoteId
  );
  const amount = Number(allocation?.amount ?? remote.total_amount ?? 0);
  const paidDate = toPostingDateString(
    remote.date ??
      remote.updated_at ??
      remote.created_at ??
      datetime.timestamp()
  );

  return {
    family: parsed.family,
    documentRemoteId: parsed.documentRemoteId,
    paymentRemoteId: parsed.paymentRemoteId,
    amount,
    currencyCode: remote.currency?.id ?? null,
    exchangeRate:
      remote.exchange_rate != null ? Number(remote.exchange_rate) : null,
    paidDate,
    reference: remote.reference?.trim() || parsed.paymentRemoteId,
    status: "settled"
  };
}

/** Build a Sage `/contact_payments` write payload. Pure — exported for tests. */
export function buildSageContactPaymentPayload(args: {
  family: "ar" | "ap";
  contactId: string;
  bankAccountId: string;
  paymentMethodId: string;
  documentRemoteId: string;
  amount: number;
  decimalPlaces: number;
  paidDate: string;
  reference: string | null;
  currencyCode?: string;
  baseCurrencyCode?: string;
}): Sage.ContactPaymentPayload {
  const rounded = toSageAmount(args.amount, args.decimalPlaces);
  const isForeign =
    args.currencyCode &&
    args.baseCurrencyCode &&
    args.currencyCode !== args.baseCurrencyCode;

  return {
    transaction_type_id:
      args.family === "ar" ? "CUSTOMER_RECEIPT" : "VENDOR_PAYMENT",
    contact_id: args.contactId,
    bank_account_id: args.bankAccountId,
    payment_method_id: args.paymentMethodId,
    date: args.paidDate,
    total_amount: rounded,
    ...(args.reference ? { reference: args.reference } : {}),
    ...(isForeign ? { currency_id: args.currencyCode } : {}),
    allocated_artefacts: [
      {
        artefact_id: args.documentRemoteId,
        amount: rounded
      }
    ]
  };
}

export class SagePaymentSyncer extends PaymentSyncerBase<Sage.ContactPayment> {
  protected override supportsPaymentPush = true;
  protected override supportsPaymentVoidPush = true;

  private accountIdsPromise?: Promise<Map<string, string>>;
  private baseCurrencyPromise?: Promise<string>;
  private bankAccountsPromise?: Promise<Sage.BankAccount[]>;
  private paymentMethodsPromise?: Promise<Sage.PaymentMethod[]>;
  private currencyDecimals = new Map<string, Promise<number>>();

  private get sageProvider(): SageAccountingProvider {
    return this.provider as SageAccountingProvider;
  }

  private getAccountIds(): Promise<Map<string, string>> {
    this.accountIdsPromise ??= loadSageAccountIdsById(this.database, {
      companyId: this.companyId,
      integration: this.provider.id
    });
    return this.accountIdsPromise;
  }

  private getBaseCurrency(): Promise<string> {
    this.baseCurrencyPromise ??= loadSageCompanyBaseCurrency(
      this.database,
      this.companyId
    );
    return this.baseCurrencyPromise;
  }

  private getCurrencyDecimals(currencyCode: string): Promise<number> {
    let pending = this.currencyDecimals.get(currencyCode);
    if (!pending) {
      pending = loadSageCurrencyDecimalPlaces(this.database, {
        companyId: this.companyId,
        currencyCode
      });
      this.currencyDecimals.set(currencyCode, pending);
    }
    return pending;
  }

  private getBankAccounts(): Promise<Sage.BankAccount[]> {
    this.bankAccountsPromise ??= this.sageProvider.listBankAccounts();
    return this.bankAccountsPromise;
  }

  private getPaymentMethods(): Promise<Sage.PaymentMethod[]> {
    this.paymentMethodsPromise ??= this.sageProvider.listPaymentMethods();
    return this.paymentMethodsPromise;
  }

  protected async fetchRemote(
    entityId: string
  ): Promise<Sage.ContactPayment | null> {
    const parsed = parseSagePaymentSyncEntityId(entityId);
    if (!parsed) return null;
    return this.sageProvider.getContactPayment(parsed.paymentRemoteId);
  }

  protected async fetchRemoteBatch(
    ids: string[]
  ): Promise<Map<string, Sage.ContactPayment>> {
    const result = new Map<string, Sage.ContactPayment>();
    const cache = new Map<string, Sage.ContactPayment | null>();

    for (const entityId of ids) {
      const parsed = parseSagePaymentSyncEntityId(entityId);
      if (!parsed) continue;
      if (!cache.has(parsed.paymentRemoteId)) {
        cache.set(
          parsed.paymentRemoteId,
          await this.sageProvider.getContactPayment(parsed.paymentRemoteId)
        );
      }
      const payment = cache.get(parsed.paymentRemoteId);
      if (payment) result.set(entityId, payment);
    }

    return result;
  }

  protected getRemoteUpdatedAt(remote: Sage.ContactPayment): Date | null {
    return parseSageTimestamp(remote.updated_at ?? remote.created_at);
  }

  protected override async shouldSync(
    context: ShouldSyncContext<Sage.ContactPayment, Sage.ContactPayment>
  ): Promise<boolean | string> {
    const parsed = parseSagePaymentSyncEntityId(context.entityId);
    if (!parsed) return `Malformed Sage payment id ${context.entityId}`;

    if (!(await this.isPaymentSyncbackEnabled(parsed.family))) {
      return `payment sync-back is disabled: the ${parsed.family} family is not in documents mode`;
    }

    const mappedDocId = await this.mappingService.getEntityId(
      this.provider.id,
      parsed.documentRemoteId,
      parsed.family === "ar" ? "invoice" : "bill"
    );
    if (!mappedDocId) {
      return `Sage ${parsed.family === "ar" ? "invoice" : "bill"} ${parsed.documentRemoteId} has no Carbon mapping`;
    }

    return true;
  }

  protected mapToNormalized(
    remote: Sage.ContactPayment,
    entityId: string
  ): NormalizedPayment {
    return normalizeSagePayment(remote, entityId);
  }

  protected override async voidRemotePayment(
    compositeId: string
  ): Promise<void> {
    const parsed = parseSagePaymentSyncEntityId(compositeId);
    if (!parsed) {
      throw new Error(`Invalid Sage payment composite id "${compositeId}"`);
    }
    await this.sageProvider.deleteContactPayment(parsed.paymentRemoteId);
  }

  private async resolveContactRemoteId(
    context: PaymentPushContext
  ): Promise<string> {
    if (context.family === "ar") {
      const inv = await this.database
        .selectFrom("salesInvoice")
        .select("customerId")
        .where("id", "=", context.targetDocumentId)
        .where("companyId", "=", this.companyId)
        .executeTakeFirst();
      const id = inv?.customerId
        ? await this.mappingService.getExternalId(
            "customer",
            inv.customerId,
            this.provider.id
          )
        : null;
      if (id) return id;
    } else if (context.targetEntityType === "reimbursement") {
      const reimbursement = await this.database
        .selectFrom("reimbursement")
        .select("employeeId")
        .where("id", "=", context.targetDocumentId)
        .where("companyId", "=", this.companyId)
        .executeTakeFirst();
      const id = reimbursement?.employeeId
        ? await this.mappingService.getExternalId(
            EMPLOYEE_VENDOR_ENTITY_TYPE,
            reimbursement.employeeId,
            this.provider.id
          )
        : null;
      if (id) return id;
    } else {
      const bill = await this.database
        .selectFrom("purchaseInvoice")
        .select("supplierId")
        .where("id", "=", context.targetDocumentId)
        .where("companyId", "=", this.companyId)
        .executeTakeFirst();
      const id = bill?.supplierId
        ? await this.mappingService.getExternalId(
            "vendor",
            bill.supplierId,
            this.provider.id
          )
        : null;
      if (id) return id;
    }
    throw new JournalEntrySyncError({
      errorCode: "UNSYNCED_DOCUMENT",
      warning: true,
      message: `The settled ${PAYMENT_TARGET_LABELS[context.targetEntityType]}'s contact has not synced to Sage yet`,
      metadata: { targetDocumentId: context.targetDocumentId }
    });
  }

  protected override async pushRemotePayment(
    context: PaymentPushContext
  ): Promise<{ remoteId: string; compositeEntityId: string }> {
    const documentLabel = PAYMENT_TARGET_LABELS[context.targetEntityType];
    const documentRemoteId = await this.mappingService.getExternalId(
      context.targetEntityType,
      context.targetDocumentId,
      this.provider.id
    );
    if (!documentRemoteId) {
      throw new JournalEntrySyncError({
        errorCode: "UNSYNCED_DOCUMENT",
        warning: true,
        message: `The settled ${documentLabel} has not synced to Sage yet — sync it, then retry the payment`,
        metadata: { targetDocumentId: context.targetDocumentId }
      });
    }

    const [
      accountIds,
      bankAccounts,
      paymentMethods,
      contactId,
      decimalPlaces,
      baseCurrencyCode
    ] = await Promise.all([
      this.getAccountIds(),
      this.getBankAccounts(),
      this.getPaymentMethods(),
      this.resolveContactRemoteId(context),
      this.getCurrencyDecimals(context.currencyCode),
      this.getBaseCurrency()
    ]);

    const mappedLedgerAccountId = accountIds.get(context.bankAccountId);
    const bankAccount = mappedLedgerAccountId
      ? bankAccounts.find(
          (b) =>
            b.ledger_account?.id === mappedLedgerAccountId ||
            b.id === mappedLedgerAccountId
        )
      : undefined;

    if (!bankAccount) {
      throw new JournalEntrySyncError({
        errorCode: "UNMAPPED_ACCOUNTS",
        warning: true,
        message:
          "The payment's bank/cash account is not mapped to a Sage bank account — map it on the integration settings page, then retry",
        metadata: { bankAccountId: context.bankAccountId }
      });
    }

    const paymentMethod =
      paymentMethods.find((m) => m.id === "ELECTRONIC") ?? paymentMethods[0];
    if (!paymentMethod) {
      throw new Error("No payment methods available in Sage Accounting");
    }

    const payload = buildSageContactPaymentPayload({
      family: context.family,
      contactId,
      bankAccountId: bankAccount.id,
      paymentMethodId: paymentMethod.id,
      documentRemoteId,
      amount: context.amount,
      decimalPlaces,
      paidDate: context.paidDate,
      reference: context.reference,
      currencyCode: context.currencyCode,
      baseCurrencyCode
    });

    const created = await this.sageProvider.createContactPayment(
      payload,
      this.createKey(`${context.carbonPaymentId}:${context.targetDocumentId}`)
    );

    const compositeEntityId =
      context.family === "ar"
        ? getSagePaymentSyncEntityId(documentRemoteId, created.id)
        : getSageBillPaymentSyncEntityId(documentRemoteId, created.id);

    return { remoteId: created.id, compositeEntityId };
  }
}
