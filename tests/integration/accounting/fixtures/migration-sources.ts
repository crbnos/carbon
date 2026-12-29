// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Source-agnostic historical manufacturing migration fixture contract, two
// distinct synthetic source ERP snapshots (Sage 50 US 13-period numeric style
// and NetSuite/QBD 12-period alphanumeric style), pure adapters normalizing
// each source into identical canonical economic events, deterministic
// validation against Carbon's cutover and cost-relief planners, and
// independent payload/batch measurement helpers.

import { createHash } from "node:crypto";
import {
  type AccountDefaultColumn,
  type AccountType,
  classOfAccountType,
  type FixedAssetClassColumn,
  incomeBalanceOf
} from "@carbon/database/account-import";
import {
  type BankOpeningTieOutResult,
  buildBankOpeningOpenItems,
  buildOpeningJournalLines,
  dayBeforeCutover,
  isMigrationClearingZero,
  MIGRATION_CLEARING_ACCOUNT_CLASS,
  MIGRATION_CLEARING_TOLERANCE,
  type MigrationClearingAccount,
  type MigrationClearingRow,
  migrationClearingByAccount,
  type OpenItem,
  type OpeningJournalLine,
  type OpeningUnclearedBankItem,
  type TrialBalanceLine,
  validateBankOpeningTieOut
} from "@carbon/database/accounting-cutover";
import {
  type CashFlowCategory,
  defaultCashFlowCategory
} from "@carbon/database/cash-flow";
import {
  type CostingMethod,
  type ReliefLayer,
  relieveLayers
} from "@carbon/database/cost-relief";
import {
  type AccountClass,
  debitSigned,
  toStoredAmount
} from "@carbon/database/ledger";
import {
  EPSILON,
  equals,
  isBalanced,
  RoundingMode,
  round,
  SCALE,
  sumAtScale
} from "@carbon/database/precision";
import { CalendarDate, parseDate } from "@internationalized/date";

// ---------------------------------------------------------------------------
// Canonical Source-Agnostic Migration Contract
// ---------------------------------------------------------------------------

export const CANONICAL_ACCOUNT_KEYS = [
  "cash_operating",
  "cash_payroll",
  "legacy_petty_cash",
  "accounts_receivable",
  "supplier_prepayments",
  "inventory_raw_materials",
  "inventory_finished_goods",
  "work_in_process",
  "prepaid_insurance",
  "fixed_assets_machinery",
  "accumulated_depreciation_machinery",
  "accounts_payable",
  "grni_clearing",
  "customer_deposits",
  "sales_tax_payable",
  "accrued_payroll",
  "equipment_loan_payable",
  "common_stock",
  "retained_earnings",
  "migration_clearing",
  "sales_revenue",
  "shipping_revenue",
  "service_revenue",
  "legacy_scrap_income",
  "cost_of_goods_sold",
  "manufacturing_overhead",
  "payroll_expense",
  "depreciation_expense",
  "insurance_expense",
  "interest_expense",
  "purchase_price_variance",
  "material_usage_variance"
] as const;

export type CanonicalAccountKey = (typeof CANONICAL_ACCOUNT_KEYS)[number];

export type DispositionStatus =
  | "imported"
  | "rejected"
  | "missing"
  | "retained_evidence";

export type ExclusionApproval = {
  approvedBy: string;
  approvedAt: string;
  reason: string;
  ticketRef: string;
};

export type SourceDispositionRecord = {
  sourceObjectType:
    | "account"
    | "dimension"
    | "customer"
    | "supplier"
    | "item"
    | "location"
    | "storage_unit"
    | "tax_code"
    | "payment_term"
    | "bank_register"
    | "historical_journal"
    | "year_end_close_journal"
    | "draft_journal"
    | "open_receivable"
    | "open_payable"
    | "partial_settlement"
    | "opening_inventory_layer"
    | "open_wip_job"
    | "open_purchase_receipt"
    | "opening_fixed_asset"
    | "uncleared_bank_item"
    | "attachment";
  /** Original source identifier preserved strictly as text (e.g. leading zeros). */
  sourceObjectId: string;
  canonicalKey: string | null;
  disposition: DispositionStatus;
  approval: ExclusionApproval | null;
  notes: string;
};

export type AccountingBasis = "Accrual" | "Cash";

export type BasisConversionBridge = {
  fromBasis: AccountingBasis;
  toBasis: "Accrual";
  approvedBy: string;
  approvedAt: string;
  bridgeMemoRef: string;
};

export type SourceReportParameters = {
  accountingBasis: AccountingBasis;
  dateRangeStart: string;
  dateRangeEnd: string;
  includeInactiveAccounts: boolean;
  consolidationScope: "SingleEntity";
  companyTimeZone: string;
};

export type MigrationObjectCounts = {
  accounts: number;
  inactiveAccountsWithActivity: number;
  dimensions: number;
  dimensionValues: number;
  customers: number;
  suppliers: number;
  items: number;
  locations: number;
  storageUnits: number;
  taxCodes: number;
  paymentTerms: number;
  bankRegisters: number;
  historicalJournals: number;
  voidedJournals: number;
  openReceivables: number;
  openPayables: number;
  partialSettlements: number;
  openingInventoryLayers: number;
  openWipJobs: number;
  openPurchaseReceipts: number;
  openingFixedAssets: number;
  unclearedBankItems: number;
  attachments: number;
};

export type MigrationControlTotals = {
  /** Debit-signed control balance expectations at D - 1 (asOfDate). */
  byAccountKey: Record<string, number>;
  totalNetAssets: number;
  totalLiabilities: number;
  totalEquityBeforeClose: number;
  priorYearsRetainedEarnings: number;
  currentFiscalYearNetIncome: number;
  openReceivablesNet: number;
  customerDepositsTotal: number;
  openPayablesNet: number;
  supplierPrepaymentsTotal: number;
  rawMaterialsInventoryValue: number;
  finishedGoodsInventoryValue: number;
  openWipTotal: number;
  openGrniTotal: number;
  fixedAssetCostTotal: number;
  accumulatedDepreciationTotal: number;
  bankBookCashTotal: number;
};

export type MigrationManifest = {
  sourceSystem: string;
  sourceEdition: string;
  /** Original source company identifier preserved as text. */
  sourceCompanyId: string;
  sourceCompanyName: string;
  snapshotId: string;
  extractedAt: string;
  lastChangeMarker: string;
  snapshotDigest: string;
  accountingBasis: AccountingBasis;
  basisBridge: BasisConversionBridge | null;
  baseCurrencyCode: string;
  /** Currency minor-unit scale sourced from currency configuration. */
  currencyDecimalPlaces: number;
  fiscalYearStartMonth: "January";
  sourcePeriodCountPerYear: number;
  anchorDate: string;
  historyStartDate: string;
  cutoverDate: string;
  asOfDate: string;
  reportParameters: SourceReportParameters;
  purgedPeriods: {
    period: string;
    approval: ExclusionApproval | null;
  }[];
  objectCounts: MigrationObjectCounts;
  controlTotals: MigrationControlTotals;
};

export type CanonicalAccount = {
  accountKey: CanonicalAccountKey;
  sourceAccountId: string;
  sourceAccountNumber: string;
  name: string;
  accountClass: AccountClass;
  accountType: AccountType;
  incomeBalance: "Balance Sheet" | "Income Statement";
  cashFlowCategory: CashFlowCategory;
  active: boolean;
  hasHistoricalActivity: boolean;
  isControlAccount: boolean;
};

export type CanonicalDimensionValue = {
  dimensionKey: string;
  valueKey: string;
  sourceValueCode: string;
  name: string;
  active: boolean;
};

export type CanonicalDimension = {
  dimensionKey: string;
  sourceDimensionCode: string;
  name: string;
  values: CanonicalDimensionValue[];
};

export type CanonicalCustomer = {
  customerKey: string;
  sourceCustomerId: string;
  name: string;
  currencyCode: string;
  paymentTermKey: string;
  taxCodeKey: string;
  active: boolean;
};

export type CanonicalSupplier = {
  supplierKey: string;
  sourceSupplierId: string;
  name: string;
  currencyCode: string;
  paymentTermKey: string;
  active: boolean;
};

export type CanonicalLocation = {
  locationKey: string;
  sourceLocationId: string;
  name: string;
  timeZone: string;
};

export type CanonicalStorageUnit = {
  storageUnitKey: string;
  sourceStorageUnitId: string;
  locationKey: string;
  code: string;
  name: string;
};

export type CanonicalTaxCode = {
  taxCodeKey: string;
  sourceTaxCodeId: string;
  name: string;
  rate: number;
  taxAccountKey: CanonicalAccountKey;
};

export type CanonicalPaymentTerm = {
  paymentTermKey: string;
  sourcePaymentTermId: string;
  name: string;
  daysDue: number;
  discountPercent: number;
  discountDays: number;
};

export type ItemValuationProfile = "FIFO" | "LIFO" | "Standard" | "Serial";

export type CanonicalItem = {
  itemKey: string;
  sourceItemId: string;
  sku: string;
  name: string;
  unitOfMeasure: string;
  valuationProfile: ItemValuationProfile;
  costingMethod: "FIFO" | "LIFO" | "Standard";
  trackingType: "None" | "Serial";
  standardCost: number | null;
  inventoryAccountKey: CanonicalAccountKey;
  active: boolean;
};

export type CanonicalUnclearedBankItem = {
  itemKey: string;
  sourceItemId: string;
  transactionDate: string;
  /** Signed in bank-statement convention (+ deposit/inflow, - check/outflow). */
  amount: number;
  paymentMethod: "Check" | "ACH" | "Wire";
  checkNumber: string | null;
  reference: string | null;
  description: string;
};

export type CanonicalBankRegister = {
  registerKey: string;
  sourceRegisterId: string;
  name: string;
  accountKey: CanonicalAccountKey;
  currencyCode: string;
  openingStatementDate: string;
  openingStatementBalance: number;
  unclearedItems: CanonicalUnclearedBankItem[];
};

export type CanonicalJournalDimensionTag = {
  dimensionKey: string;
  valueKey: string;
};

export type CanonicalJournalLine = {
  accountKey: CanonicalAccountKey;
  debit: number;
  credit: number;
  debitSignedAmount: number;
  naturalAmount: number;
  description: string;
  dimensions: CanonicalJournalDimensionTag[];
};

export type HistoricalJournalType =
  | "anchor"
  | "monthly_summary"
  | "audit_adjustment"
  | "detailed"
  | "void_reversal";

export type CanonicalHistoricalJournal = {
  journalKey: string;
  sourceJournalId: string;
  sourcePeriodCode: string;
  /** Canonical YYYY-MM calendar period (or anchor period "2023-12"). */
  canonicalPeriod: string;
  postingDate: string;
  journalType: HistoricalJournalType;
  status: "Posted" | "Voided";
  reversesJournalKey: string | null;
  description: string;
  lines: CanonicalJournalLine[];
};

export type OpenSubledgerDocumentType =
  | "Receivable"
  | "Payable"
  | "Credit Memo"
  | "Debit Memo"
  | "Customer Deposit"
  | "Supplier Prepayment";

export type AgingBucket = "Current" | "1-30" | "31-60" | "61-90" | "90+";

export type CanonicalOpenSubledgerDocument = {
  documentKey: string;
  sourceDocumentId: string;
  documentNumber: string;
  partyType: "Customer" | "Supplier";
  partyKey: string;
  documentType: OpenSubledgerDocumentType;
  accountKey: CanonicalAccountKey;
  issueDate: string;
  dueDate: string;
  agingBucket: AgingBucket;
  currencyCode: string;
  /** Natural-signed positive principal magnitude on the document. */
  originalAmount: number;
  /** Amount settled prior to cutover (positive magnitude). */
  settledBeforeCutover: number;
  /** Remaining open magnitude: originalAmount - settledBeforeCutover. */
  openAmount: number;
  /** Debit-signed contribution to its control account at D - 1. */
  debitSignedOpenAmount: number;
  description: string;
};

export type CanonicalPartialSettlement = {
  settlementKey: string;
  sourceSettlementId: string;
  partyType: "Customer" | "Supplier";
  partyKey: string;
  targetDocumentKey: string;
  settlementDate: string;
  appliedAmount: number;
  paymentReference: string;
};

export type CanonicalOpeningInventoryLayer = {
  layerKey: string;
  sourceLayerId: string;
  itemKey: string;
  inventoryAccountKey: CanonicalAccountKey;
  locationKey: string;
  storageUnitKey: string;
  acquisitionDate: string;
  /** Deterministic intra-day sequence (1-based) breaking same-day ties. */
  intraDaySequence: number;
  quantity: number;
  unitCost: number;
  extendedCost: number;
  serialNumber: string | null;
  projectKey: string | null;
};

export type CanonicalOpenWipJob = {
  jobKey: string;
  sourceJobId: string;
  jobNumber: string;
  itemKey: string;
  status: "Released" | "In Progress";
  startedDate: string;
  quantityOrdered: number;
  wipAccountKey: CanonicalAccountKey;
  materialCost: number;
  laborCost: number;
  overheadCost: number;
  outsideProcessingCost: number;
  totalWipBalance: number;
  dimensions: CanonicalJournalDimensionTag[];
};

export type CanonicalOpenPurchaseReceipt = {
  receiptKey: string;
  sourceReceiptId: string;
  sourcePurchaseOrderId: string;
  purchaseOrderNumber: string;
  receiptNumber: string;
  supplierKey: string;
  itemKey: string;
  grniAccountKey: CanonicalAccountKey;
  receiptDate: string;
  receivedQuantity: number;
  unitCost: number;
  receivedAmount: number;
  invoicedQuantityBeforeCutover: number;
  invoicedAmountBeforeCutover: number;
  openGrniAmount: number;
};

export type CanonicalOpeningFixedAsset = {
  assetKey: string;
  sourceAssetId: string;
  assetNumber: string;
  name: string;
  assetClassName: string;
  assetAccountKey: CanonicalAccountKey;
  accumulatedDepreciationAccountKey: CanonicalAccountKey;
  depreciationExpenseAccountKey: CanonicalAccountKey;
  acquisitionDate: string;
  inServiceDate: string;
  usefulLifeMonths: number;
  depreciationMethod: "Straight Line";
  acquisitionCost: number;
  accumulatedDepreciation: number;
  netBookValue: number;
};

export type CanonicalAttachmentEvidence = {
  attachmentKey: string;
  sourceAttachmentId: string;
  linkedObjectType: string;
  linkedObjectKey: string;
  fileName: string;
  mimeType: string;
  byteLength: number;
  sha256: string;
};

export type CanonicalMigrationBundle = {
  manifest: MigrationManifest;
  chartOfAccounts: CanonicalAccount[];
  accountDefaults: Partial<Record<AccountDefaultColumn, CanonicalAccountKey>>;
  fixedAssetClassDefaults: {
    className: string;
    accounts: Partial<Record<FixedAssetClassColumn, CanonicalAccountKey>>;
  }[];
  dimensions: CanonicalDimension[];
  masterData: {
    customers: CanonicalCustomer[];
    suppliers: CanonicalSupplier[];
    locations: CanonicalLocation[];
    storageUnits: CanonicalStorageUnit[];
    taxCodes: CanonicalTaxCode[];
    paymentTerms: CanonicalPaymentTerm[];
    items: CanonicalItem[];
  };
  historicalJournals: CanonicalHistoricalJournal[];
  openReceivables: CanonicalOpenSubledgerDocument[];
  openPayables: CanonicalOpenSubledgerDocument[];
  partialSettlements: CanonicalPartialSettlement[];
  openingInventoryLayers: CanonicalOpeningInventoryLayer[];
  openWipJobs: CanonicalOpenWipJob[];
  openPurchaseReceipts: CanonicalOpenPurchaseReceipt[];
  openingFixedAssets: CanonicalOpeningFixedAsset[];
  bankRegisters: CanonicalBankRegister[];
  attachments: CanonicalAttachmentEvidence[];
  dispositions: SourceDispositionRecord[];
};

// ---------------------------------------------------------------------------
// Stable Canonical Constants & Deterministic Helpers
// ---------------------------------------------------------------------------

export const MIGRATION_ANCHOR_DATE = "2023-12-31";
export const MIGRATION_HISTORY_START_DATE = "2024-01-01";
export const MIGRATION_CUTOVER_DATE = "2026-10-01";
export const MIGRATION_AS_OF_DATE = "2026-09-30";
export const USD_SETTLEMENT_DECIMALS = 2;

const DEFAULT_EXTRACTION_TIMESTAMP = "2026-09-30T23:59:59Z";
const DEFAULT_APPROVAL_TIMESTAMP = "2026-09-30T22:00:00Z";
const CONTROLLER_APPROVER = "controller@vaquero.example";

const CONTROL_ACCOUNT_KEYS = new Set<CanonicalAccountKey>([
  "cash_operating",
  "cash_payroll",
  "accounts_receivable",
  "supplier_prepayments",
  "inventory_raw_materials",
  "inventory_finished_goods",
  "work_in_process",
  "fixed_assets_machinery",
  "accumulated_depreciation_machinery",
  "accounts_payable",
  "grni_clearing",
  "customer_deposits"
]);

/** Canonical JSON serialization with lexicographically sorted object keys. */
export function canonicalJsonStringify(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJsonStringify(item)).join(",")}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, entryValue]) => entryValue !== undefined)
    .sort(([a], [b]) => a.localeCompare(b));
  return `{${entries
    .map(
      ([entryKey, entryValue]) =>
        `${JSON.stringify(entryKey)}:${canonicalJsonStringify(entryValue)}`
    )
    .join(",")}}`;
}

/** Compute deterministic SHA-256 hex digest for any payload or snapshot. */
export function computeBundleDigest(payload: unknown): string {
  return createHash("sha256")
    .update(canonicalJsonStringify(payload), "utf8")
    .digest("hex");
}

/** Derive canonical YYYY-MM calendar period from an ISO YYYY-MM-DD date. */
export function computeCanonicalPeriod(isoDate: string): string {
  const parsed = parseDate(isoDate);
  const monthText = String(parsed.month).padStart(2, "0");
  return `${parsed.year}-${monthText}`;
}

/** Enumerate inclusive YYYY-MM calendar periods between two ISO dates. */
export function enumerateMonthlyPeriods(
  startDate: string,
  endDate: string
): string[] {
  const start = parseDate(startDate);
  const end = parseDate(endDate);
  const periods: string[] = [];
  let cursor = new CalendarDate(start.year, start.month, 1);
  const limit = new CalendarDate(end.year, end.month, 1);
  while (cursor.compare(limit) <= 0) {
    periods.push(`${cursor.year}-${String(cursor.month).padStart(2, "0")}`);
    cursor = cursor.add({ months: 1 });
  }
  return periods;
}

function monthEndIsoDate(year: number, month: number): string {
  return new CalendarDate(year, month, 1)
    .add({ months: 1 })
    .subtract({ days: 1 })
    .toString();
}

function formatUsDate(isoDate: string): string {
  const parsed = parseDate(isoDate);
  return `${String(parsed.month).padStart(2, "0")}/${String(parsed.day).padStart(2, "0")}/${parsed.year}`;
}

function parseUsDate(usDate: string): string {
  const parts = usDate.split("/");
  if (parts.length !== 3) {
    throw new Error(`Invalid US date string: ${usDate}`);
  }
  const month = Number.parseInt(parts[0]!, 10);
  const day = Number.parseInt(parts[1]!, 10);
  const year = Number.parseInt(parts[2]!, 10);
  return new CalendarDate(year, month, day).toString();
}

function computeAgingBucket(dueDate: string, asOfDate: string): AgingBucket {
  const due = parseDate(dueDate);
  const asOf = parseDate(asOfDate);
  if (due.compare(asOf) >= 0) return "Current";
  let daysPastDue = 0;
  let cursor = due;
  while (cursor.compare(asOf) < 0 && daysPastDue <= 91) {
    cursor = cursor.add({ days: 1 });
    daysPastDue += 1;
  }
  if (daysPastDue <= 30) return "1-30";
  if (daysPastDue <= 60) return "31-60";
  if (daysPastDue <= 90) return "61-90";
  return "90+";
}

function normalizeJournalLine(
  accountClass: AccountClass,
  accountKey: CanonicalAccountKey,
  debitSignedAmount: number,
  description: string,
  dimensions: CanonicalJournalDimensionTag[]
): CanonicalJournalLine {
  const signed = round(debitSignedAmount);
  const debit = signed > 0 ? signed : 0;
  const credit = signed < 0 ? round(-signed) : 0;
  return {
    accountKey,
    debit,
    credit,
    debitSignedAmount: signed === 0 ? 0 : signed,
    naturalAmount: round(toStoredAmount(debit, credit, accountClass)),
    description,
    dimensions: [...dimensions].sort(
      (a, b) =>
        a.dimensionKey.localeCompare(b.dimensionKey) ||
        a.valueKey.localeCompare(b.valueKey)
    )
  };
}

// ---------------------------------------------------------------------------
// Shared Economic Blueprint Used to Seed Two Distinct Raw Source ERP Snapshots
// ---------------------------------------------------------------------------

type AccountSpec = {
  accountKey: CanonicalAccountKey;
  sageNumber: string;
  sageTypeCode: string;
  netsuiteNumber: string;
  name: string;
  accountType: AccountType;
  active: boolean;
  hasHistoricalActivity: boolean;
};

const ACCOUNT_SPECS: readonly AccountSpec[] = [
  {
    accountKey: "cash_operating",
    sageNumber: "10100",
    sageTypeCode: "0",
    netsuiteNumber: "GL-1010-OP",
    name: "Operating Checking",
    accountType: "Bank",
    active: true,
    hasHistoricalActivity: true
  },
  {
    accountKey: "cash_payroll",
    sageNumber: "10200",
    sageTypeCode: "0",
    netsuiteNumber: "GL-1020-PR",
    name: "Payroll Checking",
    accountType: "Bank",
    active: true,
    hasHistoricalActivity: true
  },
  {
    accountKey: "legacy_petty_cash",
    sageNumber: "10900",
    sageTypeCode: "0",
    netsuiteNumber: "GL-1090-PC",
    name: "Shop Petty Cash (Legacy)",
    accountType: "Cash",
    active: false,
    hasHistoricalActivity: true
  },
  {
    accountKey: "accounts_receivable",
    sageNumber: "11000",
    sageTypeCode: "1",
    netsuiteNumber: "GL-1100-AR",
    name: "Accounts Receivable",
    accountType: "Accounts Receivable",
    active: true,
    hasHistoricalActivity: true
  },
  {
    accountKey: "supplier_prepayments",
    sageNumber: "11500",
    sageTypeCode: "4",
    netsuiteNumber: "GL-1150-SP",
    name: "Supplier Prepayments",
    accountType: "Other Current Asset",
    active: true,
    hasHistoricalActivity: true
  },
  {
    accountKey: "inventory_raw_materials",
    sageNumber: "12100",
    sageTypeCode: "2",
    netsuiteNumber: "GL-1210-RM",
    name: "Raw Materials Inventory",
    accountType: "Inventory",
    active: true,
    hasHistoricalActivity: true
  },
  {
    accountKey: "inventory_finished_goods",
    sageNumber: "12200",
    sageTypeCode: "2",
    netsuiteNumber: "GL-1220-FG",
    name: "Finished Goods Inventory",
    accountType: "Inventory",
    active: true,
    hasHistoricalActivity: true
  },
  {
    accountKey: "work_in_process",
    sageNumber: "12300",
    sageTypeCode: "2",
    netsuiteNumber: "GL-1230-WIP",
    name: "Work in Process Inventory",
    accountType: "Inventory",
    active: true,
    hasHistoricalActivity: true
  },
  {
    accountKey: "prepaid_insurance",
    sageNumber: "13100",
    sageTypeCode: "4",
    netsuiteNumber: "GL-1310-INS",
    name: "Prepaid Insurance",
    accountType: "Other Current Asset",
    active: true,
    hasHistoricalActivity: true
  },
  {
    accountKey: "fixed_assets_machinery",
    sageNumber: "15000",
    sageTypeCode: "5",
    netsuiteNumber: "GL-1500-FA",
    name: "Machinery & Equipment",
    accountType: "Fixed Asset",
    active: true,
    hasHistoricalActivity: true
  },
  {
    accountKey: "accumulated_depreciation_machinery",
    sageNumber: "15100",
    sageTypeCode: "6",
    netsuiteNumber: "GL-1590-AD",
    name: "Accumulated Depreciation - Machinery",
    accountType: "Accumulated Depreciation",
    active: true,
    hasHistoricalActivity: true
  },
  {
    accountKey: "accounts_payable",
    sageNumber: "20000",
    sageTypeCode: "10",
    netsuiteNumber: "GL-2000-AP",
    name: "Accounts Payable",
    accountType: "Accounts Payable",
    active: true,
    hasHistoricalActivity: true
  },
  {
    accountKey: "grni_clearing",
    sageNumber: "20500",
    sageTypeCode: "12",
    netsuiteNumber: "GL-2050-GR",
    name: "Goods Received Not Invoiced (GR/IR)",
    accountType: "Other Current Liability",
    active: true,
    hasHistoricalActivity: true
  },
  {
    accountKey: "customer_deposits",
    sageNumber: "21000",
    sageTypeCode: "12",
    netsuiteNumber: "GL-2100-CD",
    name: "Customer Deposits",
    accountType: "Other Current Liability",
    active: true,
    hasHistoricalActivity: true
  },
  {
    accountKey: "sales_tax_payable",
    sageNumber: "22000",
    sageTypeCode: "12",
    netsuiteNumber: "GL-2200-TX",
    name: "Sales Tax Payable",
    accountType: "Tax",
    active: true,
    hasHistoricalActivity: true
  },
  {
    accountKey: "accrued_payroll",
    sageNumber: "23000",
    sageTypeCode: "12",
    netsuiteNumber: "GL-2300-PR",
    name: "Accrued Payroll",
    accountType: "Other Current Liability",
    active: true,
    hasHistoricalActivity: true
  },
  {
    accountKey: "equipment_loan_payable",
    sageNumber: "27000",
    sageTypeCode: "14",
    netsuiteNumber: "GL-2700-LN",
    name: "Equipment Term Loan",
    accountType: "Long Term Liability",
    active: true,
    hasHistoricalActivity: true
  },
  {
    accountKey: "common_stock",
    sageNumber: "31000",
    sageTypeCode: "16",
    netsuiteNumber: "GL-3100-CS",
    name: "Member Capital",
    accountType: "Equity - No Close",
    active: true,
    hasHistoricalActivity: true
  },
  {
    accountKey: "retained_earnings",
    sageNumber: "39000",
    sageTypeCode: "18",
    netsuiteNumber: "GL-3900-RE",
    name: "Retained Earnings",
    accountType: "Retained Earnings",
    active: true,
    hasHistoricalActivity: true
  },
  {
    accountKey: "migration_clearing",
    sageNumber: "39900",
    sageTypeCode: "16",
    netsuiteNumber: "GL-3990-MC",
    name: "Migration Clearing",
    accountType: "Equity - No Close",
    active: true,
    hasHistoricalActivity: false
  },
  {
    accountKey: "sales_revenue",
    sageNumber: "40000",
    sageTypeCode: "21",
    netsuiteNumber: "GL-4000-SL",
    name: "Product Sales Revenue",
    accountType: "Income",
    active: true,
    hasHistoricalActivity: true
  },
  {
    accountKey: "shipping_revenue",
    sageNumber: "40500",
    sageTypeCode: "21",
    netsuiteNumber: "GL-4050-SH",
    name: "Shipping & Freight Revenue",
    accountType: "Income",
    active: true,
    hasHistoricalActivity: true
  },
  {
    accountKey: "service_revenue",
    sageNumber: "41000",
    sageTypeCode: "21",
    netsuiteNumber: "GL-4100-SV",
    name: "Machining Service Revenue",
    accountType: "Income",
    active: true,
    hasHistoricalActivity: true
  },
  {
    accountKey: "legacy_scrap_income",
    sageNumber: "49900",
    sageTypeCode: "21",
    netsuiteNumber: "GL-4990-SC",
    name: "Legacy Scrap Metal Income",
    accountType: "Other Income",
    active: false,
    hasHistoricalActivity: true
  },
  {
    accountKey: "cost_of_goods_sold",
    sageNumber: "50000",
    sageTypeCode: "23",
    netsuiteNumber: "GL-5000-CG",
    name: "Cost of Goods Sold",
    accountType: "Cost of Goods Sold",
    active: true,
    hasHistoricalActivity: true
  },
  {
    accountKey: "manufacturing_overhead",
    sageNumber: "61000",
    sageTypeCode: "24",
    netsuiteNumber: "GL-6100-OH",
    name: "Manufacturing Overhead",
    accountType: "Expense",
    active: true,
    hasHistoricalActivity: true
  },
  {
    accountKey: "payroll_expense",
    sageNumber: "62000",
    sageTypeCode: "24",
    netsuiteNumber: "GL-6200-PR",
    name: "Salaries & Wages",
    accountType: "Expense",
    active: true,
    hasHistoricalActivity: true
  },
  {
    accountKey: "depreciation_expense",
    sageNumber: "63000",
    sageTypeCode: "24",
    netsuiteNumber: "GL-6300-DP",
    name: "Depreciation Expense",
    accountType: "Expense",
    active: true,
    hasHistoricalActivity: true
  },
  {
    accountKey: "insurance_expense",
    sageNumber: "64000",
    sageTypeCode: "24",
    netsuiteNumber: "GL-6400-IN",
    name: "Insurance Expense",
    accountType: "Expense",
    active: true,
    hasHistoricalActivity: true
  },
  {
    accountKey: "interest_expense",
    sageNumber: "71000",
    sageTypeCode: "24",
    netsuiteNumber: "GL-7100-IT",
    name: "Interest Expense",
    accountType: "Other Expense",
    active: true,
    hasHistoricalActivity: true
  },
  {
    accountKey: "purchase_price_variance",
    sageNumber: "52100",
    sageTypeCode: "23",
    netsuiteNumber: "GL-5210-PV",
    name: "Purchase Price Variance",
    accountType: "Expense",
    active: true,
    hasHistoricalActivity: true
  },
  {
    accountKey: "material_usage_variance",
    sageNumber: "52200",
    sageTypeCode: "23",
    netsuiteNumber: "GL-5220-MV",
    name: "Material Usage Variance",
    accountType: "Expense",
    active: true,
    hasHistoricalActivity: true
  }
];

const ACCOUNT_DEFAULTS: Partial<
  Record<AccountDefaultColumn, CanonicalAccountKey>
> = {
  bankCashAccount: "cash_operating",
  bankLocalCurrencyAccount: "cash_operating",
  receivablesAccount: "accounts_receivable",
  prepaymentAccount: "customer_deposits",
  supplierPrepaymentAccount: "supplier_prepayments",
  rawMaterialsAccount: "inventory_raw_materials",
  finishedGoodsAccount: "inventory_finished_goods",
  workInProgressAccount: "work_in_process",
  assetAquisitionCostAccount: "fixed_assets_machinery",
  accumulatedDepreciationAccount: "accumulated_depreciation_machinery",
  payablesAccount: "accounts_payable",
  goodsReceivedNotInvoicedAccount: "grni_clearing",
  taxReceivedAccount: "sales_tax_payable",
  retainedEarningsAccount: "retained_earnings",
  migrationClearingAccount: "migration_clearing",
  salesAccount: "sales_revenue",
  salesShippingRevenueAccount: "shipping_revenue",
  serviceRevenueAccount: "service_revenue",
  costOfGoodsSoldAccount: "cost_of_goods_sold",
  assetDepreciationExpenseAccount: "depreciation_expense",
  interestAccount: "interest_expense",
  purchaseVarianceAccount: "purchase_price_variance",
  materialVarianceAccount: "material_usage_variance"
};

const FIXED_ASSET_CLASS_DEFAULTS: CanonicalMigrationBundle["fixedAssetClassDefaults"] =
  [
    {
      className: "CNC Machinery",
      accounts: {
        assetAccountId: "fixed_assets_machinery",
        accumulatedDepreciationAccountId: "accumulated_depreciation_machinery",
        depreciationExpenseAccountId: "depreciation_expense"
      }
    }
  ];

