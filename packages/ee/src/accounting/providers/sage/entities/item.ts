// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import type { KyselyTx } from "@carbon/database/client";
import { datetime } from "@carbon/utils/datetime";
import { JournalEntrySyncError } from "../../../core/posting";
import type { Accounting } from "../../../core/types";
import { parseSageTimestamp, type Sage } from "../models";
import {
  loadSageAccountIdsById,
  loadSageCompanyBaseCurrency,
  loadSageCurrencyDecimalPlaces,
  SageEntitySyncer,
  toSageAmount
} from "./shared";

type SageProductWire = {
  remote?: Sage.Product;
  payload?: Sage.ProductPayload;
};

/** Map a Carbon item onto a Sage `/products` write payload. */
export function mapItemToSageProduct(args: {
  item: Accounting.Item;
  salesLedgerAccountId: string;
  purchaseLedgerAccountId: string;
  decimalPlaces: number;
  salesPriceTypeId?: string;
}): Sage.ProductPayload {
  const { item, decimalPlaces, salesPriceTypeId } = args;
  return {
    description: (item.description || item.name || item.code).slice(0, 255),
    item_code: item.code,
    sales_ledger_account_id: args.salesLedgerAccountId,
    purchase_ledger_account_id: args.purchaseLedgerAccountId,
    ...(item.unitCost > 0
      ? { cost_price: toSageAmount(item.unitCost, decimalPlaces) }
      : {}),
    ...(salesPriceTypeId && item.unitSalePrice > 0
      ? {
          sales_prices: [
            {
              price: toSageAmount(item.unitSalePrice, decimalPlaces),
              price_includes_tax: false,
              product_sales_price_type_id: salesPriceTypeId
            }
          ]
        }
      : {})
  };
}

/**
 * SageItemSyncer — push-only Carbon items -> Sage non-stock `/products`.
 * Carbon owns inventory valuation, so items push as non-stock products rather
 * than `/stock_items`.
 */
export class SageItemSyncer extends SageEntitySyncer<
  Accounting.Item,
  SageProductWire
