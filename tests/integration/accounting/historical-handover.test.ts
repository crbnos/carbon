// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// End-to-end integration tests for Historical Comparative GL Bulk Import
// (Group A), Opening Fixed Assets Bulk Import (Group D), Zero-Net Historical GL
// Handover in `activateAccounting`, Published Cutover `@mcp` Operations
// (Group E), Bank `PreCleared` Handover, Multi-Year Balance Sheet & Trial
// Balance Tie-Out, Set-Based Historical Period Snapshots, Post-Cutover
// Depreciation & Period Close, Idempotent Timeout Recovery, and Dual-Source
// (Sage 50 vs NetSuite/QBD) Equivalence.

import type { Database } from "@carbon/database";
import {
  HISTORICAL_RECLASS_DESCRIPTION,
  OPENING_STATEMENT_BALANCE_DESCRIPTION
} from "@carbon/database/accounting-cutover";
import {
  cutoverDateReason,
  getCutoverFixedAssets
} from "@carbon/database/accounting-cutover-reads";
import { GL_JOURNAL_STATUSES } from "@carbon/database/accounting-posting";
import { debitSigned } from "@carbon/database/ledger";
import { round } from "@carbon/database/precision";
import type { AccountClass } from "@carbon/utils/accounting";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createUnbookedCompany } from "@tests/helpers/accounting-activation";
import { callersOf } from "@tests/helpers/callers";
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
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import {
  completeBankReconciliation,
  createBankReconciliation,
  createDepreciationRun,
  enableAccountingCutover,
  getBankReconciliation,
  getCutoverReadiness,
  getMigrationClearing,
  importBankStatementLines,
  importHistoricalJournals,
  importOpeningFixedAssets,
  importOpeningUnclearedBankItems,
  matchBankReconciliationLines,
  postDepreciationRun,
  saveOpeningTrialBalance,
  setCutoverItemCost,
  upsertBankAccount
} from "~/modules/accounting/accounting.server";
import {
  closeAccountingPeriod,
  getFinancialStatementPeriodSeries,
  lockAccountingPeriod
} from "~/modules/accounting/accounting.service";
import { NET_INCOME_ACCOUNT_ID } from "~/modules/accounting/types";
import { postSalesInvoice } from "~/modules/invoicing/invoicing.service";
import { invokePosting } from "~/modules/shared/shared.service";
import {
  buildNetSuiteQbdSourceSnapshot,
  buildSage50SourceSnapshot,
  type CanonicalAccountKey,
  type CanonicalMigrationBundle,
  normalizeNetSuiteQbdSnapshot,
  normalizeSage50Snapshot,
  projectEconomicEquivalence
} from "./fixtures/migration-sources";