const CANONICAL_CONTROL_TOTALS: MigrationControlTotals = {
  byAccountKey: {
    cash_operating: 97000,
    cash_payroll: 25000,
    accounts_receivable: 42500,
    supplier_prepayments: 3000,
    inventory_raw_materials: 7500,
    inventory_finished_goods: 9000,
    work_in_process: 8500,
    fixed_assets_machinery: 180000,
    accumulated_depreciation_machinery: -45000,
    accounts_payable: -28500,
    grni_clearing: -12000,
    customer_deposits: -4500
  },
  totalNetAssets: 333500,
  totalLiabilities: 134000,
  totalEquityBeforeClose: 124500,
  priorYearsRetainedEarnings: 78500,
  currentFiscalYearNetIncome: 21000,
  openReceivablesNet: 42500,
  customerDepositsTotal: 4500,
  openPayablesNet: 28500,
  supplierPrepaymentsTotal: 3000,
  rawMaterialsInventoryValue: 7500,
  finishedGoodsInventoryValue: 9000,
  openWipTotal: 8500,
  openGrniTotal: 12000,
  fixedAssetCostTotal: 180000,
  accumulatedDepreciationTotal: 45000,
  bankBookCashTotal: 122000
};

type EconomicLineSpec = {
  accountKey: CanonicalAccountKey;
  debitSigned: number;
  description: string;
  department?: "machining" | "assembly" | "admin";
  plant?: "austin" | "detroit";
};

type EconomicJournalSpec = {
  journalKey: string;
  postingDate: string;
  journalType: HistoricalJournalType;
  status: "Posted" | "Voided";
  reversesJournalKey: string | null;
  description: string;
  /** True when the entry lands in Sage Period 13 (year-end adjustment). */
  isYearEndAdjustment: boolean;
  lines: EconomicLineSpec[];
};

function buildEconomicJournalSpecs(): EconomicJournalSpec[] {
  const specs: EconomicJournalSpec[] = [];

  // 1. Anchor journal at T0 - 1 (2023-12-31): balanced historical Balance Sheet
  // Net Assets: 246,000 | Liabilities: 121,500 | Equity: 124,500
  specs.push({
    journalKey: "anchor_2023_12_31",
    postingDate: MIGRATION_ANCHOR_DATE,
    journalType: "anchor",
    status: "Posted",
    reversesJournalKey: null,
    description: "Historical Opening Balance Sheet Anchor (2023-12-31)",
    isYearEndAdjustment: false,
    lines: [
      {
        accountKey: "cash_operating",
        debitSigned: 62000,
        description: "Anchor Operating Checking"
      },
      {
        accountKey: "cash_payroll",
        debitSigned: 18000,
        description: "Anchor Payroll Checking"
      },
      {
        accountKey: "legacy_petty_cash",
        debitSigned: 500,
        description: "Anchor Shop Petty Cash (Legacy)"
      },
      {
        accountKey: "accounts_receivable",
        debitSigned: 30000,
        description: "Anchor Accounts Receivable"
      },
      {
        accountKey: "supplier_prepayments",
        debitSigned: 1500,
        description: "Anchor Supplier Prepayments"
      },
      {
        accountKey: "inventory_raw_materials",
        debitSigned: 5500,
        description: "Anchor Raw Materials Inventory"
      },
      {
        accountKey: "inventory_finished_goods",
        debitSigned: 6000,
        description: "Anchor Finished Goods Inventory"
      },
      {
        accountKey: "work_in_process",
        debitSigned: 4000,
        description: "Anchor Work in Process"
      },
      {
        accountKey: "prepaid_insurance",
        debitSigned: 4500,
        description: "Anchor Prepaid Insurance"
      },
      {
        accountKey: "fixed_assets_machinery",
        debitSigned: 120000,
        description: "Anchor Machinery & Equipment (Haas VF-4)"
      },
      {
        accountKey: "accumulated_depreciation_machinery",
        debitSigned: -6000,
        description: "Anchor Accumulated Depreciation (6 mos)"
      },
      {
        accountKey: "accounts_payable",
        debitSigned: -22000,
        description: "Anchor Accounts Payable"
      },
      {
        accountKey: "grni_clearing",
        debitSigned: -8000,
        description: "Anchor GR/IR Clearing"
      },
      {
        accountKey: "customer_deposits",
        debitSigned: -3000,
        description: "Anchor Customer Deposits"
      },
      {
        accountKey: "sales_tax_payable",
        debitSigned: -1500,
        description: "Anchor Sales Tax Payable"
      },
      {
        accountKey: "accrued_payroll",
        debitSigned: -10000,
        description: "Anchor Accrued Payroll"
      },
      {
        accountKey: "equipment_loan_payable",
        debitSigned: -77000,
        description: "Anchor Equipment Term Loan"
      },
      {
        accountKey: "common_stock",
        debitSigned: -100000,
        description: "Anchor Member Capital"
      },
      {
        accountKey: "retained_earnings",
        debitSigned: -24500,
        description: "Anchor Retained Earnings"
      }
    ]
  });

  // 2. 33 monthly net-movement journals spanning 2024-01 .. 2026-09
  const periods = enumerateMonthlyPeriods(
    MIGRATION_HISTORY_START_DATE,
    MIGRATION_AS_OF_DATE
  );

  for (const period of periods) {
    const [yearText, monthText] = period.split("-");
    const year = Number.parseInt(yearText!, 10);
    const month = Number.parseInt(monthText!, 10);
    const postingDate = monthEndIsoDate(year, month);
    const lines: EconomicLineSpec[] = [];

    if (year === 2024) {
      lines.push(
        {
          accountKey: "sales_revenue",
          debitSigned: -12000,
          description: `Product sales - CNC Machining (${period})`,
          department: "machining",
          plant: "austin"
        },
        {
          accountKey: "sales_revenue",
          debitSigned: -8000,
          description: `Product sales - Final Assembly (${period})`,
          department: "assembly",
          plant: "detroit"
        },
        {
          accountKey: "shipping_revenue",
          debitSigned: -1000,
          description: `Freight recovery (${period})`,
          department: "assembly",
          plant: "detroit"
        },
        {
          accountKey: "service_revenue",
          debitSigned: -2500,
          description: `Machining service revenue (${period})`,
          department: "machining",
          plant: "austin"
        },
        {
          accountKey: "cost_of_goods_sold",
          debitSigned: 7200,
          description: `COGS - CNC Machining (${period})`,
          department: "machining",
          plant: "austin"
        },
        {
          accountKey: "cost_of_goods_sold",
          debitSigned: 4800,
          description: `COGS - Final Assembly (${period})`,
          department: "assembly",
          plant: "detroit"
        },
        {
          accountKey: "manufacturing_overhead",
          debitSigned: 1800,
          description: `Shop overhead - Machining (${period})`,
          department: "machining",
          plant: "austin"
        },
        {
          accountKey: "manufacturing_overhead",
          debitSigned: 1200,
          description: `Shop overhead - Assembly (${period})`,
          department: "assembly",
          plant: "detroit"
        },
        {
          accountKey: "payroll_expense",
          debitSigned: 2500,
          description: `Direct wages - Machining (${period})`,
          department: "machining",
          plant: "austin"
        },
        {
          accountKey: "payroll_expense",
          debitSigned: 1500,
          description: `Direct wages - Assembly (${period})`,
          department: "assembly",
          plant: "detroit"
        },
        {
          accountKey: "payroll_expense",
          debitSigned: 1000,
          description: `Admin salaries (${period})`,
          department: "admin",
          plant: "austin"
        },
        {
          accountKey: "depreciation_expense",
          debitSigned: 1000,
          description: `Monthly CNC depreciation (${period})`,
          department: "machining",
          plant: "austin"
        },
        {
          accountKey: "accumulated_depreciation_machinery",
          debitSigned: -1000,
          description: `Accumulated depreciation (${period})`
        },
        {
          accountKey: "insurance_expense",
          debitSigned: 200,
          description: `Monthly insurance amortization (${period})`,
          department: "admin",
          plant: "austin"
        },
        {
          accountKey: "prepaid_insurance",
          debitSigned: -200,
          description: `Prepaid insurance release (${period})`
        },
        {
          accountKey: "interest_expense",
          debitSigned: 250,
          description: `Equipment loan interest (${period})`,
          department: "admin",
          plant: "austin"
        },
        {
          accountKey: "equipment_loan_payable",
          debitSigned: 1000,
          description: `Equipment loan principal payment (${period})`
        },
        {
          accountKey: "accounts_receivable",
          debitSigned: 300,
          description: `Net AR change (${period})`
        },
        {
          accountKey: "cash_payroll",
          debitSigned: 200,
          description: `Payroll reserve funding (${period})`
        },
        {
          accountKey: "accounts_payable",
          debitSigned: -200,
          description: `Net AP change (${period})`
        }
      );
      if (month === 1) {
        lines.push({
          accountKey: "prepaid_insurance",
          debitSigned: 3000,
          description: "Annual commercial insurance policy renewal (FY2024)"
        });
      }
      if (month === 6) {
        lines.push({
          accountKey: "inventory_raw_materials",
          debitSigned: 500,
          description: "Mid-year raw materials stock build (FY2024)"
        });
      }
      if (month === 9) {
        lines.push({
          accountKey: "work_in_process",
          debitSigned: 1500,
          description: "Q3 manufacturing WIP expansion (FY2024)"
        });
      }
      if (month === 11) {
        lines.push({
          accountKey: "inventory_finished_goods",
          debitSigned: 1000,
          description: "Q4 finished goods buffer build (FY2024)"
        });
      }
      if (month === 12) {
        lines.push(
          {
            accountKey: "grni_clearing",
            debitSigned: -1000,
            description: "Year-end uninvoiced PO receipts accrual (FY2024)"
          },
          {
            accountKey: "sales_tax_payable",
            debitSigned: -200,
            description: "Year-end net sales tax liability change (FY2024)"
          }
        );
      }
    } else if (year === 2025) {
      lines.push(
        {
          accountKey: "sales_revenue",
          debitSigned: -13500,
          description: `Product sales - CNC Machining (${period})`,
          department: "machining",
          plant: "austin"
        },
        {
          accountKey: "sales_revenue",
          debitSigned: -9000,
          description: `Product sales - Final Assembly (${period})`,
          department: "assembly",
          plant: "detroit"
        },
        {
          accountKey: "shipping_revenue",
          debitSigned: -1200,
          description: `Freight recovery (${period})`,
          department: "assembly",
          plant: "detroit"
        },
        {
          accountKey: "service_revenue",
          debitSigned: -3000,
          description: `Machining service revenue (${period})`,
          department: "machining",
          plant: "austin"
        },
        {
          accountKey: "cost_of_goods_sold",
          debitSigned: 8100,
          description: `COGS - CNC Machining (${period})`,
          department: "machining",
          plant: "austin"
        },
        {
          accountKey: "cost_of_goods_sold",
          debitSigned: 5400,
          description: `COGS - Final Assembly (${period})`,
          department: "assembly",
          plant: "detroit"
        },
        {
          accountKey: "manufacturing_overhead",
          debitSigned: 2100,
          description: `Shop overhead - Machining (${period})`,
          department: "machining",
          plant: "austin"
        },
        {
          accountKey: "manufacturing_overhead",
          debitSigned: 1400,
          description: `Shop overhead - Assembly (${period})`,
          department: "assembly",
          plant: "detroit"
        },
        {
          accountKey: "payroll_expense",
          debitSigned: 2750,
          description: `Direct wages - Machining (${period})`,
          department: "machining",
          plant: "austin"
        },
        {
          accountKey: "payroll_expense",
          debitSigned: 1650,
          description: `Direct wages - Assembly (${period})`,
          department: "assembly",
          plant: "detroit"
        },
        {
          accountKey: "payroll_expense",
          debitSigned: 1100,
          description: `Admin salaries (${period})`,
          department: "admin",
          plant: "austin"
        },
        {
          accountKey: "depreciation_expense",
          debitSigned: 1000,
          description: `Monthly CNC depreciation (${period})`,
          department: "machining",
          plant: "austin"
        }
      );
      if (month >= 10) {
        lines.push(
          {
            accountKey: "depreciation_expense",
            debitSigned: 500,
            description: `Monthly CMM depreciation (${period})`,
            department: "assembly",
            plant: "detroit"
          },
          {
            accountKey: "accumulated_depreciation_machinery",
            debitSigned: -1500,
            description: `Accumulated depreciation (${period})`
          }
        );
      } else {
        lines.push({
          accountKey: "accumulated_depreciation_machinery",
          debitSigned: -1000,
          description: `Accumulated depreciation (${period})`
        });
      }
      lines.push(
        {
          accountKey: "insurance_expense",
          debitSigned: 200,
          description: `Monthly insurance amortization (${period})`,
          department: "admin",
          plant: "austin"
        },
        {
          accountKey: "prepaid_insurance",
          debitSigned: -200,
          description: `Prepaid insurance release (${period})`
        },
        {
          accountKey: "interest_expense",
          debitSigned: 250,
          description: `Equipment loan interest (${period})`,
          department: "admin",
          plant: "austin"
        },
        {
          accountKey: "equipment_loan_payable",
          debitSigned: 1000,
          description: `Equipment loan principal payment (${period})`
        },
        {
          accountKey: "accounts_receivable",
          debitSigned: 400,
          description: `Net AR change (${period})`
        },
        {
          accountKey: "cash_payroll",
          debitSigned: 200,
          description: `Payroll reserve funding (${period})`
        },
        {
          accountKey: "accounts_payable",
          debitSigned: -200,
          description: `Net AP change (${period})`
        }
      );
      if (month === 1) {
        lines.push({
          accountKey: "prepaid_insurance",
          debitSigned: 3000,
          description: "Annual commercial insurance policy renewal (FY2025)"
        });
      }
      if (month === 6) {
        lines.push({
          accountKey: "inventory_raw_materials",
          debitSigned: 500,
          description: "Mid-year raw materials stock build (FY2025)"
        });
      }
      if (month === 9) {
        lines.push({
          accountKey: "work_in_process",
          debitSigned: 1500,
          description: "Q3 manufacturing WIP expansion (FY2025)"
        });
      }
      if (month === 11) {
        lines.push({
          accountKey: "inventory_finished_goods",
          debitSigned: 1000,
          description: "Q4 finished goods buffer build (FY2025)"
        });
      }
      if (month === 12) {
        lines.push(
          {
            accountKey: "grni_clearing",
            debitSigned: -1000,
            description: "Year-end uninvoiced PO receipts accrual (FY2025)"
          },
          {
            accountKey: "sales_tax_payable",
            debitSigned: -200,
            description: "Year-end net sales tax liability change (FY2025)"
          }
        );
      }
    } else {
      // FY2026 YTD (Jan - Sep)
      lines.push(
        {
          accountKey: "sales_revenue",
          debitSigned: -14400,
          description: `Product sales - CNC Machining (${period})`,
          department: "machining",
          plant: "austin"
        },
        {
          accountKey: "sales_revenue",
          debitSigned: -9600,
          description: `Product sales - Final Assembly (${period})`,
          department: "assembly",
          plant: "detroit"
        },
        {
          accountKey: "shipping_revenue",
          debitSigned: -1350,
          description: `Freight recovery (${period})`,
          department: "assembly",
          plant: "detroit"
        },
        {
          accountKey: "service_revenue",
          debitSigned: -3500,
          description: `Machining service revenue (${period})`,
          department: "machining",
          plant: "austin"
        },
        {
          accountKey: "cost_of_goods_sold",
          debitSigned: 8700,
          description: `COGS - CNC Machining (${period})`,
          department: "machining",
          plant: "austin"
        },
        {
          accountKey: "cost_of_goods_sold",
          debitSigned: 5800,
          description: `COGS - Final Assembly (${period})`,
          department: "assembly",
          plant: "detroit"
        },
        {
          accountKey: "manufacturing_overhead",
          debitSigned: 2400,
          description: `Shop overhead - Machining (${period})`,
          department: "machining",
          plant: "austin"
        },
        {
          accountKey: "manufacturing_overhead",
          debitSigned: 1600,
          description: `Shop overhead - Assembly (${period})`,
          department: "assembly",
          plant: "detroit"
        },
        {
          accountKey: "payroll_expense",
          debitSigned: 3000,
          description: `Direct wages - Machining (${period})`,
          department: "machining",
          plant: "austin"
        },
        {
          accountKey: "payroll_expense",
          debitSigned: 1800,
          description: `Direct wages - Assembly (${period})`,
          department: "assembly",
          plant: "detroit"
        },
        {
          accountKey: "payroll_expense",
          debitSigned: 1200,
          description: `Admin salaries (${period})`,
          department: "admin",
          plant: "austin"
        },
        {
          accountKey: "depreciation_expense",
          debitSigned: 1000,
          description: `Monthly CNC depreciation (${period})`,
          department: "machining",
          plant: "austin"
        },
        {
          accountKey: "depreciation_expense",
          debitSigned: 500,
          description: `Monthly CMM depreciation (${period})`,
          department: "assembly",
          plant: "detroit"
        },
        {
          accountKey: "accumulated_depreciation_machinery",
          debitSigned: -1500,
          description: `Accumulated depreciation (${period})`
        },
        {
          accountKey: "insurance_expense",
          debitSigned: 200,
          description: `Monthly insurance amortization (${period})`,
          department: "admin",
          plant: "austin"
        },
        {
          accountKey: "prepaid_insurance",
          debitSigned: -200,
          description: `Prepaid insurance release (${period})`
        },
        {
          accountKey: "interest_expense",
          debitSigned: 250,
          description: `Equipment loan interest (${period})`,
          department: "admin",
          plant: "austin"
        }
      );
      if (month <= 8) {
        lines.push(
          {
            accountKey: "equipment_loan_payable",
            debitSigned: 1000,
            description: `Equipment loan principal payment (${period})`
          },
          {
            accountKey: "accounts_receivable",
            debitSigned: 450,
            description: `Net AR change (${period})`
          },
          {
            accountKey: "cash_payroll",
            debitSigned: 200,
            description: `Payroll reserve funding (${period})`
          },
          {
            accountKey: "accounts_payable",
            debitSigned: -200,
            description: `Net AP change (${period})`
          }
        );
      } else {
        // 2026-09 cutover-eve closing period
        lines.push(
          {
            accountKey: "accounts_receivable",
            debitSigned: 500,
            description: "Net AR change (2026-09)"
          },
          {
            accountKey: "cash_payroll",
            debitSigned: 600,
            description: "Payroll reserve top-up (2026-09)"
          },
          {
            accountKey: "accounts_payable",
            debitSigned: -100,
            description: "Net AP change (2026-09)"
          },
          {
            accountKey: "supplier_prepayments",
            debitSigned: 1500,
            description: "Prepayment deposit to Precision Alloy Supply"
          },
          {
            accountKey: "inventory_raw_materials",
            debitSigned: 1000,
            description: "Pre-cutover raw materials build (2026-09)"
          },
          {
            accountKey: "inventory_finished_goods",
            debitSigned: 1000,
            description: "Pre-cutover serialized actuator completion (2026-09)"
          },
          {
            accountKey: "work_in_process",
            debitSigned: 1500,
            description: "Open manufacturing job WIP build (2026-09)"
          },
          {
            accountKey: "grni_clearing",
            debitSigned: -2000,
            description: "Open PO receipts awaiting invoice (2026-09)"
          },
          {
            accountKey: "customer_deposits",
            debitSigned: -1500,
            description: "Customer deposit received from Apex Aerospace"
          },
          {
            accountKey: "sales_tax_payable",
            debitSigned: -300,
            description: "Q3 net sales tax liability accrual (2026-09)"
          }
        );
      }
      if (month === 1) {
        lines.push({
          accountKey: "prepaid_insurance",
          debitSigned: 3000,
          description: "Annual commercial insurance policy renewal (FY2026)"
        });
      }
    }

    const otherTotal = sumAtScale(
      lines.map((line) => line.debitSigned),
      SCALE
    );
    const operatingCashDelta = round(-otherTotal);
    if (!equals(operatingCashDelta, 0)) {
      lines.push({
        accountKey: "cash_operating",
        debitSigned: operatingCashDelta,
        description: `Net operating cash settlement (${period})`
      });
    }

    specs.push({
      journalKey: `monthly_${period.replace("-", "_")}`,
      postingDate,
      journalType: "monthly_summary",
      status: "Posted",
      reversesJournalKey: null,
      description: `Monthly GL Net Movement (${period})`,
      isYearEndAdjustment: false,
      lines
    });
  }

  // 3. Detailed historical journals, inactive-account history, Period-13 audit
  // adjustments, voided entry + reversal, and manufacturing variance detail
  specs.push(
    {
      journalKey: "det_2024_04_scrap",
      postingDate: "2024-04-15",
      journalType: "detailed",
      status: "Posted",
      reversesJournalKey: null,
      description:
        "Scrap aluminum shavings liquidation (inactive revenue account)",
      isYearEndAdjustment: false,
      lines: [
        {
          accountKey: "cash_operating",
          debitSigned: 600,
          description: "Scrap broker remittance"
        },
        {
          accountKey: "legacy_scrap_income",
          debitSigned: -600,
          description: "Legacy scrap metal income",
          department: "machining",
          plant: "austin"
        }
      ]
    },
    {
      journalKey: "det_2024_06_petty_close",
      postingDate: "2024-06-30",
      journalType: "detailed",
      status: "Posted",
      reversesJournalKey: null,
      description: "Retire shop petty cash box to operating bank",
      isYearEndAdjustment: false,
      lines: [
        {
          accountKey: "cash_operating",
          debitSigned: 500,
          description: "Deposit retired petty cash"
        },
        {
          accountKey: "legacy_petty_cash",
          debitSigned: -500,
          description: "Close shop petty cash account"
        }
      ]
    },
    {
      journalKey: "adj_2024_12_ye",
      postingDate: "2024-12-31",
      journalType: "audit_adjustment",
      status: "Posted",
      reversesJournalKey: null,
      description: "FY2024 year-end audit accruals (non-closing)",
      isYearEndAdjustment: true,
      lines: [
        {
          accountKey: "payroll_expense",
          debitSigned: 800,
          description: "FY2024 year-end payroll accrual",
          department: "admin",
          plant: "austin"
        },
        {
          accountKey: "accrued_payroll",
          debitSigned: -800,
          description: "FY2024 year-end payroll liability"
        },
        {
          accountKey: "insurance_expense",
          debitSigned: 400,
          description: "FY2024 insurance audit true-up",
          department: "admin",
          plant: "austin"
        },
        {
          accountKey: "prepaid_insurance",
          debitSigned: -400,
          description: "FY2024 prepaid insurance true-up"
        }
      ]
    },
    {
      journalKey: "det_2025_10_cmm_purchase",
      postingDate: "2025-10-01",
      journalType: "detailed",
      status: "Posted",
      reversesJournalKey: null,
      description: "Acquisition of Zeiss Contura CMM Inspection Machine",
      isYearEndAdjustment: false,
      lines: [
        {
          accountKey: "fixed_assets_machinery",
          debitSigned: 60000,
          description: "Capitalize Zeiss Contura CMM"
        },
        {
          accountKey: "cash_operating",
          debitSigned: -30000,
          description: "Cash down payment for CMM"
        },
        {
          accountKey: "equipment_loan_payable",
          debitSigned: -30000,
          description: "Equipment term loan draw for CMM"
        }
      ]
    },
    {
      journalKey: "adj_2025_12_ye",
      postingDate: "2025-12-31",
      journalType: "audit_adjustment",
      status: "Posted",
      reversesJournalKey: null,
      description: "FY2025 year-end audit accruals (non-closing)",
      isYearEndAdjustment: true,
      lines: [
        {
          accountKey: "payroll_expense",
          debitSigned: 1000,
          description: "FY2025 year-end payroll accrual",
          department: "admin",
          plant: "austin"
        },
        {
          accountKey: "accrued_payroll",
          debitSigned: -1000,
          description: "FY2025 year-end payroll liability"
        },
        {
          accountKey: "insurance_expense",
          debitSigned: 500,
          description: "FY2025 insurance audit true-up",
          department: "admin",
          plant: "austin"
        },
        {
          accountKey: "prepaid_insurance",
          debitSigned: -500,
          description: "FY2025 prepaid insurance true-up"
        }
      ]
    },
    {
      journalKey: "det_2026_08_voided_orig",
      postingDate: "2026-08-18",
      journalType: "detailed",
      status: "Voided",
      reversesJournalKey: null,
      description: "Duplicate tooling supplies voucher (voided 2026-08-19)",
      isYearEndAdjustment: false,
      lines: [
        {
          accountKey: "manufacturing_overhead",
          debitSigned: 1250,
          description: "Duplicate carbide inserts entry",
          department: "machining",
          plant: "austin"
        },
        {
          accountKey: "accounts_payable",
          debitSigned: -1250,
          description: "Duplicate AP accrual"
        }
      ]
    },
    {
      journalKey: "det_2026_08_void_rev",
      postingDate: "2026-08-19",
      journalType: "void_reversal",
      status: "Posted",
      reversesJournalKey: "det_2026_08_voided_orig",
      description: "Void reversal of duplicate tooling supplies voucher",
      isYearEndAdjustment: false,
      lines: [
        {
          accountKey: "accounts_payable",
          debitSigned: 1250,
          description: "Reverse duplicate AP accrual"
        },
        {
          accountKey: "manufacturing_overhead",
          debitSigned: -1250,
          description: "Reverse duplicate carbide inserts entry",
          department: "machining",
          plant: "austin"
        }
      ]
    },
    {
      journalKey: "det_2026_09_variances",
      postingDate: "2026-09-25",
      journalType: "detailed",
      status: "Posted",
      reversesJournalKey: null,
      description: "Pre-cutover manufacturing purchase and material variances",
      isYearEndAdjustment: false,
      lines: [
        {
          accountKey: "purchase_price_variance",
          debitSigned: 350,
          description: "Steel bar surcharge PPV",
          department: "machining",
          plant: "austin"
        },
        {
          accountKey: "material_usage_variance",
          debitSigned: 250,
          description: "Bar stock kerf usage variance",
          department: "machining",
          plant: "austin"
        },
        {
          accountKey: "cash_operating",
          debitSigned: -600,
          description: "Settlement of variance billing"
        }
      ]
    }
  );

  return specs;
}

// ---------------------------------------------------------------------------
// Fixture A: Sage 50 US (13-period / numeric CoA / US dates / Debit+Credit)
// ---------------------------------------------------------------------------

export type Sage50AccountRow = {
  accountId: string;
  accountDescription: string;
  /** Sage 50 US numeric account type code ("0".."24"). */
  accountTypeCode: string;
  inactive: boolean;
  hasActivity: boolean;
};

export type Sage50JournalRow = {
  reference: string;
  /** US date MM/DD/YYYY. */
  transactionDateUs: string;
  /** Sage 13-period identifier, e.g. "2024-P01".."2024-P13". */
  periodId: string;
  entryStatus: "Posted" | "Voided" | "UnpostedDraft";
  isPhysicalYearEndClose: boolean;
  reversesReference: string | null;
  memo: string;
  lines: {
    accountId: string;
    debitAmount: number;
    creditAmount: number;
    departmentSegment: string | null;
    siteSegment: string | null;
    lineDescription: string;
  }[];
};

export type Sage50SourceSnapshot = {
  sourceSystem: "sage50-us-2026";
  edition: string;
  /** Preserved strictly as text with leading zeros. */
  companyCode: string;
  companyName: string;
  snapshotId: string;
  extractedAt: string;
  lastChangeMarker: string;
  accountingMethod: AccountingBasis;
  currency: string;
  currencyDecimalPlaces: number;
  fiscalStartMonth: "January";
  periodsPerFiscalYear: 13;
  anchorDateUs: string;
  historyStartDateUs: string;
  cutoverDateUs: string;
  asOfDateUs: string;
  timeZone: string;
  chart: Sage50AccountRow[];
  departmentSegments: { code: string; label: string; active: boolean }[];
  siteSegments: { code: string; label: string; active: boolean }[];
  customers: {
    customerId: string;
    customerName: string;
    termsCode: string;
    taxId: string;
    inactive: boolean;
  }[];
  vendors: {
    vendorId: string;
    vendorName: string;
    termsCode: string;
    inactive: boolean;
  }[];
  warehouses: {
    warehouseId: string;
    warehouseName: string;
    timeZone: string;
  }[];
  bins: {
    binId: string;
    warehouseId: string;
    binCode: string;
    binLabel: string;
  }[];
  taxAuthorities: {
    taxId: string;
    description: string;
    rateDecimal: number;
    glAccountId: string;
  }[];
  terms: {
    termsCode: string;
    description: string;
    netDays: number;
    discountRate: number;
    discountDays: number;
  }[];
  inventoryItems: {
    itemId: string;
    sku: string;
    description: string;
    uom: string;
    costMethod: "FIFO" | "LIFO" | "Standard" | "Serialized";
    standardUnitCost: number | null;
    inventoryGlAccountId: string;
    inactive: boolean;
  }[];
  glJournals: Sage50JournalRow[];
  arOpenDocuments: {
    docId: string;
    invoiceNo: string;
    customerId: string;
    docType: "INV" | "CM" | "DEP";
    glAccountId: string;
    invoiceDateUs: string;
    dueDateUs: string;
    grossAmount: number;
    amountPaidBeforeCutover: number;
    memo: string;
  }[];
  apOpenDocuments: {
    docId: string;
    billNo: string;
    vendorId: string;
    docType: "BILL" | "DM" | "PREP";
    glAccountId: string;
    billDateUs: string;
    dueDateUs: string;
    grossAmount: number;
    amountPaidBeforeCutover: number;
    memo: string;
  }[];
  partialApplications: {
    appId: string;
    ledgerSide: "AR" | "AP";
    partyId: string;
    targetDocId: string;
    appliedDateUs: string;
    appliedAmount: number;
    receiptOrCheckRef: string;
  }[];
  /** Deliberately stored out of date/sequence order to prove deterministic sorting. */
  costTiers: {
    tierId: string;
    itemId: string;
    glAccountId: string;
    warehouseId: string;
    binId: string;
    receiptDateUs: string;
    /** Explicit intra-day sequence from Sage receipt log. */
    sourceSequence: number;
    qtyRemaining: number;
    unitCost: number;
    serialNo: string | null;
  }[];
  openJobs: {
    jobId: string;
    jobNo: string;
    itemId: string;
    jobState: "In Progress" | "Released";
    startDateUs: string;
    qtyOrdered: number;
    wipGlAccountId: string;
    materials: number;
    labor: number;
    overhead: number;
    subcontracting: number;
    departmentSegment: string;
    siteSegment: string;
  }[];
  openReceipts: {
    receiptId: string;
    poId: string;
    poNumber: string;
    receiptNo: string;
    vendorId: string;
    itemId: string;
    grniGlAccountId: string;
    receiptDateUs: string;
    qtyReceived: number;
    unitCost: number;
    qtyVoucheredBeforeCutover: number;
    amountVoucheredBeforeCutover: number;
  }[];
  fixedAssets: {
    assetId: string;
    assetTag: string;
    description: string;
    assetClass: string;
    costAccountId: string;
    accumDeprAccountId: string;
    deprExpenseAccountId: string;
    acquiredDateUs: string;
    placedInServiceDateUs: string;
    lifeMonths: number;
    cost: number;
    accumulatedDepreciation: number;
  }[];
  bankRegisters: {
    registerId: string;
    registerName: string;
    glAccountId: string;
    currency: string;
    statementEndDateUs: string;
    statementEndingBalance: number;
    outstandingItems: {
      itemId: string;
      txDateUs: string;
      signedAmount: number;
      method: "Check" | "ACH" | "Wire";
      checkNo: string | null;
      refNo: string | null;
      memo: string;
    }[];
  }[];
  attachments: {
    attachmentId: string;
    linkedType: string;
    linkedSourceId: string;
    fileName: string;
    mimeType: string;
    byteLength: number;
    sha256: string;
  }[];
  exclusionApprovals: Record<string, ExclusionApproval>;
};

const SAGE_DEPT_MAP: Record<string, "machining" | "assembly" | "admin"> = {
  "01-MACH": "machining",
  "02-ASSY": "assembly",
  "99-ADM": "admin"
};

const SAGE_DEPT_FROM_CANONICAL: Record<
  "machining" | "assembly" | "admin",
  string
> = {
  machining: "01-MACH",
  assembly: "02-ASSY",
  admin: "99-ADM"
};

const SAGE_SITE_MAP: Record<string, "austin" | "detroit"> = {
  "LOC-01": "austin",
  "LOC-02": "detroit"
};

const SAGE_SITE_FROM_CANONICAL: Record<"austin" | "detroit", string> = {
  austin: "LOC-01",
  detroit: "LOC-02"
};

const SAGE_ACCOUNT_TYPE_MAP: Record<string, AccountType> = {
  "0": "Cash",
  "1": "Accounts Receivable",
  "2": "Inventory",
  "4": "Other Current Asset",
  "5": "Fixed Asset",
  "6": "Accumulated Depreciation",
  "10": "Accounts Payable",
  "12": "Other Current Liability",
  "14": "Long Term Liability",
  "16": "Equity - No Close",
  "18": "Retained Earnings",
  "21": "Income",
  "23": "Cost of Goods Sold",
  "24": "Expense"
};

