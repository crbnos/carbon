// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import type { Database } from "@carbon/database";
import type { Kysely, KyselyDatabase, KyselyTx } from "@carbon/database/client";
import { deriveRate, round } from "@carbon/database/precision";
import { datetime } from "@carbon/utils/datetime";
import { MEMO_INCREASER_SKIP_REASON } from "../../../core/models";
import {
  JournalEntrySyncError,
  toPostingDateString
} from "../../../core/posting";
import {
  resolveProviderTaxRate,
  sendsProviderNoTax
} from "../../../core/provider-tax";
import { SyncFactory } from "../../../core/sync";
import type { TaxDirection } from "../../../core/tax-mapping";
import type { ShouldSyncContext } from "../../../core/types";
import { parseSageTimestamp, type Sage } from "../models";
import {
  SageTransactionSyncer,
  type SageTaxContext,
  toSageAmount
} from "./shared";

export type SageMemoSource = {
  id: string;
  companyId: string;
  memoId: string;
  direction: Database["public"]["Enums"]["memoDirection"];
  status: Database["public"]["Enums"]["memoStatus"];
  customerId: string | null;
  supplierId: string | null;
  memoDate: string;
  postingDate: string | null;
  currencyCode: string;
  baseCurrencyCode: string;
  decimalPlaces: number;
  exchangeRate: number;
  amount: number;
  taxAmount: number;
  taxCodeId: string | null;
  reasonAccount: string | null;
  reference: string | null;
  notes: string | null;
  updatedAt: string;
};

type SageMemoWire = {
  remote?: Sage.SalesCreditNote | Sage.PurchaseCreditNote;
  payload?: Sage.SalesCreditNotePayload | Sage.PurchaseCreditNotePayload;
};

export function isSageBalanceDecreasingMemo(
  memo: Pick<SageMemoSource, "customerId" | "direction">
): boolean {
  return memo.customerId
    ? memo.direction === "Credit"
    : memo.direction === "Debit";
}

/** Batch-load Carbon `memo` headers with company currency precision. */
export async function loadSageMemoSources(
  database: Kysely<KyselyDatabase>,
  args: { companyId: string; ids: string[]; party: "customer" | "supplier" }
): Promise<Map<string, SageMemoSource>> {
  if (args.ids.length === 0) return new Map();

  const rows = await database
    .selectFrom("memo")
    .innerJoin("company", "company.id", "memo.companyId")
    .leftJoin("currency", (join) =>
      join
        .onRef("currency.code", "=", "memo.currencyCode")
        .onRef("currency.companyGroupId", "=", "company.companyGroupId")
    )
    .select([
      "memo.id",
      "memo.companyId",
      "memo.memoId",
      "memo.direction",
      "memo.status",
      "memo.customerId",
      "memo.supplierId",
      "memo.memoDate",
      "memo.postingDate",
      "memo.currencyCode",
      "company.baseCurrencyCode",
      "currency.decimalPlaces",
      "memo.exchangeRate",
      "memo.amount",
      "memo.taxAmount",
      "memo.taxCodeId",
      "memo.reasonAccount",
      "memo.reference",
      "memo.notes",
      "memo.postedAt",
      "memo.createdAt",
      "memo.updatedAt"
    ])
    .where("memo.id", "in", args.ids)
    .where("memo.companyId", "=", args.companyId)
    .where(
      args.party === "customer" ? "memo.customerId" : "memo.supplierId",
      "is not",
      null
    )
    .execute();

  const now = datetime.timestamp();
  const result = new Map<string, SageMemoSource>();
  for (const row of rows) {
    if (row.decimalPlaces == null) {
      throw new Error(
        `Currency precision for ${row.currencyCode} is required to serialize memo ${row.memoId}`
      );
    }
    result.set(row.id, {
      id: row.id,
      companyId: row.companyId,
      memoId: row.memoId,
      direction: row.direction,
      status: row.status,
      customerId: row.customerId ?? null,
      supplierId: row.supplierId ?? null,
      memoDate: toPostingDateString(row.memoDate),
      postingDate: row.postingDate
        ? toPostingDateString(row.postingDate)
        : null,
      currencyCode: row.currencyCode,
      baseCurrencyCode: row.baseCurrencyCode ?? "USD",
      decimalPlaces: row.decimalPlaces,
      exchangeRate: Number(row.exchangeRate ?? 1),
      amount: Number(row.amount ?? 0),
      taxAmount: Number(row.taxAmount ?? 0),
      taxCodeId: row.taxCodeId ?? null,
      reasonAccount: row.reasonAccount ?? null,
      reference: row.reference ?? null,
      notes: row.notes ?? null,
      updatedAt: row.updatedAt ?? row.postedAt ?? row.createdAt ?? now
    });
  }
  return result;
}