> {
  private accountIdsPromise?: Promise<Map<string, string>>;
  private defaultAccountsPromise?: Promise<{
    salesAccount: string | null;
    purchaseAccount: string | null;
  }>;
  private decimalPlacesPromise?: Promise<number>;
  private salesPriceTypeIdPromise?: Promise<string | undefined>;

  private getAccountIds(): Promise<Map<string, string>> {
    this.accountIdsPromise ??= loadSageAccountIdsById(this.database, {
      companyId: this.companyId,
      integration: this.provider.id
    });
    return this.accountIdsPromise;
  }

  private getDefaultAccounts() {
    this.defaultAccountsPromise ??= this.database
      .selectFrom("accountDefault")
      .select(["salesAccount", "costOfGoodsSoldAccount"])
      .where("companyId", "=", this.companyId)
      .executeTakeFirst()
      .then((row) => ({
        salesAccount: row?.salesAccount ?? null,
        purchaseAccount: row?.costOfGoodsSoldAccount ?? null
      }));
    return this.defaultAccountsPromise;
  }

  private getDecimalPlaces(): Promise<number> {
    this.decimalPlacesPromise ??= loadSageCompanyBaseCurrency(
      this.database,
      this.companyId
    ).then((currencyCode) =>
      loadSageCurrencyDecimalPlaces(this.database, {
        companyId: this.companyId,
        currencyCode
      })
    );
    return this.decimalPlacesPromise;
  }

  private getSalesPriceTypeId(): Promise<string | undefined> {
    this.salesPriceTypeIdPromise ??= this.sageProvider
      .listProductSalesPriceTypes()
      .then(
        (types) => types.find((t) => t.active !== false)?.id ?? types[0]?.id
      )
      .catch(() => undefined);
    return this.salesPriceTypeIdPromise;
  }

  protected async fetchLocal(id: string): Promise<Accounting.Item | null> {
    return (await this.fetchLocalBatch([id])).get(id) ?? null;
  }

  protected async fetchLocalBatch(
    ids: string[]
  ): Promise<Map<string, Accounting.Item>> {
    if (ids.length === 0) return new Map();

    const rows = await this.database
      .selectFrom("item")
      .leftJoin("itemCost", "itemCost.itemId", "item.id")
      .leftJoin("itemUnitSalePrice", "itemUnitSalePrice.itemId", "item.id")
      .select([
        "item.id",
        "item.readableId",
        "item.readableIdWithRevision",
        "item.name",
        "item.description",
        "item.companyId",
        "item.type",
        "item.unitOfMeasureCode",
        "item.replenishmentSystem",
        "item.itemTrackingType",
        "item.updatedAt",
        "itemCost.unitCost",
        "itemUnitSalePrice.unitSalePrice"
      ])
      .where("item.id", "in", ids)
      .where("item.companyId", "=", this.companyId)
      .execute();

    const now = datetime.timestamp();
    const result = new Map<string, Accounting.Item>();
    for (const row of rows) {
      result.set(row.id, {
        id: row.id,
        code: row.readableIdWithRevision ?? row.readableId,
        name: row.name,
        description: row.description ?? null,
        companyId: row.companyId ?? this.companyId,
        type: row.type,
        unitOfMeasureCode: row.unitOfMeasureCode ?? null,
        unitCost: Number(row.unitCost ?? 0),
        unitSalePrice: Number(row.unitSalePrice ?? 0),
        isPurchased:
          row.replenishmentSystem === "Buy" ||
          row.replenishmentSystem === "Buy and Make",
        isSold: true,
        isTrackedAsInventory: row.itemTrackingType !== "Non-Inventory",
        updatedAt: row.updatedAt ?? now
      });
    }
    return result;
  }

  protected async fetchRemote(id: string): Promise<SageProductWire | null> {
    const remote = await this.sageProvider.getProduct(id);
    return remote ? { remote } : null;
  }

  protected async mapToRemote(
    local: Accounting.Item
  ): Promise<SageProductWire> {
    const [accountIds, defaults, decimalPlaces, salesPriceTypeId] =
      await Promise.all([
        this.getAccountIds(),
        this.getDefaultAccounts(),
        this.getDecimalPlaces(),
        this.getSalesPriceTypeId()
      ]);

    const salesLedgerAccountId = defaults.salesAccount
      ? accountIds.get(defaults.salesAccount)
      : undefined;
    const purchaseLedgerAccountId = defaults.purchaseAccount
      ? accountIds.get(defaults.purchaseAccount)
      : undefined;

    if (!salesLedgerAccountId || !purchaseLedgerAccountId) {
      const unmappedAccountIds = [
        !salesLedgerAccountId ? defaults.salesAccount : null,
        !purchaseLedgerAccountId ? defaults.purchaseAccount : null
      ].filter((id): id is string => Boolean(id));
      throw new JournalEntrySyncError({
        errorCode: "UNMAPPED_ACCOUNTS",
        warning: true,
        message: `Cannot sync item ${local.code}: default sales and purchase accounts must be mapped to Sage ledger accounts before pushing products`,
        metadata: { itemId: local.id, unmappedAccountIds }
      });
    }

    return {
      payload: mapItemToSageProduct({
        item: local,
        salesLedgerAccountId,
        purchaseLedgerAccountId,
        decimalPlaces,
        salesPriceTypeId
      })
    };
  }

  protected async mapToLocal(): Promise<Partial<Accounting.Item>> {
    throw new Error("Sage items are push-only");
  }

  protected getRemoteUpdatedAt(wire: SageProductWire): Date | null {
    return parseSageTimestamp(wire.remote?.updated_at);
  }

  protected async upsertLocal(
    _tx: KyselyTx,
    _data: Partial<Accounting.Item>,
    _remoteId: string
  ): Promise<string> {
    throw new Error("Sage items are push-only");
  }

  protected async upsertRemote(
    wire: SageProductWire,
    localId: string
  ): Promise<string> {
    const payload = wire.payload!;
    const existingRemoteId = await this.getRemoteId(localId);
    if (existingRemoteId) {
      const updated = await this.sageProvider.updateProduct(
        existingRemoteId,
        payload
      );
      return updated.id;
    }
    const created = await this.sageProvider.createProduct(payload);
    return created.id;
  }
}