const SAGE_APPROVAL_YE_CLOSE: ExclusionApproval = {
  approvedBy: CONTROLLER_APPROVER,
  approvedAt: DEFAULT_APPROVAL_TIMESTAMP,
  reason:
    "Carbon performs virtual fiscal-year close; physical year-end close entries are retained as source evidence only.",
  ticketRef: "MIG-EX-001"
};

const SAGE_APPROVAL_DRAFT_JE: ExclusionApproval = {
  approvedBy: CONTROLLER_APPROVER,
  approvedAt: DEFAULT_APPROVAL_TIMESTAMP,
  reason:
    "Unposted scratch draft journal in source ERP has no GL effect and is excluded from historical posting.",
  ticketRef: "MIG-EX-002"
};

const SAGE_APPROVAL_EVIDENCE_PDF: ExclusionApproval = {
  approvedBy: CONTROLLER_APPROVER,
  approvedAt: DEFAULT_APPROVAL_TIMESTAMP,
  reason:
    "Signed controller trial balance PDF retained in evidence archive outside GL posting tables.",
  ticketRef: "MIG-EX-003"
};

/** Build Fixture A: Sage 50 US 13-period / numeric CoA synthetic snapshot. */
export function buildSage50SourceSnapshot(): Sage50SourceSnapshot {
  const accountByKey = new Map(
    ACCOUNT_SPECS.map((spec) => [spec.accountKey, spec])
  );
  const economicJournals = buildEconomicJournalSpecs();

  const glJournals: Sage50JournalRow[] = economicJournals.map((entry) => {
    const parsed = parseDate(entry.postingDate);
    const periodId =
      entry.journalType === "anchor"
        ? "2023-P13"
        : entry.isYearEndAdjustment
          ? `${parsed.year}-P13`
          : `${parsed.year}-P${String(parsed.month).padStart(2, "0")}`;

    const refMap: Record<string, string> = {
      anchor_2023_12_31: "S50-ANCHOR-2023",
      det_2024_04_scrap: "S50-GJ-240415",
      det_2024_06_petty_close: "S50-GJ-240630",
      adj_2024_12_ye: "S50-P13-2024",
      det_2025_10_cmm_purchase: "S50-GJ-251001",
      adj_2025_12_ye: "S50-P13-2025",
      det_2026_08_voided_orig: "S50-GJ-260818",
      det_2026_08_void_rev: "S50-GJ-260819R",
      det_2026_09_variances: "S50-GJ-260925"
    };
    const reference =
      refMap[entry.journalKey] ??
      `S50-M-${entry.journalKey.replace("monthly_", "")}`;

    return {
      reference,
      transactionDateUs: formatUsDate(entry.postingDate),
      periodId,
      entryStatus: entry.status,
      isPhysicalYearEndClose: false,
      reversesReference: entry.reversesJournalKey
        ? (refMap[entry.reversesJournalKey] ?? entry.reversesJournalKey)
        : null,
      memo: entry.description,
      lines: entry.lines.map((line) => ({
        accountId: accountByKey.get(line.accountKey)!.sageNumber,
        debitAmount: line.debitSigned > 0 ? round(line.debitSigned) : 0,
        creditAmount: line.debitSigned < 0 ? round(-line.debitSigned) : 0,
        departmentSegment: line.department
          ? SAGE_DEPT_FROM_CANONICAL[line.department]
          : null,
        siteSegment: line.plant ? SAGE_SITE_FROM_CANONICAL[line.plant] : null,
        lineDescription: line.description
      }))
    };
  });

  // Sage 50 raw export also contains physical year-end closing journals
  // (excluded by adapter -> retained_evidence) and an unposted scratch draft
  // (excluded by adapter -> rejected).
  glJournals.push(
    {
      reference: "YE-CLOSE-2024",
      transactionDateUs: "12/31/2024",
      periodId: "2024-P13",
      entryStatus: "Posted",
      isPhysicalYearEndClose: true,
      reversesReference: null,
      memo: "Sage 50 Physical Year-End Close FY2024",
      lines: [
        {
          accountId: "40000",
          debitAmount: 240000,
          creditAmount: 0,
          departmentSegment: null,
          siteSegment: null,
          lineDescription: "Close FY2024 product sales"
        },
        {
          accountId: "40500",
          debitAmount: 12000,
          creditAmount: 0,
          departmentSegment: null,
          siteSegment: null,
          lineDescription: "Close FY2024 shipping revenue"
        },
        {
          accountId: "41000",
          debitAmount: 30000,
          creditAmount: 0,
          departmentSegment: null,
          siteSegment: null,
          lineDescription: "Close FY2024 service revenue"
        },
        {
          accountId: "49900",
          debitAmount: 600,
          creditAmount: 0,
          departmentSegment: null,
          siteSegment: null,
          lineDescription: "Close FY2024 legacy scrap income"
        },
        {
          accountId: "50000",
          debitAmount: 0,
          creditAmount: 144000,
          departmentSegment: null,
          siteSegment: null,
          lineDescription: "Close FY2024 COGS"
        },
        {
          accountId: "61000",
          debitAmount: 0,
          creditAmount: 36000,
          departmentSegment: null,
          siteSegment: null,
          lineDescription: "Close FY2024 overhead"
        },
        {
          accountId: "62000",
          debitAmount: 0,
          creditAmount: 60800,
          departmentSegment: null,
          siteSegment: null,
          lineDescription: "Close FY2024 payroll"
        },
        {
          accountId: "63000",
          debitAmount: 0,
          creditAmount: 12000,
          departmentSegment: null,
          siteSegment: null,
          lineDescription: "Close FY2024 depreciation"
        },
        {
          accountId: "64000",
          debitAmount: 0,
          creditAmount: 2800,
          departmentSegment: null,
          siteSegment: null,
          lineDescription: "Close FY2024 insurance"
        },
        {
          accountId: "71000",
          debitAmount: 0,
          creditAmount: 3000,
          departmentSegment: null,
          siteSegment: null,
          lineDescription: "Close FY2024 interest"
        },
        {
          accountId: "39000",
          debitAmount: 0,
          creditAmount: 24000,
          departmentSegment: null,
          siteSegment: null,
          lineDescription: "Close FY2024 net income to Retained Earnings"
        }
      ]
    },
    {
      reference: "YE-CLOSE-2025",
      transactionDateUs: "12/31/2025",
      periodId: "2025-P13",
      entryStatus: "Posted",
      isPhysicalYearEndClose: true,
      reversesReference: null,
      memo: "Sage 50 Physical Year-End Close FY2025",
      lines: [
        {
          accountId: "40000",
          debitAmount: 270000,
          creditAmount: 0,
          departmentSegment: null,
          siteSegment: null,
          lineDescription: "Close FY2025 product sales"
        },
        {
          accountId: "40500",
          debitAmount: 14400,
          creditAmount: 0,
          departmentSegment: null,
          siteSegment: null,
          lineDescription: "Close FY2025 shipping revenue"
        },
        {
          accountId: "41000",
          debitAmount: 36000,
          creditAmount: 0,
          departmentSegment: null,
          siteSegment: null,
          lineDescription: "Close FY2025 service revenue"
        },
        {
          accountId: "50000",
          debitAmount: 0,
          creditAmount: 162000,
          departmentSegment: null,
          siteSegment: null,
          lineDescription: "Close FY2025 COGS"
        },
        {
          accountId: "61000",
          debitAmount: 0,
          creditAmount: 42000,
          departmentSegment: null,
          siteSegment: null,
          lineDescription: "Close FY2025 overhead"
        },
        {
          accountId: "62000",
          debitAmount: 0,
          creditAmount: 67000,
          departmentSegment: null,
          siteSegment: null,
          lineDescription: "Close FY2025 payroll"
        },
        {
          accountId: "63000",
          debitAmount: 0,
          creditAmount: 13500,
          departmentSegment: null,
          siteSegment: null,
          lineDescription: "Close FY2025 depreciation"
        },
        {
          accountId: "64000",
          debitAmount: 0,
          creditAmount: 2900,
          departmentSegment: null,
          siteSegment: null,
          lineDescription: "Close FY2025 insurance"
        },
        {
          accountId: "71000",
          debitAmount: 0,
          creditAmount: 3000,
          departmentSegment: null,
          siteSegment: null,
          lineDescription: "Close FY2025 interest"
        },
        {
          accountId: "39000",
          debitAmount: 0,
          creditAmount: 30000,
          departmentSegment: null,
          siteSegment: null,
          lineDescription: "Close FY2025 net income to Retained Earnings"
        }
      ]
    },
    {
      reference: "S50-DRAFT-9901",
      transactionDateUs: "09/29/2026",
      periodId: "2026-P09",
      entryStatus: "UnpostedDraft",
      isPhysicalYearEndClose: false,
      reversesReference: null,
      memo: "Unposted scratch reclass draft (never posted in Sage 50)",
      lines: [
        {
          accountId: "61000",
          debitAmount: 100,
          creditAmount: 0,
          departmentSegment: "01-MACH",
          siteSegment: "LOC-01",
          lineDescription: "Draft memo debit"
        },
        {
          accountId: "10100",
          debitAmount: 0,
          creditAmount: 100,
          departmentSegment: null,
          siteSegment: null,
          lineDescription: "Draft memo credit"
        }
      ]
    }
  );

  return {
    sourceSystem: "sage50-us-2026",
    edition: "Sage 50 Quantum Accounting US 2026",
    companyCode: "00142",
    companyName: "Vaquero Precision Manufacturing LLC",
    snapshotId: "S50-SNAP-20260930-001",
    extractedAt: DEFAULT_EXTRACTION_TIMESTAMP,
    lastChangeMarker: "sage-lsn:20260930-008412",
    accountingMethod: "Accrual",
    currency: "USD",
    currencyDecimalPlaces: USD_SETTLEMENT_DECIMALS,
    fiscalStartMonth: "January",
    periodsPerFiscalYear: 13,
    anchorDateUs: formatUsDate(MIGRATION_ANCHOR_DATE),
    historyStartDateUs: formatUsDate(MIGRATION_HISTORY_START_DATE),
    cutoverDateUs: formatUsDate(MIGRATION_CUTOVER_DATE),
    asOfDateUs: formatUsDate(MIGRATION_AS_OF_DATE),
    timeZone: "America/Chicago",
    chart: ACCOUNT_SPECS.map((spec) => ({
      accountId: spec.sageNumber,
      accountDescription: spec.name,
      accountTypeCode: spec.sageTypeCode,
      inactive: !spec.active,
      hasActivity: spec.hasHistoricalActivity
    })),
    departmentSegments: [
      { code: "01-MACH", label: "CNC Machining", active: true },
      { code: "02-ASSY", label: "Final Assembly", active: true },
      { code: "99-ADM", label: "Administration", active: true }
    ],
    siteSegments: [
      { code: "LOC-01", label: "Austin Plant", active: true },
      { code: "LOC-02", label: "Detroit Annex", active: true }
    ],
    customers: [
      {
        customerId: "00101",
        customerName: "Apex Aerospace Corp",
        termsCode: "NET30",
        taxId: "TX-EXEMPT",
        inactive: false
      },
      {
        customerId: "00205",
        customerName: "Beacon Robotics Inc",
        termsCode: "2-10-N30",
        taxId: "TX-825",
        inactive: false
      },
      {
        customerId: "00309",
        customerName: "Cascade Medical Devices",
        termsCode: "NET30",
        taxId: "TX-EXEMPT",
        inactive: false
      }
    ],
    vendors: [
      {
        vendorId: "00501",
        vendorName: "Precision Alloy Supply",
        termsCode: "NET30",
        inactive: false
      },
      {
        vendorId: "00508",
        vendorName: "Midwest Fastener Co",
        termsCode: "2-10-N30",
        inactive: false
      },
      {
        vendorId: "00512",
        vendorName: "Tri-State Anodizing & Coatings",
        termsCode: "NET30",
        inactive: false
      }
    ],
    warehouses: [
      {
        warehouseId: "01",
        warehouseName: "Main Plant Warehouse",
        timeZone: "America/Chicago"
      },
      {
        warehouseId: "02",
        warehouseName: "Detroit Annex",
        timeZone: "America/Detroit"
      }
    ],
    bins: [
      {
        binId: "01-A01",
        warehouseId: "01",
        binCode: "A-01-RAW",
        binLabel: "Raw Bar Racking"
      },
      {
        binId: "01-B01",
        warehouseId: "01",
        binCode: "B-01-FG",
        binLabel: "Finished Goods Bay"
      },
      {
        binId: "01-C01",
        warehouseId: "01",
        binCode: "C-01-SERIAL",
        binLabel: "Serialized Actuator Cage"
      },
      {
        binId: "02-D01",
        warehouseId: "02",
        binCode: "D-01-RAW",
        binLabel: "Annex Steel Rack"
      }
    ],
    taxAuthorities: [
      {
        taxId: "TX-825",
        description: "Texas State Sales Tax",
        rateDecimal: 0.0825,
        glAccountId: "22000"
      },
      {
        taxId: "TX-EXEMPT",
        description: "Manufacturing Resale Exempt",
        rateDecimal: 0,
        glAccountId: "22000"
      }
    ],
    terms: [
      {
        termsCode: "NET30",
        description: "Net 30",
        netDays: 30,
        discountRate: 0,
        discountDays: 0
      },
      {
        termsCode: "2-10-N30",
        description: "2/10 Net 30",
        netDays: 30,
        discountRate: 0.02,
        discountDays: 10
      }
    ],
    inventoryItems: [
      {
        itemId: "00010-AL",
        sku: "RM-AL6061-BAR",
        description: "6061 Aluminum Bar Stock",
        uom: "EA",
        costMethod: "FIFO",
        standardUnitCost: null,
        inventoryGlAccountId: "12100",
        inactive: false
      },
      {
        itemId: "00020-ST",
        sku: "RM-4140-PLATE",
        description: "4140 Alloy Steel Plate",
        uom: "EA",
        costMethod: "LIFO",
        standardUnitCost: null,
        inventoryGlAccountId: "12100",
        inactive: false
      },
      {
        itemId: "00030-FK",
        sku: "RM-SHCS-KIT",
        description: "Socket Head Fastener Kit",
        uom: "EA",
        costMethod: "Standard",
        standardUnitCost: 5,
        inventoryGlAccountId: "12100",
        inactive: false
      },
      {
        itemId: "00040-SA",
        sku: "FG-SERVO-ACT",
        description: "Precision Servo Actuator Assembly",
        uom: "EA",
        costMethod: "Serialized",
        standardUnitCost: null,
        inventoryGlAccountId: "12200",
        inactive: false
      }
    ],
    glJournals,
    // Deliberately non-sorted order in raw Sage export
    arOpenDocuments: [
      {
        docId: "S50-CM-0019",
        invoiceNo: "CM-2026-0019",
        customerId: "00309",
        docType: "CM",
        glAccountId: "11000",
        invoiceDateUs: "09/20/2026",
        dueDateUs: "09/20/2026",
        grossAmount: 2500,
        amountPaidBeforeCutover: 0,
        memo: "Unapplied return credit memo - Cascade Medical"
      },
      {
        docId: "S50-DEP-0004",
        invoiceNo: "DEP-2026-0004",
        customerId: "00101",
        docType: "DEP",
        glAccountId: "21000",
        invoiceDateUs: "09/25/2026",
        dueDateUs: "09/25/2026",
        grossAmount: 4500,
        amountPaidBeforeCutover: 0,
        memo: "Unapplied customer deposit - Apex Aerospace"
      },
      {
        docId: "S50-INV-0842",
        invoiceNo: "INV-2026-0842",
        customerId: "00205",
        docType: "INV",
        glAccountId: "11000",
        invoiceDateUs: "08/15/2026",
        dueDateUs: "09/14/2026",
        grossAmount: 20000,
        amountPaidBeforeCutover: 5000,
        memo: "Robotic actuator housing lot (partially settled)"
      },
      {
        docId: "S50-INV-0841",
        invoiceNo: "INV-2026-0841",
        customerId: "00101",
        docType: "INV",
        glAccountId: "11000",
        invoiceDateUs: "09/10/2026",
        dueDateUs: "10/10/2026",
        grossAmount: 30000,
        amountPaidBeforeCutover: 0,
        memo: "Aerospace manifold production batch"
      }
    ],
    apOpenDocuments: [
      {
        docId: "S50-PREP-0007",
        billNo: "PREP-2026-0007",
        vendorId: "00501",
        docType: "PREP",
        glAccountId: "11500",
        billDateUs: "09/24/2026",
        dueDateUs: "09/24/2026",
        grossAmount: 3000,
        amountPaidBeforeCutover: 0,
        memo: "Unapplied alloy billet prepayment - Precision Alloy"
      },
      {
        docId: "S50-DM-0011",
        billNo: "DM-2026-0011",
        vendorId: "00512",
        docType: "DM",
        glAccountId: "20000",
        billDateUs: "09/22/2026",
        dueDateUs: "09/22/2026",
        grossAmount: 1500,
        amountPaidBeforeCutover: 0,
        memo: "Anodizing rework vendor debit memo"
      },
      {
        docId: "S50-BILL-3102",
        billNo: "BILL-2026-3102",
        vendorId: "00508",
        docType: "BILL",
        glAccountId: "20000",
        billDateUs: "08/05/2026",
        dueDateUs: "09/04/2026",
        grossAmount: 15000,
        amountPaidBeforeCutover: 3000,
        memo: "Bulk fastener replenishment (partially settled)"
      },
      {
        docId: "S50-BILL-3101",
        billNo: "BILL-2026-3101",
        vendorId: "00501",
        docType: "BILL",
        glAccountId: "20000",
        billDateUs: "09/12/2026",
        dueDateUs: "10/12/2026",
        grossAmount: 18000,
        amountPaidBeforeCutover: 0,
        memo: "6061 & 4140 bar stock mill shipment"
      }
    ],
    partialApplications: [
      {
        appId: "S50-APPL-AP-01",
        ledgerSide: "AP",
        partyId: "00508",
        targetDocId: "S50-BILL-3102",
        appliedDateUs: "09/02/2026",
        appliedAmount: 3000,
        receiptOrCheckRef: "CHK-4088"
      },
      {
        appId: "S50-APPL-AR-01",
        ledgerSide: "AR",
        partyId: "00205",
        targetDocId: "S50-INV-0842",
        appliedDateUs: "09/05/2026",
        appliedAmount: 5000,
        receiptOrCheckRef: "WIRE-260905-BR"
      }
    ],
    // Deliberately reversed same-day tiers & unsorted order to test normalizer sorting
    costTiers: [
      {
        tierId: "S50-TIER-09",
        itemId: "00040-SA",
        glAccountId: "12200",
        warehouseId: "01",
        binId: "01-C01",
        receiptDateUs: "09/12/2026",
        sourceSequence: 1,
        qtyRemaining: 1,
        unitCost: 4800,
        serialNo: "SN-2026-0002"
      },
      {
        tierId: "S50-TIER-08",
        itemId: "00040-SA",
        glAccountId: "12200",
        warehouseId: "01",
        binId: "01-C01",
        receiptDateUs: "08/20/2026",
        sourceSequence: 1,
        qtyRemaining: 1,
        unitCost: 4200,
        serialNo: "SN-2026-0001"
      },
      {
        tierId: "S50-TIER-03",
        itemId: "00010-AL",
        glAccountId: "12100",
        warehouseId: "01",
        binId: "01-A01",
        receiptDateUs: "07/01/2026",
        sourceSequence: 2,
        qtyRemaining: 50,
        unitCost: 13,
        serialNo: null
      },
      {
        tierId: "S50-TIER-02",
        itemId: "00010-AL",
        glAccountId: "12100",
        warehouseId: "01",
        binId: "01-A01",
        receiptDateUs: "07/01/2026",
        sourceSequence: 1,
        qtyRemaining: 50,
        unitCost: 12,
        serialNo: null
      },
      {
        tierId: "S50-TIER-04",
        itemId: "00010-AL",
        glAccountId: "12100",
        warehouseId: "01",
        binId: "01-A01",
        receiptDateUs: "09/01/2026",
        sourceSequence: 1,
        qtyRemaining: 100,
        unitCost: 15,
        serialNo: null
      },
      {
        tierId: "S50-TIER-01",
        itemId: "00010-AL",
        glAccountId: "12100",
        warehouseId: "01",
        binId: "01-A01",
        receiptDateUs: "05/01/2026",
        sourceSequence: 1,
        qtyRemaining: 100,
        unitCost: 10,
        serialNo: null
      },
      {
        tierId: "S50-TIER-06",
        itemId: "00020-ST",
        glAccountId: "12100",
        warehouseId: "02",
        binId: "02-D01",
        receiptDateUs: "08/10/2026",
        sourceSequence: 2,
        qtyRemaining: 30,
        unitCost: 28,
        serialNo: null
      },
      {
        tierId: "S50-TIER-05",
        itemId: "00020-ST",
        glAccountId: "12100",
        warehouseId: "02",
        binId: "02-D01",
        receiptDateUs: "08/10/2026",
        sourceSequence: 1,
        qtyRemaining: 30,
        unitCost: 24,
        serialNo: null
      },
      {
        tierId: "S50-TIER-04B",
        itemId: "00020-ST",
        glAccountId: "12100",
        warehouseId: "02",
        binId: "02-D01",
        receiptDateUs: "04/15/2026",
        sourceSequence: 1,
        qtyRemaining: 40,
        unitCost: 20,
        serialNo: null
      },
      {
        tierId: "S50-TIER-07",
        itemId: "00030-FK",
        glAccountId: "12100",
        warehouseId: "01",
        binId: "01-A01",
        receiptDateUs: "06/01/2026",
        sourceSequence: 1,
        qtyRemaining: 278,
        unitCost: 5,
        serialNo: null
      }
    ],
    openJobs: [
      {
        jobId: "JOB-00101",
        jobNo: "WO-2026-0101",
        itemId: "00040-SA",
        jobState: "In Progress",
        startDateUs: "09/14/2026",
        qtyOrdered: 2,
        wipGlAccountId: "12300",
        materials: 4200,
        labor: 1800,
        overhead: 900,
        subcontracting: 1600,
        departmentSegment: "01-MACH",
        siteSegment: "LOC-01"
      }
    ],
    openReceipts: [
      {
        receiptId: "S50-RCV-502",
        poId: "S50-PO-502",
        poNumber: "PO-2026-0502",
        receiptNo: "RCV-2026-0502",
        vendorId: "00508",
        itemId: "00030-FK",
        grniGlAccountId: "20500",
        receiptDateUs: "09/21/2026",
        qtyReceived: 1000,
        unitCost: 5,
        qtyVoucheredBeforeCutover: 400,
        amountVoucheredBeforeCutover: 2000
      },
      {
        receiptId: "S50-RCV-501",
        poId: "S50-PO-501",
        poNumber: "PO-2026-0501",
        receiptNo: "RCV-2026-0501",
        vendorId: "00501",
        itemId: "00010-AL",
        grniGlAccountId: "20500",
        receiptDateUs: "09/18/2026",
        qtyReceived: 600,
        unitCost: 15,
        qtyVoucheredBeforeCutover: 0,
        amountVoucheredBeforeCutover: 0
      }
    ],
    fixedAssets: [
      {
        assetId: "FA-0001",
        assetTag: "CNC-001",
        description: "Haas VF-4 5-Axis CNC Mill",
        assetClass: "CNC Machinery",
        costAccountId: "15000",
        accumDeprAccountId: "15100",
        deprExpenseAccountId: "63000",
        acquiredDateUs: "07/01/2023",
        placedInServiceDateUs: "07/01/2023",
        lifeMonths: 120,
        cost: 120000,
        accumulatedDepreciation: 39000
      },
      {
        assetId: "FA-0002",
        assetTag: "CMM-002",
        description: "Zeiss Contura CMM Inspection Machine",
        assetClass: "CNC Machinery",
        costAccountId: "15000",
        accumDeprAccountId: "15100",
        deprExpenseAccountId: "63000",
        acquiredDateUs: "10/01/2025",
        placedInServiceDateUs: "10/01/2025",
        lifeMonths: 120,
        cost: 60000,
        accumulatedDepreciation: 6000
      }
    ],
    bankRegisters: [
      {
        registerId: "S50-BANK-OP",
        registerName: "Operating Checking",
        glAccountId: "10100",
        currency: "USD",
        statementEndDateUs: "09/30/2026",
        statementEndingBalance: 100000,
        outstandingItems: [
          {
            itemId: "S50-UNC-001",
            txDateUs: "09/26/2026",
            signedAmount: -4000,
            method: "Check",
            checkNo: "4101",
            refNo: "AP-CHK-4101",
            memo: "Midwest Fastener Co check in transit"
          },
          {
            itemId: "S50-UNC-002",
            txDateUs: "09/28/2026",
            signedAmount: -1000,
            method: "Check",
            checkNo: "4102",
            refNo: "AP-CHK-4102",
            memo: "Tri-State Anodizing check in transit"
          },
          {
            itemId: "S50-UNC-003",
            txDateUs: "09/29/2026",
            signedAmount: 2000,
            method: "ACH",
            checkNo: null,
            refNo: "ACH-0929-APEX",
            memo: "Apex Aerospace deposit in transit"
          }
        ]
      },
      {
        registerId: "S50-BANK-PR",
        registerName: "Payroll Checking",
        glAccountId: "10200",
        currency: "USD",
        statementEndDateUs: "09/30/2026",
        statementEndingBalance: 25000,
        outstandingItems: []
      }
    ],
    attachments: [
      {
        attachmentId: "S50-ATT-TB-202609",
        linkedType: "snapshot",
        linkedSourceId: "S50-SNAP-20260930-001",
        fileName: "vaquero-signed-trial-balance-2026-09-30.pdf",
        mimeType: "application/pdf",
        byteLength: 48120,
        sha256: computeBundleDigest({
          evidence: "signed-tb-2026-09-30",
          netAssets: 333500
        })
      }
    ],
    exclusionApprovals: {
      "YE-CLOSE-2024": SAGE_APPROVAL_YE_CLOSE,
      "YE-CLOSE-2025": SAGE_APPROVAL_YE_CLOSE,
      "S50-DRAFT-9901": SAGE_APPROVAL_DRAFT_JE,
      "S50-ATT-TB-202609": SAGE_APPROVAL_EVIDENCE_PDF
    }
  };
}

