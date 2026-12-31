// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A company seeded from a normalized migration bundle (Sage 50 or
// NetSuite/QBD): its chart, dimensions, master data, opening inventory layers,
// open AR/AP with partial settlements, open WIP and GR/IR, bank registers and
// staged uncleared items, all dated before the bundle's cutover. Shared by the
// historical handover and the manufacturing parallel close tests.

import { cutoverDateReason } from "@carbon/database/accounting-cutover-reads";
import { GL_JOURNAL_STATUSES } from "@carbon/database/accounting-posting";
import { debitSigned } from "@carbon/database/ledger";
import { round } from "@carbon/database/precision";
import type { AccountClass } from "@carbon/utils/accounting";
import {
  endOfMonth,
  parseDate,
  type CalendarDate
} from "@internationalized/date";
import {
  insertCompany,
  locationOf,
  newCompany,
  seedBatch,
  TIME_ZONE,
  USER
} from "@tests/helpers/company";
import type { Db } from "@tests/helpers/database";
import { systemServiceOf } from "@tests/helpers/handles";
import { expect } from "@tests/helpers/test";
import { sql } from "kysely";
import {
  importHistoricalJournals,
  importOpeningFixedAssets,
  importOpeningUnclearedBankItems,
  upsertBankAccount
} from "~/modules/accounting/accounting.server";
import { months } from "~/modules/shared/shared.models";
import type {
  CanonicalAccountKey,
  CanonicalMigrationBundle
} from "./migration-sources";

export type SeededBundleCompany = {
  date: (iso: string) => string;
  companyId: string;
  groupId: string;
  companyName: string;
  prefix: string;
  cutoverDate: string;
  asOfDate: string;
  ctx: ReturnType<typeof systemServiceOf>;
  accountByKey: Map<CanonicalAccountKey, string>;
  accountClassById: Map<string, AccountClass>;
  machineryClassId: string;
  cipClassId: string;
  locationId: string;
  operatingBankId: string;
  payrollBankId: string;
  fifoItemId: string;
  customerIdByKey: Map<string, string>;
  supplierIdByKey: Map<string, string>;
  dimensionIdByKey: Map<string, string>;
  dimensionValueIdByKey: Map<string, string>;
};

// SQL posts manufacturing activity on the company day. Move the fixture's
// entire calendar with that day, keeping close dates at the end of each month.
export function handoverCalendar(companyDay: CalendarDate) {
  const offset = (companyDay.year - 2026) * 12 + companyDay.month - 12;
  return (iso: string) => {
    const source = parseDate(iso);
    const shifted = source.add({ months: offset });
    return (
      source.compare(endOfMonth(source)) === 0 ? endOfMonth(shifted) : shifted
    ).toString();
  };
}

/**
 * Seeds a clean unbooked company directly from a normalized canonical
 * migration bundle (Sage 50 or NetSuite/QBD) with full Balance Sheet / Income
 * Statement tree roots, all 32 accounts (including inactive historical leaves),
 * dimensions, master data, bank registers, and open sub-ledger items matching
 * the bundle's control totals at `D - 1`.
 */
