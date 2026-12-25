// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Page } from "../registry";

export const LABEL = "Accounting";

const reconciliationTables = [
  "bankStatement",
  "bankStatementLine",
  "bankReconciliation",
  "bankReconciliationMatch",
  "bankReconciliationMatchStatementLine",
  "bankReconciliationMatchJournalLine",
  "bankMatchingRule",
  "accountingCutoverBankItem"
] as const;

export const PAGES = [
  {
    id: "accounting.reporting",
    label: "Reporting",
    maxLevel: "Full",
    tables: ["costLedger", "supplierLedger"],
    // accountingCutoverIgnoredInvoice: settings.accounting, which moved from Accounting.
    readers: ["itemLedger", "accountingCutoverIgnoredInvoice"],
    paths: ["/x/accounting/reports", "/x/reports/"]
  },
  {
    id: "accounting.syncTieOut",
    label: "Sync Tie-Out",
    maxLevel: "View",
    tables: ["accountingSyncTieOut"],
    paths: ["/x/accounting/sync-tieout"]
  },
  {
    id: "accounting.journalEntries",
    label: "Journal Entries",
    maxLevel: "Full",
    exactReads: true,
    tables: ["journal", "journalLine", "journalLineDimension"],
    paths: ["/x/accounting/journals", "/x/journal-entry/"]
  },
  {
    id: "accounting.intercompany",
    label: "Intercompany",
    maxLevel: "Full",
    tables: ["intercompanyTransaction", "intercompanyEliminationLine"],
    paths: ["/x/accounting/intercompany"]
  },
  {
    id: "accounting.accountingPeriods",
    label: "Accounting Periods",
    maxLevel: "Full",
    tables: [
      "accountingPeriod",
      "accountingPeriodBalance",
      "periodCloseTask",
      "periodCloseTaskDefinition"
    ],
    paths: ["/x/accounting/periods"]
  },
  {
    id: "accounting.depreciation",
    label: "Depreciation",
    maxLevel: "Full",
    tables: ["depreciationRun", "depreciationRunLine"],
    paths: ["/x/accounting/depreciation-runs", "/x/depreciation-run/"]
  },
  {
    // Government contracting: the indirect rate runs and the incurred cost statement.
    id: "accounting.indirectRates",
    label: "Indirect Rates",
    maxLevel: "Full",
    tables: ["indirectRate", "indirectRateRun", "indirectExpenseStatement"],
    paths: ["/x/accounting/indirect-rates"]
  },
  {
    id: "accounting.leases",
    label: "Leases",
    maxLevel: "Full",
    tables: ["revenueRecognitionRun"],
    where: { table: "revenueRecognitionRun", column: "type", value: "Lease" },
    children: [{ table: "revenueRecognitionRunLine", via: "runId" }],
    paths: ["/x/accounting/lease-runs"]
  },
  {
    id: "accounting.revenueRecognition",
    label: "Revenue Recognition",
    maxLevel: "Full",
    tables: [
      "revenueRecognitionRun",
      "revenueRecognitionSchedule",
      "projectCostRelief"
    ],
    where: {
      table: "revenueRecognitionRun",
      column: "type",
      value: "Revenue Recognition"
    },
    children: [{ table: "revenueRecognitionRunLine", via: "runId" }],
    paths: ["/x/accounting/revenue-recognition-runs"]
  },
  {
    id: "accounting.assets",
    label: "Assets",
    maxLevel: "Full",
    tables: [
      "fixedAsset",
      "fixedAssetCipCost",
      "fixedAssetDisposal",
      "fixedAssetTransfer",
      "fixedAssetUsageLog"
    ],
    paths: ["/x/accounting/fixed-assets", "/x/fixed-asset/"]
  },
  {
    id: "accounting.fleet",
    label: "Fleet",
    maxLevel: "View",
    tables: [],
    paths: ["/x/accounting/fleet"]
  },
  {
    id: "accounting.taxCodes",
    label: "Tax Codes",
    maxLevel: "Full",
    tables: ["taxCode", "taxCodeComponent"],
    paths: ["/x/accounting/tax-codes"]
  },
  {
    id: "accounting.taxAuthorities",
    label: "Tax Authorities",
    maxLevel: "Full",
    tables: ["taxAuthority"],
    paths: ["/x/accounting/tax-authorities"]
  },
  {
    id: "accounting.taxRegistrations",
    label: "Tax Registrations",
    maxLevel: "Full",
    tables: ["taxRegistration"],
    paths: ["/x/accounting/tax-registrations"]
  },
  {
    // Postings write the ledger; the report only reads it.
    id: "accounting.taxLiability",
    label: "Tax Liability",
    maxLevel: "View",
    tables: ["taxLedger"],
    paths: ["/x/reports/tax-liability"]
  },
  {
    id: "accounting.assetClasses",
    label: "Asset Classes",
    maxLevel: "Full",
    tables: ["fixedAssetClass"],
    paths: ["/x/accounting/asset-classes", "/x/accounting/asset-class/"]
  },
  {
    id: "accounting.chartOfAccounts",
    label: "Chart of Accounts",
    maxLevel: "Full",
    tables: ["account"],
    paths: ["/x/accounting/charts", "/x/accounting/chart-import"]
  },
  {
    id: "accounting.costCenters",
    label: "Cost Centers",
    maxLevel: "Full",
    tables: ["costCenter"],
    paths: ["/x/accounting/cost-centers"]
  },
  {
    id: "accounting.defaultAccounts",
    label: "Default Accounts",
    maxLevel: "Full",
    tables: ["accountDefault"],
    readers: ["itemPostingGroup"],
    paths: ["/x/accounting/defaults"]
  },
  {
    id: "accounting.dimensions",
    label: "Dimensions",
    maxLevel: "Full",
    tables: ["dimension", "dimensionValue"],
    paths: ["/x/accounting/dimensions"]
  },
  {
    id: "accounting.exchangeRates",
    label: "Exchange Rates",
    maxLevel: "Full",
    tables: ["currency", "exchangeRateOverride"],
    paths: ["/x/accounting/exchange-rates"]
  },
  {
    id: "accounting.fiscalYear",
    label: "Fiscal Year",
    maxLevel: "Full",
    tables: ["fiscalYearSettings"],
    // Moved from Settings, which had no screen for it: Company is its most general page.
    alsoWrittenBy: { fiscalYearSettings: ["settings.company"] },
    paths: ["/x/accounting/years"]
  },
  {
    id: "accounting.indirectPools",
    label: "Indirect Pools",
    maxLevel: "Full",
    tables: ["indirectPool", "indirectPoolAccount"],
    paths: ["/x/accounting/indirect-pools"]
  },
  {
    id: "accounting.paymentTerms",
    label: "Payment Terms",
    maxLevel: "Full",
    tables: ["paymentTerm"],
    paths: ["/x/accounting/payment-terms"]
  },
  // Existing grants to customer and supplier details do not open the company's books.
  {
    id: "accounting.companyBankAccounts",
    label: "Company Bank Accounts",
    maxLevel: "Full",
    tables: ["bankAccount"],
    privateReads: ["bankAccount"],
    paths: ["/x/accounting/bank-accounts"]
  },
  {
    id: "accounting.bankReconciliation",
    label: "Bank Reconciliation",
    maxLevel: "Full",
    tables: reconciliationTables,
    privateReads: reconciliationTables,
    paths: ["/x/accounting/bank-reconciliations", "/x/bank-reconciliation/"],
    alsoNeeds: ["accounting.companyBankAccounts"]
  },
  {
    // No sidebar entry: the bank-account tabs of supplier and customer records.
    id: "accounting.bankAccounts",
    label: "Bank Accounts",
    maxLevel: "Full",
    tables: ["supplierBankAccount", "customerBankAccount"],
    privateReads: ["supplierBankAccount", "customerBankAccount"],
    paths: [
      "/x/supplier/$supplierId/bank-accounts",
      "/x/customer/$customerId/bank-accounts"
    ]
  }
] as const satisfies readonly Page[];