/** Pure adapter normalizing a Sage 50 US 13-period snapshot to canonical form. */
export function normalizeSage50Snapshot(
  snapshot: Sage50SourceSnapshot
): CanonicalMigrationBundle {
  const canonicalKeyBySageNumber = new Map<string, CanonicalAccountKey>(
    ACCOUNT_SPECS.map((spec) => [spec.sageNumber, spec.accountKey])
  );
  const specBySageNumber = new Map(
    ACCOUNT_SPECS.map((spec) => [spec.sageNumber, spec])
  );

  const dispositions: SourceDispositionRecord[] = [];

  const chartOfAccounts: CanonicalAccount[] = snapshot.chart
    .map((row) => {
      const accountKey = canonicalKeyBySageNumber.get(row.accountId);
      if (!accountKey) {
        throw new Error(`Unmapped Sage 50 account number: ${row.accountId}`);
      }
      const spec = specBySageNumber.get(row.accountId)!;
      const mappedType =
        spec.accountType ??
        SAGE_ACCOUNT_TYPE_MAP[row.accountTypeCode] ??
        "Other Current Asset";
      const accountClass = classOfAccountType(mappedType);
      dispositions.push({
        sourceObjectType: "account",
        sourceObjectId: row.accountId,
        canonicalKey: accountKey,
        disposition: "imported",
        approval: null,
        notes: row.inactive
          ? "Inactive account with historical activity preserved via crosswalk"
          : "Active GL account imported"
      });
      return {
        accountKey,
        sourceAccountId: row.accountId,
        sourceAccountNumber: row.accountId,
        name: row.accountDescription,
        accountClass,
        accountType: mappedType,
        incomeBalance: incomeBalanceOf(accountClass),
        cashFlowCategory: defaultCashFlowCategory(mappedType),
        active: !row.inactive,
        hasHistoricalActivity: row.hasActivity,
        isControlAccount: CONTROL_ACCOUNT_KEYS.has(accountKey)
      };
    })
    .sort((a, b) => a.accountKey.localeCompare(b.accountKey));

  const accountClassByKey = new Map(
    chartOfAccounts.map((acct) => [acct.accountKey, acct.accountClass])
  );

  const dimensions: CanonicalDimension[] = [
    {
      dimensionKey: "department",
      sourceDimensionCode: "DEPT_SEG",
      name: "Department",
      values: snapshot.departmentSegments
        .map((seg) => {
          const valueKey = SAGE_DEPT_MAP[seg.code];
          if (!valueKey) {
            throw new Error(`Unmapped Sage department segment: ${seg.code}`);
          }
          dispositions.push({
            sourceObjectType: "dimension",
            sourceObjectId: seg.code,
            canonicalKey: `department:${valueKey}`,
            disposition: "imported",
            approval: null,
            notes: "Department segment crosswalked"
          });
          return {
            dimensionKey: "department",
            valueKey,
            sourceValueCode: seg.code,
            name: seg.label,
            active: seg.active
          };
        })
        .sort((a, b) => a.valueKey.localeCompare(b.valueKey))
    },
    {
      dimensionKey: "plant",
      sourceDimensionCode: "SITE_SEG",
      name: "Plant",
      values: snapshot.siteSegments
        .map((seg) => {
          const valueKey = SAGE_SITE_MAP[seg.code];
          if (!valueKey) {
            throw new Error(`Unmapped Sage site segment: ${seg.code}`);
          }
          dispositions.push({
            sourceObjectType: "dimension",
            sourceObjectId: seg.code,
            canonicalKey: `plant:${valueKey}`,
            disposition: "imported",
            approval: null,
            notes: "Plant site segment crosswalked"
          });
          return {
            dimensionKey: "plant",
            valueKey,
            sourceValueCode: seg.code,
            name: seg.label,
            active: seg.active
          };
        })
        .sort((a, b) => a.valueKey.localeCompare(b.valueKey))
    }
  ];

  const customerKeyBySourceId: Record<string, string> = {
    "00101": "cust_apex",
    "00205": "cust_beacon",
    "00309": "cust_cascade"
  };
  const supplierKeyBySourceId: Record<string, string> = {
    "00501": "sup_alloy",
    "00508": "sup_fastener",
    "00512": "sup_coatings"
  };
  const locationKeyBySourceId: Record<string, string> = {
    "01": "loc_main",
    "02": "loc_annex"
  };
  const storageUnitKeyBySourceId: Record<string, string> = {
    "01-A01": "su_raw_a1",
    "01-B01": "su_fg_b1",
    "01-C01": "su_serial_cage",
    "02-D01": "su_annex_r1"
  };
  const taxCodeKeyBySourceId: Record<string, string> = {
    "TX-825": "tax_tx_sales",
    "TX-EXEMPT": "tax_exempt_resale"
  };
  const termKeyBySourceId: Record<string, string> = {
    NET30: "terms_net30",
    "2-10-N30": "terms_2_10_net30"
  };
  const itemKeyBySourceId: Record<string, string> = {
    "00010-AL": "item_al_bar",
    "00020-ST": "item_steel_plate",
    "00030-FK": "item_fastener_kit",
    "00040-SA": "item_servo_actuator"
  };
  const registerKeyBySourceId: Record<string, string> = {
    "S50-BANK-OP": "bank_operating",
    "S50-BANK-PR": "bank_payroll"
  };
  const arDocKeyBySourceId: Record<string, string> = {
    "S50-INV-0841": "ar_inv_01",
    "S50-INV-0842": "ar_inv_02",
    "S50-CM-0019": "ar_cm_01",
    "S50-DEP-0004": "ar_dep_01"
  };
  const apDocKeyBySourceId: Record<string, string> = {
    "S50-BILL-3101": "ap_inv_01",
    "S50-BILL-3102": "ap_inv_02",
    "S50-DM-0011": "ap_dm_01",
    "S50-PREP-0007": "ap_prep_01"
  };
  const settlementKeyBySourceId: Record<string, string> = {
    "S50-APPL-AR-01": "ar_pay_partial_01",
    "S50-APPL-AP-01": "ap_pay_partial_01"
  };
  const tierKeyBySourceId: Record<string, string> = {
    "S50-TIER-01": "layer_al_01",
    "S50-TIER-02": "layer_al_02",
    "S50-TIER-03": "layer_al_03",
    "S50-TIER-04": "layer_al_04",
    "S50-TIER-04B": "layer_st_01",
    "S50-TIER-05": "layer_st_02",
    "S50-TIER-06": "layer_st_03",
    "S50-TIER-07": "layer_fk_01",
    "S50-TIER-08": "layer_sa_01",
    "S50-TIER-09": "layer_sa_02"
  };
  const jobKeyBySourceId: Record<string, string> = {
    "JOB-00101": "job_open_101"
  };
  const receiptKeyBySourceId: Record<string, string> = {
    "S50-RCV-501": "po_rec_501",
    "S50-RCV-502": "po_rec_502"
  };
  const assetKeyBySourceId: Record<string, string> = {
    "FA-0001": "fa_cnc_01",
    "FA-0002": "fa_cmm_02"
  };
  const bankItemKeyBySourceId: Record<string, string> = {
    "S50-UNC-001": "unc_chk_4101",
    "S50-UNC-002": "unc_chk_4102",
    "S50-UNC-003": "unc_dep_0929"
  };
  const journalKeyByRef: Record<string, string> = {
    "S50-ANCHOR-2023": "anchor_2023_12_31",
    "S50-GJ-240415": "det_2024_04_scrap",
    "S50-GJ-240630": "det_2024_06_petty_close",
    "S50-P13-2024": "adj_2024_12_ye",
    "S50-GJ-251001": "det_2025_10_cmm_purchase",
    "S50-P13-2025": "adj_2025_12_ye",
    "S50-GJ-260818": "det_2026_08_voided_orig",
    "S50-GJ-260819R": "det_2026_08_void_rev",
    "S50-GJ-260925": "det_2026_09_variances"
  };

  const resolveJournalKey = (ref: string) => {
    if (journalKeyByRef[ref]) return journalKeyByRef[ref]!;
    if (ref.startsWith("S50-M-"))
      return `monthly_${ref.slice("S50-M-".length)}`;
    return ref;
  };

  const customers: CanonicalCustomer[] = snapshot.customers
    .map((row) => {
      const customerKey =
        customerKeyBySourceId[row.customerId] ?? row.customerId;
      dispositions.push({
        sourceObjectType: "customer",
        sourceObjectId: row.customerId,
        canonicalKey: customerKey,
        disposition: "imported",
        approval: null,
        notes: "Customer master imported"
      });
      return {
        customerKey,
        sourceCustomerId: row.customerId,
        name: row.customerName,
        currencyCode: snapshot.currency,
        paymentTermKey: termKeyBySourceId[row.termsCode] ?? row.termsCode,
        taxCodeKey: taxCodeKeyBySourceId[row.taxId] ?? row.taxId,
        active: !row.inactive
      };
    })
    .sort((a, b) => a.customerKey.localeCompare(b.customerKey));

  const suppliers: CanonicalSupplier[] = snapshot.vendors
    .map((row) => {
      const supplierKey = supplierKeyBySourceId[row.vendorId] ?? row.vendorId;
      dispositions.push({
        sourceObjectType: "supplier",
        sourceObjectId: row.vendorId,
        canonicalKey: supplierKey,
        disposition: "imported",
        approval: null,
        notes: "Supplier master imported"
      });
      return {
        supplierKey,
        sourceSupplierId: row.vendorId,
        name: row.vendorName,
        currencyCode: snapshot.currency,
        paymentTermKey: termKeyBySourceId[row.termsCode] ?? row.termsCode,
        active: !row.inactive
      };
    })
    .sort((a, b) => a.supplierKey.localeCompare(b.supplierKey));

  const locations: CanonicalLocation[] = snapshot.warehouses
    .map((row) => {
      const locationKey =
        locationKeyBySourceId[row.warehouseId] ?? row.warehouseId;
      dispositions.push({
        sourceObjectType: "location",
        sourceObjectId: row.warehouseId,
        canonicalKey: locationKey,
        disposition: "imported",
        approval: null,
        notes: "Warehouse location imported"
      });
      return {
        locationKey,
        sourceLocationId: row.warehouseId,
        name: row.warehouseName,
        timeZone: row.timeZone
      };
    })
    .sort((a, b) => a.locationKey.localeCompare(b.locationKey));

  const storageUnits: CanonicalStorageUnit[] = snapshot.bins
    .map((row) => {
      const storageUnitKey = storageUnitKeyBySourceId[row.binId] ?? row.binId;
      dispositions.push({
        sourceObjectType: "storage_unit",
        sourceObjectId: row.binId,
        canonicalKey: storageUnitKey,
        disposition: "imported",
        approval: null,
        notes: "Warehouse bin imported"
      });
      return {
        storageUnitKey,
        sourceStorageUnitId: row.binId,
        locationKey: locationKeyBySourceId[row.warehouseId] ?? row.warehouseId,
        code: row.binCode,
        name: row.binLabel
      };
    })
    .sort((a, b) => a.storageUnitKey.localeCompare(b.storageUnitKey));

  const taxCodes: CanonicalTaxCode[] = snapshot.taxAuthorities
    .map((row) => {
      const taxCodeKey = taxCodeKeyBySourceId[row.taxId] ?? row.taxId;
      const taxAccountKey = canonicalKeyBySageNumber.get(row.glAccountId)!;
      dispositions.push({
        sourceObjectType: "tax_code",
        sourceObjectId: row.taxId,
        canonicalKey: taxCodeKey,
        disposition: "imported",
        approval: null,
        notes: "Tax authority imported"
      });
      return {
        taxCodeKey,
        sourceTaxCodeId: row.taxId,
        name: row.description,
        rate: row.rateDecimal,
        taxAccountKey
      };
    })
    .sort((a, b) => a.taxCodeKey.localeCompare(b.taxCodeKey));

  const paymentTerms: CanonicalPaymentTerm[] = snapshot.terms
    .map((row) => {
      const paymentTermKey = termKeyBySourceId[row.termsCode] ?? row.termsCode;
      dispositions.push({
        sourceObjectType: "payment_term",
        sourceObjectId: row.termsCode,
        canonicalKey: paymentTermKey,
        disposition: "imported",
        approval: null,
        notes: "Payment term imported"
      });
      return {
        paymentTermKey,
        sourcePaymentTermId: row.termsCode,
        name: row.description,
        daysDue: row.netDays,
        discountPercent: row.discountRate,
        discountDays: row.discountDays
      };
    })
    .sort((a, b) => a.paymentTermKey.localeCompare(b.paymentTermKey));

  const items: CanonicalItem[] = snapshot.inventoryItems
    .map((row) => {
      const itemKey = itemKeyBySourceId[row.itemId] ?? row.itemId;
      const inventoryAccountKey = canonicalKeyBySageNumber.get(
        row.inventoryGlAccountId
      )!;
      const valuationProfile: ItemValuationProfile =
        row.costMethod === "Serialized" ? "Serial" : row.costMethod;
      const costingMethod: CanonicalItem["costingMethod"] =
        row.costMethod === "Serialized" ? "FIFO" : row.costMethod;
      const trackingType: CanonicalItem["trackingType"] =
        row.costMethod === "Serialized" ? "Serial" : "None";
      dispositions.push({
        sourceObjectType: "item",
        sourceObjectId: row.itemId,
        canonicalKey: itemKey,
        disposition: "imported",
        approval: null,
        notes: `Item imported (${valuationProfile})`
      });
      return {
        itemKey,
        sourceItemId: row.itemId,
        sku: row.sku,
        name: row.description,
        unitOfMeasure: row.uom,
        valuationProfile,
        costingMethod,
        trackingType,
        standardCost: row.standardUnitCost,
        inventoryAccountKey,
        active: !row.inactive
      };
    })
    .sort((a, b) => a.itemKey.localeCompare(b.itemKey));

  const historicalJournals: CanonicalHistoricalJournal[] = [];
  for (const row of snapshot.glJournals) {
    if (row.isPhysicalYearEndClose) {
      dispositions.push({
        sourceObjectType: "year_end_close_journal",
        sourceObjectId: row.reference,
        canonicalKey: null,
        disposition: "retained_evidence",
        approval: snapshot.exclusionApprovals[row.reference] ?? null,
        notes: "Physical year-end closing entry excluded from Carbon GL import"
      });
      continue;
    }
    if (row.entryStatus === "UnpostedDraft") {
      dispositions.push({
        sourceObjectType: "draft_journal",
        sourceObjectId: row.reference,
        canonicalKey: null,
        disposition: "rejected",
        approval: snapshot.exclusionApprovals[row.reference] ?? null,
        notes: "Unposted draft journal rejected from historical GL load"
      });
      continue;
    }

    const postingDate = parseUsDate(row.transactionDateUs);
    const journalKey = resolveJournalKey(row.reference);
    const canonicalPeriod = computeCanonicalPeriod(postingDate);
    const journalType: HistoricalJournalType =
      journalKey === "anchor_2023_12_31"
        ? "anchor"
        : journalKey.startsWith("monthly_")
          ? "monthly_summary"
          : journalKey.startsWith("adj_")
            ? "audit_adjustment"
            : row.reversesReference
              ? "void_reversal"
              : "detailed";

    const lines: CanonicalJournalLine[] = row.lines.map((line) => {
      const accountKey = canonicalKeyBySageNumber.get(line.accountId);
      if (!accountKey) {
        throw new Error(`Unmapped Sage 50 journal account: ${line.accountId}`);
      }
      const accountClass = accountClassByKey.get(accountKey);
      if (!accountClass) {
        throw new Error(`Account class missing for ${accountKey}`);
      }
      const tags: CanonicalJournalDimensionTag[] = [];
      if (line.departmentSegment) {
        const mapped = SAGE_DEPT_MAP[line.departmentSegment];
        if (!mapped) {
          throw new Error(
            `Unmapped Sage department segment: ${line.departmentSegment}`
          );
        }
        tags.push({ dimensionKey: "department", valueKey: mapped });
      }
      if (line.siteSegment) {
        const mapped = SAGE_SITE_MAP[line.siteSegment];
        if (!mapped) {
          throw new Error(`Unmapped Sage site segment: ${line.siteSegment}`);
        }
        tags.push({ dimensionKey: "plant", valueKey: mapped });
      }
      return normalizeJournalLine(
        accountClass,
        accountKey,
        round(line.debitAmount - line.creditAmount),
        line.lineDescription,
        tags
      );
    });

    dispositions.push({
      sourceObjectType: "historical_journal",
      sourceObjectId: row.reference,
      canonicalKey: journalKey,
      disposition: "imported",
      approval: null,
      notes: `Historical ${journalType} imported from period ${row.periodId}`
    });
    historicalJournals.push({
      journalKey,
      sourceJournalId: row.reference,
      sourcePeriodCode: row.periodId,
      canonicalPeriod,
      postingDate,
      journalType,
      status: row.entryStatus,
      reversesJournalKey: row.reversesReference
        ? resolveJournalKey(row.reversesReference)
        : null,
      description: row.memo,
      lines
    });
  }
  historicalJournals.sort(
    (a, b) =>
      a.postingDate.localeCompare(b.postingDate) ||
      a.journalKey.localeCompare(b.journalKey)
  );

  const asOfDate = parseUsDate(snapshot.asOfDateUs);

  const openReceivables: CanonicalOpenSubledgerDocument[] =
    snapshot.arOpenDocuments
      .map((doc) => {
        const documentKey = arDocKeyBySourceId[doc.docId] ?? doc.docId;
        const accountKey = canonicalKeyBySageNumber.get(doc.glAccountId)!;
        const issueDate = parseUsDate(doc.invoiceDateUs);
        const dueDate = parseUsDate(doc.dueDateUs);
        const openAmount = round(doc.grossAmount - doc.amountPaidBeforeCutover);
        const documentType: OpenSubledgerDocumentType =
          doc.docType === "INV"
            ? "Receivable"
            : doc.docType === "CM"
              ? "Credit Memo"
              : "Customer Deposit";
        const debitSignedOpenAmount =
          documentType === "Receivable" ? openAmount : round(-openAmount);
        dispositions.push({
          sourceObjectType: "open_receivable",
          sourceObjectId: doc.docId,
          canonicalKey: documentKey,
          disposition: "imported",
          approval: null,
          notes: `Open AR ${documentType} imported`
        });
        return {
          documentKey,
          sourceDocumentId: doc.docId,
          documentNumber: doc.invoiceNo,
          partyType: "Customer" as const,
          partyKey: customerKeyBySourceId[doc.customerId] ?? doc.customerId,
          documentType,
          accountKey,
          issueDate,
          dueDate,
          agingBucket: computeAgingBucket(dueDate, asOfDate),
          currencyCode: snapshot.currency,
          originalAmount: round(doc.grossAmount),
          settledBeforeCutover: round(doc.amountPaidBeforeCutover),
          openAmount,
          debitSignedOpenAmount,
          description: doc.memo
        };
      })
      .sort((a, b) => a.documentKey.localeCompare(b.documentKey));

  const openPayables: CanonicalOpenSubledgerDocument[] =
    snapshot.apOpenDocuments
      .map((doc) => {
        const documentKey = apDocKeyBySourceId[doc.docId] ?? doc.docId;
        const accountKey = canonicalKeyBySageNumber.get(doc.glAccountId)!;
        const issueDate = parseUsDate(doc.billDateUs);
        const dueDate = parseUsDate(doc.dueDateUs);
        const openAmount = round(doc.grossAmount - doc.amountPaidBeforeCutover);
        const documentType: OpenSubledgerDocumentType =
          doc.docType === "BILL"
            ? "Payable"
            : doc.docType === "DM"
              ? "Debit Memo"
              : "Supplier Prepayment";
        const debitSignedOpenAmount =
          documentType === "Payable" ? round(-openAmount) : openAmount;
        dispositions.push({
          sourceObjectType: "open_payable",
          sourceObjectId: doc.docId,
          canonicalKey: documentKey,
          disposition: "imported",
          approval: null,
          notes: `Open AP ${documentType} imported`
        });
        return {
          documentKey,
          sourceDocumentId: doc.docId,
          documentNumber: doc.billNo,
          partyType: "Supplier" as const,
          partyKey: supplierKeyBySourceId[doc.vendorId] ?? doc.vendorId,
          documentType,
          accountKey,
          issueDate,
          dueDate,
          agingBucket: computeAgingBucket(dueDate, asOfDate),
          currencyCode: snapshot.currency,
          originalAmount: round(doc.grossAmount),
          settledBeforeCutover: round(doc.amountPaidBeforeCutover),
          openAmount,
          debitSignedOpenAmount,
          description: doc.memo
        };
      })
      .sort((a, b) => a.documentKey.localeCompare(b.documentKey));

  const partialSettlements: CanonicalPartialSettlement[] =
    snapshot.partialApplications
      .map((app) => {
        const settlementKey = settlementKeyBySourceId[app.appId] ?? app.appId;
        const partyType =
          app.ledgerSide === "AR"
            ? ("Customer" as const)
            : ("Supplier" as const);
        const partyKey =
          app.ledgerSide === "AR"
            ? (customerKeyBySourceId[app.partyId] ?? app.partyId)
            : (supplierKeyBySourceId[app.partyId] ?? app.partyId);
        const targetDocumentKey =
          app.ledgerSide === "AR"
            ? (arDocKeyBySourceId[app.targetDocId] ?? app.targetDocId)
            : (apDocKeyBySourceId[app.targetDocId] ?? app.targetDocId);
        dispositions.push({
          sourceObjectType: "partial_settlement",
          sourceObjectId: app.appId,
          canonicalKey: settlementKey,
          disposition: "imported",
          approval: null,
          notes: "Pre-cutover partial settlement link imported"
        });
        return {
          settlementKey,
          sourceSettlementId: app.appId,
          partyType,
          partyKey,
          targetDocumentKey,
          settlementDate: parseUsDate(app.appliedDateUs),
          appliedAmount: round(app.appliedAmount),
          paymentReference: app.receiptOrCheckRef
        };
      })
      .sort((a, b) => a.settlementKey.localeCompare(b.settlementKey));

  const openingInventoryLayers: CanonicalOpeningInventoryLayer[] =
    snapshot.costTiers
      .map((tier) => {
        const layerKey = tierKeyBySourceId[tier.tierId] ?? tier.tierId;
        const acquisitionDate = parseUsDate(tier.receiptDateUs);
        const extendedCost = round(tier.qtyRemaining * tier.unitCost);
        dispositions.push({
          sourceObjectType: "opening_inventory_layer",
          sourceObjectId: tier.tierId,
          canonicalKey: layerKey,
          disposition: "imported",
          approval: null,
          notes: "Opening inventory cost tier imported"
        });
        return {
          layerKey,
          sourceLayerId: tier.tierId,
          itemKey: itemKeyBySourceId[tier.itemId] ?? tier.itemId,
          inventoryAccountKey: canonicalKeyBySageNumber.get(tier.glAccountId)!,
          locationKey:
            locationKeyBySourceId[tier.warehouseId] ?? tier.warehouseId,
          storageUnitKey: storageUnitKeyBySourceId[tier.binId] ?? tier.binId,
          acquisitionDate,
          intraDaySequence: tier.sourceSequence,
          quantity: round(tier.qtyRemaining),
          unitCost: round(tier.unitCost),
          extendedCost,
          serialNumber: tier.serialNo,
          projectKey: null
        };
      })
      .sort(
        (a, b) =>
          a.itemKey.localeCompare(b.itemKey) ||
          a.acquisitionDate.localeCompare(b.acquisitionDate) ||
          a.intraDaySequence - b.intraDaySequence ||
          a.layerKey.localeCompare(b.layerKey)
      );

  const openWipJobs: CanonicalOpenWipJob[] = snapshot.openJobs
    .map((job) => {
      const jobKey = jobKeyBySourceId[job.jobId] ?? job.jobId;
      const totalWipBalance = sumAtScale(
        [job.materials, job.labor, job.overhead, job.subcontracting],
        SCALE
      );
      dispositions.push({
        sourceObjectType: "open_wip_job",
        sourceObjectId: job.jobId,
        canonicalKey: jobKey,
        disposition: "imported",
        approval: null,
        notes: "Open manufacturing WIP job imported"
      });
      return {
        jobKey,
        sourceJobId: job.jobId,
        jobNumber: job.jobNo,
        itemKey: itemKeyBySourceId[job.itemId] ?? job.itemId,
        status: job.jobState,
        startedDate: parseUsDate(job.startDateUs),
        quantityOrdered: job.qtyOrdered,
        wipAccountKey: canonicalKeyBySageNumber.get(job.wipGlAccountId)!,
        materialCost: round(job.materials),
        laborCost: round(job.labor),
        overheadCost: round(job.overhead),
        outsideProcessingCost: round(job.subcontracting),
        totalWipBalance,
        dimensions: [
          {
            dimensionKey: "department",
            valueKey: SAGE_DEPT_MAP[job.departmentSegment]!
          },
          { dimensionKey: "plant", valueKey: SAGE_SITE_MAP[job.siteSegment]! }
        ]
      };
    })
    .sort((a, b) => a.jobKey.localeCompare(b.jobKey));

  const openPurchaseReceipts: CanonicalOpenPurchaseReceipt[] =
    snapshot.openReceipts
      .map((rec) => {
        const receiptKey = receiptKeyBySourceId[rec.receiptId] ?? rec.receiptId;
        const receivedAmount = round(rec.qtyReceived * rec.unitCost);
        const openGrniAmount = round(
          receivedAmount - rec.amountVoucheredBeforeCutover
        );
        dispositions.push({
          sourceObjectType: "open_purchase_receipt",
          sourceObjectId: rec.receiptId,
          canonicalKey: receiptKey,
          disposition: "imported",
          approval: null,
          notes: "Open GR/IR purchase receipt imported"
        });
        return {
          receiptKey,
          sourceReceiptId: rec.receiptId,
          sourcePurchaseOrderId: rec.poId,
          purchaseOrderNumber: rec.poNumber,
          receiptNumber: rec.receiptNo,
          supplierKey: supplierKeyBySourceId[rec.vendorId] ?? rec.vendorId,
          itemKey: itemKeyBySourceId[rec.itemId] ?? rec.itemId,
          grniAccountKey: canonicalKeyBySageNumber.get(rec.grniGlAccountId)!,
          receiptDate: parseUsDate(rec.receiptDateUs),
          receivedQuantity: round(rec.qtyReceived),
          unitCost: round(rec.unitCost),
          receivedAmount,
          invoicedQuantityBeforeCutover: round(rec.qtyVoucheredBeforeCutover),
          invoicedAmountBeforeCutover: round(rec.amountVoucheredBeforeCutover),
          openGrniAmount
        };
      })
      .sort((a, b) => a.receiptKey.localeCompare(b.receiptKey));

  const openingFixedAssets: CanonicalOpeningFixedAsset[] = snapshot.fixedAssets
    .map((asset) => {
      const assetKey = assetKeyBySourceId[asset.assetId] ?? asset.assetId;
      dispositions.push({
        sourceObjectType: "opening_fixed_asset",
        sourceObjectId: asset.assetId,
        canonicalKey: assetKey,
        disposition: "imported",
        approval: null,
        notes: "Opening fixed asset imported"
      });
      return {
        assetKey,
        sourceAssetId: asset.assetId,
        assetNumber: asset.assetTag,
        name: asset.description,
        assetClassName: asset.assetClass,
        assetAccountKey: canonicalKeyBySageNumber.get(asset.costAccountId)!,
        accumulatedDepreciationAccountKey: canonicalKeyBySageNumber.get(
          asset.accumDeprAccountId
        )!,
        depreciationExpenseAccountKey: canonicalKeyBySageNumber.get(
          asset.deprExpenseAccountId
        )!,
        acquisitionDate: parseUsDate(asset.acquiredDateUs),
        inServiceDate: parseUsDate(asset.placedInServiceDateUs),
        usefulLifeMonths: asset.lifeMonths,
        depreciationMethod: "Straight Line" as const,
        acquisitionCost: round(asset.cost),
        accumulatedDepreciation: round(asset.accumulatedDepreciation),
        netBookValue: round(asset.cost - asset.accumulatedDepreciation)
      };
    })
    .sort((a, b) => a.assetKey.localeCompare(b.assetKey));

  const bankRegisters: CanonicalBankRegister[] = snapshot.bankRegisters
    .map((reg) => {
      const registerKey =
        registerKeyBySourceId[reg.registerId] ?? reg.registerId;
      dispositions.push({
        sourceObjectType: "bank_register",
        sourceObjectId: reg.registerId,
        canonicalKey: registerKey,
        disposition: "imported",
        approval: null,
        notes: "Opening bank register imported"
      });
      const unclearedItems: CanonicalUnclearedBankItem[] = reg.outstandingItems
        .map((item) => {
          const itemKey = bankItemKeyBySourceId[item.itemId] ?? item.itemId;
          dispositions.push({
            sourceObjectType: "uncleared_bank_item",
            sourceObjectId: item.itemId,
            canonicalKey: itemKey,
            disposition: "imported",
            approval: null,
            notes: "Pre-cutover uncleared bank item imported"
          });
          return {
            itemKey,
            sourceItemId: item.itemId,
            transactionDate: parseUsDate(item.txDateUs),
            amount: round(item.signedAmount),
            paymentMethod: item.method,
            checkNumber: item.checkNo,
            reference: item.refNo,
            description: item.memo
          };
        })
        .sort(
          (a, b) =>
            a.transactionDate.localeCompare(b.transactionDate) ||
            a.itemKey.localeCompare(b.itemKey)
        );

      return {
        registerKey,
        sourceRegisterId: reg.registerId,
        name: reg.registerName,
        accountKey: canonicalKeyBySageNumber.get(reg.glAccountId)!,
        currencyCode: reg.currency,
        openingStatementDate: parseUsDate(reg.statementEndDateUs),
        openingStatementBalance: round(reg.statementEndingBalance),
        unclearedItems
      };
    })
    .sort((a, b) => a.registerKey.localeCompare(b.registerKey));

  const attachments: CanonicalAttachmentEvidence[] = snapshot.attachments
    .map((att) => {
      dispositions.push({
        sourceObjectType: "attachment",
        sourceObjectId: att.attachmentId,
        canonicalKey: "att_signed_tb_2026_09",
        disposition: "retained_evidence",
        approval: snapshot.exclusionApprovals[att.attachmentId] ?? null,
        notes: "Signed controller trial balance retained as evidence"
      });
      return {
        attachmentKey: "att_signed_tb_2026_09",
        sourceAttachmentId: att.attachmentId,
        linkedObjectType: att.linkedType,
        linkedObjectKey: "snapshot_frozen_2026_09_30",
        fileName: att.fileName,
        mimeType: att.mimeType,
        byteLength: att.byteLength,
        sha256: att.sha256
      };
    })
    .sort((a, b) => a.attachmentKey.localeCompare(b.attachmentKey));

  const bundleBody = {
    chartOfAccounts,
    accountDefaults: { ...ACCOUNT_DEFAULTS },
    fixedAssetClassDefaults: FIXED_ASSET_CLASS_DEFAULTS.map((entry) => ({
      className: entry.className,
      accounts: { ...entry.accounts }
    })),
    dimensions,
    masterData: {
      customers,
      suppliers,
      locations,
      storageUnits,
      taxCodes,
      paymentTerms,
      items
    },
    historicalJournals,
    openReceivables,
    openPayables,
    partialSettlements,
    openingInventoryLayers,
    openWipJobs,
    openPurchaseReceipts,
    openingFixedAssets,
    bankRegisters,
    attachments,
    dispositions
  };

  const manifest: MigrationManifest = {
    sourceSystem: snapshot.sourceSystem,
    sourceEdition: snapshot.edition,
    sourceCompanyId: snapshot.companyCode,
    sourceCompanyName: snapshot.companyName,
    snapshotId: snapshot.snapshotId,
    extractedAt: snapshot.extractedAt,
    lastChangeMarker: snapshot.lastChangeMarker,
    snapshotDigest: computeBundleDigest(bundleBody),
    accountingBasis: snapshot.accountingMethod,
    basisBridge: null,
    baseCurrencyCode: snapshot.currency,
    currencyDecimalPlaces: snapshot.currencyDecimalPlaces,
    fiscalYearStartMonth: snapshot.fiscalStartMonth,
    sourcePeriodCountPerYear: snapshot.periodsPerFiscalYear,
    anchorDate: parseUsDate(snapshot.anchorDateUs),
    historyStartDate: parseUsDate(snapshot.historyStartDateUs),
    cutoverDate: parseUsDate(snapshot.cutoverDateUs),
    asOfDate,
    reportParameters: {
      accountingBasis: snapshot.accountingMethod,
      dateRangeStart: parseUsDate(snapshot.anchorDateUs),
      dateRangeEnd: asOfDate,
      includeInactiveAccounts: true,
      consolidationScope: "SingleEntity",
      companyTimeZone: snapshot.timeZone
    },
    purgedPeriods: [],
    objectCounts: computeObjectCounts(bundleBody),
    controlTotals: CANONICAL_CONTROL_TOTALS
  };

  return {
    manifest,
    ...bundleBody
  };
}

// ---------------------------------------------------------------------------
// Fixture B: NetSuite / QBD (12-period / alphanumeric CoA / ISO / Signed)
// ---------------------------------------------------------------------------

export type NetSuiteQbdJournalRecord = {
  internalId: string;
  tranDateIso: string;
  /** 12-period NetSuite/QBD fiscal period label, e.g. "FY24-01".."FY24-12". */
  postingPeriodLabel: string;
  approvalStatus: "Approved" | "Voided" | "PendingApproval";
  isSystemCloseMemo: boolean;
  reversalOfInternalId: string | null;
  memoText: string;
  postings: {
    accountCode: string;
    /** Single signed debit-positive amount. */
    signedDebitAmount: number;
    departmentTag: string | null;
    subsidiaryPlantTag: string | null;
    memo: string;
  }[];
};

export type NetSuiteQbdSourceSnapshot = {
  sourceSystem: "netsuite-qbd-2026";
  editionName: string;
  subsidiaryExternalId: string;
  legalEntityName: string;
  exportRunId: string;
  extractedUtc: string;
  auditSequenceWatermark: string;
  basis: AccountingBasis;
  functionalCurrency: string;
  currencyDecimals: number;
  fiscalCalendarStart: "January";
  periodsPerYear: 12;
  anchorDateIso: string;
  historyStartIso: string;
  cutoverDateIso: string;
  asOfDateIso: string;
  entityTimeZone: string;
  glAccounts: {
    accountCode: string;
    accountTitle: string;
    typeLabel: AccountType;
    isInactive: boolean;
    hasLedgerActivity: boolean;
  }[];
  departmentClasses: { tag: string; title: string; isActive: boolean }[];
  plantLocations: { tag: string; title: string; isActive: boolean }[];
  customerEntities: {
    entityCode: string;
    companyName: string;
    termCode: string;
    taxGroupCode: string;
    isActive: boolean;
  }[];
  vendorEntities: {
    entityCode: string;
    companyName: string;
    termCode: string;
    isActive: boolean;
  }[];
  sites: { siteCode: string; siteTitle: string; tz: string }[];
  binLocations: {
    binKey: string;
    siteCode: string;
    binCode: string;
    binTitle: string;
  }[];
  taxGroups: {
    taxGroupCode: string;
    title: string;
    taxRate: number;
    liabilityAccountCode: string;
  }[];
  paymentTermDefinitions: {
    termCode: string;
    title: string;
    dueDays: number;
    earlyPayDiscountRate: number;
    earlyPayDays: number;
  }[];
  skuCatalog: {
    internalSkuId: string;
    skuCode: string;
    displayName: string;
    stockUom: string;
    costingProfile: ItemValuationProfile;
    stdCost: number | null;
    assetAccountCode: string;
    isActive: boolean;
  }[];
  journalExports: NetSuiteQbdJournalRecord[];
  openCustomerTransactions: {
    tranId: string;
    docNumber: string;
    customerEntityCode: string;
    tranCategory: "CustInvc" | "CustCred" | "CustDep";
    controlAccountCode: string;
    tranDateIso: string;
    dueDateIso: string;
    totalAmount: number;
    amountSettledPreCutover: number;
    memo: string;
  }[];
  openVendorTransactions: {
    tranId: string;
    docNumber: string;
    vendorEntityCode: string;
    tranCategory: "VendBill" | "VendCred" | "VendPrepay";
    controlAccountCode: string;
    tranDateIso: string;
    dueDateIso: string;
    totalAmount: number;
    amountSettledPreCutover: number;
    memo: string;
  }[];
  settlementLinks: {
    linkId: string;
    subledger: "Receivables" | "Payables";
    entityCode: string;
    targetTranId: string;
    paymentDateIso: string;
    amountApplied: number;
    paymentRef: string;
  }[];
  inventoryValuationLayers: {
    layerId: string;
    internalSkuId: string;
    assetAccountCode: string;
    siteCode: string;
    binKey: string;
    receivedDateIso: string;
    transactionLineSeq: number;
    onHandQty: number;
    unitRate: number;
    serialIdentifier: string | null;
  }[];
  workOrdersInProcess: {
    workOrderId: string;
    workOrderNumber: string;
    internalSkuId: string;
    workOrderStatus: "In Progress" | "Released";
    createdDateIso: string;
    buildQty: number;
    wipAccountCode: string;
    directMaterial: number;
    directLabor: number;
    factoryOverhead: number;
    outsideService: number;
    departmentTag: string;
    subsidiaryPlantTag: string;
  }[];
  uninvoicedItemReceipts: {
    itemReceiptId: string;
    purchaseOrderId: string;
    poTranNumber: string;
    receiptTranNumber: string;
    vendorEntityCode: string;
    internalSkuId: string;
    accruedPurchasesAccountCode: string;
    receiptDateIso: string;
    receivedQty: number;
    unitPrice: number;
    billedQtyPreCutover: number;
    billedAmountPreCutover: number;
  }[];
  fixedAssetRegister: {
    assetInternalId: string;
    assetCode: string;
    assetName: string;
    assetTypeTitle: string;
    assetAccountCode: string;
    accumDeprAccountCode: string;
    deprExpenseAccountCode: string;
    purchaseDateIso: string;
    depreciationStartIso: string;
    usefulLifeMonths: number;
    originalCost: number;
    priorAccumulatedDepr: number;
  }[];
  bankAccounts: {
    bankInternalId: string;
    accountTitle: string;
    glAccountCode: string;
    currencyCode: string;
    lastReconciledDateIso: string;
    endingStatementBalance: number;
    inTransitEntries: {
      entryId: string;
      postDateIso: string;
      cashEffect: number;
      methodType: "Check" | "ACH" | "Wire";
      checkNumber: string | null;
      externalRef: string | null;
      description: string;
    }[];
  }[];
  evidencePackets: {
    packetId: string;
    attachedToType: string;
    attachedToId: string;
    fileName: string;
    contentType: string;
    sizeBytes: number;
    digestHex: string;
  }[];
  controllerApprovals: Record<string, ExclusionApproval>;
};