export async function seedCompanyFromBundle(
  db: Db,
  bundle: CanonicalMigrationBundle,
  date: (iso: string) => string = (iso) => iso
): Promise<SeededBundleCompany> {
  const cutoverDate = date(bundle.manifest.cutoverDate);
  const asOfDate = date(bundle.manifest.asOfDate);
  expect(cutoverDateReason(cutoverDate, TIME_ZONE)).toBeNull();

  const company = newCompany<"placeholder">();
  const { prefix, companyId, groupId } = company;
  const companyName = prefix;

  const accountByKey = new Map<CanonicalAccountKey, string>();
  const accountClassById = new Map<string, AccountClass>();
  const dimensionIdByKey = new Map<string, string>();
  const dimensionValueIdByKey = new Map<string, string>();
  const customerIdByKey = new Map<string, string>();
  const supplierIdByKey = new Map<string, string>();
  const itemIdByKey = new Map<string, string>();

  const bsRootId = `${prefix}-root-bs`;
  const isRootId = `${prefix}-root-is`;
  const groupIds: Record<AccountClass, string> = {
    Asset: `${prefix}-grp-asset`,
    Liability: `${prefix}-grp-liability`,
    Equity: `${prefix}-grp-equity`,
    Revenue: `${prefix}-grp-revenue`,
    Expense: `${prefix}-grp-expense`
  };
  const machineryClassId = `${prefix}-class-machinery`;
  const cipClassId = `${prefix}-class-cip`;
  const primaryLocationKey = bundle.masterData.locations[0]!.locationKey;
  const locationId = `${prefix}-${primaryLocationKey}`;
  const locationIdByKey = new Map<string, string>();
  const storageUnitIdByKey = new Map<string, string>();

  for (const acct of bundle.chartOfAccounts) {
    const id = `${prefix}-acct-${acct.accountKey}`;
    accountByKey.set(acct.accountKey, id);
    accountClassById.set(id, acct.accountClass);
  }
  const acctId = (key: CanonicalAccountKey) => accountByKey.get(key)!;
  const fillerAssetId = `${prefix}-acct-filler-asset`;
  const fillerExpenseId = `${prefix}-acct-filler-expense`;
  const fillerLiabilityId = `${prefix}-acct-filler-liability`;
  const fillerRevenueId = `${prefix}-acct-filler-revenue`;
  accountClassById.set(fillerAssetId, "Asset");
  accountClassById.set(fillerExpenseId, "Expense");
  accountClassById.set(fillerLiabilityId, "Liability");
  accountClassById.set(fillerRevenueId, "Revenue");

  await seedBatch({ db }, async (trx) => {
    await insertCompany(trx, company, {
      accounts: { placeholder: "Asset" },
      defaults: { otherwise: "placeholder" },
      sequences: {
        receipt: "RCV-",
        shipment: "SHP-",
        journalEntry: "JE-",
        fixedAsset: "FA-",
        depreciationRun: "DEP-",
        bankReconciliation: "BR-",
        salesInvoice: "SINV-",
        purchaseInvoice: "PINV-",
        payment: "PAY-",
        memo: "MEMO-"
      }
    });

    // Replace the placeholder chart with a full hierarchical Balance Sheet /
    // Income Statement chart matching the canonical migration bundle.
    await trx
      .deleteFrom("accountDefault")
      .where("companyId", "=", companyId)
      .execute();
    await trx
      .deleteFrom("account")
      .where("companyGroupId", "=", groupId)
      .execute();

    // 1. Roots and class group nodes
    await trx
      .insertInto("account")
      .values([
        {
          id: bsRootId,
          number: null,
          name: "Balance Sheet",
          class: "Asset",
          incomeBalance: "Balance Sheet",
          isGroup: true,
          isSystem: true,
          parentId: null,
          active: true,
          companyGroupId: groupId,
          createdBy: USER
        },
        {
          id: isRootId,
          number: null,
          name: "Income Statement",
          class: "Revenue",
          incomeBalance: "Income Statement",
          isGroup: true,
          isSystem: true,
          parentId: null,
          active: true,
          companyGroupId: groupId,
          createdBy: USER
        },
        {
          id: groupIds.Asset,
          number: null,
          name: "Assets",
          class: "Asset",
          incomeBalance: "Balance Sheet",
          isGroup: true,
          isSystem: false,
          parentId: bsRootId,
          active: true,
          companyGroupId: groupId,
          createdBy: USER
        },
        {
          id: groupIds.Liability,
          number: null,
          name: "Liabilities",
          class: "Liability",
          incomeBalance: "Balance Sheet",
          isGroup: true,
          isSystem: false,
          parentId: bsRootId,
          active: true,
          companyGroupId: groupId,
          createdBy: USER
        },
        {
          id: groupIds.Equity,
          number: null,
          name: "Equity",
          class: "Equity",
          incomeBalance: "Balance Sheet",
          isGroup: true,
          isSystem: false,
          parentId: bsRootId,
          active: true,
          companyGroupId: groupId,
          createdBy: USER
        },
        {
          id: groupIds.Revenue,
          number: null,
          name: "Revenue",
          class: "Revenue",
          incomeBalance: "Income Statement",
          isGroup: true,
          isSystem: false,
          parentId: isRootId,
          active: true,
          companyGroupId: groupId,
          createdBy: USER
        },
        {
          id: groupIds.Expense,
          number: null,
          name: "Expenses",
          class: "Expense",
          incomeBalance: "Income Statement",
          isGroup: true,
          isSystem: false,
          parentId: isRootId,
          active: true,
          companyGroupId: groupId,
          createdBy: USER
        }
      ])
      .execute();

    // 2. All 32 bundle leaf accounts (preserving source account numbers & active flags!) + 4 unused filler defaults
    await trx
      .insertInto("account")
      .values([
        ...bundle.chartOfAccounts.map((acct) => ({
          id: acctId(acct.accountKey),
          number: acct.sourceAccountNumber,
          name: acct.name,
          class: acct.accountClass,
          accountType: acct.accountType,
          incomeBalance: acct.incomeBalance,
          cashFlowCategory:
            acct.incomeBalance === "Balance Sheet"
              ? acct.cashFlowCategory
              : null,
          isGroup: false,
          isSystem: false,
          parentId: groupIds[acct.accountClass],
          active: acct.active,
          companyGroupId: groupId,
          createdBy: USER
        })),
        {
          id: fillerAssetId,
          number: "99100",
          name: "Unused Other Asset Default",
          class: "Asset" as const,
          accountType: "Other Current Asset" as const,
          incomeBalance: "Balance Sheet" as const,
          isGroup: false,
          isSystem: false,
          parentId: groupIds.Asset,
          active: true,
          companyGroupId: groupId,
          createdBy: USER
        },
        {
          id: fillerLiabilityId,
          number: "99200",
          name: "Unused Other Liability Default",
          class: "Liability" as const,
          accountType: "Other Current Liability" as const,
          incomeBalance: "Balance Sheet" as const,
          isGroup: false,
          isSystem: false,
          parentId: groupIds.Liability,
          active: true,
          companyGroupId: groupId,
          createdBy: USER
        },
        {
          id: fillerRevenueId,
          number: "99400",
          name: "Unused Other Revenue Default",
          class: "Revenue" as const,
          accountType: "Income" as const,
          incomeBalance: "Income Statement" as const,
          isGroup: false,
          isSystem: false,
          parentId: groupIds.Revenue,
          active: true,
          companyGroupId: groupId,
          createdBy: USER
        },
        {
          id: fillerExpenseId,
          number: "99500",
          name: "Unused Other Expense Default",
          class: "Expense" as const,
          accountType: "Expense" as const,
          incomeBalance: "Income Statement" as const,
          isGroup: false,
          isSystem: false,
          parentId: groupIds.Expense,
          active: true,
          companyGroupId: groupId,
          createdBy: USER
        }
      ])
      .execute();

    // 3. Account defaults
    await trx
      .insertInto("accountDefault")
      .values({
        companyId,
        updatedBy: USER,
        salesAccount: acctId("sales_revenue"),
        salesShippingRevenueAccount: acctId("shipping_revenue"),
        serviceRevenueAccount: acctId("service_revenue"),
        salesDiscountAccount: fillerRevenueId,
        salesReturnsAccount: fillerRevenueId,
        rentalIncomeAccount: fillerRevenueId,
        leaseRevenueAccount: fillerRevenueId,
        leaseInterestIncomeAccount: fillerRevenueId,
        costOfGoodsSoldAccount: acctId("cost_of_goods_sold"),
        costOfServiceAccount: acctId("cost_of_goods_sold"),
        purchaseVarianceAccount: acctId("purchase_price_variance"),
        materialVarianceAccount: acctId("material_usage_variance"),
        inventoryAdjustmentVarianceAccount: fillerExpenseId,
        laborAndMachineVarianceAccount: fillerExpenseId,
        indirectCostAccount: acctId("manufacturing_overhead"),
        maintenanceAccount: fillerExpenseId,
        assetDepreciationExpenseAccount: acctId("depreciation_expense"),
        serviceChargeAccount: fillerExpenseId,
        interestAccount: acctId("interest_expense"),
        supplierPaymentDiscountAccount: fillerExpenseId,
        customerPaymentDiscountAccount: fillerExpenseId,
        roundingAccount: fillerExpenseId,
        overheadVarianceAccount: fillerExpenseId,
        lotSizeVarianceAccount: fillerExpenseId,
        subcontractingVarianceAccount: fillerExpenseId,
        laborAbsorptionAccount: fillerExpenseId,
        overheadAbsorptionAccount: fillerExpenseId,
        deferredTaxExpenseAccountId: fillerExpenseId,
        customerWriteOffAccount: fillerExpenseId,
        supplierWriteOffAccount: fillerExpenseId,
        realizedExchangeGainAccount: fillerRevenueId,
        realizedExchangeLossAccount: fillerExpenseId,
        assetGainOnDisposalAccount: fillerRevenueId,
        assetLossOnDisposalAccount: fillerExpenseId,
        scrapAccount: fillerExpenseId,
        operatingLeaseExpenseAccount: fillerExpenseId,
        variableLeaseExpenseAccount: fillerExpenseId,
        rightOfUseAmortizationExpenseAccount: fillerExpenseId,
        leaseInterestExpenseAccount: fillerExpenseId,
        assetAquisitionCostAccount: acctId("fixed_assets_machinery"),
        assetAquisitionCostOnDisposalAccount: acctId("fixed_assets_machinery"),
        accumulatedDepreciationAccount: acctId(
          "accumulated_depreciation_machinery"
        ),
        accumulatedDepreciationOnDisposalAccount: acctId(
          "accumulated_depreciation_machinery"
        ),
        workInProgressAccount: acctId("work_in_process"),
        rawMaterialsAccount: acctId("inventory_raw_materials"),
        finishedGoodsAccount: acctId("inventory_finished_goods"),
        receivablesAccount: acctId("accounts_receivable"),
        intercompanyReceivablesAccount: fillerAssetId,
        supplierPrepaymentAccount: acctId("supplier_prepayments"),
        bankCashAccount: acctId("cash_operating"),
        bankLocalCurrencyAccount: acctId("cash_operating"),
        bankForeignCurrencyAccount: acctId("cash_operating"),
        taxPaidAccount: fillerAssetId,
        contractAssetAccount: fillerAssetId,
        netInvestmentInLeasesAccount: fillerAssetId,
        rightOfUseAssetAccount: fillerAssetId,
        accumulatedRightOfUseAmortizationAccount: fillerAssetId,
        payablesAccount: acctId("accounts_payable"),
        intercompanyPayablesAccount: fillerLiabilityId,
        employeeReimbursementsPayableAccount: fillerLiabilityId,
        prepaymentAccount: acctId("customer_deposits"),
        taxReceivedAccount: acctId("sales_tax_payable"),
        reverseChargeSalesTaxPayableAccount: fillerLiabilityId,
        goodsReceivedNotInvoicedAccount: acctId("grni_clearing"),
        deferredTaxLiabilityAccountId: fillerLiabilityId,
        deferredRevenueAccount: fillerLiabilityId,
        leaseLiabilityAccount: fillerLiabilityId,
        retainedEarningsAccount: acctId("retained_earnings"),
        currencyTranslationAccount: acctId("retained_earnings"),
        migrationClearingAccount: acctId("migration_clearing")
      })
      .execute();

    // 4. Move the January fiscal start with the fixture.
    const startMonth = months[parseDate(date("2026-01-01")).month - 1]!;
    await trx
      .insertInto("fiscalYearSettings")
      .values({ companyId, startMonth, updatedBy: USER })
      .onConflict((oc) => oc.column("companyId").doUpdateSet({ startMonth }))
      .execute();

    // 5. Dimensions & Values
    for (const dim of bundle.dimensions) {
      const dimId = `${prefix}-dim-${dim.dimensionKey}`;
      dimensionIdByKey.set(dim.dimensionKey, dimId);
      await trx
        .insertInto("dimension")
        .values({
          id: dimId,
          name: dim.name,
          entityType: "Custom",
          active: true,
          required: false,
          companyGroupId: groupId,
          createdBy: USER
        })
        .execute();
      for (const val of dim.values) {
        const valId = `${prefix}-dimval-${dim.dimensionKey}-${val.valueKey}`;
        dimensionValueIdByKey.set(`${dim.dimensionKey}:${val.valueKey}`, valId);
        await trx
          .insertInto("dimensionValue")
          .values({
            id: valId,
            dimensionId: dimId,
            name: val.name,
            companyGroupId: groupId,
            createdBy: USER
          })
          .execute();
      }
    }

    // 6. Units, Locations, Storage Units
    await trx
      .insertInto("unitOfMeasure")
      .values([
        { code: "EA", name: "Each", companyId, createdBy: USER },
        { code: "BAR", name: "Bar", companyId, createdBy: USER },
        { code: "SHT", name: "Sheet", companyId, createdBy: USER },
        { code: "KIT", name: "Kit", companyId, createdBy: USER }
      ])
      .onConflict((oc) => oc.columns(["code", "companyId"]).doNothing())
      .execute();

    for (const loc of bundle.masterData.locations) {
      const id = `${prefix}-${loc.locationKey}`;
      locationIdByKey.set(loc.locationKey, id);
      await trx
        .insertInto("location")
        .values({ ...locationOf(company, id), name: loc.name })
        .execute();
      for (const su of bundle.masterData.storageUnits.filter(
        (s) => s.locationKey === loc.locationKey
      )) {
        const suId = `${prefix}-${su.storageUnitKey}`;
        storageUnitIdByKey.set(su.storageUnitKey, suId);
        await trx
          .insertInto("storageUnit")
          .values({
            id: suId,
            name: `${su.code} — ${su.name}`,
            locationId: id,
            companyId,
            createdBy: USER
          })
          .execute();
      }
    }

    // 7. Fixed Asset Classes (Machinery + CIP)
    await trx
      .insertInto("fixedAssetClass")
      .values([
        {
          id: machineryClassId,
          name: "CNC Machinery & Metrology",
          depreciationMethod: "Straight Line",
          usefulLifeMonths: 120,
          residualValuePercent: 0,
          isConstructionInProgress: false,
          assetAccountId: acctId("fixed_assets_machinery"),
          accumulatedDepreciationAccountId: acctId(
            "accumulated_depreciation_machinery"
          ),
          depreciationExpenseAccountId: acctId("depreciation_expense"),
          writeOffAccountId: fillerExpenseId,
          writeDownAccountId: fillerExpenseId,
          gainOnDisposalAccountId: fillerRevenueId,
          lossOnDisposalAccountId: fillerExpenseId,
          companyId,
          createdBy: USER
        },
        {
          id: cipClassId,
          name: "Machinery Construction In Progress",
          depreciationMethod: "Straight Line",
          usefulLifeMonths: 120,
          residualValuePercent: 0,
          isConstructionInProgress: true,
          assetAccountId: acctId("fixed_assets_machinery"),
          accumulatedDepreciationAccountId: acctId(
            "accumulated_depreciation_machinery"
          ),
          depreciationExpenseAccountId: acctId("depreciation_expense"),
          writeOffAccountId: fillerExpenseId,
          writeDownAccountId: fillerExpenseId,
          gainOnDisposalAccountId: fillerRevenueId,
          lossOnDisposalAccountId: fillerExpenseId,
          companyId,
          createdBy: USER
        }
      ])
      .execute();

    // 8. Customers & Suppliers
    for (const c of bundle.masterData.customers) {
      const id = `${prefix}-${c.customerKey}`;
      customerIdByKey.set(c.customerKey, id);
      await trx
        .insertInto("customer")
        .values({ id, readableId: c.customerKey, name: c.name, companyId })
        .execute();
    }
    for (const s of bundle.masterData.suppliers) {
      const id = `${prefix}-${s.supplierKey}`;
      supplierIdByKey.set(s.supplierKey, id);
      await trx
        .insertInto("supplier")
        .values({ id, readableId: s.supplierKey, name: s.name, companyId })
        .execute();
    }

    // 9. Items + itemCost + opening inventory layers (itemLedger + costLedger + trackedEntity)
    for (const item of bundle.masterData.items) {
      const id = `${prefix}-${item.itemKey}`;
      itemIdByKey.set(item.itemKey, id);
      const isFinishedGoods =
        item.inventoryAccountKey === "inventory_finished_goods";
      await trx
        .insertInto("item")
        .values({
          id,
          readableId: `${prefix}-${item.sku}`,
          name: item.name,
          type: "Part",
          itemTrackingType:
            item.trackingType === "Serial" ? "Serial" : "Inventory",
          replenishmentSystem: isFinishedGoods ? "Make" : "Buy",
          companyId,
          createdBy: USER
        })
        .execute();
      await trx
        .updateTable("itemCost")
        .set({
          costingMethod: item.costingMethod,
          unitCost: item.standardCost ?? 10,
          standardCost: item.standardCost ?? 0
        })
        .where("itemId", "=", id)
        .where("companyId", "=", companyId)
        .execute();
    }

    const fallbackItemId = itemIdByKey.get(
      bundle.masterData.items[0]!.itemKey
    )!;

    // Insert exact opening inventory layers in chronological intra-day order
    const sortedLayers = [...bundle.openingInventoryLayers].sort(
      (a, b) =>
        a.acquisitionDate.localeCompare(b.acquisitionDate) ||
        a.intraDaySequence - b.intraDaySequence ||
        a.layerKey.localeCompare(b.layerKey)
    );
    let layerSeq = 0;
    for (const layer of sortedLayers) {
      const itemId = itemIdByKey.get(layer.itemKey)!;
      const locId = locationIdByKey.get(layer.locationKey) ?? locationId;
      const suId = storageUnitIdByKey.get(layer.storageUnitKey) ?? null;
      let trackedEntityId: string | null = null;
      if (layer.serialNumber) {
        const te = await trx
          .insertInto("trackedEntity")
          .values({
            id: `${prefix}-te-${layer.layerKey}`,
            readableId: `${prefix}-${layer.serialNumber}`,
            sourceDocument: "Receipt",
            sourceDocumentId: `${prefix}-src-${layer.layerKey}`,
            sourceDocumentReadableId: `OPEN-${layer.layerKey}`,
            status: "Available",
            quantity: layer.quantity,
            itemId,
            attributes: { itemId },
            companyId,
            createdBy: USER
          })
          .returning("id")
          .executeTakeFirstOrThrow();
        trackedEntityId = te.id;
      }
      const mins = Math.floor(layerSeq / 60);
      const secs = layerSeq % 60;
      const createdAt = `${date(layer.acquisitionDate)}T12:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}.000Z`;
      layerSeq += 1;
      await trx
        .insertInto("itemLedger")
        .values({
          entryType: "Positive Adjmt.",
          documentType: null,
          externalDocumentId: layer.sourceLayerId,
          itemId,
          quantity: layer.quantity,
          locationId: locId,
          storageUnitId: suId,
          trackedEntityId,
          postingDate: date(layer.acquisitionDate),
          createdAt,
          companyId,
          createdBy: USER
        })
        .execute();
      const costLayer = await trx
        .insertInto("costLedger")
        .values({
          itemLedgerType: "Positive Adjmt.",
          costLedgerType: "Direct Cost",
          adjustment: false,
          externalDocumentId: layer.sourceLayerId,
          itemId,
          trackedEntityId,
          quantity: layer.quantity,
          remainingQuantity: layer.quantity,
          cost: layer.extendedCost,
          nominalCost: layer.extendedCost,
          postingDate: date(layer.acquisitionDate),
          createdAt,
          companyId
        })
        .returning("id")
        .executeTakeFirstOrThrow();
      await trx
        .insertInto("externalIntegrationMapping")
        .values({
          companyId,
          integration: `migration:${bundle.manifest.sourceSystem.toLowerCase()}:${bundle.manifest.sourceCompanyId}`,
          entityType: "openingInventoryLayer",
          entityId: costLayer.id,
          externalId: layer.sourceLayerId,
          metadata: { provenance: { sourceOrder: layerSeq - 1 } },
          allowDuplicateExternalId: false,
          createdBy: USER
        })
        .execute();
    }

    // 10. Open AR documents (invoices, credit memo, customer deposit, partial settlement)
    const arInvoiceIdByKey = new Map<string, string>();
    for (const doc of bundle.openReceivables) {
      const customerId = customerIdByKey.get(doc.partyKey)!;
      if (doc.documentType === "Receivable") {
        const invId = `${prefix}-${doc.documentKey}`;
        arInvoiceIdByKey.set(doc.documentKey, invId);
        const opp = await trx
          .insertInto("opportunity")
          .values({ companyId, customerId })
          .returning("id")
          .executeTakeFirstOrThrow();
        await trx
          .insertInto("salesInvoice")
          .values({
            id: invId,
            invoiceId: doc.documentNumber,
            customerId,
            opportunityId: opp.id,
            currencyCode: doc.currencyCode,
            exchangeRate: 1,
            status: "Submitted",
            dateIssued: date(doc.issueDate),
            dateDue: date(doc.dueDate),
            postingDate: date(doc.issueDate),
            companyId,
            createdBy: USER
          })
          .execute();
        await trx
          .insertInto("salesInvoiceShipment")
          .values({ id: invId, companyId, createdBy: USER })
          .execute();
        await trx
          .insertInto("salesInvoiceLine")
          .values({
            invoiceId: invId,
            invoiceLineType: "Service",
            itemId: fallbackItemId,
            quantity: 1,
            unitPrice: doc.originalAmount,
            exchangeRate: 1,
            unitOfMeasureCode: "EA",
            companyId,
            createdBy: USER
          })
          .execute();
      } else if (doc.documentType === "Credit Memo") {
        await trx
          .insertInto("memo")
          .values({
            id: `${prefix}-${doc.documentKey}`,
            memoId: doc.documentNumber,
            direction: "Credit",
            customerId,
            currencyCode: doc.currencyCode,
            exchangeRate: 1,
            amount: doc.originalAmount,
            status: "Posted",
            postingDate: date(doc.issueDate),
            memoDate: date(doc.issueDate),
            companyId,
            createdBy: USER
          })
          .execute();
      } else if (doc.documentType === "Customer Deposit") {
        const soId = `${prefix}-so-${doc.documentKey}`;
        await trx
          .insertInto("salesOrder")
          .values({
            id: soId,
            salesOrderId: `SO-${doc.documentNumber}`,
            customerId,
            currencyCode: doc.currencyCode,
            exchangeRate: 1,
            locationId,
            companyId,
            createdBy: USER
          })
          .execute();
        await trx
          .insertInto("payment")
          .values({
            id: `${prefix}-${doc.documentKey}`,
            paymentId: doc.documentNumber,
            paymentType: "Receipt",
            paymentMethod: "ACH",
            bankAccount: acctId("cash_operating"),
            customerId,
            salesOrderId: soId,
            currencyCode: doc.currencyCode,
            exchangeRate: 1,
            totalAmount: doc.originalAmount,
            paymentDate: date(doc.issueDate),
            postingDate: date(doc.issueDate),
            status: "Posted",
            companyId,
            createdBy: USER
          })
          .execute();
      }
    }

    // 11. Open AP documents (invoices, debit memo, supplier prepayment)
    const apInvoiceIdByKey = new Map<string, string>();
    for (const doc of bundle.openPayables) {
      const supplierId = supplierIdByKey.get(doc.partyKey)!;
      if (doc.documentType === "Payable") {
        const invId = `${prefix}-${doc.documentKey}`;
        apInvoiceIdByKey.set(doc.documentKey, invId);
        const interaction = await trx
          .insertInto("supplierInteraction")
          .values({ supplierId, companyId })
          .returning("id")
          .executeTakeFirstOrThrow();
        await trx
          .insertInto("purchaseInvoice")
          .values({
            id: invId,
            invoiceId: doc.documentNumber,
            supplierId,
            supplierInteractionId: interaction.id,
            currencyCode: doc.currencyCode,
            exchangeRate: 1,
            status: "Open",
            dateIssued: date(doc.issueDate),
            dateDue: date(doc.dueDate),
            postingDate: date(doc.issueDate),
            companyId,
            createdBy: USER
          })
          .execute();
        await trx
          .insertInto("purchaseInvoiceDelivery")
          .values({ id: invId, companyId })
          .execute();
        await trx
          .insertInto("purchaseInvoiceLine")
          .values({
            invoiceId: invId,
            invoiceLineType: "Service",
            itemId: fallbackItemId,
            quantity: 1,
            supplierUnitPrice: doc.originalAmount,
            exchangeRate: 1,
            conversionFactor: 1,
            inventoryUnitOfMeasureCode: "EA",
            purchaseUnitOfMeasureCode: "EA",
            companyId,
            createdBy: USER
          })
          .execute();
      } else if (doc.documentType === "Debit Memo") {
        await trx
          .insertInto("memo")
          .values({
            id: `${prefix}-${doc.documentKey}`,
            memoId: doc.documentNumber,
            direction: "Debit",
            supplierId,
            currencyCode: doc.currencyCode,
            exchangeRate: 1,
            amount: doc.originalAmount,
            status: "Posted",
            postingDate: date(doc.issueDate),
            memoDate: date(doc.issueDate),
            companyId,
            createdBy: USER
          })
          .execute();
      } else if (doc.documentType === "Supplier Prepayment") {
        const poId = `${prefix}-po-prep-${doc.documentKey}`;
        const interaction = await trx
          .insertInto("supplierInteraction")
          .values({ supplierId, companyId })
          .returning("id")
          .executeTakeFirstOrThrow();
        await trx
          .insertInto("purchaseOrder")
          .values({
            id: poId,
            purchaseOrderId: `PO-${doc.documentNumber}`,
            supplierId,
            supplierInteractionId: interaction.id,
            currencyCode: doc.currencyCode,
            exchangeRate: 1,
            status: "To Receive and Invoice",
            companyId,
            createdBy: USER
          })
          .execute();
        await trx
          .insertInto("payment")
          .values({
            id: `${prefix}-${doc.documentKey}`,
            paymentId: doc.documentNumber,
            paymentType: "Disbursement",
            paymentMethod: "ACH",
            bankAccount: acctId("cash_operating"),
            supplierId,
            purchaseOrderId: poId,
            currencyCode: doc.currencyCode,
            exchangeRate: 1,
            totalAmount: doc.originalAmount,
            paymentDate: date(doc.issueDate),
            postingDate: date(doc.issueDate),
            status: "Posted",
            companyId,
            createdBy: USER
          })
          .execute();
      }
    }

    // 12. Dated partial settlements before cutover
    for (const s of bundle.partialSettlements) {
      const isAr = s.partyType === "Customer";
      const payId = `${prefix}-pay-${s.settlementKey}`;
      await trx
        .insertInto("payment")
        .values({
          id: payId,
          paymentId: s.paymentReference,
          paymentType: isAr ? "Receipt" : "Disbursement",
          paymentMethod: "ACH",
          bankAccount: acctId("cash_operating"),
          customerId: isAr ? customerIdByKey.get(s.partyKey)! : null,
          supplierId: isAr ? null : supplierIdByKey.get(s.partyKey)!,
          currencyCode: "USD",
          exchangeRate: 1,
          totalAmount: s.appliedAmount,
          paymentDate: date(s.settlementDate),
          postingDate: date(s.settlementDate),
          status: "Posted",
          companyId,
          createdBy: USER
        })
        .execute();
      await trx
        .insertInto("invoiceSettlement")
        .values({
          companyId,
          paymentId: payId,
          targetSalesInvoiceId: isAr
            ? arInvoiceIdByKey.get(s.targetDocumentKey)!
            : null,
          targetPurchaseInvoiceId: isAr
            ? null
            : apInvoiceIdByKey.get(s.targetDocumentKey)!,
          appliedAmount: s.appliedAmount,
          appliedDate: date(s.settlementDate),
          sourceExchangeRate: 1,
          targetExchangeRate: 1,
          createdBy: USER
        })
        .execute();
    }

    // 13. Open WIP jobs (with Provisional operational WIP journal, excluded from legacy jobs)
    for (const w of bundle.openWipJobs) {
      const jobId = `${prefix}-${w.jobKey}`;
      await trx
        .insertInto("job")
        .values({
          id: jobId,
          jobId: w.jobNumber,
          status: w.status === "Released" ? "Ready" : w.status,
          itemId: itemIdByKey.get(w.itemKey)!,
          quantity: w.quantityOrdered,
          unitOfMeasureCode: "EA",
          locationId,
          companyId,
          createdBy: USER
        })
        .execute();
      const wipJournal = await trx
        .insertInto("journal")
        .values({
          journalEntryId: `WIP-${w.jobNumber}`,
          description: `Opening WIP for ${w.jobNumber}`,
          postingDate: date(w.startedDate),
          sourceType: "Job Consumption",
          status: "Provisional",
          accountingPeriodId: null,
          companyId,
          createdBy: USER
        })
        .returning("id")
        .executeTakeFirstOrThrow();
      await trx
        .insertInto("journalLine")
        .values([
          {
            journalId: wipJournal.id,
            accountId: acctId(w.wipAccountKey),
            amount: w.totalWipBalance,
            description: "WIP Account",
            documentType: null,
            documentId: jobId,
            journalLineReference: `wip-${w.jobKey}`,
            quantity: 0,
            companyId,
            createdBy: USER
          },
          {
            journalId: wipJournal.id,
            accountId: acctId("migration_clearing"),
            amount: w.totalWipBalance,
            description: "Opening WIP Offset",
            documentType: null,
            documentId: null,
            journalLineReference: `wip-${w.jobKey}`,
            quantity: 0,
            companyId,
            createdBy: USER
          }
        ])
        .execute();
    }

    // 14. Open GR/IR purchase receipts (Posted PO receipt + Provisional GR/IR journal)
    for (const pr of bundle.openPurchaseReceipts) {
      const supplierId = supplierIdByKey.get(pr.supplierKey)!;
      const poId = `${prefix}-po-${pr.receiptKey}`;
      const rcvId = `${prefix}-rcv-${pr.receiptKey}`;
      const interaction = await trx
        .insertInto("supplierInteraction")
        .values({ supplierId, companyId })
        .returning("id")
        .executeTakeFirstOrThrow();
      await trx
        .insertInto("purchaseOrder")
        .values({
          id: poId,
          purchaseOrderId: pr.purchaseOrderNumber,
          supplierId,
          supplierInteractionId: interaction.id,
          currencyCode: "USD",
          exchangeRate: 1,
          status: "To Receive and Invoice",
          companyId,
          createdBy: USER
        })
        .execute();
      await trx
        .insertInto("purchaseOrderDelivery")
        .values({ id: poId, locationId, companyId })
        .execute();
      const poLine = await trx
        .insertInto("purchaseOrderLine")
        .values({
          purchaseOrderId: poId,
          purchaseOrderLineType: "Part",
          itemId: itemIdByKey.get(pr.itemKey)!,
          purchaseQuantity: pr.receivedQuantity,
          supplierUnitPrice: pr.unitCost,
          exchangeRate: 1,
          conversionFactor: 1,
          inventoryUnitOfMeasureCode: "EA",
          locationId,
          companyId,
          createdBy: USER
        })
        .returning("id")
        .executeTakeFirstOrThrow();
      await trx
        .insertInto("receipt")
        .values({
          id: rcvId,
          receiptId: pr.receiptNumber,
          status: "Posted",
          sourceDocument: "Purchase Order",
          sourceDocumentId: poId,
          sourceDocumentReadableId: pr.purchaseOrderNumber,
          locationId,
          postingDate: date(pr.receiptDate),
          companyId,
          createdBy: USER
        })
        .execute();
      await trx
        .insertInto("receiptLine")
        .values({
          receiptId: rcvId,
          lineId: poLine.id,
          itemId: itemIdByKey.get(pr.itemKey)!,
          receivedQuantity: pr.receivedQuantity,
          unitOfMeasure: "EA",
          unitPrice: pr.unitCost,
          orderQuantity: pr.receivedQuantity,
          outstandingQuantity: 0,
          companyId,
          createdBy: USER
        })
        .execute();
      const grniJournal = await trx
        .insertInto("journal")
        .values({
          journalEntryId: `GRNI-${pr.receiptNumber}`,
          description: `Opening GR/IR for ${pr.receiptNumber}`,
          postingDate: date(pr.receiptDate),
          sourceType: "Purchase Receipt",
          status: "Provisional",
          accountingPeriodId: null,
          companyId,
          createdBy: USER
        })
        .returning("id")
        .executeTakeFirstOrThrow();
      await trx
        .insertInto("journalLine")
        .values([
          {
            journalId: grniJournal.id,
            accountId: acctId(pr.grniAccountKey),
            amount: pr.openGrniAmount,
            description: "Goods Received Not Invoiced",
            documentType: "Receipt",
            documentId: rcvId,
            documentLineReference: `receipt:${poLine.id}`,
            journalLineReference: `grni-${pr.receiptKey}`,
            quantity: pr.receivedQuantity,
            companyId,
            createdBy: USER
          },
          {
            journalId: grniJournal.id,
            accountId: acctId("migration_clearing"),
            amount: -pr.openGrniAmount,
            description: "Opening GR/IR Offset",
            documentType: null,
            documentId: null,
            documentLineReference: null,
            journalLineReference: `grni-${pr.receiptKey}`,
            quantity: 0,
            companyId,
            createdBy: USER
          }
        ])
        .execute();
    }
  });

  const ctx = systemServiceOf({ db, companyId, userId: USER }, groupId);

  // 15. Bank Registers & Staged Uncleared Bank Items (Group D)
  let operatingBankId = "";
  let payrollBankId = "";
  for (const reg of bundle.bankRegisters) {
    const { id: bankId } = (
      await upsertBankAccount(ctx, {
        name: reg.name,
        glAccountId: acctId(reg.accountKey),
        currencyCode: reg.currencyCode,
        openingStatementDate: date(reg.openingStatementDate),
        openingStatementBalance: reg.openingStatementBalance,
        reconciliationRequired: true
      })
    ).unwrap();
    if (reg.accountKey === "cash_operating") operatingBankId = bankId;
    if (reg.accountKey === "cash_payroll") payrollBankId = bankId;

    if (reg.unclearedItems.length > 0) {
      (
        await importOpeningUnclearedBankItems(ctx, {
          bankAccountId: bankId,
          dryRun: false,
          items: reg.unclearedItems.map((item) => ({
            externalId: item.sourceItemId,
            transactionDate: date(item.transactionDate),
            amount: item.amount,
            description: item.description,
            checkNumber: item.checkNumber,
            reference: item.reference
          }))
        })
      ).unwrap();
    }
  }

  return {
    date,
    companyId,
    groupId,
    companyName,
    prefix,
    cutoverDate,
    asOfDate,
    ctx,
    accountByKey,
    accountClassById,
    machineryClassId,
    cipClassId,
    locationId,
    operatingBankId,
    payrollBankId,
    fifoItemId: itemIdByKey.get(
      bundle.masterData.items.find((i) => i.costingMethod === "FIFO")
        ?.itemKey ?? bundle.masterData.items[0]!.itemKey
    )!,
    customerIdByKey,
    supplierIdByKey,
    dimensionIdByKey,
    dimensionValueIdByKey
  };
}