/**
 * Pure mapper from a Carbon balance-decreasing memo -> Sage sales or purchase
 * credit note payload.
 */
export function mapMemoToSageCreditNote(args: {
  memo: SageMemoSource;
  contactId: string;
  reasonLedgerAccountId: string;
  taxDirection: TaxDirection;
  tax: SageTaxContext;
}): Sage.SalesCreditNotePayload | Sage.PurchaseCreditNotePayload {
  const { memo, taxDirection, tax } = args;
  const date = memo.postingDate ?? memo.memoDate;
  const netAmount = round(memo.amount - memo.taxAmount, memo.decimalPlaces);
  const taxPercent =
    netAmount !== 0 ? deriveRate(memo.taxAmount, netAmount) : 0;
  const noTax = sendsProviderNoTax(
    {
      taxCodeId: memo.taxCodeId,
      taxPercent,
      taxAmount: memo.taxAmount
    },
    taxDirection,
    tax.facts
  );

  const resolvedTax = noTax
    ? null
    : resolveProviderTaxRate({
        documentId: memo.memoId,
        direction: taxDirection,
        taxCodeId: memo.taxCodeId,
        taxPercent,
        netAmount,
        taxAmount: memo.taxAmount,
        decimalPlaces: memo.decimalPlaces,
        mappings: tax.mappings,
        options: tax.options,
        noTaxCodeFallback: tax.facts.noTaxCodeFallback.has(taxDirection),
        taxCodeNames: tax.facts.taxCodeNames
      });

  const zeroTaxRateId =
    noTax && tax.options.length > 0
      ? tax.options.find((o) => o.direction === taxDirection && o.rate === 0)
          ?.id
      : undefined;
  const taxRateId = resolvedTax?.externalId ?? zeroTaxRateId;
  const isForeign = memo.currencyCode !== memo.baseCurrencyCode;

  const line: Sage.CreditNoteLinePayload = {
    description: (memo.notes || memo.reference || memo.memoId).slice(0, 255),
    ledger_account_id: args.reasonLedgerAccountId,
    quantity: 1,
    unit_price: toSageAmount(
      noTax ? memo.amount : netAmount,
      memo.decimalPlaces
    ),
    ...(taxRateId ? { tax_rate_id: taxRateId } : {}),
    ...(resolvedTax
      ? { tax_amount: toSageAmount(memo.taxAmount, memo.decimalPlaces) }
      : {})
  };

  const base = {
    contact_id: args.contactId,
    date,
    reference: memo.memoId,
    ...(memo.notes ? { notes: memo.notes } : {}),
    ...(isForeign
      ? {
          currency_id: memo.currencyCode,
          exchange_rate: memo.exchangeRate
        }
      : {}),
    credit_note_lines: [line]
  };

  if (taxDirection === "sales") {
    return {
      ...base,
      ...(memo.reference ? { contact_reference: memo.reference } : {})
    };
  }
  return {
    ...base,
    ...(memo.reference ? { vendor_reference: memo.reference } : {})
  };
}

/** Shared base for Sage AR (`/sales_credit_notes`) and AP (`/purchase_credit_notes`). */
export abstract class SageMemoSyncerBase extends SageTransactionSyncer<
  SageMemoSource,
  SageMemoWire