const NS_DEPT_MAP: Record<string, "machining" | "assembly" | "admin"> = {
  "DEPT:CNC": "machining",
  "DEPT:ASM": "assembly",
  "DEPT:GNA": "admin"
};

const NS_DEPT_FROM_CANONICAL: Record<
  "machining" | "assembly" | "admin",
  string
> = {
  machining: "DEPT:CNC",
  assembly: "DEPT:ASM",
  admin: "DEPT:GNA"
};

const NS_PLANT_MAP: Record<string, "austin" | "detroit"> = {
  "SUB-AUS": "austin",
  "SUB-DET": "detroit"
};

const NS_PLANT_FROM_CANONICAL: Record<"austin" | "detroit", string> = {
  austin: "SUB-AUS",
  detroit: "SUB-DET"
};

/** Build Fixture B: NetSuite / QBD 12-period / alphanumeric CoA synthetic snapshot. */
export function buildNetSuiteQbdSourceSnapshot(): NetSuiteQbdSourceSnapshot {
  const accountByKey = new Map(
    ACCOUNT_SPECS.map((spec) => [spec.accountKey, spec])
  );
  const economicJournals = buildEconomicJournalSpecs();

  const idMap: Record<string, string> = {
    anchor_2023_12_31: "NS-JE-OPEN-2023",
    det_2024_04_scrap: "NS-JE-20240415-SCRAP",
    det_2024_06_petty_close: "NS-JE-20240630-PETTY",
    adj_2024_12_ye: "NS-JE-20241231-AUDIT",
    det_2025_10_cmm_purchase: "NS-JE-20251001-CMM",
    adj_2025_12_ye: "NS-JE-20251231-AUDIT",
    det_2026_08_voided_orig: "NS-JE-20260818-ORIG",
    det_2026_08_void_rev: "NS-JE-20260819-REV",
    det_2026_09_variances: "NS-JE-20260925-VAR"
  };

  const journalExports: NetSuiteQbdJournalRecord[] = economicJournals.map(
    (entry) => {
      const parsed = parseDate(entry.postingDate);
      const shortYear = String(parsed.year).slice(-2);
      // NetSuite / QBD 12-period calendar puts Dec 31 audit adjustments in M12.
      const postingPeriodLabel = `FY${shortYear}-${String(parsed.month).padStart(2, "0")}`;
      const internalId =
        idMap[entry.journalKey] ??
        `NS-MTH-${entry.journalKey.replace("monthly_", "")}`;

      return {
        internalId,
        tranDateIso: entry.postingDate,
        postingPeriodLabel,
        approvalStatus: entry.status === "Voided" ? "Voided" : "Approved",
        isSystemCloseMemo: false,
        reversalOfInternalId: entry.reversesJournalKey
          ? (idMap[entry.reversesJournalKey] ?? entry.reversesJournalKey)
          : null,
        memoText: entry.description,
        postings: entry.lines.map((line) => ({
          accountCode: accountByKey.get(line.accountKey)!.netsuiteNumber,
          signedDebitAmount: round(line.debitSigned),
          departmentTag: line.department
            ? NS_DEPT_FROM_CANONICAL[line.department]
            : null,
          subsidiaryPlantTag: line.plant
            ? NS_PLANT_FROM_CANONICAL[line.plant]
            : null,
          memo: line.description
        }))
      };
    }
  );

  // Include NetSuite system close memos (excluded -> retained_evidence) and a
  // pending approval unposted journal (excluded -> rejected).
  journalExports.push(
    {
      internalId: "NS-SYS-CLOSE-2024",
      tranDateIso: "2024-12-31",
      postingPeriodLabel: "FY24-12",
      approvalStatus: "Approved",
      isSystemCloseMemo: true,
      reversalOfInternalId: null,
      memoText: "NetSuite FY2024 System Income Summary Close Memo",
      postings: [
        {
          accountCode: "GL-4000-SL",
          signedDebitAmount: 240000,
          departmentTag: null,
          subsidiaryPlantTag: null,
          memo: "Close FY24 revenue"
        },
        {
          accountCode: "GL-4050-SH",
          signedDebitAmount: 12000,
          departmentTag: null,
          subsidiaryPlantTag: null,
          memo: "Close FY24 shipping"
        },
        {
          accountCode: "GL-4100-SV",
          signedDebitAmount: 30000,
          departmentTag: null,
          subsidiaryPlantTag: null,
          memo: "Close FY24 service"
        },
        {
          accountCode: "GL-4990-SC",
          signedDebitAmount: 600,
          departmentTag: null,
          subsidiaryPlantTag: null,
          memo: "Close FY24 legacy scrap"
        },
        {
          accountCode: "GL-5000-CG",
          signedDebitAmount: -144000,
          departmentTag: null,
          subsidiaryPlantTag: null,
          memo: "Close FY24 COGS"
        },
        {
          accountCode: "GL-6100-OH",
          signedDebitAmount: -36000,
          departmentTag: null,
          subsidiaryPlantTag: null,
          memo: "Close FY24 OH"
        },
        {
          accountCode: "GL-6200-PR",
          signedDebitAmount: -60800,
          departmentTag: null,
          subsidiaryPlantTag: null,
          memo: "Close FY24 payroll"
        },
        {
          accountCode: "GL-6300-DP",
          signedDebitAmount: -12000,
          departmentTag: null,
          subsidiaryPlantTag: null,
          memo: "Close FY24 depr"
        },
        {
          accountCode: "GL-6400-IN",
          signedDebitAmount: -2800,
          departmentTag: null,
          subsidiaryPlantTag: null,
          memo: "Close FY24 insurance"
        },
        {
          accountCode: "GL-7100-IT",
          signedDebitAmount: -3000,
          departmentTag: null,
          subsidiaryPlantTag: null,
          memo: "Close FY24 interest"
        },
        {
          accountCode: "GL-3900-RE",
          signedDebitAmount: -24000,
          departmentTag: null,
          subsidiaryPlantTag: null,
          memo: "FY24 close to RE"
        }
      ]
    },
    {
      internalId: "NS-SYS-CLOSE-2025",
      tranDateIso: "2025-12-31",
      postingPeriodLabel: "FY25-12",
      approvalStatus: "Approved",
      isSystemCloseMemo: true,
      reversalOfInternalId: null,
      memoText: "NetSuite FY2025 System Income Summary Close Memo",
      postings: [
        {
          accountCode: "GL-4000-SL",
          signedDebitAmount: 270000,
          departmentTag: null,
          subsidiaryPlantTag: null,
          memo: "Close FY25 revenue"
        },
        {
          accountCode: "GL-4050-SH",
          signedDebitAmount: 14400,
          departmentTag: null,
          subsidiaryPlantTag: null,
          memo: "Close FY25 shipping"
        },
        {
          accountCode: "GL-4100-SV",
          signedDebitAmount: 36000,
          departmentTag: null,
          subsidiaryPlantTag: null,
          memo: "Close FY25 service"
        },
        {
          accountCode: "GL-5000-CG",
          signedDebitAmount: -162000,
          departmentTag: null,
          subsidiaryPlantTag: null,
          memo: "Close FY25 COGS"
        },
        {
          accountCode: "GL-6100-OH",
          signedDebitAmount: -42000,
          departmentTag: null,
          subsidiaryPlantTag: null,
          memo: "Close FY25 OH"
        },
        {
          accountCode: "GL-6200-PR",
          signedDebitAmount: -67000,
          departmentTag: null,
          subsidiaryPlantTag: null,
          memo: "Close FY25 payroll"
        },
        {
          accountCode: "GL-6300-DP",
          signedDebitAmount: -13500,
          departmentTag: null,
          subsidiaryPlantTag: null,
          memo: "Close FY25 depr"
        },
        {
          accountCode: "GL-6400-IN",
          signedDebitAmount: -2900,
          departmentTag: null,
          subsidiaryPlantTag: null,
          memo: "Close FY25 insurance"
        },
        {
          accountCode: "GL-7100-IT",
          signedDebitAmount: -3000,
          departmentTag: null,
          subsidiaryPlantTag: null,
          memo: "Close FY25 interest"
        },
        {
          accountCode: "GL-3900-RE",
          signedDebitAmount: -30000,
          departmentTag: null,
          subsidiaryPlantTag: null,
          memo: "FY25 close to RE"
        }
      ]
    },
    {
      internalId: "NS-JE-PENDING-778",
      tranDateIso: "2026-09-29",
      postingPeriodLabel: "FY26-09",
      approvalStatus: "PendingApproval",
      isSystemCloseMemo: false,
      reversalOfInternalId: null,
      memoText: "Pending approval scratch entry (not posted in NetSuite)",
      postings: [
        {
          accountCode: "GL-6100-OH",
          signedDebitAmount: 100,
          departmentTag: "DEPT:CNC",
          subsidiaryPlantTag: "SUB-AUS",
          memo: "Pending draft debit"
        },
        {
          accountCode: "GL-1010-OP",
          signedDebitAmount: -100,
          departmentTag: null,
          subsidiaryPlantTag: null,
          memo: "Pending draft credit"
        }
      ]
    }
  );

  return {
    sourceSystem: "netsuite-qbd-2026",
    editionName: "NetSuite Manufacturing Edition 2026.1",
    subsidiaryExternalId: "SUB-VAQ-001",
    legalEntityName: "Vaquero Precision Manufacturing LLC",
    exportRunId: "NS-RUN-20260930-A",
    extractedUtc: DEFAULT_EXTRACTION_TIMESTAMP,
    auditSequenceWatermark: "ns-audit-seq:994021",
    basis: "Accrual",
    functionalCurrency: "USD",
    currencyDecimals: USD_SETTLEMENT_DECIMALS,
    fiscalCalendarStart: "January",
    periodsPerYear: 12,
    anchorDateIso: MIGRATION_ANCHOR_DATE,
    historyStartIso: MIGRATION_HISTORY_START_DATE,
    cutoverDateIso: MIGRATION_CUTOVER_DATE,
    asOfDateIso: MIGRATION_AS_OF_DATE,
    entityTimeZone: "America/Chicago",
    glAccounts: ACCOUNT_SPECS.map((spec) => ({
      accountCode: spec.netsuiteNumber,
      accountTitle: spec.name,
      typeLabel: spec.accountType,
      isInactive: !spec.active,
      hasLedgerActivity: spec.hasHistoricalActivity
    })),
    departmentClasses: [
      { tag: "DEPT:CNC", title: "CNC Machining", isActive: true },
      { tag: "DEPT:ASM", title: "Final Assembly", isActive: true },
      { tag: "DEPT:GNA", title: "Administration", isActive: true }
    ],
    plantLocations: [
      { tag: "SUB-AUS", title: "Austin Plant", isActive: true },
      { tag: "SUB-DET", title: "Detroit Annex", isActive: true }
    ],
    customerEntities: [
      {
        entityCode: "CUS-APEX-01",
        companyName: "Apex Aerospace Corp",
        termCode: "TRM-N30",
        taxGroupCode: "TAX-RESALE",
        isActive: true
      },
      {
        entityCode: "CUS-BEAC-02",
        companyName: "Beacon Robotics Inc",
        termCode: "TRM-210N30",
        taxGroupCode: "TAX-TX-STATE",
        isActive: true
      },
      {
        entityCode: "CUS-CASC-03",
        companyName: "Cascade Medical Devices",
        termCode: "TRM-N30",
        taxGroupCode: "TAX-RESALE",
        isActive: true
      }
    ],
    vendorEntities: [
      {
        entityCode: "VEN-ALLOY-10",
        companyName: "Precision Alloy Supply",
        termCode: "TRM-N30",
        isActive: true
      },
      {
        entityCode: "VEN-FAST-20",
        companyName: "Midwest Fastener Co",
        termCode: "TRM-210N30",
        isActive: true
      },
      {
        entityCode: "VEN-COAT-30",
        companyName: "Tri-State Anodizing & Coatings",
        termCode: "TRM-N30",
        isActive: true
      }
    ],
    sites: [
      {
        siteCode: "SITE-MAIN",
        siteTitle: "Main Plant Warehouse",
        tz: "America/Chicago"
      },
      {
        siteCode: "SITE-ANNEX",
        siteTitle: "Detroit Annex",
        tz: "America/Detroit"
      }
    ],
    binLocations: [
      {
        binKey: "BIN-MAIN-A01",
        siteCode: "SITE-MAIN",
        binCode: "A-01-RAW",
        binTitle: "Raw Bar Racking"
      },
      {
        binKey: "BIN-MAIN-B01",
        siteCode: "SITE-MAIN",
        binCode: "B-01-FG",
        binTitle: "Finished Goods Bay"
      },
      {
        binKey: "BIN-MAIN-C01",
        siteCode: "SITE-MAIN",
        binCode: "C-01-SERIAL",
        binTitle: "Serialized Actuator Cage"
      },
      {
        binKey: "BIN-ANNEX-D01",
        siteCode: "SITE-ANNEX",
        binCode: "D-01-RAW",
        binTitle: "Annex Steel Rack"
      }
    ],
    taxGroups: [
      {
        taxGroupCode: "TAX-TX-STATE",
        title: "Texas State Sales Tax",
        taxRate: 0.0825,
        liabilityAccountCode: "GL-2200-TX"
      },
      {
        taxGroupCode: "TAX-RESALE",
        title: "Manufacturing Resale Exempt",
        taxRate: 0,
        liabilityAccountCode: "GL-2200-TX"
      }
    ],
    paymentTermDefinitions: [
      {
        termCode: "TRM-N30",
        title: "Net 30",
        dueDays: 30,
        earlyPayDiscountRate: 0,
        earlyPayDays: 0
      },
      {
        termCode: "TRM-210N30",
        title: "2/10 Net 30",
        dueDays: 30,
        earlyPayDiscountRate: 0.02,
        earlyPayDays: 10
      }
    ],
    skuCatalog: [
      {
        internalSkuId: "SKU-AL6061-BAR",
        skuCode: "RM-AL6061-BAR",
        displayName: "6061 Aluminum Bar Stock",
        stockUom: "EA",
        costingProfile: "FIFO",
        stdCost: null,
        assetAccountCode: "GL-1210-RM",
        isActive: true
      },
      {
        internalSkuId: "SKU-4140-PLATE",
        skuCode: "RM-4140-PLATE",
        displayName: "4140 Alloy Steel Plate",
        stockUom: "EA",
        costingProfile: "LIFO",
        stdCost: null,
        assetAccountCode: "GL-1210-RM",
        isActive: true
      },
      {
        internalSkuId: "SKU-SHCS-KIT",
        skuCode: "RM-SHCS-KIT",
        displayName: "Socket Head Fastener Kit",
        stockUom: "EA",
        costingProfile: "Standard",
        stdCost: 5,
        assetAccountCode: "GL-1210-RM",
        isActive: true
      },
      {
        internalSkuId: "SKU-SERVO-ACT",
        skuCode: "FG-SERVO-ACT",
        displayName: "Precision Servo Actuator Assembly",
        stockUom: "EA",
        costingProfile: "Serial",
        stdCost: null,
        assetAccountCode: "GL-1220-FG",
        isActive: true
      }
    ],
    journalExports,
    openCustomerTransactions: [
      {
        tranId: "NS-SI-0841",
        docNumber: "INV-2026-0841",
        customerEntityCode: "CUS-APEX-01",
        tranCategory: "CustInvc",
        controlAccountCode: "GL-1100-AR",
        tranDateIso: "2026-09-10",
        dueDateIso: "2026-10-10",
        totalAmount: 30000,
        amountSettledPreCutover: 0,
        memo: "Aerospace manifold production batch"
      },
      {
        tranId: "NS-SI-0842",
        docNumber: "INV-2026-0842",
        customerEntityCode: "CUS-BEAC-02",
        tranCategory: "CustInvc",
        controlAccountCode: "GL-1100-AR",
        tranDateIso: "2026-08-15",
        dueDateIso: "2026-09-14",
        totalAmount: 20000,
        amountSettledPreCutover: 5000,
        memo: "Robotic actuator housing lot (partially settled)"
      },
      {
        tranId: "NS-CM-0019",
        docNumber: "CM-2026-0019",
        customerEntityCode: "CUS-CASC-03",
        tranCategory: "CustCred",
        controlAccountCode: "GL-1100-AR",
        tranDateIso: "2026-09-20",
        dueDateIso: "2026-09-20",
        totalAmount: 2500,
        amountSettledPreCutover: 0,
        memo: "Unapplied return credit memo - Cascade Medical"
      },
      {
        tranId: "NS-CD-0004",
        docNumber: "DEP-2026-0004",
        customerEntityCode: "CUS-APEX-01",
        tranCategory: "CustDep",
        controlAccountCode: "GL-2100-CD",
        tranDateIso: "2026-09-25",
        dueDateIso: "2026-09-25",
        totalAmount: 4500,
        amountSettledPreCutover: 0,
        memo: "Unapplied customer deposit - Apex Aerospace"
      }
    ],
    openVendorTransactions: [
      {
        tranId: "NS-VB-3101",
        docNumber: "BILL-2026-3101",
        vendorEntityCode: "VEN-ALLOY-10",
        tranCategory: "VendBill",
        controlAccountCode: "GL-2000-AP",
        tranDateIso: "2026-09-12",
        dueDateIso: "2026-10-12",
        totalAmount: 18000,
        amountSettledPreCutover: 0,
        memo: "6061 & 4140 bar stock mill shipment"
      },
      {
        tranId: "NS-VB-3102",
        docNumber: "BILL-2026-3102",
        vendorEntityCode: "VEN-FAST-20",
        tranCategory: "VendBill",
        controlAccountCode: "GL-2000-AP",
        tranDateIso: "2026-08-05",
        dueDateIso: "2026-09-04",
        totalAmount: 15000,
        amountSettledPreCutover: 3000,
        memo: "Bulk fastener replenishment (partially settled)"
      },
      {
        tranId: "NS-VC-0011",
        docNumber: "DM-2026-0011",
        vendorEntityCode: "VEN-COAT-30",
        tranCategory: "VendCred",
        controlAccountCode: "GL-2000-AP",
        tranDateIso: "2026-09-22",
        dueDateIso: "2026-09-22",
        totalAmount: 1500,
        amountSettledPreCutover: 0,
        memo: "Anodizing rework vendor debit memo"
      },
      {
        tranId: "NS-VP-0007",
        docNumber: "PREP-2026-0007",
        vendorEntityCode: "VEN-ALLOY-10",
        tranCategory: "VendPrepay",
        controlAccountCode: "GL-1150-SP",
        tranDateIso: "2026-09-24",
        dueDateIso: "2026-09-24",
        totalAmount: 3000,
        amountSettledPreCutover: 0,
        memo: "Unapplied alloy billet prepayment - Precision Alloy"
      }
    ],
    settlementLinks: [
      {
        linkId: "NS-LINK-AR-01",
        subledger: "Receivables",
        entityCode: "CUS-BEAC-02",
        targetTranId: "NS-SI-0842",
        paymentDateIso: "2026-09-05",
        amountApplied: 5000,
        paymentRef: "WIRE-260905-BR"
      },
      {
        linkId: "NS-LINK-AP-01",
        subledger: "Payables",
        entityCode: "VEN-FAST-20",
        targetTranId: "NS-VB-3102",
        paymentDateIso: "2026-09-02",
        amountApplied: 3000,
        paymentRef: "CHK-4088"
      }
    ],
    inventoryValuationLayers: [
      {
        layerId: "NS-LYR-AL-1",
        internalSkuId: "SKU-AL6061-BAR",
        assetAccountCode: "GL-1210-RM",
        siteCode: "SITE-MAIN",
        binKey: "BIN-MAIN-A01",
        receivedDateIso: "2026-05-01",
        transactionLineSeq: 1,
        onHandQty: 100,
        unitRate: 10,
        serialIdentifier: null
      },
      {
        layerId: "NS-LYR-AL-2",
        internalSkuId: "SKU-AL6061-BAR",
        assetAccountCode: "GL-1210-RM",
        siteCode: "SITE-MAIN",
        binKey: "BIN-MAIN-A01",
        receivedDateIso: "2026-07-01",
        transactionLineSeq: 1,
        onHandQty: 50,
        unitRate: 12,
        serialIdentifier: null
      },
      {
        layerId: "NS-LYR-AL-3",
        internalSkuId: "SKU-AL6061-BAR",
        assetAccountCode: "GL-1210-RM",
        siteCode: "SITE-MAIN",
        binKey: "BIN-MAIN-A01",
        receivedDateIso: "2026-07-01",
        transactionLineSeq: 2,
        onHandQty: 50,
        unitRate: 13,
        serialIdentifier: null
      },
      {
        layerId: "NS-LYR-AL-4",
        internalSkuId: "SKU-AL6061-BAR",
        assetAccountCode: "GL-1210-RM",
        siteCode: "SITE-MAIN",
        binKey: "BIN-MAIN-A01",
        receivedDateIso: "2026-09-01",
        transactionLineSeq: 1,
        onHandQty: 100,
        unitRate: 15,
        serialIdentifier: null
      },
      {
        layerId: "NS-LYR-ST-1",
        internalSkuId: "SKU-4140-PLATE",
        assetAccountCode: "GL-1210-RM",
        siteCode: "SITE-ANNEX",
        binKey: "BIN-ANNEX-D01",
        receivedDateIso: "2026-04-15",
        transactionLineSeq: 1,
        onHandQty: 40,
        unitRate: 20,
        serialIdentifier: null
      },
      {
        layerId: "NS-LYR-ST-2",
        internalSkuId: "SKU-4140-PLATE",
        assetAccountCode: "GL-1210-RM",
        siteCode: "SITE-ANNEX",
        binKey: "BIN-ANNEX-D01",
        receivedDateIso: "2026-08-10",
        transactionLineSeq: 1,
        onHandQty: 30,
        unitRate: 24,
        serialIdentifier: null
      },
      {
        layerId: "NS-LYR-ST-3",
        internalSkuId: "SKU-4140-PLATE",
        assetAccountCode: "GL-1210-RM",
        siteCode: "SITE-ANNEX",
        binKey: "BIN-ANNEX-D01",
        receivedDateIso: "2026-08-10",
        transactionLineSeq: 2,
        onHandQty: 30,
        unitRate: 28,
        serialIdentifier: null
      },
      {
        layerId: "NS-LYR-FK-1",
        internalSkuId: "SKU-SHCS-KIT",
        assetAccountCode: "GL-1210-RM",
        siteCode: "SITE-MAIN",
        binKey: "BIN-MAIN-A01",
        receivedDateIso: "2026-06-01",
        transactionLineSeq: 1,
        onHandQty: 278,
        unitRate: 5,
        serialIdentifier: null
      },
      {
        layerId: "NS-LYR-SA-1",
        internalSkuId: "SKU-SERVO-ACT",
        assetAccountCode: "GL-1220-FG",
        siteCode: "SITE-MAIN",
        binKey: "BIN-MAIN-C01",
        receivedDateIso: "2026-08-20",
        transactionLineSeq: 1,
        onHandQty: 1,
        unitRate: 4200,
        serialIdentifier: "SN-2026-0001"
      },
      {
        layerId: "NS-LYR-SA-2",
        internalSkuId: "SKU-SERVO-ACT",
        assetAccountCode: "GL-1220-FG",
        siteCode: "SITE-MAIN",
        binKey: "BIN-MAIN-C01",
        receivedDateIso: "2026-09-12",
        transactionLineSeq: 1,
        onHandQty: 1,
        unitRate: 4800,
        serialIdentifier: "SN-2026-0002"
      }
    ],
    workOrdersInProcess: [
      {
        workOrderId: "NS-WO-101",
        workOrderNumber: "WO-2026-0101",
        internalSkuId: "SKU-SERVO-ACT",
        workOrderStatus: "In Progress",
        createdDateIso: "2026-09-14",
        buildQty: 2,
        wipAccountCode: "GL-1230-WIP",
        directMaterial: 4200,
        directLabor: 1800,
        factoryOverhead: 900,
        outsideService: 1600,
        departmentTag: "DEPT:CNC",
        subsidiaryPlantTag: "SUB-AUS"
      }
    ],
    uninvoicedItemReceipts: [
      {
        itemReceiptId: "NS-IR-501",
        purchaseOrderId: "NS-PO-501",
        poTranNumber: "PO-2026-0501",
        receiptTranNumber: "RCV-2026-0501",
        vendorEntityCode: "VEN-ALLOY-10",
        internalSkuId: "SKU-AL6061-BAR",
        accruedPurchasesAccountCode: "GL-2050-GR",
        receiptDateIso: "2026-09-18",
        receivedQty: 600,
        unitPrice: 15,
        billedQtyPreCutover: 0,
        billedAmountPreCutover: 0
      },
      {
        itemReceiptId: "NS-IR-502",
        purchaseOrderId: "NS-PO-502",
        poTranNumber: "PO-2026-0502",
        receiptTranNumber: "RCV-2026-0502",
        vendorEntityCode: "VEN-FAST-20",
        internalSkuId: "SKU-SHCS-KIT",
        accruedPurchasesAccountCode: "GL-2050-GR",
        receiptDateIso: "2026-09-21",
        receivedQty: 1000,
        unitPrice: 5,
        billedQtyPreCutover: 400,
        billedAmountPreCutover: 2000
      }
    ],
    fixedAssetRegister: [
      {
        assetInternalId: "NS-FAM-01",
        assetCode: "CNC-001",
        assetName: "Haas VF-4 5-Axis CNC Mill",
        assetTypeTitle: "CNC Machinery",
        assetAccountCode: "GL-1500-FA",
        accumDeprAccountCode: "GL-1590-AD",
        deprExpenseAccountCode: "GL-6300-DP",
        purchaseDateIso: "2023-07-01",
        depreciationStartIso: "2023-07-01",
        usefulLifeMonths: 120,
        originalCost: 120000,
        priorAccumulatedDepr: 39000
      },
      {
        assetInternalId: "NS-FAM-02",
        assetCode: "CMM-002",
        assetName: "Zeiss Contura CMM Inspection Machine",
        assetTypeTitle: "CNC Machinery",
        assetAccountCode: "GL-1500-FA",
        accumDeprAccountCode: "GL-1590-AD",
        deprExpenseAccountCode: "GL-6300-DP",
        purchaseDateIso: "2025-10-01",
        depreciationStartIso: "2025-10-01",
        usefulLifeMonths: 120,
        originalCost: 60000,
        priorAccumulatedDepr: 6000
      }
    ],
    bankAccounts: [
      {
        bankInternalId: "NS-BNK-OP",
        accountTitle: "Operating Checking",
        glAccountCode: "GL-1010-OP",
        currencyCode: "USD",
        lastReconciledDateIso: "2026-09-30",
        endingStatementBalance: 100000,
        inTransitEntries: [
          {
            entryId: "NS-BNK-IT-03",
            postDateIso: "2026-09-29",
            cashEffect: 2000,
            methodType: "ACH",
            checkNumber: null,
            externalRef: "ACH-0929-APEX",
            description: "Apex Aerospace deposit in transit"
          },
          {
            entryId: "NS-BNK-IT-01",
            postDateIso: "2026-09-26",
            cashEffect: -4000,
            methodType: "Check",
            checkNumber: "4101",
            externalRef: "AP-CHK-4101",
            description: "Midwest Fastener Co check in transit"
          },
          {
            entryId: "NS-BNK-IT-02",
            postDateIso: "2026-09-28",
            cashEffect: -1000,
            methodType: "Check",
            checkNumber: "4102",
            externalRef: "AP-CHK-4102",
            description: "Tri-State Anodizing check in transit"
          }
        ]
      },
      {
        bankInternalId: "NS-BNK-PR",
        accountTitle: "Payroll Checking",
        glAccountCode: "GL-1020-PR",
        currencyCode: "USD",
        lastReconciledDateIso: "2026-09-30",
        endingStatementBalance: 25000,
        inTransitEntries: []
      }
    ],
    evidencePackets: [
      {
        packetId: "NS-PKT-TB-202609",
        attachedToType: "snapshot",
        attachedToId: "NS-RUN-20260930-A",
        fileName: "vaquero-signed-trial-balance-2026-09-30.pdf",
        contentType: "application/pdf",
        sizeBytes: 48120,
        digestHex: computeBundleDigest({
          evidence: "signed-tb-2026-09-30",
          netAssets: 333500
        })
      }
    ],
    controllerApprovals: {
      "NS-SYS-CLOSE-2024": SAGE_APPROVAL_YE_CLOSE,
      "NS-SYS-CLOSE-2025": SAGE_APPROVAL_YE_CLOSE,
      "NS-JE-PENDING-778": SAGE_APPROVAL_DRAFT_JE,
      "NS-PKT-TB-202609": SAGE_APPROVAL_EVIDENCE_PDF
    }
  };
}

