// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import type { KyselyTx } from "@carbon/database/client";
import { createMappingService } from "../../../core/external-mapping";
import { toPostingDateString } from "../../../core/posting";
import {
  EMPLOYEE_VENDOR_ENTITY_TYPE,
  employeeVendorName,
  loadReimbursementSources,
  type ReimbursementSource,
  resolveReimbursementSyncGate,
  validateReimbursementAccountMapping
} from "../../../core/reimbursement-source";
import type { ShouldSyncContext } from "../../../core/types";
import { withTriggersDisabled } from "../../../core/utils";
import { parseSageTimestamp, type Sage } from "../models";
import { SageTransactionSyncer, toSageAmount } from "./shared";

type SageReimbursementWire = {
  remote?: Sage.PurchaseInvoice;
  payload?: Sage.PurchaseInvoicePayload;
};

/**
 * Pure mapper from a Carbon employee `ReimbursementSource` -> Sage
 * `/purchase_invoices` payload against an employee `VENDOR` contact.
 */
export function mapReimbursementToSagePurchaseInvoice(args: {
  reimbursement: ReimbursementSource;
  contactId: string;
  accountIdsById: ReadonlyMap<string, string>;
  zeroPurchaseTaxRateId?: string;
}): Sage.PurchaseInvoicePayload {
  const { reimbursement, accountIdsById, zeroPurchaseTaxRateId } = args;

  validateReimbursementAccountMapping({
    reimbursement,
    lines: reimbursement.lines,
    payableAccountId: reimbursement.payableAccountId,
    accountsById: accountIdsById,
    providerName: "Sage Accounting",
    // Sage purchase invoices post to the org's system AP control account.
    requirePayableAccount: false
  });

  const date = toPostingDateString(
    reimbursement.postingDate ?? reimbursement.reimbursementDate
  );
  const isForeign =
    reimbursement.currencyCode !== reimbursement.baseCurrencyCode;

  return {
    contact_id: args.contactId,
    date,
    due_date: date,
    reference: reimbursement.reimbursementId,
    ...(reimbursement.reference
      ? { vendor_reference: reimbursement.reference }
      : {}),
    ...(reimbursement.notes ? { notes: reimbursement.notes } : {}),
    ...(isForeign
      ? {
          currency_id: reimbursement.currencyCode,
          exchange_rate: reimbursement.exchangeRate
        }
      : {}),
    invoice_lines: reimbursement.lines.map((line) => ({
      description: (
        line.description ||
        reimbursement.notes ||
        reimbursement.reimbursementId
      ).slice(0, 255),
      ledger_account_id: accountIdsById.get(line.accountId)!,
      quantity: 1,
      unit_price: toSageAmount(line.amount, reimbursement.decimalPlaces),
      ...(zeroPurchaseTaxRateId ? { tax_rate_id: zeroPurchaseTaxRateId } : {})
    }))
  };
}

/**
 * SageReimbursementSyncer — Carbon employee reimbursements -> Sage
 * `/purchase_invoices` against a provider-only employee `VENDOR` contact
 * (mapped under `employeeVendor`, never creating a Carbon `supplier`).
 */
export class SageReimbursementSyncer extends SageTransactionSyncer<
  ReimbursementSource,
  SageReimbursementWire
> {
  protected readonly entityLabel = "Reimbursement";

  protected override isVoided(local: ReimbursementSource): boolean {
    return local.status === "Voided";
  }

  protected override async deleteRemote(remoteId: string): Promise<void> {
    await this.sageProvider.voidPurchaseInvoice(
      remoteId,
      "Reimbursement voided in Carbon"
    );
  }

  protected async fetchLocal(id: string): Promise<ReimbursementSource | null> {
    return (await this.fetchLocalBatch([id])).get(id) ?? null;
  }

  protected async fetchLocalBatch(
    ids: string[]
  ): Promise<Map<string, ReimbursementSource>> {
    return loadReimbursementSources(this.database, {
      ids,
      companyId: this.companyId,
      integration: this.provider.id
    });
  }

  protected async fetchRemote(
    id: string
  ): Promise<SageReimbursementWire | null> {
    const remote = await this.sageProvider.getPurchaseInvoice(id);
    return remote ? { remote } : null;
  }

  protected override async shouldSync(
    context: ShouldSyncContext<ReimbursementSource, SageReimbursementWire>
  ): Promise<boolean | string> {
    if (context.direction === "pull") {
      return "Reimbursements are push-only for Sage Accounting";
    }
    if (!context.localEntity) return "Reimbursement could not be loaded";
    return resolveReimbursementSyncGate(context.localEntity);
  }

  private async ensureEmployeeVendorRemoteId(
    local: ReimbursementSource
  ): Promise<string> {
    if (local.employeeVendorExternalId) return local.employeeVendorExternalId;

    const existing = await this.mappingService.getExternalId(
      EMPLOYEE_VENDOR_ENTITY_TYPE,
      local.employeeId,
      this.provider.id
    );
    if (existing) return existing;

    const name = employeeVendorName(local.employee);
    const created = await this.sageProvider.createContact({
      name,
      contact_type_ids: ["VENDOR"],
      ...(local.employee.email
        ? {
            main_contact_person: {
              name,
              email: local.employee.email
            }
          }
        : {})
    });

    await withTriggersDisabled(this.database, async (tx) => {
      await createMappingService(tx, this.companyId).link(
        EMPLOYEE_VENDOR_ENTITY_TYPE,
        local.employeeId,
        this.provider.id,
        created.id
      );
    });

    return created.id;
  }

  protected async mapToRemote(
    local: ReimbursementSource
  ): Promise<SageReimbursementWire> {
    const [contactId, accountIdsById, tax] = await Promise.all([
      this.ensureEmployeeVendorRemoteId(local),
      this.getAccountIdsById(),
      this.getTaxContext()
    ]);

    const zeroPurchaseTaxRateId = tax.options.find(
      (o) => o.direction === "purchase" && o.rate === 0
    )?.id;

    return {
      payload: mapReimbursementToSagePurchaseInvoice({
        reimbursement: local,
        contactId,
        accountIdsById,
        zeroPurchaseTaxRateId
      })
    };
  }

  protected async mapToLocal(): Promise<Partial<ReimbursementSource>> {
    throw new Error("Reimbursements are push-only for Sage Accounting");
  }

  protected getRemoteUpdatedAt(wire: SageReimbursementWire): Date | null {
    return parseSageTimestamp(wire.remote?.updated_at);
  }

  protected async upsertLocal(
    _tx: KyselyTx,
    _data: Partial<ReimbursementSource>,
    _remoteId: string
  ): Promise<string> {
    throw new Error("Reimbursements are push-only for Sage Accounting");
  }

  protected async upsertRemote(
    wire: SageReimbursementWire,
    localId: string
  ): Promise<string> {
    const created = await this.sageProvider.createPurchaseInvoice(
      wire.payload!,
      this.createKey(localId)
    );
    return created.id;
  }
}