/** Imports all opening fixed assets & historical journals from a bundle via Group A & D APIs. */
export async function importBundleHistoryAndAssets(
  seeded: SeededBundleCompany,
  bundle: CanonicalMigrationBundle
) {
  const { date } = seeded;
  const assetBatch = {
    sourceSystem: bundle.manifest.sourceSystem,
    sourceCompanyId: bundle.manifest.sourceCompanyId,
    snapshotId: bundle.manifest.snapshotId,
    cutoverDate: seeded.cutoverDate,
    dryRun: false,
    rows: bundle.openingFixedAssets.map((a) => ({
      externalId: a.sourceAssetId,
      fixedAssetId: a.assetNumber,
      name: a.name,
      fixedAssetClassId: seeded.machineryClassId,
      status: "Active" as const,
      acquisitionDate: date(a.acquisitionDate),
      inServiceDate: date(a.inServiceDate),
      acquisitionCost: a.acquisitionCost,
      accumulatedDepreciation: a.accumulatedDepreciation,
      depreciationMethod: a.depreciationMethod,
      usefulLifeMonths: a.usefulLifeMonths,
      residualValuePercent: 0
    }))
  };
  const assetCommit = (
    await importOpeningFixedAssets(seeded.ctx, assetBatch)
  ).unwrap();
  expect(assetCommit.status).toBe("applied");

  // Resolve source account numbers and dimension names cleanly to verify
  // accountNumber + dimensionKey/valueKey resolution end-to-end.
  const dimNameByKey = new Map(
    bundle.dimensions.map((d) => [d.dimensionKey, d.name])
  );
  const dimValNameByKey = new Map(
    bundle.dimensions.flatMap((d) =>
      d.values.map((v) => [`${d.dimensionKey}:${v.valueKey}`, v.name] as const)
    )
  );
  const acctNumberByKey = new Map(
    bundle.chartOfAccounts.map((a) => [a.accountKey, a.sourceAccountNumber])
  );

  const journalBatch = {
    sourceSystem: bundle.manifest.sourceSystem,
    sourceCompanyId: bundle.manifest.sourceCompanyId,
    snapshotId: bundle.manifest.snapshotId,
    cutoverDate: seeded.cutoverDate,
    dryRun: false,
    rows: bundle.historicalJournals.map((j) => ({
      externalId: j.sourceJournalId,
      postingDate: date(j.postingDate),
      period: date(j.postingDate).slice(0, 7),
      description: j.description,
      lines: j.lines.map((line) => ({
        accountNumber: acctNumberByKey.get(line.accountKey)!,
        debit: line.debit,
        credit: line.credit,
        description: line.description,
        dimensions: line.dimensions.map((tag) => ({
          dimensionKey: dimNameByKey.get(tag.dimensionKey)!,
          valueKey: dimValNameByKey.get(`${tag.dimensionKey}:${tag.valueKey}`)!
        }))
      }))
    }))
  };
  const journalCommit = (
    await importHistoricalJournals(seeded.ctx, journalBatch)
  ).unwrap();
  expect(journalCommit.status).toBe("applied");
  expect(journalCommit.warnings).toEqual([]);

  return { assetBatch, assetCommit, journalBatch, journalCommit };
}

/** Debit-signed live GL balances (Posted + Reversed) through `asOfDate` keyed by accountId. */
export async function liveGlDebitSignedThrough(
  db: Db,
  companyId: string,
  accountClassById: ReadonlyMap<string, AccountClass>,
  asOfDate: string
): Promise<Map<string, number>> {
  const rows = await db
    .selectFrom("journalLine as l")
    .innerJoin("journal as j", (join) =>
      join
        .onRef("j.id", "=", "l.journalId")
        .onRef("j.companyId", "=", "l.companyId")
    )
    .select([
      "l.accountId",
      sql<number>`coalesce(sum(l.amount), 0)`.as("naturalTotal")
    ])
    .where("l.companyId", "=", companyId)
    .where("j.status", "in", [...GL_JOURNAL_STATUSES])
    .where("j.postingDate", "<=", asOfDate)
    .groupBy("l.accountId")
    .execute();

  const map = new Map<string, number>();
  for (const row of rows) {
    if (!row.accountId) continue;
    const cls = accountClassById.get(row.accountId);
    if (!cls) continue;
    const val = round(debitSigned(cls, Number(row.naturalTotal ?? 0)));
    map.set(row.accountId, val === 0 ? 0 : val);
  }
  return map;
}