/** Pure adapter normalizing a NetSuite/QBD 12-period snapshot to canonical form. */
export function normalizeNetSuiteQbdSnapshot(
  snapshot: NetSuiteQbdSourceSnapshot
): CanonicalMigrationBundle {
  const canonicalKeyByNsCode = new Map<string, CanonicalAccountKey>(
    ACCOUNT_SPECS.map((spec) => [spec.netsuiteNumber, spec.accountKey])
  );

  const dispositions: SourceDispositionRecord[] = [];

  const chartOfAccounts: CanonicalAccount[] = snapshot.glAccounts
    .map((row) => {
      const accountKey = canonicalKeyByNsCode.get(row.accountCode);
      if (!accountKey) {
        throw new Error(`Unmapped NetSuite account code: ${row.accountCode}`);
      }
      const accountClass = classOfAccountType(row.typeLabel);
      dispositions.push({
        sourceObjectType: "account",
        sourceObjectId: row.accountCode,
        canonicalKey: accountKey,
        disposition: "imported",
        approval: null,
        notes: row.isInactive
          ? "Inactive account with historical activity preserved via crosswalk"
          : "Active GL account imported"
      });
      return {
        accountKey,
        sourceAccountId: row.accountCode,
        sourceAccountNumber: row.accountCode,
        name: row.accountTitle,
        accountClass,
        accountType: row.typeLabel,
        incomeBalance: incomeBalanceOf(accountClass),
        cashFlowCategory: defaultCashFlowCategory(row.typeLabel),
        active: !row.isInactive,
        hasHistoricalActivity: row.hasLedgerActivity,
        isControlAccount: CONTROL_ACCOUNT_KEYS.has(accountKey)
      };
    })
    .sort((a, b) => a.accountKey.localeCompare(b.accountKey));

  const accountClassByKey = new Map(
    chartOfAccounts.map((acct) => [acct.accountKey, acct.accountClass])
  );

  const dimensions: CanonicalDimension[] = [
    {
      dimensionKey: "department",
      sourceDimensionCode: "DEPARTMENT",
      name: "Department",
      values: snapshot.departmentClasses
        .map((cls) => {
          const valueKey = NS_DEPT_MAP[cls.tag];
          if (!valueKey) {
            throw new Error(`Unmapped NetSuite department tag: ${cls.tag}`);
          }
          dispositions.push({
            sourceObjectType: "dimension",
            sourceObjectId: cls.tag,
            canonicalKey: `department:${valueKey}`,
            disposition: "imported",
            approval: null,
            notes: "Department tag crosswalked"
          });
          return {
            dimensionKey: "department",
            valueKey,
            sourceValueCode: cls.tag,
            name: cls.title,
            active: cls.isActive
          };
        })
        .sort((a, b) => a.valueKey.localeCompare(b.valueKey))
    },
    {
      dimensionKey: "plant",
      sourceDimensionCode: "LOCATION_PLANT",
      name: "Plant",
      values: snapshot.plantLocations
        .map((loc) => {
          const valueKey = NS_PLANT_MAP[loc.tag];
          if (!valueKey) {
            throw new Error(`Unmapped NetSuite plant tag: ${loc.tag}`);
          }
          dispositions.push({
            sourceObjectType: "dimension",
            sourceObjectId: loc.tag,
            canonicalKey: `plant:${valueKey}`,
            disposition: "imported",
            approval: null,
            notes: "Plant tag crosswalked"
          });
          return {
            dimensionKey: "plant",
            valueKey,
            sourceValueCode: loc.tag,
            name: loc.title,
            active: loc.isActive
          };
        })
        .sort((a, b) => a.valueKey.localeCompare(b.valueKey))
    }
  ];

  const customerKeyByCode: Record<string, string> = {
    "CUS-APEX-01": "cust_apex",
    "CUS-BEAC-02": "cust_beacon",
    "CUS-CASC-03": "cust_cascade"
  };
  const supplierKeyByCode: Record<string, string> = {
    "VEN-ALLOY-10": "sup_alloy",
    "VEN-FAST-20": "sup_fastener",
    "VEN-COAT-30": "sup_coatings"
  };
  const locationKeyByCode: Record<string, string> = {
    "SITE-MAIN": "loc_main",
    "SITE-ANNEX": "loc_annex"
  };
  const binKeyByCode: Record<string, string> = {
    "BIN-MAIN-A01": "su_raw_a1",
    "BIN-MAIN-B01": "su_fg_b1",
    "BIN-MAIN-C01": "su_serial_cage",
    "BIN-ANNEX-D01": "su_annex_r1"
  };
  const taxKeyByCode: Record<string, string> = {
    "TAX-TX-STATE": "tax_tx_sales",
    "TAX-RESALE": "tax_exempt_resale"
  };
  const termKeyByCode: Record<string, string> = {
    "TRM-N30": "terms_net30",
    "TRM-210N30": "terms_2_10_net30"
  };
  const itemKeyBySkuId: Record<string, string> = {
    "SKU-AL6061-BAR": "item_al_bar",
    "SKU-4140-PLATE": "item_steel_plate",
    "SKU-SHCS-KIT": "item_fastener_kit",
    "SKU-SERVO-ACT": "item_servo_actuator"
  };
  const registerKeyById: Record<string, string> = {
    "NS-BNK-OP": "bank_operating",
    "NS-BNK-PR": "bank_payroll"
  };
  const arDocKeyByTranId: Record<string, string> = {
    "NS-SI-0841": "ar_inv_01",
    "NS-SI-0842": "ar_inv_02",
    "NS-CM-0019": "ar_cm_01",
    "NS-CD-0004": "ar_dep_01"
  };
  const apDocKeyByTranId: Record<string, string> = {
    "NS-VB-3101": "ap_inv_01",
    "NS-VB-3102": "ap_inv_02",
    "NS-VC-0011": "ap_dm_01",
    "NS-VP-0007": "ap_prep_01"
  };
  const settlementKeyByLinkId: Record<string, string> = {
    "NS-LINK-AR-01": "ar_pay_partial_01",
    "NS-LINK-AP-01": "ap_pay_partial_01"
  };
  const layerKeyById: Record<string, string> = {
    "NS-LYR-AL-1": "layer_al_01",
    "NS-LYR-AL-2": "layer_al_02",
    "NS-LYR-AL-3": "layer_al_03",
    "NS-LYR-AL-4": "layer_al_04",
    "NS-LYR-ST-1": "layer_st_01",
    "NS-LYR-ST-2": "layer_st_02",
    "NS-LYR-ST-3": "layer_st_03",
    "NS-LYR-FK-1": "layer_fk_01",
    "NS-LYR-SA-1": "layer_sa_01",
    "NS-LYR-SA-2": "layer_sa_02"
  };
  const jobKeyById: Record<string, string> = {
    "NS-WO-101": "job_open_101"
  };
  const receiptKeyById: Record<string, string> = {
    "NS-IR-501": "po_rec_501",
    "NS-IR-502": "po_rec_502"
  };
  const assetKeyById: Record<string, string> = {
    "NS-FAM-01": "fa_cnc_01",
    "NS-FAM-02": "fa_cmm_02"
  };
  const bankItemKeyById: Record<string, string> = {
    "NS-BNK-IT-01": "unc_chk_4101",
    "NS-BNK-IT-02": "unc_chk_4102",
    "NS-BNK-IT-03": "unc_dep_0929"
  };
  const journalKeyByInternalId: Record<string, string> = {
    "NS-JE-OPEN-2023": "anchor_2023_12_31",
    "NS-JE-20240415-SCRAP": "det_2024_04_scrap",
    "NS-JE-20240630-PETTY": "det_2024_06_petty_close",
    "NS-JE-20241231-AUDIT": "adj_2024_12_ye",
    "NS-JE-20251001-CMM": "det_2025_10_cmm_purchase",
    "NS-JE-20251231-AUDIT": "adj_2025_12_ye",
    "NS-JE-20260818-ORIG": "det_2026_08_voided_orig",
    "NS-JE-20260819-REV": "det_2026_08_void_rev",
    "NS-JE-20260925-VAR": "det_2026_09_variances"
  };

  const resolveJournalKey = (internalId: string) => {
    if (journalKeyByInternalId[internalId]) {
      return journalKeyByInternalId[internalId]!;
    }
    if (internalId.startsWith("NS-MTH-")) {
      return `monthly_${internalId.slice("NS-MTH-".length)}`;
    }
    return internalId;
  };

  const customers: CanonicalCustomer[] = snapshot.customerEntities
    .map((row) => {
      const customerKey = customerKeyByCode[row.entityCode] ?? row.entityCode;
      dispositions.push({
        sourceObjectType: "customer",
        sourceObjectId: row.entityCode,
        canonicalKey: customerKey,
        disposition: "imported",
        approval: null,
        notes: "Customer master imported"
      });
      return {
        customerKey,
        sourceCustomerId: row.entityCode,
        name: row.companyName,
        currencyCode: snapshot.functionalCurrency,
        paymentTermKey: termKeyByCode[row.termCode] ?? row.termCode,
        taxCodeKey: taxKeyByCode[row.taxGroupCode] ?? row.taxGroupCode,
        active: row.isActive
      };
    })
    .sort((a, b) => a.customerKey.localeCompare(b.customerKey));

  const suppliers: CanonicalSupplier[] = snapshot.vendorEntities
    .map((row) => {
      const supplierKey = supplierKeyByCode[row.entityCode] ?? row.entityCode;
      dispositions.push({
        sourceObjectType: "supplier",
        sourceObjectId: row.entityCode,
        canonicalKey: supplierKey,
        disposition: "imported",
        approval: null,
        notes: "Supplier master imported"
      });
      return {
        supplierKey,
        sourceSupplierId: row.entityCode,
        name: row.companyName,
        currencyCode: snapshot.functionalCurrency,
        paymentTermKey: termKeyByCode[row.termCode] ?? row.termCode,
        active: row.isActive
      };
    })
    .sort((a, b) => a.supplierKey.localeCompare(b.supplierKey));

  const locations: CanonicalLocation[] = snapshot.sites
    .map((row) => {
      const locationKey = locationKeyByCode[row.siteCode] ?? row.siteCode;
      dispositions.push({
        sourceObjectType: "location",
        sourceObjectId: row.siteCode,
        canonicalKey: locationKey,
        disposition: "imported",
        approval: null,
        notes: "Warehouse location imported"
      });
      return {
        locationKey,
        sourceLocationId: row.siteCode,
        name: row.siteTitle,
        timeZone: row.tz
      };
    })
    .sort((a, b) => a.locationKey.localeCompare(b.locationKey));

  const storageUnits: CanonicalStorageUnit[] = snapshot.binLocations
    .map((row) => {
      const storageUnitKey = binKeyByCode[row.binKey] ?? row.binKey;
      dispositions.push({
        sourceObjectType: "storage_unit",
        sourceObjectId: row.binKey,
        canonicalKey: storageUnitKey,
        disposition: "imported",
        approval: null,
        notes: "Warehouse bin imported"
      });
      return {
        storageUnitKey,
        sourceStorageUnitId: row.binKey,
        locationKey: locationKeyByCode[row.siteCode] ?? row.siteCode,
        code: row.binCode,
        name: row.binTitle
      };
    })
    .sort((a, b) => a.storageUnitKey.localeCompare(b.storageUnitKey));

  const taxCodes: CanonicalTaxCode[] = snapshot.taxGroups
    .map((row) => {
      const taxCodeKey = taxKeyByCode[row.taxGroupCode] ?? row.taxGroupCode;
      dispositions.push({
        sourceObjectType: "tax_code",
        sourceObjectId: row.taxGroupCode,
        canonicalKey: taxCodeKey,
        disposition: "imported",
        approval: null,
        notes: "Tax group imported"
      });
      return {
        taxCodeKey,
        sourceTaxCodeId: row.taxGroupCode,
        name: row.title,
        rate: row.taxRate,
        taxAccountKey: canonicalKeyByNsCode.get(row.liabilityAccountCode)!
      };
    })
    .sort((a, b) => a.taxCodeKey.localeCompare(b.taxCodeKey));

  const paymentTerms: CanonicalPaymentTerm[] = snapshot.paymentTermDefinitions
    .map((row) => {
      const paymentTermKey = termKeyByCode[row.termCode] ?? row.termCode;
      dispositions.push({
        sourceObjectType: "payment_term",
        sourceObjectId: row.termCode,
        canonicalKey: paymentTermKey,
        disposition: "imported",
        approval: null,
        notes: "Payment term imported"
      });
      return {
        paymentTermKey,
        sourcePaymentTermId: row.termCode,
        name: row.title,
        daysDue: row.dueDays,
        discountPercent: row.earlyPayDiscountRate,
        discountDays: row.earlyPayDays
      };
    })
    .sort((a, b) => a.paymentTermKey.localeCompare(b.paymentTermKey));

  const items: CanonicalItem[] = snapshot.skuCatalog
    .map((row) => {
      const itemKey = itemKeyBySkuId[row.internalSkuId] ?? row.internalSkuId;
      const costingMethod: CanonicalItem["costingMethod"] =
        row.costingProfile === "Serial" ? "FIFO" : row.costingProfile;
      const trackingType: CanonicalItem["trackingType"] =
        row.costingProfile === "Serial" ? "Serial" : "None";
      dispositions.push({
        sourceObjectType: "item",
        sourceObjectId: row.internalSkuId,
        canonicalKey: itemKey,
        disposition: "imported",
        approval: null,
        notes: `Item imported (${row.costingProfile})`
      });
      return {
        itemKey,
        sourceItemId: row.internalSkuId,
        sku: row.skuCode,
        name: row.displayName,
        unitOfMeasure: row.stockUom,
        valuationProfile: row.costingProfile,
        costingMethod,
        trackingType,
        standardCost: row.stdCost,
        inventoryAccountKey: canonicalKeyByNsCode.get(row.assetAccountCode)!,
        active: row.isActive
      };
    })
    .sort((a, b) => a.itemKey.localeCompare(b.itemKey));

  const historicalJournals: CanonicalHistoricalJournal[] = [];
  for (const row of snapshot.journalExports) {
    if (row.isSystemCloseMemo) {
      dispositions.push({
        sourceObjectType: "year_end_close_journal",
        sourceObjectId: row.internalId,
        canonicalKey: null,
        disposition: "retained_evidence",
        approval: snapshot.controllerApprovals[row.internalId] ?? null,
        notes: "System year-end close memo excluded from Carbon GL import"
      });
      continue;
    }
    if (row.approvalStatus === "PendingApproval") {
      dispositions.push({
        sourceObjectType: "draft_journal",
        sourceObjectId: row.internalId,
        canonicalKey: null,
        disposition: "rejected",
        approval: snapshot.controllerApprovals[row.internalId] ?? null,
        notes: "Pending approval unposted journal rejected from historical load"
      });
      continue;
    }

    const journalKey = resolveJournalKey(row.internalId);
    const canonicalPeriod = computeCanonicalPeriod(row.tranDateIso);
    const journalType: HistoricalJournalType =
      journalKey === "anchor_2023_12_31"
        ? "anchor"
        : journalKey.startsWith("monthly_")
          ? "monthly_summary"
          : journalKey.startsWith("adj_")
            ? "audit_adjustment"
            : row.reversalOfInternalId
              ? "void_reversal"
              : "detailed";

    const lines: CanonicalJournalLine[] = row.postings.map((posting) => {
      const accountKey = canonicalKeyByNsCode.get(posting.accountCode);
      if (!accountKey) {
        throw new Error(
          `Unmapped NetSuite posting account: ${posting.accountCode}`
        );
      }
      const accountClass = accountClassByKey.get(accountKey);
      if (!accountClass) {
        throw new Error(`Account class missing for ${accountKey}`);
      }
      const tags: CanonicalJournalDimensionTag[] = [];
      if (posting.departmentTag) {
        const mapped = NS_DEPT_MAP[posting.departmentTag];
        if (!mapped) {
          throw new Error(
            `Unmapped NetSuite department tag: ${posting.departmentTag}`
          );
        }
        tags.push({ dimensionKey: "department", valueKey: mapped });
      }
      if (posting.subsidiaryPlantTag) {
        const mapped = NS_PLANT_MAP[posting.subsidiaryPlantTag];
        if (!mapped) {
          throw new Error(
            `Unmapped NetSuite plant tag: ${posting.subsidiaryPlantTag}`
          );
        }
        tags.push({ dimensionKey: "plant", valueKey: mapped });
      }
      return normalizeJournalLine(
        accountClass,
        accountKey,
        posting.signedDebitAmount,
        posting.memo,
        tags
      );
    });

    dispositions.push({
      sourceObjectType: "historical_journal",
      sourceObjectId: row.internalId,
      canonicalKey: journalKey,
      disposition: "imported",
      approval: null,
      notes: `Historical ${journalType} imported from period ${row.postingPeriodLabel}`
    });
    historicalJournals.push({
      journalKey,
      sourceJournalId: row.internalId,
      sourcePeriodCode: row.postingPeriodLabel,
      canonicalPeriod,
      postingDate: row.tranDateIso,
      journalType,
      status: row.approvalStatus === "Voided" ? "Voided" : "Posted",
      reversesJournalKey: row.reversalOfInternalId
        ? resolveJournalKey(row.reversalOfInternalId)
        : null,
      description: row.memoText,
      lines
    });
  }
  historicalJournals.sort(
    (a, b) =>
      a.postingDate.localeCompare(b.postingDate) ||
      a.journalKey.localeCompare(b.journalKey)
  );

  const openReceivables: CanonicalOpenSubledgerDocument[] =
    snapshot.openCustomerTransactions
      .map((doc) => {
        const documentKey = arDocKeyByTranId[doc.tranId] ?? doc.tranId;
        const accountKey = canonicalKeyByNsCode.get(doc.controlAccountCode)!;
        const openAmount = round(doc.totalAmount - doc.amountSettledPreCutover);
        const documentType: OpenSubledgerDocumentType =
          doc.tranCategory === "CustInvc"
            ? "Receivable"
            : doc.tranCategory === "CustCred"
              ? "Credit Memo"
              : "Customer Deposit";
        const debitSignedOpenAmount =
          documentType === "Receivable" ? openAmount : round(-openAmount);
        dispositions.push({
          sourceObjectType: "open_receivable",
          sourceObjectId: doc.tranId,
          canonicalKey: documentKey,
          disposition: "imported",
          approval: null,
          notes: `Open AR ${documentType} imported`
        });
        return {
          documentKey,
          sourceDocumentId: doc.tranId,
          documentNumber: doc.docNumber,
          partyType: "Customer" as const,
          partyKey:
            customerKeyByCode[doc.customerEntityCode] ?? doc.customerEntityCode,
          documentType,
          accountKey,
          issueDate: doc.tranDateIso,
          dueDate: doc.dueDateIso,
          agingBucket: computeAgingBucket(doc.dueDateIso, snapshot.asOfDateIso),
          currencyCode: snapshot.functionalCurrency,
          originalAmount: round(doc.totalAmount),
          settledBeforeCutover: round(doc.amountSettledPreCutover),
          openAmount,
          debitSignedOpenAmount,
          description: doc.memo
        };
      })
      .sort((a, b) => a.documentKey.localeCompare(b.documentKey));

  const openPayables: CanonicalOpenSubledgerDocument[] =
    snapshot.openVendorTransactions
      .map((doc) => {
        const documentKey = apDocKeyByTranId[doc.tranId] ?? doc.tranId;
        const accountKey = canonicalKeyByNsCode.get(doc.controlAccountCode)!;
        const openAmount = round(doc.totalAmount - doc.amountSettledPreCutover);
        const documentType: OpenSubledgerDocumentType =
          doc.tranCategory === "VendBill"
            ? "Payable"
            : doc.tranCategory === "VendCred"
              ? "Debit Memo"
              : "Supplier Prepayment";
        const debitSignedOpenAmount =
          documentType === "Payable" ? round(-openAmount) : openAmount;
        dispositions.push({
          sourceObjectType: "open_payable",
          sourceObjectId: doc.tranId,
          canonicalKey: documentKey,
          disposition: "imported",
          approval: null,
          notes: `Open AP ${documentType} imported`
        });
        return {
          documentKey,
          sourceDocumentId: doc.tranId,
          documentNumber: doc.docNumber,
          partyType: "Supplier" as const,
          partyKey:
            supplierKeyByCode[doc.vendorEntityCode] ?? doc.vendorEntityCode,
          documentType,
          accountKey,
          issueDate: doc.tranDateIso,
          dueDate: doc.dueDateIso,
          agingBucket: computeAgingBucket(doc.dueDateIso, snapshot.asOfDateIso),
          currencyCode: snapshot.functionalCurrency,
          originalAmount: round(doc.totalAmount),
          settledBeforeCutover: round(doc.amountSettledPreCutover),
          openAmount,
          debitSignedOpenAmount,
          description: doc.memo
        };
      })
      .sort((a, b) => a.documentKey.localeCompare(b.documentKey));

  const partialSettlements: CanonicalPartialSettlement[] =
    snapshot.settlementLinks
      .map((link) => {
        const settlementKey = settlementKeyByLinkId[link.linkId] ?? link.linkId;
        const partyType =
          link.subledger === "Receivables"
            ? ("Customer" as const)
            : ("Supplier" as const);
        const partyKey =
          link.subledger === "Receivables"
            ? (customerKeyByCode[link.entityCode] ?? link.entityCode)
            : (supplierKeyByCode[link.entityCode] ?? link.entityCode);
        const targetDocumentKey =
          link.subledger === "Receivables"
            ? (arDocKeyByTranId[link.targetTranId] ?? link.targetTranId)
            : (apDocKeyByTranId[link.targetTranId] ?? link.targetTranId);
        dispositions.push({
          sourceObjectType: "partial_settlement",
          sourceObjectId: link.linkId,
          canonicalKey: settlementKey,
          disposition: "imported",
          approval: null,
          notes: "Pre-cutover partial settlement link imported"
        });
        return {
          settlementKey,
          sourceSettlementId: link.linkId,
          partyType,
          partyKey,
          targetDocumentKey,
          settlementDate: link.paymentDateIso,
          appliedAmount: round(link.amountApplied),
          paymentReference: link.paymentRef
        };
      })
      .sort((a, b) => a.settlementKey.localeCompare(b.settlementKey));

  const openingInventoryLayers: CanonicalOpeningInventoryLayer[] =
    snapshot.inventoryValuationLayers
      .map((layer) => {
        const layerKey = layerKeyById[layer.layerId] ?? layer.layerId;
        dispositions.push({
          sourceObjectType: "opening_inventory_layer",
          sourceObjectId: layer.layerId,
          canonicalKey: layerKey,
          disposition: "imported",
          approval: null,
          notes: "Opening inventory cost tier imported"
        });
        return {
          layerKey,
          sourceLayerId: layer.layerId,
          itemKey: itemKeyBySkuId[layer.internalSkuId] ?? layer.internalSkuId,
          inventoryAccountKey: canonicalKeyByNsCode.get(
            layer.assetAccountCode
          )!,
          locationKey: locationKeyByCode[layer.siteCode] ?? layer.siteCode,
          storageUnitKey: binKeyByCode[layer.binKey] ?? layer.binKey,
          acquisitionDate: layer.receivedDateIso,
          intraDaySequence: layer.transactionLineSeq,
          quantity: round(layer.onHandQty),
          unitCost: round(layer.unitRate),
          extendedCost: round(layer.onHandQty * layer.unitRate),
          serialNumber: layer.serialIdentifier,
          projectKey: null
        };
      })
      .sort(
        (a, b) =>
          a.itemKey.localeCompare(b.itemKey) ||
          a.acquisitionDate.localeCompare(b.acquisitionDate) ||
          a.intraDaySequence - b.intraDaySequence ||
          a.layerKey.localeCompare(b.layerKey)
      );

  const openWipJobs: CanonicalOpenWipJob[] = snapshot.workOrdersInProcess
    .map((wo) => {
      const jobKey = jobKeyById[wo.workOrderId] ?? wo.workOrderId;
      const totalWipBalance = sumAtScale(
        [
          wo.directMaterial,
          wo.directLabor,
          wo.factoryOverhead,
          wo.outsideService
        ],
        SCALE
      );
      dispositions.push({
        sourceObjectType: "open_wip_job",
        sourceObjectId: wo.workOrderId,
        canonicalKey: jobKey,
        disposition: "imported",
        approval: null,
        notes: "Open manufacturing WIP job imported"
      });
      return {
        jobKey,
        sourceJobId: wo.workOrderId,
        jobNumber: wo.workOrderNumber,
        itemKey: itemKeyBySkuId[wo.internalSkuId] ?? wo.internalSkuId,
        status: wo.workOrderStatus,
        startedDate: wo.createdDateIso,
        quantityOrdered: wo.buildQty,
        wipAccountKey: canonicalKeyByNsCode.get(wo.wipAccountCode)!,
        materialCost: round(wo.directMaterial),
        laborCost: round(wo.directLabor),
        overheadCost: round(wo.factoryOverhead),
        outsideProcessingCost: round(wo.outsideService),
        totalWipBalance,
        dimensions: [
          {
            dimensionKey: "department",
            valueKey: NS_DEPT_MAP[wo.departmentTag]!
          },
          {
            dimensionKey: "plant",
            valueKey: NS_PLANT_MAP[wo.subsidiaryPlantTag]!
          }
        ]
      };
    })
    .sort((a, b) => a.jobKey.localeCompare(b.jobKey));

  const openPurchaseReceipts: CanonicalOpenPurchaseReceipt[] =
    snapshot.uninvoicedItemReceipts
      .map((rec) => {
        const receiptKey =
          receiptKeyById[rec.itemReceiptId] ?? rec.itemReceiptId;
        const receivedAmount = round(rec.receivedQty * rec.unitPrice);
        const openGrniAmount = round(
          receivedAmount - rec.billedAmountPreCutover
        );
        dispositions.push({
          sourceObjectType: "open_purchase_receipt",
          sourceObjectId: rec.itemReceiptId,
          canonicalKey: receiptKey,
          disposition: "imported",
          approval: null,
          notes: "Open GR/IR purchase receipt imported"
        });
        return {
          receiptKey,
          sourceReceiptId: rec.itemReceiptId,
          sourcePurchaseOrderId: rec.purchaseOrderId,
          purchaseOrderNumber: rec.poTranNumber,
          receiptNumber: rec.receiptTranNumber,
          supplierKey:
            supplierKeyByCode[rec.vendorEntityCode] ?? rec.vendorEntityCode,
          itemKey: itemKeyBySkuId[rec.internalSkuId] ?? rec.internalSkuId,
          grniAccountKey: canonicalKeyByNsCode.get(
            rec.accruedPurchasesAccountCode
          )!,
          receiptDate: rec.receiptDateIso,
          receivedQuantity: round(rec.receivedQty),
          unitCost: round(rec.unitPrice),
          receivedAmount,
          invoicedQuantityBeforeCutover: round(rec.billedQtyPreCutover),
          invoicedAmountBeforeCutover: round(rec.billedAmountPreCutover),
          openGrniAmount
        };
      })
      .sort((a, b) => a.receiptKey.localeCompare(b.receiptKey));

  const openingFixedAssets: CanonicalOpeningFixedAsset[] =
    snapshot.fixedAssetRegister
      .map((asset) => {
        const assetKey =
          assetKeyById[asset.assetInternalId] ?? asset.assetInternalId;
        dispositions.push({
          sourceObjectType: "opening_fixed_asset",
          sourceObjectId: asset.assetInternalId,
          canonicalKey: assetKey,
          disposition: "imported",
          approval: null,
          notes: "Opening fixed asset imported"
        });
        return {
          assetKey,
          sourceAssetId: asset.assetInternalId,
          assetNumber: asset.assetCode,
          name: asset.assetName,
          assetClassName: asset.assetTypeTitle,
          assetAccountKey: canonicalKeyByNsCode.get(asset.assetAccountCode)!,
          accumulatedDepreciationAccountKey: canonicalKeyByNsCode.get(
            asset.accumDeprAccountCode
          )!,
          depreciationExpenseAccountKey: canonicalKeyByNsCode.get(
            asset.deprExpenseAccountCode
          )!,
          acquisitionDate: asset.purchaseDateIso,
          inServiceDate: asset.depreciationStartIso,
          usefulLifeMonths: asset.usefulLifeMonths,
          depreciationMethod: "Straight Line" as const,
          acquisitionCost: round(asset.originalCost),
          accumulatedDepreciation: round(asset.priorAccumulatedDepr),
          netBookValue: round(asset.originalCost - asset.priorAccumulatedDepr)
        };
      })
      .sort((a, b) => a.assetKey.localeCompare(b.assetKey));

  const bankRegisters: CanonicalBankRegister[] = snapshot.bankAccounts
    .map((reg) => {
      const registerKey =
        registerKeyById[reg.bankInternalId] ?? reg.bankInternalId;
      dispositions.push({
        sourceObjectType: "bank_register",
        sourceObjectId: reg.bankInternalId,
        canonicalKey: registerKey,
        disposition: "imported",
        approval: null,
        notes: "Opening bank register imported"
      });
      const unclearedItems: CanonicalUnclearedBankItem[] = reg.inTransitEntries
        .map((item) => {
          const itemKey = bankItemKeyById[item.entryId] ?? item.entryId;
          dispositions.push({
            sourceObjectType: "uncleared_bank_item",
            sourceObjectId: item.entryId,
            canonicalKey: itemKey,
            disposition: "imported",
            approval: null,
            notes: "Pre-cutover uncleared bank item imported"
          });
          return {
            itemKey,
            sourceItemId: item.entryId,
            transactionDate: item.postDateIso,
            amount: round(item.cashEffect),
            paymentMethod: item.methodType,
            checkNumber: item.checkNumber,
            reference: item.externalRef,
            description: item.description
          };
        })
        .sort(
          (a, b) =>
            a.transactionDate.localeCompare(b.transactionDate) ||
            a.itemKey.localeCompare(b.itemKey)
        );
      return {
        registerKey,
        sourceRegisterId: reg.bankInternalId,
        name: reg.accountTitle,
        accountKey: canonicalKeyByNsCode.get(reg.glAccountCode)!,
        currencyCode: reg.currencyCode,
        openingStatementDate: reg.lastReconciledDateIso,
        openingStatementBalance: round(reg.endingStatementBalance),
        unclearedItems
      };
    })
    .sort((a, b) => a.registerKey.localeCompare(b.registerKey));

  const attachments: CanonicalAttachmentEvidence[] = snapshot.evidencePackets
    .map((pkt) => {
      dispositions.push({
        sourceObjectType: "attachment",
        sourceObjectId: pkt.packetId,
        canonicalKey: "att_signed_tb_2026_09",
        disposition: "retained_evidence",
        approval: snapshot.controllerApprovals[pkt.packetId] ?? null,
        notes: "Signed controller trial balance retained as evidence"
      });
      return {
        attachmentKey: "att_signed_tb_2026_09",
        sourceAttachmentId: pkt.packetId,
        linkedObjectType: pkt.attachedToType,
        linkedObjectKey: "snapshot_frozen_2026_09_30",
        fileName: pkt.fileName,
        mimeType: pkt.contentType,
        byteLength: pkt.sizeBytes,
        sha256: pkt.digestHex
      };
    })
    .sort((a, b) => a.attachmentKey.localeCompare(b.attachmentKey));

  const bundleBody = {
    chartOfAccounts,
    accountDefaults: { ...ACCOUNT_DEFAULTS },
    fixedAssetClassDefaults: FIXED_ASSET_CLASS_DEFAULTS.map((entry) => ({
      className: entry.className,
      accounts: { ...entry.accounts }
    })),
    dimensions,
    masterData: {
      customers,
      suppliers,
      locations,
      storageUnits,
      taxCodes,
      paymentTerms,
      items
    },
    historicalJournals,
    openReceivables,
    openPayables,
    partialSettlements,
    openingInventoryLayers,
    openWipJobs,
    openPurchaseReceipts,
    openingFixedAssets,
    bankRegisters,
    attachments,
    dispositions
  };

  const manifest: MigrationManifest = {
    sourceSystem: snapshot.sourceSystem,
    sourceEdition: snapshot.editionName,
    sourceCompanyId: snapshot.subsidiaryExternalId,
    sourceCompanyName: snapshot.legalEntityName,
    snapshotId: snapshot.exportRunId,
    extractedAt: snapshot.extractedUtc,
    lastChangeMarker: snapshot.auditSequenceWatermark,
    snapshotDigest: computeBundleDigest(bundleBody),
    accountingBasis: snapshot.basis,
    basisBridge: null,
    baseCurrencyCode: snapshot.functionalCurrency,
    currencyDecimalPlaces: snapshot.currencyDecimals,
    fiscalYearStartMonth: snapshot.fiscalCalendarStart,
    sourcePeriodCountPerYear: snapshot.periodsPerYear,
    anchorDate: snapshot.anchorDateIso,
    historyStartDate: snapshot.historyStartIso,
    cutoverDate: snapshot.cutoverDateIso,
    asOfDate: snapshot.asOfDateIso,
    reportParameters: {
      accountingBasis: snapshot.basis,
      dateRangeStart: snapshot.anchorDateIso,
      dateRangeEnd: snapshot.asOfDateIso,
      includeInactiveAccounts: true,
      consolidationScope: "SingleEntity",
      companyTimeZone: snapshot.entityTimeZone
    },
    purgedPeriods: [],
    objectCounts: computeObjectCounts(bundleBody),
    controlTotals: CANONICAL_CONTROL_TOTALS
  };

  return {
    manifest,
    ...bundleBody
  };
}

function computeObjectCounts(
  body: Omit<CanonicalMigrationBundle, "manifest">
): MigrationObjectCounts {
  return {
    accounts: body.chartOfAccounts.length,
    inactiveAccountsWithActivity: body.chartOfAccounts.filter(
      (acct) => !acct.active && acct.hasHistoricalActivity
    ).length,
    dimensions: body.dimensions.length,
    dimensionValues: body.dimensions.reduce(
      (sum, dim) => sum + dim.values.length,
      0
    ),
    customers: body.masterData.customers.length,
    suppliers: body.masterData.suppliers.length,
    items: body.masterData.items.length,
    locations: body.masterData.locations.length,
    storageUnits: body.masterData.storageUnits.length,
    taxCodes: body.masterData.taxCodes.length,
    paymentTerms: body.masterData.paymentTerms.length,
    bankRegisters: body.bankRegisters.length,
    historicalJournals: body.historicalJournals.length,
    voidedJournals: body.historicalJournals.filter(
      (journal) => journal.status === "Voided"
    ).length,
    openReceivables: body.openReceivables.length,
    openPayables: body.openPayables.length,
    partialSettlements: body.partialSettlements.length,
    openingInventoryLayers: body.openingInventoryLayers.length,
    openWipJobs: body.openWipJobs.length,
    openPurchaseReceipts: body.openPurchaseReceipts.length,
    openingFixedAssets: body.openingFixedAssets.length,
    unclearedBankItems: body.bankRegisters.reduce(
      (sum, reg) => sum + reg.unclearedItems.length,
      0
    ),
    attachments: body.attachments.length
  };
}

// ---------------------------------------------------------------------------
// Carbon Cutover Integration Converters (Reusable by Tasks 12, 13, 14)
// ---------------------------------------------------------------------------

/** Compute debit-signed cumulative GL balances per canonical account through asOfDate. */
export function computeCumulativeGlBalances(
  bundle: CanonicalMigrationBundle
): Map<CanonicalAccountKey, number> {
  const balances = new Map<CanonicalAccountKey, number>();
  for (const account of bundle.chartOfAccounts) {
    balances.set(account.accountKey, 0);
  }
  for (const journal of bundle.historicalJournals) {
    for (const line of journal.lines) {
      balances.set(
        line.accountKey,
        round((balances.get(line.accountKey) ?? 0) + line.debitSignedAmount)
      );
    }
  }
  return balances;
}

/**
 * Convert canonical D - 1 GL ending balances into Carbon `TrialBalanceLine[]`.
 * When `foldIncomeStatementToRetainedEarnings` is true (default), cumulative
 * Revenue and Expense balances roll into `retained_earnings` so the Balance
 * Sheet trial balance ties directly into `migrationClearingByAccount` and
 * `buildOpeningJournalLines`.
 */