> {
  protected abstract readonly party: "customer" | "supplier";
  protected abstract readonly taxDirection: TaxDirection;

  protected override isVoided(local: SageMemoSource): boolean {
    return local.status === "Voided";
  }

  protected override async deleteRemote(remoteId: string): Promise<void> {
    if (this.party === "customer") {
      await this.sageProvider.voidSalesCreditNote(remoteId);
    } else {
      await this.sageProvider.voidPurchaseCreditNote(remoteId);
    }
  }

  protected async fetchLocal(id: string): Promise<SageMemoSource | null> {
    return (await this.fetchLocalBatch([id])).get(id) ?? null;
  }

  protected async fetchLocalBatch(
    ids: string[]
  ): Promise<Map<string, SageMemoSource>> {
    return loadSageMemoSources(this.database, {
      companyId: this.companyId,
      ids,
      party: this.party
    });
  }

  protected async fetchRemote(id: string): Promise<SageMemoWire | null> {
    const remote =
      this.party === "customer"
        ? await this.sageProvider.getSalesCreditNote(id)
        : await this.sageProvider.getPurchaseCreditNote(id);
    return remote ? { remote } : null;
  }

  protected override async shouldSync(
    context: ShouldSyncContext<SageMemoSource, SageMemoWire>
  ): Promise<boolean | string> {
    if (context.direction === "pull") {
      return `${this.entityLabel}s are push-only for Sage Accounting`;
    }
    const local = context.localEntity;
    if (!local) return `${this.entityLabel} could not be loaded`;
    if (local.status !== "Posted") {
      return `Memo must be posted before syncing (current status: ${local.status})`;
    }
    if (!isSageBalanceDecreasingMemo(local)) {
      return `${MEMO_INCREASER_SKIP_REASON} (memo ${local.memoId} is a ${this.party} ${local.direction} memo)`;
    }
    return true;
  }

  private async ensurePartyRemoteId(partyId: string): Promise<string> {
    const entityType = this.party === "customer" ? "customer" : "vendor";
    const existing = await this.mappingService.getExternalId(
      entityType,
      partyId,
      this.provider.id
    );
    if (existing) return existing;

    const syncer = SyncFactory.getSyncer({
      ...this.context,
      entityType,
      config: this.provider.getSyncConfig(entityType)
    });
    const pushed = await syncer.pushToAccounting(partyId);
    if (pushed.status === "success" && pushed.remoteId) {
      return pushed.remoteId;
    }
    throw new Error(
      `Failed to sync ${this.party} ${partyId} to Sage before pushing memo: ${String(
        pushed.error ?? "unknown error"
      )}`
    );
  }

  protected async mapToRemote(local: SageMemoSource): Promise<SageMemoWire> {
    const partyId =
      this.party === "customer" ? local.customerId : local.supplierId;
    if (!partyId) {
      throw new Error(`Memo ${local.memoId} has no ${this.party}`);
    }

    const [contactId, accountIds, tax] = await Promise.all([
      this.ensurePartyRemoteId(partyId),
      this.getAccountIdsById(),
      this.getTaxContext()
    ]);

    const reasonLedgerAccountId = local.reasonAccount
      ? accountIds.get(local.reasonAccount)
      : undefined;
    if (!reasonLedgerAccountId) {
      throw new JournalEntrySyncError({
        errorCode: "UNMAPPED_ACCOUNTS",
        warning: true,
        message: `Cannot sync memo ${local.memoId}: reason account has no Sage ledger account mapping`,
        metadata: {
          memoId: local.id,
          unmappedAccountIds: local.reasonAccount ? [local.reasonAccount] : []
        }
      });
    }

    return {
      payload: mapMemoToSageCreditNote({
        memo: local,
        contactId,
        reasonLedgerAccountId,
        taxDirection: this.taxDirection,
        tax
      })
    };
  }

  protected async mapToLocal(): Promise<Partial<SageMemoSource>> {
    throw new Error(`${this.entityLabel}s are push-only for Sage Accounting`);
  }

  protected getRemoteUpdatedAt(wire: SageMemoWire): Date | null {
    return parseSageTimestamp(wire.remote?.updated_at);
  }

  protected async upsertLocal(
    _tx: KyselyTx,
    _data: Partial<SageMemoSource>,
    _remoteId: string
  ): Promise<string> {
    throw new Error(`${this.entityLabel}s are push-only for Sage Accounting`);
  }

  protected async upsertRemote(
    wire: SageMemoWire,
    localId: string
  ): Promise<string> {
    if (this.party === "customer") {
      const created = await this.sageProvider.createSalesCreditNote(
        wire.payload as Sage.SalesCreditNotePayload,
        this.createKey(localId)
      );
      return created.id;
    }
    const created = await this.sageProvider.createPurchaseCreditNote(
      wire.payload as Sage.PurchaseCreditNotePayload,
      this.createKey(localId)
    );
    return created.id;
  }
}

export class SageCreditMemoSyncer extends SageMemoSyncerBase {
  protected readonly entityLabel = "Credit memo";
  protected readonly party = "customer" as const;
  protected readonly taxDirection = "sales" as const;
}