type SeededBundleCompany = {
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

/**
 * Seeds a clean unbooked company directly from a normalized canonical
 * migration bundle (Sage 50 or NetSuite/QBD) with full Balance Sheet / Income
 * Statement tree roots, all 32 accounts (including inactive historical leaves),
 * dimensions, master data, bank registers, and open sub-ledger items matching
 * the bundle's control totals at `D - 1`.
 */
async function seedCompanyFromBundle(
  db: Db,
  bundle: CanonicalMigrationBundle
): Promise<SeededBundleCompany> {
  // Confirm the canonical cutover date is within Carbon's live cutover window.
  expect(cutoverDateReason(bundle.manifest.cutoverDate, TIME_ZONE)).toBeNull();

  const company = newCompany<"placeholder">();
  const { prefix, companyId, groupId } = company;
  const companyName = prefix;
  const cutoverDate = bundle.manifest.cutoverDate;
  const asOfDate = bundle.manifest.asOfDate;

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

    // 4. Fiscal year settings (January)
    await trx
      .insertInto("fiscalYearSettings")
      .values({ companyId, startMonth: "January", updatedBy: USER })
      .onConflict((oc) => oc.column("companyId").doNothing())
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
      const createdAt = `${layer.acquisitionDate}T12:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}.000Z`;
      layerSeq += 1;
      const itemLedger = await trx
        .insertInto("itemLedger")
        .values({
          entryType: "Positive Adjmt.",
          documentType: null,
          itemId,
          quantity: layer.quantity,
          locationId: locId,
          storageUnitId: suId,
          trackedEntityId,
          postingDate: layer.acquisitionDate,
          createdAt,
          companyId,
          createdBy: USER
        })
        .returning("id")
        .executeTakeFirstOrThrow();
      await trx
        .insertInto("costLedger")
        .values({
          itemLedgerType: "Positive Adjmt.",
          costLedgerType: "Direct Cost",
          adjustment: false,
          itemId,
          trackedEntityId,
          quantity: layer.quantity,
          remainingQuantity: layer.quantity,
          cost: layer.extendedCost,
          postingDate: layer.acquisitionDate,
          createdAt,
          companyId
        })
        .execute();
      await trx
        .insertInto("externalIntegrationMapping")
        .values({
          companyId,
          integration: `migration:${bundle.manifest.sourceSystem.toLowerCase()}:${bundle.manifest.sourceCompanyId}`,
          entityType: "openingInventoryLayer",
          entityId: itemLedger.id,
          externalId: layer.sourceLayerId,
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
            dateIssued: doc.issueDate,
            dateDue: doc.dueDate,
            postingDate: doc.issueDate,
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
            postingDate: doc.issueDate,
            memoDate: doc.issueDate,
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
            paymentDate: doc.issueDate,
            postingDate: doc.issueDate,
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
            dateIssued: doc.issueDate,
            dateDue: doc.dueDate,
            postingDate: doc.issueDate,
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
            postingDate: doc.issueDate,
            memoDate: doc.issueDate,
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
            paymentDate: doc.issueDate,
            postingDate: doc.issueDate,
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
          paymentDate: s.settlementDate,
          postingDate: s.settlementDate,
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
          appliedDate: s.settlementDate,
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
          status: w.status,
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
          postingDate: w.startedDate,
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
          postingDate: pr.receiptDate,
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
          postingDate: pr.receiptDate,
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

  const ctx = systemServiceOf(
    { db, companyId, userId: USER, companyGroupId: groupId },
    groupId
  );

  // 15. Bank Registers & Staged Uncleared Bank Items (Group D)
  let operatingBankId = "";
  let payrollBankId = "";
  for (const reg of bundle.bankRegisters) {
    const { id: bankId } = (
      await upsertBankAccount(ctx, {
        name: reg.name,
        glAccountId: acctId(reg.accountKey),
        currencyCode: reg.currencyCode,
        openingStatementDate: reg.openingStatementDate,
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
            transactionDate: item.transactionDate,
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
async function importBundleHistoryAndAssets(
  seeded: SeededBundleCompany,
  bundle: CanonicalMigrationBundle
) {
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
      acquisitionDate: a.acquisitionDate,
      inServiceDate: a.inServiceDate,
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
      postingDate: j.postingDate,
      period: j.canonicalPeriod,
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
async function liveGlDebitSignedThrough(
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

// ---------------------------------------------------------------------------
// 1. Group A: Historical Journals Dry-Run Warnings, Idempotency & Conflicts
// ---------------------------------------------------------------------------

test("Group A: importHistoricalJournals warns on fiscal year-end close journals, enforces idempotency and conflict refusal, and persists dimensions", async ({
  db
}) => {
  const bundle = normalizeSage50Snapshot(buildSage50SourceSnapshot());
  const seeded = await seedCompanyFromBundle(db, bundle);

  // Dry-run with (a) a Balance Sheet anchor on 2023-12-31 (NO warning) and
  // (b) a legacy physical year-end closing journal on 2024-12-31 hitting
  // Retained Earnings against Sales Revenue (MUST warn!).
  const dryRunWithYeClose = (
    await importHistoricalJournals(seeded.ctx, {
      sourceSystem: "sage50-us",
      sourceCompanyId: "00142",
      snapshotId: "snap-ye-warn",
      cutoverDate: seeded.cutoverDate,
      dryRun: true,
      rows: [
        {
          externalId: "anchor-2023",
          postingDate: "2023-12-31",
          description: "Opening Balance Sheet Anchor",
          lines: [
            {
              accountId: seeded.accountByKey.get("cash_operating")!,
              debit: 50000,
              credit: 0
            },
            {
              accountId: seeded.accountByKey.get("retained_earnings")!,
              debit: 0,
              credit: 50000
            }
          ]
        },
        {
          externalId: "legacy-ye-close-2024",
          postingDate: "2024-12-31",
          description: "Legacy Physical Year-End Close",
          lines: [
            {
              accountId: seeded.accountByKey.get("sales_revenue")!,
              debit: 24000,
              credit: 0
            },
            {
              accountId: seeded.accountByKey.get("retained_earnings")!,
              debit: 0,
              credit: 24000
            }
          ]
        }
      ]
    })
  ).unwrap();

  expect(dryRunWithYeClose.status).toBe("preview");
  expect(dryRunWithYeClose.canCommit).toBe(true);
  expect(dryRunWithYeClose.confirmationToken).toEqual(expect.any(String));
  expect(dryRunWithYeClose.warnings).toHaveLength(1);
  expect(dryRunWithYeClose.warnings[0]).toMatchObject({
    code: "FiscalYearEndClosingJournalDetected",
    externalId: "legacy-ye-close-2024",
    postingDate: "2024-12-31"
  });

  // Side-effect-free guarantee: zero journals written on dryRun
  const journalsAfterPreview = await db
    .selectFrom("journal")
    .select("id")
    .where("companyId", "=", seeded.companyId)
    .where("sourceType", "=", "Historical")
    .execute();
  expect(journalsAfterPreview).toEqual([]);

  // Refuses unbalanced journal and postingDate >= cutoverDate
  const unbalanced = await importHistoricalJournals(seeded.ctx, {
    sourceSystem: "sage50-us",
    sourceCompanyId: "00142",
    snapshotId: "snap-invalid",
    cutoverDate: seeded.cutoverDate,
    dryRun: false,
    rows: [
      {
        externalId: "bad-unbalanced",
        postingDate: "2026-09-30",
        description: "Unbalanced",
        lines: [
          {
            accountId: seeded.accountByKey.get("cash_operating")!,
            debit: 100,
            credit: 0
          },
          {
            accountId: seeded.accountByKey.get("sales_revenue")!,
            debit: 0,
            credit: 99
          }
        ]
      }
    ]
  });
  expect(unbalanced).toBeRefused("MigrationBatchInvalid");

  const afterCutoverDate = await importHistoricalJournals(seeded.ctx, {
    sourceSystem: "sage50-us",
    sourceCompanyId: "00142",
    snapshotId: "snap-invalid",
    cutoverDate: seeded.cutoverDate,
    dryRun: false,
    rows: [
      {
        externalId: "bad-post-cutover",
        postingDate: seeded.cutoverDate,
        description: "On cutover date",
        lines: [
          {
            accountId: seeded.accountByKey.get("cash_operating")!,
            debit: 100,
            credit: 0
          },
          {
            accountId: seeded.accountByKey.get("sales_revenue")!,
            debit: 0,
            credit: 100
          }
        ]
      }
    ]
  });
  expect(afterCutoverDate).toBeRefused("MigrationBatchInvalid");

  // Commit a balanced journal touching an INACTIVE leaf account + dimension tags
  const cleanBatch = {
    sourceSystem: "sage50-us",
    sourceCompanyId: "00142",
    snapshotId: "snap-clean-1",
    cutoverDate: seeded.cutoverDate,
    dryRun: false,
    rows: [
      {
        externalId: "hist-2024-04-scrap",
        postingDate: "2024-04-15",
        description: "Historical scrap income on inactive account",
        lines: [
          {
            accountId: seeded.accountByKey.get("cash_operating")!,
            debit: 600,
            credit: 0,
            description: "Scrap proceeds"
          },
          {
            accountId: seeded.accountByKey.get("legacy_scrap_income")!,
            debit: 0,
            credit: 600,
            description: "Legacy scrap revenue",
            dimensions: [
              { dimensionKey: "Department", valueKey: "CNC Machining" },
              { dimensionKey: "Plant", valueKey: "Austin Plant" }
            ]
          }
        ]
      }
    ]
  };
  const preview = (
    await importHistoricalJournals(seeded.ctx, { ...cleanBatch, dryRun: true })
  ).unwrap();
  expect(preview.warnings).toEqual([]);
  const committed = (
    await importHistoricalJournals(seeded.ctx, {
      ...cleanBatch,
      confirmationToken: preview.confirmationToken!
    })
  ).unwrap();
  expect(committed.status).toBe("applied");
  expect(committed.createdIds).toHaveLength(1);

  // Verify Provisional, Historical, NULL period, and journalLineDimension rows
  const createdJournal = await db
    .selectFrom("journal")
    .select(["id", "status", "sourceType", "accountingPeriodId"])
    .where("companyId", "=", seeded.companyId)
    .where("id", "=", committed.createdIds[0]!)
    .executeTakeFirstOrThrow();
  expect(createdJournal).toEqual({
    id: committed.createdIds[0],
    status: "Provisional",
    sourceType: "Historical",
    accountingPeriodId: null
  });
  const dimRows = await db
    .selectFrom("journalLineDimension as d")
    .innerJoin("journalLine as l", (join) =>
      join
        .onRef("l.id", "=", "d.journalLineId")
        .onRef("l.companyId", "=", "d.companyId")
    )
    .select(["d.dimensionId", "d.valueId"])
    .where("l.companyId", "=", seeded.companyId)
    .where("l.journalId", "=", committed.createdIds[0]!)
    .execute();
  expect(dimRows).toHaveLength(2);
  expect(dimRows).toEqual(
    expect.arrayContaining([
      {
        dimensionId: seeded.dimensionIdByKey.get("department"),
        valueId: seeded.dimensionValueIdByKey.get("department:machining")
      },
      {
        dimensionId: seeded.dimensionIdByKey.get("plant"),
        valueId: seeded.dimensionValueIdByKey.get("plant:austin")
      }
    ])
  );

  // Identical retry -> status: "unchanged", zero duplicates
  const replay = (
    await importHistoricalJournals(seeded.ctx, cleanBatch)
  ).unwrap();
  expect(replay.status).toBe("unchanged");
  expect(replay.createdIds).toEqual([]);
  expect(replay.skippedExternalIds).toEqual(["hist-2024-04-scrap"]);

  // Mutated payload for the same externalId -> MigrationPayloadConflict
  const conflict = await importHistoricalJournals(seeded.ctx, {
    ...cleanBatch,
    rows: [
      {
        ...cleanBatch.rows[0]!,
        lines: [
          {
            accountId: seeded.accountByKey.get("cash_operating")!,
            debit: 650,
            credit: 0,
            description: "Scrap proceeds"
          },
          {
            accountId: seeded.accountByKey.get("legacy_scrap_income")!,
            debit: 0,
            credit: 650,
            description: "Legacy scrap revenue"
          }
        ]
      }
    ]
  });
  expect(conflict).toBeRefused("MigrationPayloadConflict");
});

// ---------------------------------------------------------------------------
// 2. Group D: Opening Fixed Assets Bulk Import & Post-Cutover Depreciation
// ---------------------------------------------------------------------------

test("Group D: importOpeningFixedAssets supports Active & Under Construction assets, idempotency, conflict refusal, and post-cutover depreciation reconciliation", async ({
  db
}) => {
  const bundle = normalizeSage50Snapshot(buildSage50SourceSnapshot());
  const seeded = await seedCompanyFromBundle(db, bundle);

  // Under Construction asset with non-zero accumulatedDepreciation is refused
  const badCip = await importOpeningFixedAssets(seeded.ctx, {
    sourceSystem: "sage50-us",
    sourceCompanyId: "00142",
    snapshotId: "snap-fa-bad",
    cutoverDate: seeded.cutoverDate,
    dryRun: false,
    rows: [
      {
        externalId: "FA-CIP-BAD",
        name: "In-Progress Press",
        fixedAssetClassId: seeded.cipClassId,
        status: "Under Construction",
        acquisitionDate: "2026-08-01",
        acquisitionCost: 15000,
        accumulatedDepreciation: 500
      }
    ]
  });
  expect(badCip).toBeRefused("MigrationBatchInvalid");

  // Valid Active + Under Construction batch preview + commit
  const batch = {
    sourceSystem: "sage50-us",
    sourceCompanyId: "00142",
    snapshotId: "snap-fa-1",
    cutoverDate: seeded.cutoverDate,
    dryRun: false,
    rows: [
      ...bundle.openingFixedAssets.map((a) => ({
        externalId: a.sourceAssetId,
        fixedAssetId: a.assetNumber,
        name: a.name,
        fixedAssetClassId: seeded.machineryClassId,
        status: "Active" as const,
        acquisitionDate: a.acquisitionDate,
        inServiceDate: a.inServiceDate,
        acquisitionCost: a.acquisitionCost,
        accumulatedDepreciation: a.accumulatedDepreciation,
        depreciationMethod: a.depreciationMethod,
        usefulLifeMonths: a.usefulLifeMonths,
        residualValuePercent: 0
      })),
      {
        externalId: "FA-CIP-001",
        fixedAssetId: "FA-CIP-001",
        name: "Robot Cell Build",
        fixedAssetClassId: seeded.cipClassId,
        status: "Under Construction" as const,
        acquisitionDate: "2026-09-15",
        acquisitionCost: 10000,
        accumulatedDepreciation: 0
      }
    ]
  };

  const preview = (
    await importOpeningFixedAssets(seeded.ctx, { ...batch, dryRun: true })
  ).unwrap();
  expect(preview.status).toBe("preview");
  expect(preview.canCommit).toBe(true);
  expect(preview.summary.createCount).toBe(3);

  const committed = (
    await importOpeningFixedAssets(seeded.ctx, {
      ...batch,
      confirmationToken: preview.confirmationToken!
    })
  ).unwrap();
  expect(committed.status).toBe("applied");
  expect(committed.createdIds).toHaveLength(3);

  // Under Construction asset recorded its fixedAssetCipCost row
  const cipAssetId = committed.entityIdByExternalId["FA-CIP-001"]!;
  const cipRows = await db
    .selectFrom("fixedAssetCipCost")
    .select(["amount", "costDate"])
    .where("companyId", "=", seeded.companyId)
    .where("fixedAssetId", "=", cipAssetId)
    .execute();
  expect(cipRows).toEqual([{ amount: 10000, costDate: "2026-09-15" }]);

  // Identical retry -> unchanged
  const replay = (await importOpeningFixedAssets(seeded.ctx, batch)).unwrap();
  expect(replay.status).toBe("unchanged");
  expect(replay.createdIds).toEqual([]);
  expect(replay.skippedExternalIds).toHaveLength(3);

  // Mutated payload -> MigrationPayloadConflict
  const conflict = await importOpeningFixedAssets(seeded.ctx, {
    ...batch,
    rows: [
      {
        ...batch.rows[0]!,
        acquisitionCost: batch.rows[0]!.acquisitionCost + 100
      }
    ]
  });
  expect(conflict).toBeRefused("MigrationPayloadConflict");

  // Cutover reader sees exact opening cost and accumulated depreciation
  const cutoverAssets = await getCutoverFixedAssets(db, {
    companyId: seeded.companyId,
    cutoverDate: seeded.cutoverDate
  });
  expect(cutoverAssets).toHaveLength(3);
  const totalCost = round(cutoverAssets.reduce((s, a) => s + a.cost, 0));
  const totalAccum = round(
    cutoverAssets.reduce((s, a) => s + a.accumulatedDepreciation, 0)
  );
  // Bundle machinery assets ($180,000 cost, $45,000 accum) + $10,000 CIP
  expect(totalCost).toBe(190000);
  expect(totalAccum).toBe(45000);
});

// ---------------------------------------------------------------------------
// 3. Full 3-Year Historical Handover + Group E APIs + Bank PreCleared +
//    Multi-Year Balance Sheet + Trial Balance + Snapshots + Depreciation +
//    Post-Cutover Close + Idempotent Activation Recovery
// ---------------------------------------------------------------------------

test("Groups A/D/E: full 3-year historical handover activates atomically with zero clearing, ties multi-year BS & TB, pre-clears banks, closes 34 periods with snapshots, reconciles depreciation & first close, and supports timeout recovery", async ({
  db,
  client
}) => {
  const bundle = normalizeSage50Snapshot(buildSage50SourceSnapshot());
  const projection = projectEconomicEquivalence(bundle);
  const seeded = await seedCompanyFromBundle(db, bundle);

  await importBundleHistoryAndAssets(seeded, bundle);

  // Group E: getCutoverReadiness
  const readiness = (
    await getCutoverReadiness(seeded.ctx, { cutoverDate: seeded.cutoverDate })
  ).unwrap();
  expect(readiness.passed).toBe(true);
  expect(readiness.bankOpening.passed).toBe(true);
  expect(readiness.bankOpening.stagedItemCount).toBe(3);
  expect(readiness.historicalGl).toMatchObject({
    hasHistoricalGl: true,
    earliestDate: "2023-12-31",
    latestDate: "2026-09-30",
    // Anchor month 2023-12 + 33 monthly periods 2024-01..2026-09 = 34 months
    periodCount: 34,
    journalsOnOrAfterCutover: 0,
    imbalance: 0
  });
  expect(
    readiness.checks.find((c) => c.key === "bank-opening-tieout")
  ).toMatchObject({ passed: true, count: 0 });

  // Group E: setCutoverItemCost (set then clear so preserved layers remain intact)
  (
    await setCutoverItemCost(seeded.ctx, {
      itemId: seeded.fifoItemId,
      unitCost: 11.5
    })
  ).unwrap();
  (
    await setCutoverItemCost(seeded.ctx, {
      itemId: seeded.fifoItemId,
      unitCost: null
    })
  ).unwrap();

  // Group E: saveOpeningTrialBalance with 1-cent mismatch -> HistoricalTrialBalanceMismatch
  const expectedTbLines = Object.entries(projection.closingBalancesByAccount)
    .filter(([, bal]) => Math.abs(bal) > 0.0001)
    .map(([key, debitSignedBal]) => ({
      accountId: seeded.accountByKey.get(key as CanonicalAccountKey)!,
      debit: debitSignedBal > 0 ? round(debitSignedBal) : 0,
      credit: debitSignedBal < 0 ? round(-debitSignedBal) : 0
    }));

  // Save a 1-cent mismatched draft TB (using only active accounts so save succeeds)
  const mismatchedDraftTb = expectedTbLines
    .filter(
      (l) => l.accountId !== seeded.accountByKey.get("legacy_scrap_income")
    )
    .map((l) =>
      l.accountId === seeded.accountByKey.get("prepaid_insurance")
        ? { ...l, debit: round(l.debit + 0.01) }
        : l
    );
  (
    await saveOpeningTrialBalance(seeded.ctx, {
      cutoverDate: seeded.cutoverDate,
      lines: mismatchedDraftTb
    })
  ).unwrap();

  const clearingWithMismatch = (
    await getMigrationClearing(seeded.ctx, {
      cutoverDate: seeded.cutoverDate,
      preservePreCutoverLayers: true
    })
  ).unwrap();
  expect(
    clearingWithMismatch.historicalGl.trialBalanceMismatches.length
  ).toBeGreaterThan(0);
  expect(clearingWithMismatch.canActivate).toBe(false);
  expect(clearingWithMismatch.confirmationToken).toBeNull();

  const refusedDraftMismatch = await enableAccountingCutover(seeded.ctx, {
    cutoverDate: seeded.cutoverDate,
    confirmation: seeded.companyName,
    preservePreCutoverLayers: true
  });
  expect(refusedDraftMismatch).toBeRefused("HistoricalTrialBalanceMismatch");

  // Clear the draft opening TB so Historical GL drives cutover directly (D4)
  (
    await saveOpeningTrialBalance(seeded.ctx, {
      cutoverDate: seeded.cutoverDate,
      lines: []
    })
  ).unwrap();

  // Group E: getMigrationClearing -> clean, zero clearing, returns confirmationToken!
  const clearingPreview = (
    await getMigrationClearing(seeded.ctx, {
      cutoverDate: seeded.cutoverDate,
      preservePreCutoverLayers: true
    })
  ).unwrap();
  expect(clearingPreview.passed).toBe(true);
  expect(clearingPreview.canActivate).toBe(true);
  expect(clearingPreview.total).toBe(0);
  expect(clearingPreview.isClearingZero).toBe(true);
  expect(clearingPreview.reconciliationBlockers).toEqual([]);
  expect(clearingPreview.bankOpening.passed).toBe(true);
  expect(clearingPreview.bankOpening.stagedItemCount).toBe(3);
  expect(clearingPreview.confirmationToken).toEqual(expect.any(String));

  const staleToken = clearingPreview.confirmationToken!;

  // API-key caller omitting confirmationToken MUST be refused with StaleConfirmation
  const apiKeyCaller = callersOf(
    { db, companyId: seeded.companyId, groupId: seeded.groupId },
    client
  ).apiKey({ "settings.accounting": "all" });
  const missingTokenRefused = await enableAccountingCutover(apiKeyCaller, {
    cutoverDate: seeded.cutoverDate,
    confirmation: seeded.companyName,
    preservePreCutoverLayers: true
  });
  expect(missingTokenRefused).toBeRefused("StaleConfirmation");

  // Mutating state after preview invalidates staleToken -> StaleConfirmation!
  await setCutoverItemCost(seeded.ctx, {
    itemId: seeded.fifoItemId,
    unitCost: 99
  });
  const staleRefused = await enableAccountingCutover(seeded.ctx, {
    cutoverDate: seeded.cutoverDate,
    confirmation: seeded.companyName,
    confirmationToken: staleToken,
    preservePreCutoverLayers: true
  });
  expect(staleRefused).toBeRefused("StaleConfirmation");
  // Restore override so layers match Historical GL again
  (
    await setCutoverItemCost(seeded.ctx, {
      itemId: seeded.fifoItemId,
      unitCost: null
    })
  ).unwrap();

  // Passing a 1-cent-off expectedTrialBalance refuses with HistoricalTrialBalanceMismatch
  const freshPreview = (
    await getMigrationClearing(seeded.ctx, {
      cutoverDate: seeded.cutoverDate,
      preservePreCutoverLayers: true
    })
  ).unwrap();
  expect(freshPreview.confirmationToken).toEqual(expect.any(String));

  const badExpectedTb = expectedTbLines.map((l) =>
    l.accountId === seeded.accountByKey.get("prepaid_insurance")
      ? { ...l, debit: round(l.debit + 0.01) }
      : l
  );
  const tbAssertionRefused = await enableAccountingCutover(seeded.ctx, {
    cutoverDate: seeded.cutoverDate,
    confirmation: seeded.companyName,
    confirmationToken: freshPreview.confirmationToken!,
    preservePreCutoverLayers: true,
    expectedTrialBalance: badExpectedTb
  });
  expect(tbAssertionRefused).toBeRefused("HistoricalTrialBalanceMismatch");

  // Atomic activation with fresh confirmationToken, idempotencyKey, and exact expectedTrialBalance!
  const idempotencyKey = `cutover-sage-${seeded.prefix}`;
  const activatePayload = {
    cutoverDate: seeded.cutoverDate,
    confirmation: seeded.companyName,
    confirmationToken: freshPreview.confirmationToken!,
    idempotencyKey,
    preservePreCutoverLayers: true,
    expectedTrialBalance: expectedTbLines
  };
  const activated = (
    await enableAccountingCutover(seeded.ctx, activatePayload)
  ).unwrap();
  expect(activated.cutoverDate).toBe(seeded.cutoverDate);
  expect(activated.openingJournalId).toEqual(expect.any(String));
  expect(activated.historicalJournalsPromoted).toBe(
    bundle.historicalJournals.length
  );
  expect(activated.historicalPeriodsClosed).toBe(34);
  expect(activated.replayed).toBe(false);

  // ── Proof 1: Zero double-counting & Migration Clearing === 0.00 ───────────
  const liveGlAtCutover = await liveGlDebitSignedThrough(
    db,
    seeded.companyId,
    seeded.accountClassById,
    seeded.asOfDate
  );
  expect(
    liveGlAtCutover.get(seeded.accountByKey.get("migration_clearing")!) ?? 0
  ).toBe(0);
  for (const [key, expectedBal] of Object.entries(
    projection.closingBalancesByAccount
  )) {
    const accountId = seeded.accountByKey.get(key as CanonicalAccountKey)!;
    const actualBal = liveGlAtCutover.get(accountId) ?? 0;
    expect(actualBal, `Account ${key} at ${seeded.asOfDate}`).toBeCloseTo(
      expectedBal,
      2
    );
  }

  // ── Proof 2: Multi-year Balance Sheet across 2024/2025/2026 boundaries ────
  const bsSeries = await getFinancialStatementPeriodSeries(
    client as unknown as SupabaseClient<Database>,
    seeded.groupId,
    seeded.companyId,
    {
      buckets: [
        { key: "fy2024", start: "2024-01-01", end: "2024-12-31" },
        { key: "fy2025", start: "2025-01-01", end: "2025-12-31" },
        { key: "fy2026q3", start: "2026-01-01", end: "2026-09-30" }
      ],
      includeCurrentYearEarnings: true
    }
  );
  expect(bsSeries.error).toBeNull();
  const bsRows = bsSeries.data!;
  const bsRow = (id: string) => bsRows.find((r) => r.id === id);
  const reRow = bsRow(seeded.accountByKey.get("retained_earnings")!);
  const niRow = bsRow(NET_INCOME_ACCOUNT_ID);
  const equityGroupRow = bsRow(`${seeded.prefix}-grp-equity`);
  const bsRootRow = bsRow(`${seeded.prefix}-root-bs`);

  // Every fiscal boundary ties Assets === Liabilities + Equity (root === 0)
  for (const key of ["fy2024", "fy2025", "fy2026q3"] as const) {
    expect(
      bsRootRow?.periods[key]?.balanceAtDate ?? NaN,
      `Balance sheet root at ${key}`
    ).toBeCloseTo(0, 2);
  }
  // Prior fiscal years' profit rolled into Retained Earnings, FYTD in Net Income
  expect(reRow?.periods.fy2024?.balanceAtDate).toBeCloseTo(24500, 2);
  expect(niRow?.periods.fy2024?.balanceAtDate).toBeCloseTo(24000, 2);
  expect(reRow?.periods.fy2025?.balanceAtDate).toBeCloseTo(48500, 2);
  expect(niRow?.periods.fy2025?.balanceAtDate).toBeCloseTo(30000, 2);
  expect(reRow?.periods.fy2026q3?.balanceAtDate).toBeCloseTo(78500, 2);
  expect(niRow?.periods.fy2026q3?.balanceAtDate).toBeCloseTo(21000, 2);
  expect(equityGroupRow?.periods.fy2026q3?.balanceAtDate).toBeCloseTo(
    199500,
    2
  );

  // ── Proof 3: Trial Balance Debits & Credits tie to GL ─────────────────────
  const tbActivity = await sql<{
    accountId: string;
    debits: number;
    credits: number;
  }>`
    SELECT "accountId", "debits", "credits"
    FROM "accountActivityByCompany"(
      ${seeded.groupId},
      ${seeded.companyId},
      '2023-01-01'::date,
      ${seeded.asOfDate}::date
    )
  `.execute(db);
  const sumDebits = round(
    tbActivity.rows.reduce((s, r) => s + Number(r.debits ?? 0), 0)
  );
  const sumCredits = round(
    tbActivity.rows.reduce((s, r) => s + Number(r.credits ?? 0), 0)
  );
  expect(sumDebits).toBeGreaterThan(0);
  expect(sumDebits).toBeCloseTo(sumCredits, 2);
  for (const row of tbActivity.rows) {
    const netTb = round(Number(row.debits ?? 0) - Number(row.credits ?? 0));
    const live = liveGlAtCutover.get(row.accountId) ?? 0;
    expect(netTb, `TB vs GL for ${row.accountId}`).toBeCloseTo(live, 2);
  }

  // ── Proof 4: All 34 historical periods Closed with exact snapshots ────────
  const closedPeriods = await db
    .selectFrom("accountingPeriod")
    .select([
      "id",
      sql<string>`"startDate"::text`.as("startDate"),
      sql<string>`"endDate"::text`.as("endDate"),
      "closeStatus"
    ])
    .where("companyId", "=", seeded.companyId)
    .where("endDate", "<", seeded.cutoverDate)
    .orderBy("startDate")
    .execute();
  expect(closedPeriods).toHaveLength(34);
  expect(closedPeriods.every((p) => p.closeStatus === "Closed")).toBe(true);

  const lastHistoricalPeriod = closedPeriods.at(-1)!;
  expect(lastHistoricalPeriod.endDate).toBe("2026-09-30");
  const lastSnapshots = await db
    .selectFrom("accountingPeriodBalance")
    .select(["accountId", "endingBalance"])
    .where("companyId", "=", seeded.companyId)
    .where("accountingPeriodId", "=", lastHistoricalPeriod.id)
    .execute();
  const snapByAccount = new Map(
    lastSnapshots.map((s) => [s.accountId, Number(s.endingBalance)])
  );
  for (const [key, expectedDebit] of Object.entries(
    projection.closingBalancesByAccount
  )) {
    const accountId = seeded.accountByKey.get(key as CanonicalAccountKey)!;
    const cls = seeded.accountClassById.get(accountId)!;
    const snapDebit = round(
      debitSigned(cls, snapByAccount.get(accountId) ?? 0)
    );
    expect(snapDebit, `Snapshot for ${key} on 2026-09-30`).toBeCloseTo(
      expectedDebit,
      2
    );
  }

  // ── Proof 5: Bank PreCleared ($100k + -$97k) leaving 3 uncleared open ────
  const preClearedMatches = await db
    .selectFrom("bankReconciliationMatch as m")
    .innerJoin("bankReconciliationMatchJournalLine as ml", (join) =>
      join
        .onRef("ml.matchId", "=", "m.id")
        .onRef("ml.companyId", "=", "m.companyId")
    )
    .innerJoin("journalLine as jl", (join) =>
      join
        .onRef("jl.id", "=", "ml.journalLineId")
        .onRef("jl.companyId", "=", "ml.companyId")
    )
    .select(["m.bankAccountId", "m.matchSource", "jl.amount", "jl.description"])
    .where("m.companyId", "=", seeded.companyId)
    .where("m.matchSource", "=", "PreCleared")
    .orderBy("jl.amount")
    .execute();
  const opPreCleared = preClearedMatches.filter(
    (r) => r.bankAccountId === seeded.operatingBankId
  );
  expect(opPreCleared).toEqual([
    {
      bankAccountId: seeded.operatingBankId,
      matchSource: "PreCleared",
      amount: -97000,
      description: HISTORICAL_RECLASS_DESCRIPTION
    },
    {
      bankAccountId: seeded.operatingBankId,
      matchSource: "PreCleared",
      amount: 100000,
      description: OPENING_STATEMENT_BALANCE_DESCRIPTION
    }
  ]);
  const prPreCleared = preClearedMatches.filter(
    (r) => r.bankAccountId === seeded.payrollBankId
  );
  expect(prPreCleared).toEqual([
    {
      bankAccountId: seeded.payrollBankId,
      matchSource: "PreCleared",
      amount: -25000,
      description: HISTORICAL_RECLASS_DESCRIPTION
    },
    {
      bankAccountId: seeded.payrollBankId,
      matchSource: "PreCleared",
      amount: 25000,
      description: OPENING_STATEMENT_BALANCE_DESCRIPTION
    }
  ]);

  // ── Proof 6: First post-cutover depreciation run (2026-10-31) reconciles ──
  const sysCtx = callersOf(
    { db, companyId: seeded.companyId, groupId: seeded.groupId },
    client
  ).system();
  const depRun = (
    await createDepreciationRun(sysCtx, { periodEnd: "2026-10-31" })
  ).unwrap();
  (
    await postDepreciationRun(sysCtx, { depreciationRunId: depRun.id })
  ).unwrap();
  // CNC ($120k / 120m = $1,000/mo) + CMM ($60k / 120m = $500/mo) = $1,500
  const depLines = await db
    .selectFrom("depreciationRunLine")
    .select(["fixedAssetId", "amount"])
    .where("companyId", "=", seeded.companyId)
    .where("depreciationRunId", "=", depRun.id)
    .orderBy("amount")
    .execute();
  expect(depLines.map((l) => Number(l.amount))).toEqual([500, 1000]);

  const liveGlOct = await liveGlDebitSignedThrough(
    db,
    seeded.companyId,
    seeded.accountClassById,
    "2026-10-31"
  );
  expect(
    liveGlOct.get(
      seeded.accountByKey.get("accumulated_depreciation_machinery")!
    )
  ).toBeCloseTo(-46500, 2);

  // ── Proof 7: Post-cutover operational posting + Oct bank recons + close ───
  const octInvId = `${seeded.prefix}-oct-inv-1`;
  const customerId = [...seeded.customerIdByKey.values()][0]!;
  await seedBatch({ db }, async (trx) => {
    const opp = await trx
      .insertInto("opportunity")
      .values({ companyId: seeded.companyId, customerId })
      .returning("id")
      .executeTakeFirstOrThrow();
    await trx
      .insertInto("salesInvoice")
      .values({
        id: octInvId,
        invoiceId: "SINV-OCT-001",
        customerId,
        opportunityId: opp.id,
        currencyCode: "USD",
        exchangeRate: 1,
        status: "Draft",
        dateIssued: "2026-10-15",
        dateDue: "2026-11-14",
        postingDate: "2026-10-15",
        companyId: seeded.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("salesInvoiceShipment")
      .values({ id: octInvId, companyId: seeded.companyId, createdBy: USER })
      .execute();
    await trx
      .insertInto("salesInvoiceLine")
      .values({
        invoiceId: octInvId,
        invoiceLineType: "Service",
        itemId: seeded.fifoItemId,
        quantity: 1,
        unitPrice: 5000,
        exchangeRate: 1,
        unitOfMeasureCode: "EA",
        companyId: seeded.companyId,
        createdBy: USER
      })
      .execute();
  });
  const postedInv = await invokePosting(
    seeded.ctx,
    "post-sales-invoice",
    { invoiceId: octInvId },
    postSalesInvoice
  );
  expect(postedInv.error).toBeNull();

  // October Operating Bank Reconciliation: sees EXACTLY the 3 uncleared items!
  (
    await importBankStatementLines(seeded.ctx, {
      bankAccountId: seeded.operatingBankId,
      dryRun: false,
      lines: [
        {
          externalId: "oct-stmt-chk-1",
          transactionDate: "2026-10-03",
          currencyCode: "USD",
          amount: -4000
        },
        {
          externalId: "oct-stmt-chk-2",
          transactionDate: "2026-10-04",
          currencyCode: "USD",
          amount: -1000
        },
        {
          externalId: "oct-stmt-dep-1",
          transactionDate: "2026-10-02",
          currencyCode: "USD",
          amount: 2000
        }
      ]
    })
  ).unwrap();
  const octOpRec = (
    await createBankReconciliation(seeded.ctx, {
      bankAccountId: seeded.operatingBankId,
      statementDate: "2026-10-31",
      endingStatementBalance: 97000
    })
  ).unwrap();
  const octOpDetail = (
    await getBankReconciliation(seeded.ctx, {
      bankAccountId: seeded.operatingBankId,
      id: octOpRec.id
    })
  ).unwrap();
  expect(octOpDetail.beginningBalance).toBe(100000);
  // Only the 3 staged uncleared opening items appear (NOT $100k or -$97k!)
  expect(octOpDetail.journalLines).toHaveLength(3);
  expect(
    octOpDetail.journalLines.map((l) => Number(l.amount)).sort((a, b) => a - b)
  ).toEqual([-4000, -1000, 2000]);

  // Match all 3 opening items and complete Operating Checking reconciliation
  (
    await matchBankReconciliationLines(seeded.ctx, {
      bankAccountId: seeded.operatingBankId,
      id: octOpRec.id,
      statementLineIds: octOpDetail.statementLines.map((l) => l.id),
      journalLineIds: octOpDetail.journalLines.map((l) => l.id)
    })
  ).unwrap();
  (
    await completeBankReconciliation(seeded.ctx, {
      bankAccountId: seeded.operatingBankId,
      id: octOpRec.id
    })
  ).unwrap();

  // Complete Payroll Checking October reconciliation (zero items, unchanged $25k)
  const octPrRec = (
    await createBankReconciliation(seeded.ctx, {
      bankAccountId: seeded.payrollBankId,
      statementDate: "2026-10-31",
      endingStatementBalance: 25000
    })
  ).unwrap();
  const octPrDetail = (
    await getBankReconciliation(seeded.ctx, {
      bankAccountId: seeded.payrollBankId,
      id: octPrRec.id
    })
  ).unwrap();
  expect(octPrDetail.journalLines).toEqual([]);
  expect(octPrDetail.summary).toMatchObject({
    difference: 0,
    bookVariance: 0,
    isBalanced: true
  });
  (
    await completeBankReconciliation(seeded.ctx, {
      bankAccountId: seeded.payrollBankId,
      id: octPrRec.id
    })
  ).unwrap();

  // Lock & close October 2026 period cleanly!
  const octPeriod = await db
    .selectFrom("accountingPeriod")
    .select("id")
    .where("companyId", "=", seeded.companyId)
    .where("startDate", "=", "2026-10-01")
    .executeTakeFirstOrThrow();
  const lockRes = await lockAccountingPeriod(
    client as unknown as SupabaseClient<Database>,
    {
      companyId: seeded.companyId,
      periodId: octPeriod.id,
      userId: USER
    }
  );
  expect(lockRes.error).toBeNull();
  const closeRes = await closeAccountingPeriod(
    client as unknown as SupabaseClient<Database>,
    db,
    {
      companyId: seeded.companyId,
      companyGroupId: seeded.groupId,
      periodId: octPeriod.id,
      userId: USER
    }
  );
  expect(closeRes.error).toBeNull();

  // ── Proof 8: Timeout recovery & double-activation refusal ─────────────────
  // Identical retry with matching idempotencyKey returns original result safely
  const recovered = (
    await enableAccountingCutover(seeded.ctx, activatePayload)
  ).unwrap();
  expect(recovered).toEqual({ ...activated, replayed: true });

  // Same idempotencyKey with mutated parameter refuses with AlreadyActivated
  const mutatedKeyRetry = await enableAccountingCutover(seeded.ctx, {
    ...activatePayload,
    preservePreCutoverLayers: false
  });
  expect(mutatedKeyRetry).toBeRefused("AlreadyActivated");

  // Second activation without idempotencyKey refuses with AlreadyActivated
  const secondNoKey = await enableAccountingCutover(seeded.ctx, {
    cutoverDate: seeded.cutoverDate,
    confirmation: seeded.companyName
  });
  expect(secondNoKey).toBeRefused("AlreadyActivated");

  // Post-cutover pre-activation staging APIs all refuse with AlreadyActivated
  expect(
    await importHistoricalJournals(seeded.ctx, {
      sourceSystem: "sage50-us",
      sourceCompanyId: "00142",
      snapshotId: "snap-post",
      dryRun: false,
      rows: [
        {
          externalId: "late-hist",
          postingDate: "2026-09-30",
          description: "Late",
          lines: [
            {
              accountId: seeded.accountByKey.get("cash_operating")!,
              debit: 10,
              credit: 0
            },
            {
              accountId: seeded.accountByKey.get("sales_revenue")!,
              debit: 0,
              credit: 10
            }
          ]
        }
      ]
    })
  ).toBeRefused("AlreadyActivated");
  expect(
    await importOpeningFixedAssets(seeded.ctx, {
      sourceSystem: "sage50-us",
      sourceCompanyId: "00142",
      snapshotId: "snap-post",
      dryRun: false,
      rows: [
        {
          externalId: "late-fa",
          name: "Late Machine",
          fixedAssetClassId: seeded.machineryClassId,
          status: "Active",
          acquisitionDate: "2026-09-01",
          acquisitionCost: 1000,
          accumulatedDepreciation: 0
        }
      ]
    })
  ).toBeRefused("AlreadyActivated");
  expect(
    await saveOpeningTrialBalance(seeded.ctx, {
      cutoverDate: seeded.cutoverDate,
      lines: []
    })
  ).toBeRefused("AlreadyActivated");
  expect(
    await setCutoverItemCost(seeded.ctx, {
      itemId: seeded.fifoItemId,
      unitCost: 10
    })
  ).toBeRefused("AlreadyActivated");
});

// ---------------------------------------------------------------------------
// 4. Dual-Source Clean Equivalence Proof (Sage 50 vs NetSuite/QBD)
// ---------------------------------------------------------------------------

test("Dual-source equivalence: Sage 50 and NetSuite/QBD full migrations into separate companies produce identical ending balances, period snapshots, and control totals", async ({
  db,
  client
}) => {
  const sageBundle = normalizeSage50Snapshot(buildSage50SourceSnapshot());
  const nsBundle = normalizeNetSuiteQbdSnapshot(
    buildNetSuiteQbdSourceSnapshot()
  );

  const runFullMigration = async (bundle: CanonicalMigrationBundle) => {
    const seeded = await seedCompanyFromBundle(db, bundle);
    await importBundleHistoryAndAssets(seeded, bundle);
    const clearing = (
      await getMigrationClearing(seeded.ctx, {
        cutoverDate: seeded.cutoverDate,
        preservePreCutoverLayers: true
      })
    ).unwrap();
    expect(clearing.reconciliationBlockers).toEqual([]);
    expect(clearing.bankOpening.passed).toBe(true);
    expect(clearing.historicalGl.trialBalanceMismatches).toEqual([]);
    expect(clearing.total).toBe(0);
    expect(clearing.canActivate).toBe(true);

    const activated = (
      await enableAccountingCutover(seeded.ctx, {
        cutoverDate: seeded.cutoverDate,
        confirmation: seeded.companyName,
        confirmationToken: clearing.confirmationToken!,
        preservePreCutoverLayers: true
      })
    ).unwrap();
    expect(activated.historicalPeriodsClosed).toBe(34);

    // Map live GL ending balances by canonical account key
    const liveGl = await liveGlDebitSignedThrough(
      db,
      seeded.companyId,
      seeded.accountClassById,
      seeded.asOfDate
    );
    const glByCanonicalKey: Record<string, number> = {};
    for (const acct of bundle.chartOfAccounts) {
      glByCanonicalKey[acct.accountKey] =
        liveGl.get(seeded.accountByKey.get(acct.accountKey)!) ?? 0;
    }

    // Map every closed historical period's snapshot by (endDate, canonicalAccountKey)
    const periodRows = await db
      .selectFrom("accountingPeriodBalance as b")
      .innerJoin("accountingPeriod as p", (join) =>
        join
          .onRef("p.id", "=", "b.accountingPeriodId")
          .onRef("p.companyId", "=", "b.companyId")
      )
      .select([
        sql<string>`p."endDate"::text`.as("endDate"),
        "b.accountId",
        "b.endingBalance"
      ])
      .where("b.companyId", "=", seeded.companyId)
      .where("p.endDate", "<", seeded.cutoverDate)
      .execute();

    const keyByAccountId = new Map<string, CanonicalAccountKey>();
    for (const [k, id] of seeded.accountByKey) keyByAccountId.set(id, k);

    const snapshotsByPeriodKey: Record<string, Record<string, number>> = {};
    for (const row of periodRows) {
      const canonicalKey = keyByAccountId.get(row.accountId);
      if (!canonicalKey) continue;
      const cls = seeded.accountClassById.get(row.accountId)!;
      const bucket = snapshotsByPeriodKey[row.endDate] ?? {};
      const val = round(debitSigned(cls, Number(row.endingBalance)));
      bucket[canonicalKey] = val === 0 ? 0 : val;
      snapshotsByPeriodKey[row.endDate] = bucket;
    }

    // Map Balance Sheet virtual-close equity on 2026-09-30
    const bs = await getFinancialStatementPeriodSeries(
      client as unknown as SupabaseClient<Database>,
      seeded.groupId,
      seeded.companyId,
      {
        buckets: [{ key: "asOf", start: "2026-01-01", end: seeded.asOfDate }],
        includeCurrentYearEarnings: true
      }
    );
    expect(bs.error).toBeNull();
    const reBal = bs.data!.find(
      (r) => r.id === seeded.accountByKey.get("retained_earnings")
    )?.periods.asOf?.balanceAtDate;
    const niBal = bs.data!.find((r) => r.id === NET_INCOME_ACCOUNT_ID)?.periods
      .asOf?.balanceAtDate;

    const controlRows = clearing.rows
      .map((r) => ({
        key: keyByAccountId.get(r.accountId) ?? null,
        trialBalance: r.trialBalance,
        carbon: r.carbon,
        difference: r.difference
      }))
      .filter((r) => r.key !== null)
      .sort((a, b) => a.key!.localeCompare(b.key!));

    return {
      glByCanonicalKey,
      snapshotsByPeriodKey,
      retainedEarnings: round(reBal ?? 0),
      netIncome: round(niBal ?? 0),
      controlRows
    };
  };

  const [sageResult, nsResult] = [
    await runFullMigration(sageBundle),
    await runFullMigration(nsBundle)
  ];

  expect(nsResult.glByCanonicalKey).toEqual(sageResult.glByCanonicalKey);
  expect(nsResult.snapshotsByPeriodKey).toEqual(
    sageResult.snapshotsByPeriodKey
  );
  expect(nsResult.controlRows).toEqual(sageResult.controlRows);
  expect(nsResult.retainedEarnings).toBe(sageResult.retainedEarnings);
  expect(nsResult.netIncome).toBe(sageResult.netIncome);
  expect(Object.keys(sageResult.snapshotsByPeriodKey)).toHaveLength(34);
  expect(sageResult.retainedEarnings).toBe(78500);
  expect(sageResult.netIncome).toBe(21000);
});

// Sanity check that non-historical unbooked cutover still works untouched
test("non-historical cutover without staged Historical journals retains identical legacy behavior", async ({
  db
}) => {
  const f = await createUnbookedCompany(db);
  await db
    .updateTable("accountDefault")
    .set({ scrapAccount: f.account("scrap") })
    .where("companyId", "=", f.companyId)
    .execute();
  const ctx = systemServiceOf(f.ctx, f.groupId);
  (
    await saveOpeningTrialBalance(ctx, {
      cutoverDate: f.cutoverDate,
      lines: [
        { accountId: f.account("bank"), debit: 1000, credit: 0 },
        { accountId: f.account("retained-earnings"), debit: 0, credit: 1000 }
      ]
    })
  ).unwrap();
  const clearing = (
    await getMigrationClearing(ctx, { cutoverDate: f.cutoverDate })
  ).unwrap();
  expect(clearing.historicalGl.hasHistoricalGl).toBe(false);
  expect(clearing.canActivate).toBe(true);
  const res = (
    await enableAccountingCutover(ctx, {
      cutoverDate: f.cutoverDate,
      confirmation: f.companyName,
      confirmationToken: clearing.confirmationToken!
    })
  ).unwrap();
  expect(res.historicalJournalsPromoted).toBe(0);
  expect(res.replayed).toBe(false);
});