export function toCarbonTrialBalanceLines(
  bundle: CanonicalMigrationBundle,
  options: { foldIncomeStatementToRetainedEarnings?: boolean } = {}
): TrialBalanceLine[] {
  const foldIncome = options.foldIncomeStatementToRetainedEarnings ?? true;
  const cumulative = computeCumulativeGlBalances(bundle);
  const accountByKey = new Map(
    bundle.chartOfAccounts.map((acct) => [acct.accountKey, acct])
  );
  const retainedEarningsKey =
    bundle.accountDefaults.retainedEarningsAccount ?? "retained_earnings";

  const debitByAccount = new Map<CanonicalAccountKey, number>();
  for (const [accountKey, signed] of cumulative) {
    const account = accountByKey.get(accountKey);
    if (!account) continue;
    if (foldIncome && account.incomeBalance === "Income Statement") {
      debitByAccount.set(
        retainedEarningsKey,
        round((debitByAccount.get(retainedEarningsKey) ?? 0) + signed)
      );
      continue;
    }
    debitByAccount.set(
      accountKey,
      round((debitByAccount.get(accountKey) ?? 0) + signed)
    );
  }

  return [...debitByAccount.entries()]
    .filter(([, signed]) => !equals(signed, 0))
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([accountKey, signed]) => ({
      accountId: accountKey,
      accountClass: accountByKey.get(accountKey)!.accountClass,
      debit: signed > 0 ? round(signed) : 0,
      credit: signed < 0 ? round(-signed) : 0
    }));
}

/** Convert canonical open subledgers into Carbon `OpenItem[]`. */
export function toCarbonOpenItems(
  bundle: CanonicalMigrationBundle
): OpenItem[] {
  const accountByKey = new Map(
    bundle.chartOfAccounts.map((acct) => [acct.accountKey, acct])
  );
  const items: OpenItem[] = [];

  for (const doc of bundle.openReceivables) {
    const account = accountByKey.get(doc.accountKey);
    if (!account) continue;
    if (doc.documentType === "Receivable") {
      items.push({
        openItemType: "Receivable",
        accountId: doc.accountKey,
        accountClass: account.accountClass,
        amount: round(doc.openAmount),
        originalAmount: round(doc.originalAmount),
        settledBeforeCutover: round(doc.settledBeforeCutover),
        documentType: "Invoice",
        documentId: doc.documentKey,
        documentLineReference: null,
        description: doc.description,
        reference: doc.documentNumber
      });
    } else if (doc.documentType === "Credit Memo") {
      items.push({
        openItemType: "Unapplied Credit",
        accountId: doc.accountKey,
        accountClass: account.accountClass,
        amount: round(-doc.openAmount),
        originalAmount: round(-doc.originalAmount),
        settledBeforeCutover: 0,
        documentType: "Credit Memo",
        documentId: doc.documentKey,
        documentLineReference: null,
        description: doc.description,
        reference: doc.documentNumber
      });
    } else {
      items.push({
        openItemType: "Customer Deposit",
        accountId: doc.accountKey,
        accountClass: account.accountClass,
        amount: round(doc.openAmount),
        originalAmount: round(doc.originalAmount),
        settledBeforeCutover: 0,
        documentType: "Payment",
        documentId: doc.documentKey,
        documentLineReference: null,
        description: doc.description,
        reference: doc.documentNumber
      });
    }
  }

  for (const doc of bundle.openPayables) {
    const account = accountByKey.get(doc.accountKey);
    if (!account) continue;
    if (doc.documentType === "Payable") {
      items.push({
        openItemType: "Payable",
        accountId: doc.accountKey,
        accountClass: account.accountClass,
        amount: round(doc.openAmount),
        originalAmount: round(doc.originalAmount),
        settledBeforeCutover: round(doc.settledBeforeCutover),
        documentType: "Invoice",
        documentId: doc.documentKey,
        documentLineReference: null,
        description: doc.description,
        reference: doc.documentNumber
      });
    } else if (doc.documentType === "Debit Memo") {
      items.push({
        openItemType: "Unapplied Credit",
        accountId: doc.accountKey,
        accountClass: account.accountClass,
        amount: round(-doc.openAmount),
        originalAmount: round(-doc.originalAmount),
        settledBeforeCutover: 0,
        documentType: "Debit Memo",
        documentId: doc.documentKey,
        documentLineReference: null,
        description: doc.description,
        reference: doc.documentNumber
      });
    } else {
      items.push({
        openItemType: "Supplier Prepayment",
        accountId: doc.accountKey,
        accountClass: account.accountClass,
        amount: round(doc.openAmount),
        originalAmount: round(doc.originalAmount),
        settledBeforeCutover: 0,
        documentType: "Payment",
        documentId: doc.documentKey,
        documentLineReference: null,
        description: doc.description,
        reference: doc.documentNumber
      });
    }
  }

  // Opening inventory aggregated by inventory GL account
  const inventoryByAccount = new Map<CanonicalAccountKey, number>();
  for (const layer of bundle.openingInventoryLayers) {
    inventoryByAccount.set(
      layer.inventoryAccountKey,
      round(
        (inventoryByAccount.get(layer.inventoryAccountKey) ?? 0) +
          layer.extendedCost
      )
    );
  }
  for (const [accountKey, total] of [...inventoryByAccount.entries()].sort(
    ([a], [b]) => a.localeCompare(b)
  )) {
    const account = accountByKey.get(accountKey);
    if (!account) continue;
    items.push({
      openItemType: "Inventory",
      accountId: accountKey,
      accountClass: account.accountClass,
      amount: round(total),
      originalAmount: round(total),
      settledBeforeCutover: 0,
      documentType: null,
      documentId: null,
      documentLineReference: null,
      description: `Opening Inventory (${account.name})`
    });
  }

  // Open manufacturing WIP jobs
  for (const job of bundle.openWipJobs) {
    const account = accountByKey.get(job.wipAccountKey);
    if (!account) continue;
    items.push({
      openItemType: "Work in Progress",
      accountId: job.wipAccountKey,
      accountClass: account.accountClass,
      amount: round(job.totalWipBalance),
      originalAmount: round(job.totalWipBalance),
      settledBeforeCutover: 0,
      documentType: "Job",
      documentId: job.jobKey,
      documentLineReference: null,
      description: "WIP Account",
      reference: job.jobNumber
    });
  }

  // Open purchase receipts (GR/IR) using Carbon's 2-line partial-invoicing contract
  for (const rec of bundle.openPurchaseReceipts) {
    const account = accountByKey.get(rec.grniAccountKey);
    if (!account) continue;
    items.push({
      openItemType: "Received Not Invoiced",
      accountId: rec.grniAccountKey,
      accountClass: account.accountClass,
      amount: round(rec.openGrniAmount),
      originalAmount: round(rec.receivedAmount),
      settledBeforeCutover: round(rec.invoicedAmountBeforeCutover),
      documentType: null,
      documentId: null,
      documentLineReference: `receipt:${rec.receiptKey}`,
      description: "Goods Received Not Invoiced",
      reference: rec.receiptNumber,
      quantity: rec.receivedQuantity,
      settled:
        rec.invoicedAmountBeforeCutover > EPSILON
          ? {
              documentLineReference: `purchase-invoice:${rec.receiptKey}`,
              description: "GR/IR Clearing",
              quantity: rec.invoicedQuantityBeforeCutover
            }
          : null
    });
  }

  // Opening fixed assets (cost and contra-asset accumulated depreciation)
  const assetCostByAccount = new Map<CanonicalAccountKey, number>();
  const accumDeprByAccount = new Map<CanonicalAccountKey, number>();
  for (const asset of bundle.openingFixedAssets) {
    assetCostByAccount.set(
      asset.assetAccountKey,
      round(
        (assetCostByAccount.get(asset.assetAccountKey) ?? 0) +
          asset.acquisitionCost
      )
    );
    accumDeprByAccount.set(
      asset.accumulatedDepreciationAccountKey,
      round(
        (accumDeprByAccount.get(asset.accumulatedDepreciationAccountKey) ?? 0) +
          asset.accumulatedDepreciation
      )
    );
  }
  for (const [accountKey, total] of assetCostByAccount) {
    const account = accountByKey.get(accountKey);
    if (!account) continue;
    items.push({
      openItemType: "Fixed Asset Cost",
      accountId: accountKey,
      accountClass: account.accountClass,
      amount: round(total),
      originalAmount: round(total),
      settledBeforeCutover: 0,
      documentType: null,
      documentId: null,
      documentLineReference: null,
      description: "Fixed Asset Cost"
    });
  }
  for (const [accountKey, total] of accumDeprByAccount) {
    const account = accountByKey.get(accountKey);
    if (!account) continue;
    // Contra-asset stored as negative on Asset class (credit balance)
    const naturalCredit = round(debitSigned(account.accountClass, -total));
    items.push({
      openItemType: "Accumulated Depreciation",
      accountId: accountKey,
      accountClass: account.accountClass,
      amount: naturalCredit,
      originalAmount: naturalCredit,
      settledBeforeCutover: 0,
      documentType: null,
      documentId: null,
      documentLineReference: null,
      description: "Accumulated Depreciation"
    });
  }

  // Bank registers via Carbon's buildBankOpeningOpenItems (when valid & balanced)
  const glBalances = computeCumulativeGlBalances(bundle);
  for (const reg of bundle.bankRegisters) {
    const account = accountByKey.get(reg.accountKey);
    if (!account) continue;
    try {
      const bankArgs = toCarbonBankOpeningArgs(
        bundle,
        reg,
        account,
        glBalances
      );
      const tieOut = validateBankOpeningTieOut(
        bankArgs,
        bundle.manifest.currencyDecimalPlaces
      );
      if (tieOut.balanced) {
        items.push(...buildBankOpeningOpenItems(bankArgs));
      }
    } catch {
      // Invalid bank opening evidence is reported deterministically by
      // validateCanonicalMigrationBundle rather than throwing here.
    }
  }

  return items;
}

/**
 * Recompute `snapshotDigest` and `objectCounts` on a mutated bundle so tests
 * can isolate specific domain validation diagnostics without digest noise.
 */
export function resealBundleManifest(
  bundle: CanonicalMigrationBundle
): CanonicalMigrationBundle {
  const { manifest, ...bundleBody } = bundle;
  return {
    manifest: {
      ...manifest,
      snapshotDigest: computeBundleDigest(bundleBody),
      objectCounts: computeObjectCounts(bundleBody)
    },
    ...bundleBody
  };
}

function toCarbonBankOpeningArgs(
  bundle: CanonicalMigrationBundle,
  reg: CanonicalBankRegister,
  account: CanonicalAccount,
  glBalances: ReadonlyMap<CanonicalAccountKey, number>
) {
  const companyId = "canonical-company";
  const unclearedItems: OpeningUnclearedBankItem[] = reg.unclearedItems.map(
    (item) => ({
      id: item.itemKey,
      companyId,
      bankAccountId: reg.registerKey,
      glAccountId: reg.accountKey,
      glAccountClass: account.accountClass,
      currencyCode: reg.currencyCode,
      transactionDate: item.transactionDate,
      amount: item.amount,
      checkNumber: item.checkNumber,
      reference: item.reference,
      description: item.description
    })
  );
  return {
    companyId,
    bankAccountId: reg.registerKey,
    glAccountId: reg.accountKey,
    glAccountClass: account.accountClass,
    currencyCode: reg.currencyCode,
    baseCurrencyCode: bundle.manifest.baseCurrencyCode,
    cutoverDate: bundle.manifest.cutoverDate,
    openingStatementDate: reg.openingStatementDate,
    openingStatementBalance: reg.openingStatementBalance,
    glBookBalance: round(glBalances.get(reg.accountKey) ?? 0),
    unclearedItems
  };
}

// ---------------------------------------------------------------------------
// Deterministic Canonical Bundle Validator
// ---------------------------------------------------------------------------

export type MigrationDiagnosticCode =
  | "INVALID_CUTOVER_BOUNDARY"
  | "UNSUPPORTED_ACCOUNTING_BASIS"
  | "MANIFEST_DIGEST_MISMATCH"
  | "OBJECT_COUNT_MISMATCH"
  | "DUPLICATE_SOURCE_ID"
  | "INACTIVE_ACCOUNT_UNMAPPED"
  | "UNMAPPED_DIMENSION"
  | "UNBALANCED_JOURNAL"
  | "PURGED_HISTORICAL_PERIOD"
  | "PHYSICAL_YEAR_END_CLOSE_INCLUDED"
  | "MISSING_COST_TIER"
  | "MISSING_OPEN_ITEM_LINK"
  | "MISSING_BANK_EVIDENCE"
  | "UNAPPROVED_EXCLUSION"
  | "UNCLASSIFIED_SOURCE_OBJECT"
  | "MIGRATION_CLEARING_NONZERO";

export type MigrationValidationIssue = {
  code: MigrationDiagnosticCode;
  message: string;
  objectType: string;
  objectKey: string;
  expected?: string | number | null;
  actual?: string | number | null;
};

export type PeriodAccountRollforward = {
  period: string;
  accountKey: CanonicalAccountKey;
  openingBalance: number;
  debitActivity: number;
  creditActivity: number;
  netMovement: number;
  closingBalance: number;
};

export type MigrationValidationResult = {
  valid: boolean;
  issues: MigrationValidationIssue[];
  migrationClearing: {
    rows: MigrationClearingRow[];
    total: number;
  } | null;
  bankTieOuts: BankOpeningTieOutResult[];
  openingJournalLines: OpeningJournalLine[];
  periodRollforwards: PeriodAccountRollforward[];
};

/**
 * Validate a canonical migration bundle against all completeness, tie-out,
 * cost-tier, subledger-link, bank-opening, disposition, and cutover rules.
 */
export function validateCanonicalMigrationBundle(
  bundle: CanonicalMigrationBundle
): MigrationValidationResult {
  const issues: MigrationValidationIssue[] = [];
  const { manifest } = bundle;
  const currencyScale = manifest.currencyDecimalPlaces;

  // 1. Cutover boundary and basis checks
  const expectedAsOf = dayBeforeCutover(manifest.cutoverDate);
  if (manifest.asOfDate !== expectedAsOf) {
    issues.push({
      code: "INVALID_CUTOVER_BOUNDARY",
      message: `asOfDate (${manifest.asOfDate}) must equal dayBeforeCutover(${manifest.cutoverDate}) = ${expectedAsOf}`,
      objectType: "manifest",
      objectKey: manifest.snapshotId,
      expected: expectedAsOf,
      actual: manifest.asOfDate
    });
  }
  if (manifest.accountingBasis !== "Accrual" && !manifest.basisBridge) {
    issues.push({
      code: "UNSUPPORTED_ACCOUNTING_BASIS",
      message: `Accounting basis "${manifest.accountingBasis}" requires an approved basis conversion bridge to Accrual`,
      objectType: "manifest",
      objectKey: manifest.snapshotId,
      expected: "Accrual",
      actual: manifest.accountingBasis
    });
  }

  // 2. Frozen snapshot digest and object count integrity
  const { manifest: _ignoredManifest, ...bundleBody } = bundle;
  const recomputedDigest = computeBundleDigest(bundleBody);
  if (manifest.snapshotDigest !== recomputedDigest) {
    issues.push({
      code: "MANIFEST_DIGEST_MISMATCH",
      message: "Frozen snapshot digest does not match canonical bundle content",
      objectType: "manifest",
      objectKey: manifest.snapshotId,
      expected: recomputedDigest,
      actual: manifest.snapshotDigest
    });
  }
  const actualCounts = computeObjectCounts(bundleBody);
  for (const [countKey, expectedCount] of Object.entries(
    manifest.objectCounts
  )) {
    const actualCount = actualCounts[countKey as keyof MigrationObjectCounts];
    if (actualCount !== expectedCount) {
      issues.push({
        code: "OBJECT_COUNT_MISMATCH",
        message: `Manifest objectCounts.${countKey} expected ${expectedCount}, found ${actualCount}`,
        objectType: "manifest",
        objectKey: countKey,
        expected: expectedCount,
        actual: actualCount
      });
    }
  }

  // 3. Chart of accounts, dimension crosswalk, and duplicate source ID checks
  const accountByKey = new Map<CanonicalAccountKey, CanonicalAccount>();
  for (const acct of bundle.chartOfAccounts) {
    accountByKey.set(acct.accountKey, acct);
  }
  const validDimensionPairs = new Set<string>();
  for (const dim of bundle.dimensions) {
    for (const val of dim.values) {
      validDimensionPairs.add(`${dim.dimensionKey}:${val.valueKey}`);
    }
  }

  const checkUniqueSourceIds = (objectType: string, ids: readonly string[]) => {
    const seen = new Set<string>();
    for (const id of ids) {
      if (seen.has(id)) {
        issues.push({
          code: "DUPLICATE_SOURCE_ID",
          message: `Duplicate source identifier "${id}" in ${objectType}`,
          objectType,
          objectKey: id
        });
      }
      seen.add(id);
    }
  };
  checkUniqueSourceIds(
    "account",
    bundle.chartOfAccounts.map((a) => a.sourceAccountId)
  );
  checkUniqueSourceIds(
    "customer",
    bundle.masterData.customers.map((c) => c.sourceCustomerId)
  );
  checkUniqueSourceIds(
    "supplier",
    bundle.masterData.suppliers.map((s) => s.sourceSupplierId)
  );
  checkUniqueSourceIds(
    "item",
    bundle.masterData.items.map((i) => i.sourceItemId)
  );
  checkUniqueSourceIds(
    "historical_journal",
    bundle.historicalJournals.map((j) => j.sourceJournalId)
  );

  // 4. Historical GL journals: balance, cutover boundary, purged periods,
  // unmapped accounts/dimensions, void link integrity, physical YE close guard
  const expectedPeriods = enumerateMonthlyPeriods(
    manifest.historyStartDate,
    manifest.asOfDate
  );
  const coveredMonthlyPeriods = new Set<string>();
  const journalKeys = new Set(
    bundle.historicalJournals.map((journal) => journal.journalKey)
  );
  const retainedEarningsKey =
    bundle.accountDefaults.retainedEarningsAccount ?? "retained_earnings";

  for (const purged of manifest.purgedPeriods) {
    if (!purged.approval?.approvedBy || !purged.approval.reason) {
      issues.push({
        code: "PURGED_HISTORICAL_PERIOD",
        message: `Purged historical period ${purged.period} has no controller approval or recovery archive`,
        objectType: "historical_period",
        objectKey: purged.period
      });
    }
  }

  for (const journal of bundle.historicalJournals) {
    if (
      parseDate(journal.postingDate).compare(parseDate(manifest.cutoverDate)) >=
      0
    ) {
      issues.push({
        code: "INVALID_CUTOVER_BOUNDARY",
        message: `Historical journal ${journal.journalKey} is dated ${journal.postingDate} on or after cutover ${manifest.cutoverDate}`,
        objectType: "historical_journal",
        objectKey: journal.journalKey,
        expected: `< ${manifest.cutoverDate}`,
        actual: journal.postingDate
      });
    }

    if (journal.journalType === "monthly_summary") {
      coveredMonthlyPeriods.add(journal.canonicalPeriod);
    }

    if (
      journal.journalType === "void_reversal" &&
      (!journal.reversesJournalKey ||
        !journalKeys.has(journal.reversesJournalKey))
    ) {
      issues.push({
        code: "MISSING_OPEN_ITEM_LINK",
        message: `Void reversal journal ${journal.journalKey} references missing original journal "${journal.reversesJournalKey ?? ""}"`,
        objectType: "historical_journal",
        objectKey: journal.journalKey
      });
    }

    const totalDebits = sumAtScale(
      journal.lines.map((line) => line.debit),
      SCALE
    );
    const totalCredits = sumAtScale(
      journal.lines.map((line) => line.credit),
      SCALE
    );
    const netDebitSigned = sumAtScale(
      journal.lines.map((line) => line.debitSignedAmount),
      SCALE
    );
    const hasInconsistentLineSign = journal.lines.some(
      (line) =>
        !equals(line.debit - line.credit, line.debitSignedAmount, EPSILON)
    );
    if (
      hasInconsistentLineSign ||
      !isBalanced(totalDebits, totalCredits, EPSILON) ||
      !equals(netDebitSigned, 0, EPSILON)
    ) {
      issues.push({
        code: "UNBALANCED_JOURNAL",
        message: `Historical journal ${journal.journalKey} does not balance (debits=${totalDebits}, credits=${totalCredits}, net=${netDebitSigned})`,
        objectType: "historical_journal",
        objectKey: journal.journalKey,
        expected: 0,
        actual: netDebitSigned
      });
    }

    let touchesRetainedEarnings = false;
    let touchesIncomeStatement = false;
    for (const line of journal.lines) {
      const acct = accountByKey.get(line.accountKey);
      if (!acct) {
        issues.push({
          code: "INACTIVE_ACCOUNT_UNMAPPED",
          message: `Journal ${journal.journalKey} references unmapped account "${line.accountKey}"`,
          objectType: "historical_journal",
          objectKey: `${journal.journalKey}:${line.accountKey}`
        });
      } else {
        if (line.accountKey === retainedEarningsKey) {
          touchesRetainedEarnings = true;
        }
        if (acct.incomeBalance === "Income Statement") {
          touchesIncomeStatement = true;
        }
      }
      for (const dim of line.dimensions) {
        const pair = `${dim.dimensionKey}:${dim.valueKey}`;
        if (!validDimensionPairs.has(pair)) {
          issues.push({
            code: "UNMAPPED_DIMENSION",
            message: `Journal ${journal.journalKey} uses unmapped dimension tag "${pair}"`,
            objectType: "historical_journal",
            objectKey: `${journal.journalKey}:${pair}`
          });
        }
      }
    }

    // Physical year-end close detection: non-anchor entry on fiscal year-end
    // posting between retainedEarningsAccount and Income Statement accounts.
    const parsedDate = parseDate(journal.postingDate);
    const isFiscalYearEnd = parsedDate.month === 12 && parsedDate.day === 31;
    if (
      journal.journalType !== "anchor" &&
      isFiscalYearEnd &&
      touchesRetainedEarnings &&
      touchesIncomeStatement
    ) {
      issues.push({
        code: "PHYSICAL_YEAR_END_CLOSE_INCLUDED",
        message: `Physical year-end closing journal ${journal.journalKey} (${journal.postingDate}) must be excluded so Carbon's virtual fiscal-year close does not double-close earnings`,
        objectType: "historical_journal",
        objectKey: journal.journalKey
      });
    }
  }

  for (const period of expectedPeriods) {
    if (!coveredMonthlyPeriods.has(period)) {
      issues.push({
        code: "PURGED_HISTORICAL_PERIOD",
        message: `Missing historical monthly GL period ${period} in range ${manifest.historyStartDate}..${manifest.asOfDate}`,
        objectType: "historical_period",
        objectKey: period
      });
    }
  }

  // 5. Partial settlement & open-item link validation
  const openDocByKey = new Map<string, CanonicalOpenSubledgerDocument>([
    ...bundle.openReceivables.map(
      (doc) =>
        [doc.documentKey, doc] as [string, CanonicalOpenSubledgerDocument]
    ),
    ...bundle.openPayables.map(
      (doc) =>
        [doc.documentKey, doc] as [string, CanonicalOpenSubledgerDocument]
    )
  ]);
  const settledSumByDocKey = new Map<string, number>();

  for (const settlement of bundle.partialSettlements) {
    const target = openDocByKey.get(settlement.targetDocumentKey);
    if (!target) {
      issues.push({
        code: "MISSING_OPEN_ITEM_LINK",
        message: `Partial settlement ${settlement.settlementKey} targets missing open document "${settlement.targetDocumentKey}"`,
        objectType: "partial_settlement",
        objectKey: settlement.settlementKey
      });
      continue;
    }
    if (
      target.partyKey !== settlement.partyKey ||
      target.partyType !== settlement.partyType
    ) {
      issues.push({
        code: "MISSING_OPEN_ITEM_LINK",
        message: `Partial settlement ${settlement.settlementKey} party (${settlement.partyKey}) disagrees with target document party (${target.partyKey})`,
        objectType: "partial_settlement",
        objectKey: settlement.settlementKey
      });
    }
    settledSumByDocKey.set(
      settlement.targetDocumentKey,
      round(
        (settledSumByDocKey.get(settlement.targetDocumentKey) ?? 0) +
          settlement.appliedAmount
      )
    );
  }

  for (const doc of openDocByKey.values()) {
    if (
      parseDate(doc.issueDate).compare(parseDate(manifest.cutoverDate)) >= 0
    ) {
      issues.push({
        code: "INVALID_CUTOVER_BOUNDARY",
        message: `Open document ${doc.documentKey} issueDate ${doc.issueDate} must predate cutover ${manifest.cutoverDate}`,
        objectType: "open_subledger",
        objectKey: doc.documentKey
      });
    }
    const linkedSettled = round(settledSumByDocKey.get(doc.documentKey) ?? 0);
    if (!equals(doc.settledBeforeCutover, linkedSettled, EPSILON)) {
      issues.push({
        code: "MISSING_OPEN_ITEM_LINK",
        message: `Open document ${doc.documentKey} reports settledBeforeCutover=${doc.settledBeforeCutover} but linked partial settlements total ${linkedSettled}`,
        objectType: "open_subledger",
        objectKey: doc.documentKey,
        expected: doc.settledBeforeCutover,
        actual: linkedSettled
      });
    }
  }

  // 6. Opening inventory layers: tier completeness, deterministic sequence,
  // serial tracking, and account valuation tie-out
  const itemByKey = new Map(
    bundle.masterData.items.map((item) => [item.itemKey, item])
  );
  const layersByItem = new Map<string, CanonicalOpeningInventoryLayer[]>();
  const glBalances = computeCumulativeGlBalances(bundle);

  for (const layer of bundle.openingInventoryLayers) {
    const item = itemByKey.get(layer.itemKey);
    if (!item) {
      issues.push({
        code: "MISSING_COST_TIER",
        message: `Opening inventory layer ${layer.layerKey} references unknown item "${layer.itemKey}"`,
        objectType: "opening_inventory_layer",
        objectKey: layer.layerKey
      });
      continue;
    }
    if (
      parseDate(layer.acquisitionDate).compare(
        parseDate(manifest.cutoverDate)
      ) >= 0
    ) {
      issues.push({
        code: "INVALID_CUTOVER_BOUNDARY",
        message: `Opening inventory layer ${layer.layerKey} acquisitionDate ${layer.acquisitionDate} must predate cutover ${manifest.cutoverDate}`,
        objectType: "opening_inventory_layer",
        objectKey: layer.layerKey
      });
    }
    if (
      !Number.isInteger(layer.intraDaySequence) ||
      layer.intraDaySequence < 1
    ) {
      issues.push({
        code: "MISSING_COST_TIER",
        message: `Opening inventory layer ${layer.layerKey} lacks a valid 1-based intraDaySequence`,
        objectType: "opening_inventory_layer",
        objectKey: layer.layerKey
      });
    }
    if (layer.quantity <= EPSILON) {
      issues.push({
        code: "MISSING_COST_TIER",
        message: `Opening inventory layer ${layer.layerKey} must have positive remaining quantity`,
        objectType: "opening_inventory_layer",
        objectKey: layer.layerKey
      });
    }
    if (item.trackingType === "Serial" && !layer.serialNumber) {
      issues.push({
        code: "MISSING_COST_TIER",
        message: `Serial-tracked item ${item.itemKey} layer ${layer.layerKey} is missing serialNumber`,
        objectType: "opening_inventory_layer",
        objectKey: layer.layerKey
      });
    }
    const expectedExtended = round(layer.quantity * layer.unitCost);
    if (!equals(layer.extendedCost, expectedExtended, EPSILON)) {
      issues.push({
        code: "MISSING_COST_TIER",
        message: `Layer ${layer.layerKey} extendedCost ${layer.extendedCost} does not equal quantity * unitCost (${expectedExtended})`,
        objectType: "opening_inventory_layer",
        objectKey: layer.layerKey,
        expected: expectedExtended,
        actual: layer.extendedCost
      });
    }
    const list = layersByItem.get(layer.itemKey) ?? [];
    list.push(layer);
    layersByItem.set(layer.itemKey, list);
  }

  // Every stocked item must have at least one opening tier and unique (date, seq)
  for (const item of bundle.masterData.items) {
    const itemLayers = layersByItem.get(item.itemKey) ?? [];
    if (itemLayers.length === 0) {
      issues.push({
        code: "MISSING_COST_TIER",
        message: `Stocked item ${item.itemKey} (${item.valuationProfile}) has no opening cost tiers`,
        objectType: "item",
        objectKey: item.itemKey
      });
      continue;
    }
    const seenDateSeq = new Set<string>();
    for (const layer of itemLayers) {
      const slot = `${layer.acquisitionDate}#${layer.intraDaySequence}`;
      if (seenDateSeq.has(slot)) {
        issues.push({
          code: "MISSING_COST_TIER",
          message: `Ambiguous same-day cost tier order for item ${item.itemKey} on ${slot}`,
          objectType: "opening_inventory_layer",
          objectKey: layer.layerKey
        });
      }
      seenDateSeq.add(slot);
    }
  }

  // Inventory GL accounts vs sum of opening layers
  for (const acctKey of [
    "inventory_raw_materials",
    "inventory_finished_goods"
  ] as const) {
    const glVal = round(glBalances.get(acctKey) ?? 0);
    const layerVal = sumAtScale(
      bundle.openingInventoryLayers
        .filter((l) => l.inventoryAccountKey === acctKey)
        .map((l) => l.extendedCost),
      currencyScale
    );
    if (!equals(glVal, layerVal, MIGRATION_CLEARING_TOLERANCE)) {
      issues.push({
        code: "MISSING_COST_TIER",
        message: `Inventory account ${acctKey} GL balance (${glVal}) does not match opening cost layers total (${layerVal})`,
        objectType: "account",
        objectKey: acctKey,
        expected: glVal,
        actual: layerVal
      });
    }
  }

  // 7. Bank register tie-outs via Carbon's validateBankOpeningTieOut
  // Every bank/cash GL account with exposure (and every register, including
  // registers with zero outstanding items) must validate cleanly!
  const bankTieOuts: BankOpeningTieOutResult[] = [];
  const coveredBankAccounts = new Set<CanonicalAccountKey>();
  for (const reg of bundle.bankRegisters) {
    coveredBankAccounts.add(reg.accountKey);
    const account = accountByKey.get(reg.accountKey);
    if (!account) {
      issues.push({
        code: "MISSING_BANK_EVIDENCE",
        message: `Bank register ${reg.registerKey} references unmapped GL account "${reg.accountKey}"`,
        objectType: "bank_register",
        objectKey: reg.registerKey
      });
      continue;
    }
    try {
      const bankArgs = toCarbonBankOpeningArgs(
        bundle,
        reg,
        account,
        glBalances
      );
      const tieOut = validateBankOpeningTieOut(bankArgs, currencyScale);
      bankTieOuts.push(tieOut);
      if (!tieOut.balanced) {
        issues.push({
          code: "MISSING_BANK_EVIDENCE",
          message: `Bank register ${reg.registerKey} (${reg.accountKey}) fails tie-out: statement ${tieOut.openingStatementBalance} + uncleared ${tieOut.unclearedTotal} = ${tieOut.impliedBookBalance}, GL = ${tieOut.glBookBalance} (variance ${tieOut.variance})`,
          objectType: "bank_register",
          objectKey: reg.registerKey,
          expected: tieOut.glBookBalance,
          actual: tieOut.impliedBookBalance
        });
      }
    } catch (error) {
      issues.push({
        code: "MISSING_BANK_EVIDENCE",
        message:
          error instanceof Error
            ? error.message
            : `Invalid bank opening evidence for ${reg.registerKey}`,
        objectType: "bank_register",
        objectKey: reg.registerKey
      });
    }
  }

  for (const account of bundle.chartOfAccounts) {
    if (
      (account.accountType === "Bank" || account.accountType === "Cash") &&
      !equals(glBalances.get(account.accountKey) ?? 0, 0, EPSILON) &&
      !coveredBankAccounts.has(account.accountKey)
    ) {
      issues.push({
        code: "MISSING_BANK_EVIDENCE",
        message: `Cash/Bank GL account ${account.accountKey} carries balance ${glBalances.get(account.accountKey)} with no bank register statement evidence`,
        objectType: "account",
        objectKey: account.accountKey,
        expected: glBalances.get(account.accountKey) ?? 0,
        actual: 0
      });
    }
  }

  // 8. Complete disposition accounting & explicit exclusion approvals
  const dispositionByObject = new Map<string, SourceDispositionRecord>();
  for (const record of bundle.dispositions) {
    dispositionByObject.set(
      `${record.sourceObjectType}:${record.sourceObjectId}`,
      record
    );
    if (record.disposition !== "imported") {
      if (
        !record.approval ||
        !record.approval.approvedBy.trim() ||
        !record.approval.approvedAt.trim() ||
        !record.approval.reason.trim()
      ) {
        issues.push({
          code: "UNAPPROVED_EXCLUSION",
          message: `Excluded source object ${record.sourceObjectType}:${record.sourceObjectId} (${record.disposition}) lacks explicit controller approval`,
          objectType: record.sourceObjectType,
          objectKey: record.sourceObjectId
        });
      }
    }
  }

  const verifyClassified = (
    objectType: SourceDispositionRecord["sourceObjectType"],
    sourceIds: readonly string[]
  ) => {
    for (const sourceId of sourceIds) {
      if (!dispositionByObject.has(`${objectType}:${sourceId}`)) {
        issues.push({
          code: "UNCLASSIFIED_SOURCE_OBJECT",
          message: `Source object ${objectType}:${sourceId} is missing from the disposition register`,
          objectType,
          objectKey: sourceId
        });
      }
    }
  };
  verifyClassified(
    "account",
    bundle.chartOfAccounts.map((a) => a.sourceAccountId)
  );
  verifyClassified(
    "dimension",
    bundle.dimensions.flatMap((d) => d.values.map((v) => v.sourceValueCode))
  );
  verifyClassified(
    "customer",
    bundle.masterData.customers.map((c) => c.sourceCustomerId)
  );
  verifyClassified(
    "supplier",
    bundle.masterData.suppliers.map((s) => s.sourceSupplierId)
  );
  verifyClassified(
    "location",
    bundle.masterData.locations.map((l) => l.sourceLocationId)
  );
  verifyClassified(
    "storage_unit",
    bundle.masterData.storageUnits.map((u) => u.sourceStorageUnitId)
  );
  verifyClassified(
    "tax_code",
    bundle.masterData.taxCodes.map((t) => t.sourceTaxCodeId)
  );
  verifyClassified(
    "payment_term",
    bundle.masterData.paymentTerms.map((p) => p.sourcePaymentTermId)
  );
  verifyClassified(
    "item",
    bundle.masterData.items.map((i) => i.sourceItemId)
  );
  verifyClassified(
    "historical_journal",
    bundle.historicalJournals.map((j) => j.sourceJournalId)
  );
  verifyClassified(
    "open_receivable",
    bundle.openReceivables.map((r) => r.sourceDocumentId)
  );
  verifyClassified(
    "open_payable",
    bundle.openPayables.map((p) => p.sourceDocumentId)
  );
  verifyClassified(
    "partial_settlement",
    bundle.partialSettlements.map((s) => s.sourceSettlementId)
  );
  verifyClassified(
    "opening_inventory_layer",
    bundle.openingInventoryLayers.map((l) => l.sourceLayerId)
  );
  verifyClassified(
    "open_wip_job",
    bundle.openWipJobs.map((w) => w.sourceJobId)
  );
  verifyClassified(
    "open_purchase_receipt",
    bundle.openPurchaseReceipts.map((r) => r.sourceReceiptId)
  );
  verifyClassified(
    "opening_fixed_asset",
    bundle.openingFixedAssets.map((f) => f.sourceAssetId)
  );
  verifyClassified(
    "bank_register",
    bundle.bankRegisters.map((b) => b.sourceRegisterId)
  );
  verifyClassified(
    "uncleared_bank_item",
    bundle.bankRegisters.flatMap((b) =>
      b.unclearedItems.map((item) => item.sourceItemId)
    )
  );
  verifyClassified(
    "attachment",
    bundle.attachments.map((a) => a.sourceAttachmentId)
  );

  // 9. Per-account control tie-out & Carbon Migration Clearing check
  // Every control account must independently reconcile to zero (catching M1
  // offsetting +$100 / -$100 discrepancies!) AND total Migration Clearing must
  // equal zero.
  const trialBalanceLines = toCarbonTrialBalanceLines(bundle, {
    foldIncomeStatementToRetainedEarnings: true
  });
  const openItems = toCarbonOpenItems(bundle);
  const controlIds = new Set<string>(
    bundle.chartOfAccounts
      .filter((acct) => acct.isControlAccount)
      .map((acct) => acct.accountKey)
  );
  const clearingAccountKey =
    bundle.accountDefaults.migrationClearingAccount ?? "migration_clearing";
  const clearingMeta = accountByKey.get(clearingAccountKey);
  const clearingAccount: MigrationClearingAccount = {
    accountId: clearingAccountKey,
    accountClass: clearingMeta?.accountClass ?? MIGRATION_CLEARING_ACCOUNT_CLASS
  };

  const clearing = migrationClearingByAccount(
    openItems,
    trialBalanceLines,
    controlIds
  );

  for (const row of clearing.rows) {
    if (!isMigrationClearingZero(row.difference)) {
      issues.push({
        code: "MIGRATION_CLEARING_NONZERO",
        message: `Control account ${row.accountId} disagrees with open subledgers (GL=${row.trialBalance}, subledger=${row.carbon}, diff=${row.difference})`,
        objectType: "control_account",
        objectKey: row.accountId,
        expected: row.trialBalance,
        actual: row.carbon
      });
    }
  }
  if (!isMigrationClearingZero(clearing.total)) {
    issues.push({
      code: "MIGRATION_CLEARING_NONZERO",
      message: `Migration Clearing net total is ${clearing.total} (must be 0.00)`,
      objectType: "migration_clearing",
      objectKey: clearingAccountKey,
      expected: 0,
      actual: clearing.total
    });
  }

  let openingJournalLines: OpeningJournalLine[] = [];
  if (issues.length === 0) {
    openingJournalLines = buildOpeningJournalLines(
      openItems,
      trialBalanceLines,
      controlIds,
      clearingAccount
    );
  }

  const periodRollforwards = computePeriodRollforwards(bundle);

  return {
    valid: issues.length === 0,
    issues,
    migrationClearing: clearing,
    bankTieOuts,
    openingJournalLines,
    periodRollforwards
  };
}

/**
 * Compute opening + debits - credits = closing per (period, account) across
 * every canonical monthly period from historyStartDate through asOfDate.
 */
export function computePeriodRollforwards(
  bundle: CanonicalMigrationBundle
): PeriodAccountRollforward[] {
  const periods = enumerateMonthlyPeriods(
    bundle.manifest.historyStartDate,
    bundle.manifest.asOfDate
  );
  const running = new Map<CanonicalAccountKey, number>();
  for (const account of bundle.chartOfAccounts) {
    running.set(account.accountKey, 0);
  }

  // Seed anchor journal(s) prior to historyStartDate
  for (const journal of bundle.historicalJournals) {
    if (journal.journalType !== "anchor") continue;
    for (const line of journal.lines) {
      running.set(
        line.accountKey,
        round((running.get(line.accountKey) ?? 0) + line.debitSignedAmount)
      );
    }
  }

  const rollforwards: PeriodAccountRollforward[] = [];
  for (const period of periods) {
    const periodJournals = bundle.historicalJournals.filter(
      (journal) =>
        journal.journalType !== "anchor" && journal.canonicalPeriod === period
    );
    const debitByAcct = new Map<CanonicalAccountKey, number>();
    const creditByAcct = new Map<CanonicalAccountKey, number>();
    for (const journal of periodJournals) {
      for (const line of journal.lines) {
        debitByAcct.set(
          line.accountKey,
          round((debitByAcct.get(line.accountKey) ?? 0) + line.debit)
        );
        creditByAcct.set(
          line.accountKey,
          round((creditByAcct.get(line.accountKey) ?? 0) + line.credit)
        );
      }
    }

    for (const account of bundle.chartOfAccounts) {
      const openingBalance = round(running.get(account.accountKey) ?? 0);
      const debitActivity = round(debitByAcct.get(account.accountKey) ?? 0);
      const creditActivity = round(creditByAcct.get(account.accountKey) ?? 0);
      const netMovement = round(debitActivity - creditActivity);
      const closingBalance = round(openingBalance + netMovement);
      running.set(account.accountKey, closingBalance);
      rollforwards.push({
        period,
        accountKey: account.accountKey,
        openingBalance: openingBalance === 0 ? 0 : openingBalance,
        debitActivity: debitActivity === 0 ? 0 : debitActivity,
        creditActivity: creditActivity === 0 ? 0 : creditActivity,
        netMovement: netMovement === 0 ? 0 : netMovement,
        closingBalance: closingBalance === 0 ? 0 : closingBalance
      });
    }
  }

  return rollforwards;
}

// ---------------------------------------------------------------------------
// Source-Independent Economic Equivalence Projection
// ---------------------------------------------------------------------------

export type ProjectedInventoryTierSequence = {
  itemKey: string;
  valuationProfile: ItemValuationProfile;
  costingMethod: "FIFO" | "LIFO" | "Standard";
  trackingType: "None" | "Serial";
  tiers: {
    layerKey: string;
    acquisitionDate: string;
    intraDaySequence: number;
    quantity: number;
    unitCost: number;
    extendedCost: number;
    serialNumber: string | null;
    locationKey: string;
    storageUnitKey: string;
  }[];
  totalQuantity: number;
  totalValue: number;
  nextIssueSampleQuantity: number;
  nextIssueTargetSerial: string | null;
  nextIssueCost: number;
};

export type CanonicalEconomicProjection = {
  anchorBalances: Record<string, number>;
  periodAccountRollforwards: PeriodAccountRollforward[];
  periodDimensionMovements: {
    period: string;
    accountKey: CanonicalAccountKey;
    dimensionKey: string;
    valueKey: string;
    debitSignedAmount: number;
  }[];
  closingBalancesByAccount: Record<string, number>;
  fiscalYearNetIncome: Record<string, number>;
  virtualClosedEquity: {
    commonStock: number;
    retainedEarnings: number;
    currentFiscalYearNetIncome: number;
    totalEquity: number;
  };
  inventoryTiers: ProjectedInventoryTierSequence[];
  arAging: {
    documentKey: string;
    documentNumber: string;
    partyKey: string;
    documentType: OpenSubledgerDocumentType;
    dueDate: string;
    agingBucket: AgingBucket;
    originalAmount: number;
    settledBeforeCutover: number;
    openAmount: number;
    debitSignedOpenAmount: number;
  }[];
  apAging: {
    documentKey: string;
    documentNumber: string;
    partyKey: string;
    documentType: OpenSubledgerDocumentType;
    dueDate: string;
    agingBucket: AgingBucket;
    originalAmount: number;
    settledBeforeCutover: number;
    openAmount: number;
    debitSignedOpenAmount: number;
  }[];
  partialSettlementLinks: {
    settlementKey: string;
    partyType: "Customer" | "Supplier";
    partyKey: string;
    targetDocumentKey: string;
    settlementDate: string;
    appliedAmount: number;
    paymentReference: string;
  }[];
  wipJobs: {
    jobKey: string;
    jobNumber: string;
    itemKey: string;
    totalWipBalance: number;
    materialCost: number;
    laborCost: number;
    overheadCost: number;
    outsideProcessingCost: number;
  }[];
  grniReceipts: {
    receiptKey: string;
    purchaseOrderNumber: string;
    receiptNumber: string;
    supplierKey: string;
    itemKey: string;
    receivedAmount: number;
    invoicedAmountBeforeCutover: number;
    openGrniAmount: number;
  }[];
  fixedAssets: {
    assetKey: string;
    assetNumber: string;
    acquisitionDate: string;
    acquisitionCost: number;
    accumulatedDepreciation: number;
    netBookValue: number;
  }[];
  bankOpenings: {
    registerKey: string;
    accountKey: CanonicalAccountKey;
    openingStatementDate: string;
    openingStatementBalance: number;
    unclearedTotal: number;
    impliedBookBalance: number;
    unclearedItems: {
      itemKey: string;
      transactionDate: string;
      amount: number;
      checkNumber: string | null;
      reference: string | null;
    }[];
  }[];
  controlSummary: {
    openArNet: number;
    customerDeposits: number;
    openApNet: number;
    supplierPrepayments: number;
    rawMaterialsInventory: number;
    finishedGoodsInventory: number;
    wipTotal: number;
    grniTotal: number;
    fixedAssetCost: number;
    accumulatedDepreciation: number;
    bankBookCashTotal: number;
    migrationClearingTotal: number;
  };
};

/**
 * Project a normalized bundle into its pure source-independent economic facts
 * (stripping source IDs, source period labels, and source account numbers)
 * so two adapters can be asserted strictly identical with `toEqual`.
 */
export function projectEconomicEquivalence(
  bundle: CanonicalMigrationBundle
): CanonicalEconomicProjection {
  const accountByKey = new Map(
    bundle.chartOfAccounts.map((acct) => [acct.accountKey, acct])
  );
  const glBalances = computeCumulativeGlBalances(bundle);

  // Anchor balances
  const anchorBalances: Record<string, number> = {};
  for (const journal of bundle.historicalJournals) {
    if (journal.journalType !== "anchor") continue;
    for (const line of journal.lines) {
      anchorBalances[line.accountKey] = round(
        (anchorBalances[line.accountKey] ?? 0) + line.debitSignedAmount
      );
    }
  }

  // Period + dimension movements
  const dimMap = new Map<string, number>();
  for (const journal of bundle.historicalJournals) {
    if (journal.journalType === "anchor") continue;
    for (const line of journal.lines) {
      for (const tag of line.dimensions) {
        const composite = `${journal.canonicalPeriod}|${line.accountKey}|${tag.dimensionKey}|${tag.valueKey}`;
        dimMap.set(
          composite,
          round((dimMap.get(composite) ?? 0) + line.debitSignedAmount)
        );
      }
    }
  }
  const periodDimensionMovements = [...dimMap.entries()]
    .map(([composite, amount]) => {
      const [period, accountKey, dimensionKey, valueKey] = composite.split("|");
      return {
        period: period!,
        accountKey: accountKey as CanonicalAccountKey,
        dimensionKey: dimensionKey!,
        valueKey: valueKey!,
        debitSignedAmount: amount === 0 ? 0 : amount
      };
    })
    .sort(
      (a, b) =>
        a.period.localeCompare(b.period) ||
        a.accountKey.localeCompare(b.accountKey) ||
        a.dimensionKey.localeCompare(b.dimensionKey) ||
        a.valueKey.localeCompare(b.valueKey)
    );

  // Fiscal year net income (positive = profit = credit-excess on Income Statement)
  const fyNetIncomeMap = new Map<string, number>();
  for (const journal of bundle.historicalJournals) {
    if (journal.journalType === "anchor") continue;
    const fy = `FY${parseDate(journal.postingDate).year}`;
    for (const line of journal.lines) {
      const acct = accountByKey.get(line.accountKey);
      if (acct?.incomeBalance !== "Income Statement") continue;
      fyNetIncomeMap.set(
        fy,
        round((fyNetIncomeMap.get(fy) ?? 0) - line.debitSignedAmount)
      );
    }
  }
  const fiscalYearNetIncome = Object.fromEntries(
    [...fyNetIncomeMap.entries()].sort(([a], [b]) => a.localeCompare(b))
  );

  const asOfYear = parseDate(bundle.manifest.asOfDate).year;
  const anchorRetainedEarnings = round(
    -(anchorBalances.retained_earnings ?? 0)
  );
  let priorFyProfit = 0;
  for (const [fy, profit] of Object.entries(fiscalYearNetIncome)) {
    const year = Number.parseInt(fy.slice(2), 10);
    if (year < asOfYear) priorFyProfit = round(priorFyProfit + profit);
  }
  const currentFyProfit = round(fiscalYearNetIncome[`FY${asOfYear}`] ?? 0);
  const commonStock = round(-(glBalances.get("common_stock") ?? 0));
  const virtualRetainedEarnings = round(anchorRetainedEarnings + priorFyProfit);

  // Inventory tier sequences + next-issue cost via Carbon's relieveLayers
  const inventoryTiers: ProjectedInventoryTierSequence[] =
    bundle.masterData.items.map((item) => {
      const itemLayers = bundle.openingInventoryLayers
        .filter((layer) => layer.itemKey === item.itemKey)
        .sort(
          (a, b) =>
            a.acquisitionDate.localeCompare(b.acquisitionDate) ||
            a.intraDaySequence - b.intraDaySequence ||
            a.layerKey.localeCompare(b.layerKey)
        );
      const reliefLayers: ReliefLayer[] = itemLayers.map((layer) => ({
        id: layer.layerKey,
        postingDate: layer.acquisitionDate,
        quantity: layer.quantity,
        cost: layer.extendedCost,
        remainingQuantity: layer.quantity,
        trackedEntityId: layer.serialNumber,
        children: []
      }));

      let sampleQty = 10;
      let targetSerial: string | null = null;
      let nextIssueCost = 0;
      if (item.valuationProfile === "FIFO") {
        sampleQty = 120;
        const relief = relieveLayers(
          reliefLayers,
          "FIFO" as CostingMethod,
          { quantity: sampleQty, trackedEntityIds: [] },
          0
        );
        nextIssueCost = round(relief.totalCost);
      } else if (item.valuationProfile === "LIFO") {
        sampleQty = 40;
        const relief = relieveLayers(
          reliefLayers,
          "LIFO" as CostingMethod,
          { quantity: sampleQty, trackedEntityIds: [] },
          0
        );
        nextIssueCost = round(relief.totalCost);
      } else if (item.valuationProfile === "Serial") {
        sampleQty = 1;
        targetSerial = "SN-2026-0002";
        const relief = relieveLayers(
          reliefLayers,
          "FIFO" as CostingMethod,
          { quantity: sampleQty, trackedEntityIds: [targetSerial] },
          0
        );
        nextIssueCost = round(relief.totalCost);
      } else {
        sampleQty = 10;
        nextIssueCost = round(sampleQty * (item.standardCost ?? 0));
      }

      return {
        itemKey: item.itemKey,
        valuationProfile: item.valuationProfile,
        costingMethod: item.costingMethod,
        trackingType: item.trackingType,
        tiers: itemLayers.map((layer) => ({
          layerKey: layer.layerKey,
          acquisitionDate: layer.acquisitionDate,
          intraDaySequence: layer.intraDaySequence,
          quantity: layer.quantity,
          unitCost: layer.unitCost,
          extendedCost: layer.extendedCost,
          serialNumber: layer.serialNumber,
          locationKey: layer.locationKey,
          storageUnitKey: layer.storageUnitKey
        })),
        totalQuantity: sumAtScale(
          itemLayers.map((layer) => layer.quantity),
          SCALE
        ),
        totalValue: sumAtScale(
          itemLayers.map((layer) => layer.extendedCost),
          SCALE
        ),
        nextIssueSampleQuantity: sampleQty,
        nextIssueTargetSerial: targetSerial,
        nextIssueCost
      };
    });

  const validation = validateCanonicalMigrationBundle(bundle);
  const bankOpenings = bundle.bankRegisters.map((reg) => {
    const unclearedTotal = sumAtScale(
      reg.unclearedItems.map((item) => item.amount),
      bundle.manifest.currencyDecimalPlaces
    );
    return {
      registerKey: reg.registerKey,
      accountKey: reg.accountKey,
      openingStatementDate: reg.openingStatementDate,
      openingStatementBalance: reg.openingStatementBalance,
      unclearedTotal,
      impliedBookBalance: round(reg.openingStatementBalance + unclearedTotal),
      unclearedItems: reg.unclearedItems.map((item) => ({
        itemKey: item.itemKey,
        transactionDate: item.transactionDate,
        amount: item.amount,
        checkNumber: item.checkNumber,
        reference: item.reference
      }))
    };
  });

  const closingBalancesByAccount: Record<string, number> = {};
  for (const [acctKey, signed] of [...glBalances.entries()].sort(([a], [b]) =>
    a.localeCompare(b)
  )) {
    closingBalancesByAccount[acctKey] = signed === 0 ? 0 : round(signed);
  }

  return {
    anchorBalances,
    periodAccountRollforwards: validation.periodRollforwards,
    periodDimensionMovements,
    closingBalancesByAccount,
    fiscalYearNetIncome,
    virtualClosedEquity: {
      commonStock,
      retainedEarnings: virtualRetainedEarnings,
      currentFiscalYearNetIncome: currentFyProfit,
      totalEquity: round(
        commonStock + virtualRetainedEarnings + currentFyProfit
      )
    },
    inventoryTiers,
    arAging: bundle.openReceivables.map((doc) => ({
      documentKey: doc.documentKey,
      documentNumber: doc.documentNumber,
      partyKey: doc.partyKey,
      documentType: doc.documentType,
      dueDate: doc.dueDate,
      agingBucket: doc.agingBucket,
      originalAmount: doc.originalAmount,
      settledBeforeCutover: doc.settledBeforeCutover,
      openAmount: doc.openAmount,
      debitSignedOpenAmount: doc.debitSignedOpenAmount
    })),
    apAging: bundle.openPayables.map((doc) => ({
      documentKey: doc.documentKey,
      documentNumber: doc.documentNumber,
      partyKey: doc.partyKey,
      documentType: doc.documentType,
      dueDate: doc.dueDate,
      agingBucket: doc.agingBucket,
      originalAmount: doc.originalAmount,
      settledBeforeCutover: doc.settledBeforeCutover,
      openAmount: doc.openAmount,
      debitSignedOpenAmount: doc.debitSignedOpenAmount
    })),
    partialSettlementLinks: bundle.partialSettlements.map((s) => ({
      settlementKey: s.settlementKey,
      partyType: s.partyType,
      partyKey: s.partyKey,
      targetDocumentKey: s.targetDocumentKey,
      settlementDate: s.settlementDate,
      appliedAmount: s.appliedAmount,
      paymentReference: s.paymentReference
    })),
    wipJobs: bundle.openWipJobs.map((job) => ({
      jobKey: job.jobKey,
      jobNumber: job.jobNumber,
      itemKey: job.itemKey,
      totalWipBalance: job.totalWipBalance,
      materialCost: job.materialCost,
      laborCost: job.laborCost,
      overheadCost: job.overheadCost,
      outsideProcessingCost: job.outsideProcessingCost
    })),
    grniReceipts: bundle.openPurchaseReceipts.map((rec) => ({
      receiptKey: rec.receiptKey,
      purchaseOrderNumber: rec.purchaseOrderNumber,
      receiptNumber: rec.receiptNumber,
      supplierKey: rec.supplierKey,
      itemKey: rec.itemKey,
      receivedAmount: rec.receivedAmount,
      invoicedAmountBeforeCutover: rec.invoicedAmountBeforeCutover,
      openGrniAmount: rec.openGrniAmount
    })),
    fixedAssets: bundle.openingFixedAssets.map((asset) => ({
      assetKey: asset.assetKey,
      assetNumber: asset.assetNumber,
      acquisitionDate: asset.acquisitionDate,
      acquisitionCost: asset.acquisitionCost,
      accumulatedDepreciation: asset.accumulatedDepreciation,
      netBookValue: asset.netBookValue
    })),
    bankOpenings,
    controlSummary: {
      openArNet: sumAtScale(
        bundle.openReceivables
          .filter((d) => d.accountKey === "accounts_receivable")
          .map((d) => d.debitSignedOpenAmount),
        SCALE
      ),
      customerDeposits: sumAtScale(
        bundle.openReceivables
          .filter((d) => d.accountKey === "customer_deposits")
          .map((d) => d.openAmount),
        SCALE
      ),
      openApNet: sumAtScale(
        bundle.openPayables
          .filter((d) => d.accountKey === "accounts_payable")
          .map((d) => -d.debitSignedOpenAmount),
        SCALE
      ),
      supplierPrepayments: sumAtScale(
        bundle.openPayables
          .filter((d) => d.accountKey === "supplier_prepayments")
          .map((d) => d.openAmount),
        SCALE
      ),
      rawMaterialsInventory: sumAtScale(
        bundle.openingInventoryLayers
          .filter((l) => l.inventoryAccountKey === "inventory_raw_materials")
          .map((l) => l.extendedCost),
        SCALE
      ),
      finishedGoodsInventory: sumAtScale(
        bundle.openingInventoryLayers
          .filter((l) => l.inventoryAccountKey === "inventory_finished_goods")
          .map((l) => l.extendedCost),
        SCALE
      ),
      wipTotal: sumAtScale(
        bundle.openWipJobs.map((j) => j.totalWipBalance),
        SCALE
      ),
      grniTotal: sumAtScale(
        bundle.openPurchaseReceipts.map((r) => r.openGrniAmount),
        SCALE
      ),
      fixedAssetCost: sumAtScale(
        bundle.openingFixedAssets.map((f) => f.acquisitionCost),
        SCALE
      ),
      accumulatedDepreciation: sumAtScale(
        bundle.openingFixedAssets.map((f) => f.accumulatedDepreciation),
        SCALE
      ),
      bankBookCashTotal: sumAtScale(
        bankOpenings.map((b) => b.impliedBookBalance),
        SCALE
      ),
      migrationClearingTotal: validation.migrationClearing?.total ?? Number.NaN
    }
  };
}

// ---------------------------------------------------------------------------
// Independent Extraction & Payload Byte/Count Measurement Helpers
// ---------------------------------------------------------------------------

export type MigrationFamilyName =
  | "chartOfAccounts"
  | "masterData"
  | "historicalJournals"
  | "openReceivables"
  | "openPayables"
  | "openingInventoryLayers"
  | "openWipJobs"
  | "openPurchaseReceipts"
  | "openingFixedAssets"
  | "bankOpeningItems"
  | "attachments";

export type FamilyPayloadMeasurement = {
  family: MigrationFamilyName;
  recordCount: number;
  payloadBytes: number;
  maxRowsPerBatch: number;
  batchCount: number;
  batchByteSizes: number[];
  largestBatchBytes: number;
  exceedsMaxBatchBytes: boolean;
};

export type BundlePayloadMeasurement = {
  sourceSystem: string;
  snapshotId: string;
  /** Measured purely offline, independent from HTTP/DB write timing. */
  measurementPhase: "offline_extraction_and_staging_plan";
  extractionDurationMs: number;
  totalRecordCount: number;
  totalPayloadBytes: number;
  totalBatchCount: number;
  maxBatchBytesLimit: number;
  largestBatchBytes: number;
  oversizedFamilies: MigrationFamilyName[];
  families: FamilyPayloadMeasurement[];
};

const DEFAULT_FAMILY_ROW_LIMITS: Record<MigrationFamilyName, number> = {
  chartOfAccounts: 500,
  masterData: 500,
  historicalJournals: 500,
  openReceivables: 200,
  openPayables: 200,
  openingInventoryLayers: 500,
  openWipJobs: 200,
  openPurchaseReceipts: 200,
  openingFixedAssets: 500,
  bankOpeningItems: 500,
  attachments: 100
};

/** Default request body cap (1 MiB) for offline batch-size planning. */
export const DEFAULT_MAX_BATCH_BYTES = 1_048_576;

function utf8ByteLength(payload: unknown): number {
  return Buffer.byteLength(JSON.stringify(payload), "utf8");
}

function measureFamily(
  family: MigrationFamilyName,
  rows: readonly unknown[],
  maxRowsPerBatch: number,
  maxBatchBytes: number
): FamilyPayloadMeasurement {
  const safeMaxRows = Math.max(1, round(maxRowsPerBatch, 0, RoundingMode.Down));
  const recordCount = rows.length;
  const payloadBytes = utf8ByteLength(rows);
  const batchByteSizes: number[] = [];

  for (let offset = 0; offset < recordCount; offset += safeMaxRows) {
    const chunk = rows.slice(offset, offset + safeMaxRows);
    batchByteSizes.push(utf8ByteLength(chunk));
  }

  const largestBatchBytes = batchByteSizes.reduce(
    (max, size) => (size > max ? size : max),
    0
  );

  return {
    family,
    recordCount,
    payloadBytes,
    maxRowsPerBatch: safeMaxRows,
    batchCount: batchByteSizes.length,
    batchByteSizes,
    largestBatchBytes,
    exceedsMaxBatchBytes: largestBatchBytes > maxBatchBytes
  };
}

/**
 * Measure canonical migration payload byte sizes, record counts, and batch
 * chunking completely independently from HTTP transport or DB writes.
 */
export function measureBundlePayloads(
  bundle: CanonicalMigrationBundle,
  options: {
    familyRowLimits?: Partial<Record<MigrationFamilyName, number>>;
    maxBatchBytes?: number;
    extractionDurationMs?: number;
  } = {}
): BundlePayloadMeasurement {
  const maxBatchBytes = Math.max(
    1,
    round(
      options.maxBatchBytes ?? DEFAULT_MAX_BATCH_BYTES,
      0,
      RoundingMode.Down
    )
  );
  const rowLimits = {
    ...DEFAULT_FAMILY_ROW_LIMITS,
    ...options.familyRowLimits
  };

  const masterDataRows: unknown[] = [
    ...bundle.dimensions,
    ...bundle.masterData.customers,
    ...bundle.masterData.suppliers,
    ...bundle.masterData.locations,
    ...bundle.masterData.storageUnits,
    ...bundle.masterData.taxCodes,
    ...bundle.masterData.paymentTerms,
    ...bundle.masterData.items
  ];
  const bankOpeningRows: unknown[] = bundle.bankRegisters.map((reg) => ({
    registerKey: reg.registerKey,
    accountKey: reg.accountKey,
    openingStatementDate: reg.openingStatementDate,
    openingStatementBalance: reg.openingStatementBalance,
    unclearedItems: reg.unclearedItems
  }));

  const families: FamilyPayloadMeasurement[] = [
    measureFamily(
      "chartOfAccounts",
      bundle.chartOfAccounts,
      rowLimits.chartOfAccounts,
      maxBatchBytes
    ),
    measureFamily(
      "masterData",
      masterDataRows,
      rowLimits.masterData,
      maxBatchBytes
    ),
    measureFamily(
      "historicalJournals",
      bundle.historicalJournals,
      rowLimits.historicalJournals,
      maxBatchBytes
    ),
    measureFamily(
      "openReceivables",
      bundle.openReceivables,
      rowLimits.openReceivables,
      maxBatchBytes
    ),
    measureFamily(
      "openPayables",
      bundle.openPayables,
      rowLimits.openPayables,
      maxBatchBytes
    ),
    measureFamily(
      "openingInventoryLayers",
      bundle.openingInventoryLayers,
      rowLimits.openingInventoryLayers,
      maxBatchBytes
    ),
    measureFamily(
      "openWipJobs",
      bundle.openWipJobs,
      rowLimits.openWipJobs,
      maxBatchBytes
    ),
    measureFamily(
      "openPurchaseReceipts",
      bundle.openPurchaseReceipts,
      rowLimits.openPurchaseReceipts,
      maxBatchBytes
    ),
    measureFamily(
      "openingFixedAssets",
      bundle.openingFixedAssets,
      rowLimits.openingFixedAssets,
      maxBatchBytes
    ),
    measureFamily(
      "bankOpeningItems",
      bankOpeningRows,
      rowLimits.bankOpeningItems,
      maxBatchBytes
    ),
    measureFamily(
      "attachments",
      bundle.attachments,
      rowLimits.attachments,
      maxBatchBytes
    )
  ];

  const totalRecordCount = families.reduce(
    (sum, item) => sum + item.recordCount,
    0
  );
  const totalPayloadBytes = families.reduce(
    (sum, item) => sum + item.payloadBytes,
    0
  );
  const totalBatchCount = families.reduce(
    (sum, item) => sum + item.batchCount,
    0
  );
  const largestBatchBytes = families.reduce(
    (max, item) =>
      item.largestBatchBytes > max ? item.largestBatchBytes : max,
    0
  );
  const oversizedFamilies = families
    .filter((item) => item.exceedsMaxBatchBytes)
    .map((item) => item.family);

  return {
    sourceSystem: bundle.manifest.sourceSystem,
    snapshotId: bundle.manifest.snapshotId,
    measurementPhase: "offline_extraction_and_staging_plan",
    extractionDurationMs: round(options.extractionDurationMs ?? 0, SCALE),
    totalRecordCount,
    totalPayloadBytes,
    totalBatchCount,
    maxBatchBytesLimit: maxBatchBytes,
    largestBatchBytes,
    oversizedFamilies,
    families
  };
}

/**
 * Time an offline extraction + normalization step using a monotonic clock
 * (injectable for deterministic tests) and pair it with payload measurement.
 */
export function measureExtractionAndPayloads<TRaw>(
  extractAndNormalize: () => { raw: TRaw; bundle: CanonicalMigrationBundle },
  options: {
    nowMs?: () => number;
    familyRowLimits?: Partial<Record<MigrationFamilyName, number>>;
    maxBatchBytes?: number;
  } = {}
): {
  bundle: CanonicalMigrationBundle;
  rawPayloadBytes: number;
  measurement: BundlePayloadMeasurement;
} {
  const clock = options.nowMs ?? (() => performance.now());
  const startedMs = clock();
  const { raw, bundle } = extractAndNormalize();
  const elapsedMs = Math.max(0, clock() - startedMs);
  const rawPayloadBytes = utf8ByteLength(raw);
  const measurement = measureBundlePayloads(bundle, {
    familyRowLimits: options.familyRowLimits,
    maxBatchBytes: options.maxBatchBytes,
    extractionDurationMs: elapsedMs
  });
  return { bundle, rawPayloadBytes, measurement };
}
