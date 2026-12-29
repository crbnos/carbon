// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The prior system's trial balance and Migration Clearing: the Draft
// opening journal the wizard keeps, everything the opening journal is built
// from, and Migration Clearing per control account.

import { type Transaction, sql } from "kysely";
import { nanoid } from "nanoid";
import {
  applyCarbonToTrialBalance,
  collectControlAccountIds,
  type ControlAccountAssertion,
  countMonthlyPeriodsBetween,
  dayBeforeCutover,
  evaluateControlAccountAssertions,
  formatControlReconciliationError,
  type HistoricalAccountBalance,
  type HistoricalTrialBalanceMismatch,
  historicalEndingToTrialBalanceLines,
  historicalMigrationClearingByAccount,
  isIgnorableOpenItem,
  type MigrationClearingAccount,
  type MigrationClearingRow,
  migrationClearingByAccount,
  type OpenItem,
  type TrialBalanceLine,
  validateHistoricalTrialBalanceAssertion
} from "../accounting-cutover";
import { type KyselyDatabase, withTransaction } from "../client";
import { configuredDefaultAccount } from "../journal-posting-status";
import { toJson } from "../json";
import { debitSigned, isAccountClass } from "../ledger";
import { equals, round, SCALE } from "../precision";
import { getNextSequence } from "../sequence";
import type { Json } from "../types";
import { getCutoverFixedAssets } from "./fixed-assets";
import { inventoryFor, inventoryValueByAccount } from "./inventory";
import { type DraftItem, finishItems, openItemsFor } from "./open-items";
import {
  addTo,
  type CutoverArgs,
  type CutoverCompany,
  type CutoverDb,
  getAccounts,
  getCompany,
  loadCutoverContext,
  OPENING_BALANCE_SOURCE,
  refuseAfterCutover,
  requireClass
} from "./shared";

const OPENING_TRIAL_BALANCE_DESCRIPTION = "Opening trial balance";
const OPENING_TRIAL_BALANCE_META_KEY = "openingTrialBalanceAssertion";

export type FrozenTrialBalanceLine = {
  accountId: string;
  debit: number;
  credit: number;
};

export type AdoptedCarbonBridgeAdjustment = {
  accountId: string;
  sourceDebitSigned: number;
  carbonDebitSigned: number;
  difference: number;
};

export type AdoptedCarbonBridge = {
  appliedAt: string;
  appliedBy: string;
  reviewedBridge: boolean;
  bridgeNote: string | null;
  adjustments: AdoptedCarbonBridgeAdjustment[];
};

export type FrozenTrialBalanceAssertion = {
  cutoverDate: string;
  recordedAt: string;
  recordedBy: string;
  lines: FrozenTrialBalanceLine[];
  adoptedCarbonBridge: AdoptedCarbonBridge | null;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseFrozenAssertion(
  customFields: unknown
): FrozenTrialBalanceAssertion | null {
  if (!isRecord(customFields)) return null;
  const raw = customFields[OPENING_TRIAL_BALANCE_META_KEY];
  if (!isRecord(raw) || !Array.isArray(raw.lines)) return null;
  const lines: FrozenTrialBalanceLine[] = [];
  for (const entry of raw.lines) {
    if (
      !isRecord(entry) ||
      typeof entry.accountId !== "string" ||
      typeof entry.debit !== "number" ||
      typeof entry.credit !== "number" ||
      !Number.isFinite(entry.debit) ||
      !Number.isFinite(entry.credit)
    ) {
      return null;
    }
    lines.push({
      accountId: entry.accountId,
      debit: entry.debit,
      credit: entry.credit
    });
  }
  let adoptedCarbonBridge: AdoptedCarbonBridge | null = null;
  if (isRecord(raw.adoptedCarbonBridge)) {
    const bridge = raw.adoptedCarbonBridge;
    const rawAdjustments = Array.isArray(bridge.adjustments)
      ? bridge.adjustments
      : [];
    const adjustments: AdoptedCarbonBridgeAdjustment[] = [];
    for (const item of rawAdjustments) {
      if (
        isRecord(item) &&
        typeof item.accountId === "string" &&
        typeof item.sourceDebitSigned === "number" &&
        typeof item.carbonDebitSigned === "number" &&
        typeof item.difference === "number"
      ) {
        adjustments.push({
          accountId: item.accountId,
          sourceDebitSigned: item.sourceDebitSigned,
          carbonDebitSigned: item.carbonDebitSigned,
          difference: item.difference
        });
      }
    }
    adoptedCarbonBridge = {
      appliedAt: typeof bridge.appliedAt === "string" ? bridge.appliedAt : "",
      appliedBy: typeof bridge.appliedBy === "string" ? bridge.appliedBy : "",
      reviewedBridge: bridge.reviewedBridge === true,
      bridgeNote:
        typeof bridge.bridgeNote === "string" ? bridge.bridgeNote : null,
      adjustments
    };
  }
  return {
    cutoverDate: typeof raw.cutoverDate === "string" ? raw.cutoverDate : "",
    recordedAt: typeof raw.recordedAt === "string" ? raw.recordedAt : "",
    recordedBy: typeof raw.recordedBy === "string" ? raw.recordedBy : "",
    lines,
    adoptedCarbonBridge
  };
}

function mergeOpeningTrialBalanceMeta(
  existingCustomFields: unknown,
  assertion: FrozenTrialBalanceAssertion
): Json {
  const base = isRecord(existingCustomFields) ? existingCustomFields : {};
  return toJson({
    ...base,
    [OPENING_TRIAL_BALANCE_META_KEY]: assertion
  });
}

async function getDraftOpeningJournal(db: CutoverDb, companyId: string) {
  return db
    .selectFrom("journal")
    .select(["id", "journalEntryId", "postingDate", "customFields"])
    .where("companyId", "=", companyId)
    .where("status", "=", "Draft")
    .where("sourceType", "=", OPENING_BALANCE_SOURCE)
    .orderBy("createdAt")
    .executeTakeFirst();
}

/**
 * The prior system's trial balance: the lines of the company's Draft
 * opening balance journal, as debit and credit per account.
 */
export async function getOpeningTrialBalance(
  db: CutoverDb,
  { companyId }: { companyId: string }
): Promise<{ journalId: string | null; lines: TrialBalanceLine[] }> {
  const { journalId, lines } = await openingTrialBalanceFor(
    db,
    await getCompany(db, companyId)
  );
  return { journalId, lines };
}

async function openingTrialBalanceFor(
  db: CutoverDb,
  company: CutoverCompany
): Promise<{
  journalId: string | null;
  lines: TrialBalanceLine[];
  frozenSourceLines: TrialBalanceLine[];
  hasFrozenSource: boolean;
  adoptedCarbonBridge: AdoptedCarbonBridge | null;
  openingTrialBalanceMeta: FrozenTrialBalanceAssertion | null;
}> {
  const companyId = company.id;
  const journal = await getDraftOpeningJournal(db, companyId);
  if (!journal) {
    return {
      journalId: null,
      lines: [],
      frozenSourceLines: [],
      hasFrozenSource: false,
      adoptedCarbonBridge: null,
      openingTrialBalanceMeta: null
    };
  }
  const rows = await db
    .selectFrom("journalLine")
    .select(["accountId", "amount"])
    .where("companyId", "=", companyId)
    .where("journalId", "=", journal.id)
    .execute();
  const parsedAssertion = parseFrozenAssertion(journal.customFields);
  const allAccountIds = [
    ...rows.map((row) => row.accountId).filter((id): id is string => !!id),
    ...(parsedAssertion?.lines.map((line) => line.accountId) ?? [])
  ];
  const accounts = await getAccounts(db, company.companyGroupId, allAccountIds);
  const debitByAccount = new Map<string, number>();
  for (const row of rows) {
    if (!row.accountId) continue;
    const accountClass = requireClass(accounts, row.accountId);
    addTo(
      debitByAccount,
      row.accountId,
      debitSigned(accountClass, Number(row.amount))
    );
  }
  const lines: TrialBalanceLine[] = [...debitByAccount].map(
    ([accountId, debitValue]) => ({
      accountId,
      accountClass: requireClass(accounts, accountId),
      debit: debitValue > 0 ? round(debitValue) : 0,
      credit: debitValue < 0 ? round(-debitValue) : 0
    })
  );
  if (parsedAssertion) {
    const frozenSourceLines: TrialBalanceLine[] = parsedAssertion.lines.map(
      (line) => ({
        accountId: line.accountId,
        accountClass: requireClass(accounts, line.accountId),
        debit: round(line.debit),
        credit: round(line.credit)
      })
    );
    return {
      journalId: journal.id,
      lines,
      frozenSourceLines,
      hasFrozenSource: frozenSourceLines.length > 0,
      adoptedCarbonBridge: parsedAssertion.adoptedCarbonBridge,
      openingTrialBalanceMeta: parsedAssertion
    };
  }
  return {
    journalId: journal.id,
    lines,
    frozenSourceLines: lines,
    hasFrozenSource: lines.length > 0,
    adoptedCarbonBridge: null,
    openingTrialBalanceMeta: null
  };
}

export type HistoricalGlSummary = {
  hasHistoricalGl: boolean;
  journalCount: number;
  earliestDate: string | null;
  latestDate: string | null;
  /** Inclusive calendar months spanning `[earliestDate, D - 1]`. */
  periodCount: number;
  /** Count of staged Historical journals illegally dated `>= cutoverDate`. */
  journalsOnOrAfterCutover: number;
  endingBalances: HistoricalAccountBalance[];
  /** Debit-signed imbalance across all staged Historical ending balances. */
  imbalance: number;
};

/**
 * Loads staged pre-cutover comparative `'Historical'` journals (`status =
 * 'Provisional'`, `sourceType = 'Historical'`) and their cumulative ending
 * balances per account through `D - 1`.
 */
export async function getHistoricalGlSummary(
  db: CutoverDb,
  args: CutoverArgs
): Promise<HistoricalGlSummary> {
  const company = await getCompany(db, args.companyId);
  return historicalGlSummaryFor(db, company, args.cutoverDate);
}

async function historicalGlSummaryFor(
  db: CutoverDb,
  company: CutoverCompany,
  cutoverDate: string
): Promise<HistoricalGlSummary> {
  const companyId = company.id;
  const stats = await db
    .selectFrom("journal")
    .select([
      sql<number>`count(*)::int`.as("journalCount"),
      sql<string | null>`min("postingDate")::text`.as("earliestDate"),
      sql<string | null>`max("postingDate")::text`.as("latestDate"),
      sql<number>`count(*) filter (where "postingDate" >= ${cutoverDate}::date)::int`.as(
        "journalsOnOrAfterCutover"
      )
    ])
    .where("companyId", "=", companyId)
    .where("status", "=", "Provisional")
    .where("sourceType", "=", "Historical")
    .executeTakeFirst();

  const journalCount = Number(stats?.journalCount ?? 0);
  if (journalCount === 0) {
    return {
      hasHistoricalGl: false,
      journalCount: 0,
      earliestDate: null,
      latestDate: null,
      periodCount: 0,
      journalsOnOrAfterCutover: 0,
      endingBalances: [],
      imbalance: 0
    };
  }

  const rows = await db
    .selectFrom("journalLine as line")
    .innerJoin("journal", (join) =>
      join
        .onRef("journal.id", "=", "line.journalId")
        .onRef("journal.companyId", "=", "line.companyId")
    )
    .select([
      "line.accountId",
      sql<number>`coalesce(sum("line"."amount"), 0)`.as("balance")
    ])
    .where("line.companyId", "=", companyId)
    .where("journal.status", "=", "Provisional")
    .where("journal.sourceType", "=", "Historical")
    .where("journal.postingDate", "<", cutoverDate)
    .where("line.accountId", "is not", null)
    .groupBy("line.accountId")
    .orderBy("line.accountId")
    .execute();

  const accountIds = rows
    .map((row) => row.accountId)
    .filter((id): id is string => Boolean(id));
  const accounts = await getAccounts(db, company.companyGroupId, accountIds);
  const endingBalances: HistoricalAccountBalance[] = [];
  let imbalanceRaw = 0;
  for (const row of rows) {
    if (!row.accountId) continue;
    const accountClass = requireClass(accounts, row.accountId);
    const balance = round(Number(row.balance ?? 0));
    endingBalances.push({
      accountId: row.accountId,
      accountClass,
      balance
    });
    imbalanceRaw += debitSigned(accountClass, balance);
  }
  const openingDate = dayBeforeCutover(cutoverDate);
  const earliestDate = stats?.earliestDate ?? null;
  const periodCount =
    earliestDate && earliestDate <= openingDate
      ? countMonthlyPeriodsBetween(earliestDate, openingDate)
      : 0;
  const imbalanceRounded = round(imbalanceRaw);

  return {
    hasHistoricalGl: true,
    journalCount,
    earliestDate,
    latestDate: stats?.latestDate ?? null,
    periodCount,
    journalsOnOrAfterCutover: Number(stats?.journalsOnOrAfterCutover ?? 0),
    endingBalances,
    imbalance: imbalanceRounded === 0 ? 0 : imbalanceRounded
  };
}

export type CutoverOpeningInputs = {
  /** Open items, inventory per account and fixed assets per class account. */
  items: OpenItem[];
  /**
   * Invoices open in Carbon that the user ignored on Migration Clearing. They
   * are not in `items`; the enable marks them Paid as of the day before the
   * cutover.
   */
  ignoredItems: OpenItem[];
  /** Open invoices Carbon settles on or after the cutover; never ignorable. */
  settledFromCutoverIds: Set<string>;
  trialBalance: TrialBalanceLine[];
  /**
   * Original source trial balance assertions preserved independently of
   * `applyCarbonToOpeningTrialBalance` (including explicit zero assertions).
   */
  frozenSourceTrialBalance: TrialBalanceLine[];
  hasFrozenSource: boolean;
  adoptedCarbonBridge: AdoptedCarbonBridge | null;
  openingTrialBalanceMeta: FrozenTrialBalanceAssertion | null;
  /** Staged comparative `'Historical'` GL summary through `D - 1`. */
  historicalGl: HistoricalGlSummary;
  /** Settlement precision (`currency.decimalPlaces`) of the company's base currency. */
  currencyDecimals: number;
  /** Accounts whose opening balance comes from Carbon, not the trial balance. */
  controlAccountIds: Set<string>;
  requiredReconciliationAccountIds: Set<string>;
  /** Readable labels (`number name` or `name`) for control accounts. */
  controlAccountLabels: Map<string, string>;
  migrationClearingAccountId: string | null;
  /**
   * The Migration Clearing default with its class, for
   * `buildOpeningJournalLines`; null while the default is empty or names an
   * account with no class.
   */
  migrationClearingAccount: MigrationClearingAccount | null;
};

/**
 * Everything the opening journal and Migration Clearing are built from. The
 * control accounts are the defaults that carry open items, every fixed asset
 * class's asset and accumulated depreciation accounts, every account an item
 * lands on, and any imported control mappings.
 */
export async function getCutoverOpeningInputs(
  db: CutoverDb,
  args: CutoverArgs
): Promise<CutoverOpeningInputs> {
  const context = await loadCutoverContext(db, args);
  const { companyId, company, defaults } = context;
  const [
    openItems,
    inventory,
    fixedAssets,
    classes,
    trialBalance,
    historicalGl,
    ignored,
    currencyRow,
    importedControlRows
  ] = await Promise.all([
    openItemsFor(db, context),
    inventoryFor(db, context),
    getCutoverFixedAssets(db, args),
    db
      .selectFrom("fixedAssetClass")
      .select(["assetAccountId", "accumulatedDepreciationAccountId"])
      .where("companyId", "=", companyId)
      .execute(),
    openingTrialBalanceFor(db, company),
    historicalGlSummaryFor(db, company, args.cutoverDate),
    getIgnoredInvoiceIds(db, companyId),
    company.baseCurrencyCode
      ? db
          .selectFrom("currency")
          .select("decimalPlaces")
          .where("companyGroupId", "=", company.companyGroupId)
          .where("code", "=", company.baseCurrencyCode)
          .executeTakeFirst()
      : Promise.resolve(undefined),
    db
      .selectFrom("externalIntegrationMapping")
      .select(["entityType", "entityId", "metadata"])
      .where("companyId", "=", companyId)
      .where("entityType", "in", ["account", "controlAccount"])
      .execute()
  ]);
  const settledFromCutoverIds = await getInvoicesSettledFromCutover(
    db,
    args,
    openItems.flatMap((item) =>
      item.documentType === "Invoice" && item.documentId
        ? [item.documentId]
        : []
    )
  );
  const isIgnored = (item: OpenItem) =>
    isIgnorableOpenItem(item, settledFromCutoverIds) &&
    ignored.has(item.documentId ?? "");
  const ignoredItems = openItems.filter(isIgnored);

  const costByAccount = new Map<string, number>();
  const depreciationByAccount = new Map<string, number>();
  for (const asset of fixedAssets) {
    addTo(costByAccount, asset.assetAccountId, asset.cost);
    addTo(
      depreciationByAccount,
      asset.accumulatedDepreciationAccountId,
      asset.accumulatedDepreciation
    );
  }
  const drafts: DraftItem[] = [
    // Inventory per account, valued as the opening journal values it.
    ...inventoryValueByAccount(inventory).map(
      ({ accountId, value }): DraftItem => ({
        openItemType: "Inventory",
        accountId,
        basis: "debit",
        original: value,
        settled: 0,
        documentType: null,
        documentId: null,
        documentLineReference: null,
        description: "Inventory"
      })
    ),
    ...[...costByAccount].map(([accountId, value]): DraftItem => ({
      openItemType: "Fixed Asset Cost",
      accountId,
      basis: "debit",
      original: value,
      settled: 0,
      documentType: null,
      documentId: null,
      documentLineReference: null,
      description: "Fixed Asset Cost"
    })),
    ...[...depreciationByAccount].map(([accountId, value]): DraftItem => ({
      openItemType: "Accumulated Depreciation",
      accountId,
      basis: "debit",
      // A credit balance.
      original: -value,
      settled: 0,
      documentType: null,
      documentId: null,
      documentLineReference: null,
      description: "Accumulated Depreciation"
    }))
  ];
  const items = [
    ...openItems.filter((item) => !isIgnored(item)),
    ...(await finishItems(db, company.companyGroupId, drafts))
  ];

  const candidateImportedControlIds = importedControlRows
    .filter(
      (row) =>
        row.entityType === "controlAccount" ||
        (isRecord(row.metadata) &&
          (row.metadata.isControlAccount === true ||
            row.metadata.controlAccount === true))
    )
    .map((row) => row.entityId);
  // Scope imported mappings strictly to accounts belonging to this company group.
  const verifiedImportedAccounts =
    candidateImportedControlIds.length > 0
      ? await getAccounts(
          db,
          company.companyGroupId,
          candidateImportedControlIds
        )
      : new Map();
  const importedControlAccountIds = [...verifiedImportedAccounts.keys()];

  const controlAccountIds = collectControlAccountIds({
    defaultAccountIds: [
      defaults.receivablesAccount,
      defaults.payablesAccount,
      defaults.intercompanyReceivablesAccount,
      defaults.intercompanyPayablesAccount,
      configuredDefaultAccount(
        defaults,
        "employeeReimbursementsPayableAccount"
      ),
      defaults.prepaymentAccount,
      defaults.supplierPrepaymentAccount,
      defaults.goodsReceivedNotInvoicedAccount,
      defaults.workInProgressAccount,
      defaults.rawMaterialsAccount,
      defaults.finishedGoodsAccount,
      defaults.assetAquisitionCostAccount,
      defaults.accumulatedDepreciationAccount,
      defaults.deferredRevenueAccount,
      defaults.netInvestmentInLeasesAccount,
      defaults.leaseLiabilityAccount,
      defaults.rightOfUseAssetAccount,
      defaults.accumulatedRightOfUseAmortizationAccount
    ],
    fixedAssetClassAccountIds: classes.flatMap((row) => [
      row.assetAccountId,
      row.accumulatedDepreciationAccountId
    ]),
    itemAccountIds: [
      ...inventory.map((item) => item.inventoryAccountId),
      ...items.map((item) => item.accountId),
      ...ignoredItems.map((item) => item.accountId)
    ],
    importedControlAccountIds
  });

  const migrationClearingAccountId = defaults.migrationClearingAccount;
  const accountLookupIds = [
    ...controlAccountIds,
    ...(migrationClearingAccountId ? [migrationClearingAccountId] : [])
  ];
  const accountDetails =
    accountLookupIds.length > 0
      ? await db
          .selectFrom("account")
          .select(["id", "number", "name", "class"])
          .where("companyGroupId", "=", company.companyGroupId)
          .where("id", "in", [...new Set(accountLookupIds)])
          .execute()
      : [];
  const accountById = new Map(accountDetails.map((row) => [row.id, row]));

  let migrationClearingAccount: MigrationClearingAccount | null = null;
  if (migrationClearingAccountId) {
    const accountClass =
      accountById.get(migrationClearingAccountId)?.class ?? null;
    if (isAccountClass(accountClass)) {
      migrationClearingAccount = {
        accountId: migrationClearingAccountId,
        accountClass
      };
    }
  }

  const controlAccountLabels = new Map<string, string>();
  for (const accountId of controlAccountIds) {
    const account = accountById.get(accountId);
    if (!account) continue;
    controlAccountLabels.set(
      accountId,
      account.number ? `${account.number} ${account.name}` : account.name
    );
  }

  const currencyDecimals =
    typeof currencyRow?.decimalPlaces === "number"
      ? currencyRow.decimalPlaces
      : SCALE;

  return {
    items,
    ignoredItems,
    settledFromCutoverIds,
    trialBalance: trialBalance.lines,
    frozenSourceTrialBalance: trialBalance.frozenSourceLines,
    hasFrozenSource: trialBalance.hasFrozenSource,
    adoptedCarbonBridge: trialBalance.adoptedCarbonBridge,
    openingTrialBalanceMeta: trialBalance.openingTrialBalanceMeta,
    historicalGl,
    currencyDecimals,
    controlAccountIds,
    requiredReconciliationAccountIds: new Set(controlAccountIds),
    controlAccountLabels,
    migrationClearingAccountId,
    migrationClearingAccount
  };
}

function isReviewedBridgeCurrent(
  bridge: AdoptedCarbonBridge,
  sourceBlockers: readonly ControlAccountAssertion[],
  workingBlockers: readonly ControlAccountAssertion[]
): boolean {
  if (!bridge.reviewedBridge || !bridge.bridgeNote?.trim()) return false;
  if (workingBlockers.length > 0) return false;
  const byAccount = new Map(
    bridge.adjustments.map((adjustment) => [adjustment.accountId, adjustment])
  );
  if (byAccount.size !== sourceBlockers.length) return false;
  for (const blocker of sourceBlockers) {
    const adjustment = byAccount.get(blocker.accountId);
    if (!adjustment) return false;
    if (
      !equals(adjustment.sourceDebitSigned, blocker.trialBalance) ||
      !equals(adjustment.carbonDebitSigned, blocker.carbon) ||
      !equals(adjustment.difference, blocker.settlementDifference)
    ) {
      return false;
    }
  }
  return true;
}

/**
 * Migration Clearing per control account: what the trial balance asserts,
 * what Carbon's open items, inventory and fixed assets hold, and the
 * difference. Every control account must reconcile independently at settlement
 * precision, and the net total must be zero within `MIGRATION_CLEARING_TOLERANCE`.
 */
export async function getMigrationClearing(
  db: CutoverDb,
  args: CutoverArgs
): Promise<
  {
    rows: MigrationClearingRow[];
    total: number;
    reconciliationBlockers: MigrationClearingRow[];
    controlAssertions: ControlAccountAssertion[];
    controlBlockers: ControlAccountAssertion[];
    historicalTrialBalanceMismatches: HistoricalTrialBalanceMismatch[];
    unreviewedCarbonBridge: boolean;
    staleCarbonBridge: boolean;
    reconciliationErrorMessage: string | null;
  } & CutoverOpeningInputs
> {
  const inputs = await getCutoverOpeningInputs(db, args);

  if (inputs.historicalGl.hasHistoricalGl) {
    const { rows, total } = historicalMigrationClearingByAccount(
      inputs.items,
      inputs.historicalGl.endingBalances,
      inputs.controlAccountIds
    );
    const historicalAsTb = historicalEndingToTrialBalanceLines(
      inputs.historicalGl.endingBalances
    );
    const evaluation = evaluateControlAccountAssertions(
      inputs.items,
      historicalAsTb,
      inputs.controlAccountIds,
      inputs.requiredReconciliationAccountIds,
      inputs.currencyDecimals
    );
    const historicalTrialBalanceMismatches =
      inputs.trialBalance.length > 0
        ? validateHistoricalTrialBalanceAssertion(
            inputs.historicalGl.endingBalances,
            inputs.trialBalance,
            inputs.currencyDecimals
          )
        : [];
    const reconciliationBlockers: MigrationClearingRow[] =
      evaluation.blockers.map(
        ({ accountId, trialBalance, carbon, difference }) => ({
          accountId,
          trialBalance,
          carbon,
          difference
        })
      );
    const reconciliationErrorMessage =
      evaluation.blockers.length > 0
        ? formatControlReconciliationError(evaluation.blockers, {
            accountLabels: inputs.controlAccountLabels
          })
        : null;
    return {
      rows,
      total,
      reconciliationBlockers,
      controlAssertions: evaluation.assertions,
      controlBlockers: evaluation.blockers,
      historicalTrialBalanceMismatches,
      unreviewedCarbonBridge: false,
      staleCarbonBridge: false,
      reconciliationErrorMessage,
      ...inputs
    };
  }

  const { rows, total } = migrationClearingByAccount(
    inputs.items,
    inputs.trialBalance,
    inputs.controlAccountIds
  );
  const workingEvaluation = evaluateControlAccountAssertions(
    inputs.items,
    inputs.trialBalance,
    inputs.controlAccountIds,
    inputs.requiredReconciliationAccountIds,
    inputs.currencyDecimals
  );
  const sourceEvaluation = inputs.hasFrozenSource
    ? evaluateControlAccountAssertions(
        inputs.items,
        inputs.frozenSourceTrialBalance,
        inputs.controlAccountIds,
        inputs.requiredReconciliationAccountIds,
        inputs.currencyDecimals
      )
    : workingEvaluation;

  let unreviewedCarbonBridge = false;
  let staleCarbonBridge = false;
  let controlAssertions = sourceEvaluation.assertions;
  let controlBlockers = sourceEvaluation.blockers;

  if (inputs.hasFrozenSource && inputs.adoptedCarbonBridge) {
    const bridge = inputs.adoptedCarbonBridge;
    if (!bridge.reviewedBridge) {
      unreviewedCarbonBridge = sourceEvaluation.blockers.length > 0;
      const merged = new Map<string, ControlAccountAssertion>();
      for (const blocker of sourceEvaluation.blockers) {
        merged.set(blocker.accountId, blocker);
      }
      for (const blocker of workingEvaluation.blockers) {
        if (!merged.has(blocker.accountId)) {
          merged.set(blocker.accountId, blocker);
        }
      }
      controlBlockers = [...merged.values()];
    } else if (
      isReviewedBridgeCurrent(
        bridge,
        sourceEvaluation.blockers,
        workingEvaluation.blockers
      )
    ) {
      controlAssertions = workingEvaluation.assertions;
      controlBlockers = [];
    } else {
      staleCarbonBridge = true;
      controlAssertions = workingEvaluation.assertions;
      controlBlockers =
        workingEvaluation.blockers.length > 0
          ? workingEvaluation.blockers
          : sourceEvaluation.blockers;
    }
  }

  const reconciliationBlockers: MigrationClearingRow[] = controlBlockers.map(
    ({ accountId, trialBalance, carbon, difference }) => ({
      accountId,
      trialBalance,
      carbon,
      difference
    })
  );
  const reconciliationErrorMessage =
    controlBlockers.length > 0
      ? formatControlReconciliationError(controlBlockers, {
          accountLabels: inputs.controlAccountLabels,
          unreviewedBridge: unreviewedCarbonBridge,
          staleBridge: staleCarbonBridge
        })
      : null;

  return {
    rows,
    total,
    reconciliationBlockers,
    controlAssertions,
    controlBlockers,
    historicalTrialBalanceMismatches: [],
    unreviewedCarbonBridge,
    staleCarbonBridge,
    reconciliationErrorMessage,
    ...inputs
  };
}

async function writeDraftOpeningJournal(
  trx: Transaction<KyselyDatabase>,
  {
    companyId,
    cutoverDate,
    userId,
    lines,
    assertionMeta
  }: CutoverArgs & {
    userId: string;
    lines: { accountId: string; debit: number; credit: number }[];
    assertionMeta: FrozenTrialBalanceAssertion;
  }
): Promise<{ journalId: string; normalizedLines: FrozenTrialBalanceLine[] }> {
  const company = await getCompany(trx, companyId);
  const accounts = await getAccounts(
    trx,
    company.companyGroupId,
    lines.map((line) => line.accountId)
  );
  const amountByAccount = new Map<string, number>();
  const debitByAccount = new Map<string, number>();
  for (const line of lines) {
    const account = accounts.get(line.accountId);
    if (!account) {
      throw new Error(`Account ${line.accountId} not found`);
    }
    // The same rule as the CSV import: the enable copies non-control rows
    // onto the opening journal, which cannot post to a group or an
    // inactive account.
    if (account.isGroup || !account.active) {
      throw new Error(
        `Account ${account.name} must be an active posting account`
      );
    }
    const accountClass = requireClass(accounts, line.accountId);
    const lineDebit = Number(line.debit ?? 0) - Number(line.credit ?? 0);
    addTo(debitByAccount, line.accountId, lineDebit);
    addTo(
      amountByAccount,
      line.accountId,
      debitSigned(accountClass, lineDebit)
    );
  }

  const normalizedLines: FrozenTrialBalanceLine[] = [...debitByAccount].map(
    ([accountId, debitValue]) => {
      const rounded = round(debitValue);
      return {
        accountId,
        debit: rounded > 0 ? rounded : 0,
        credit: rounded < 0 ? -rounded : 0
      };
    }
  );
  const finalMeta: FrozenTrialBalanceAssertion = {
    ...assertionMeta,
    lines:
      assertionMeta.lines.length > 0 || assertionMeta.adoptedCarbonBridge
        ? assertionMeta.lines
        : normalizedLines
  };

  const postingDate = dayBeforeCutover(cutoverDate);
  const existing = await getDraftOpeningJournal(trx, companyId);
  const customFields = mergeOpeningTrialBalanceMeta(
    existing?.customFields,
    finalMeta
  );
  let journalId: string;
  if (existing) {
    journalId = existing.id;
    await trx
      .updateTable("journal")
      .set({
        postingDate,
        accountingPeriodId: null,
        customFields,
        updatedBy: userId,
        updatedAt: sql`now()`
      })
      .where("id", "=", journalId)
      .where("companyId", "=", companyId)
      .execute();
    await trx
      .deleteFrom("journalLine")
      .where("journalId", "=", journalId)
      .where("companyId", "=", companyId)
      .execute();
  } else {
    const journalEntryId = await getNextSequence(
      trx,
      "journalEntry",
      companyId
    );
    const journal = await trx
      .insertInto("journal")
      .values({
        journalEntryId,
        description: OPENING_TRIAL_BALANCE_DESCRIPTION,
        postingDate,
        status: "Draft",
        sourceType: OPENING_BALANCE_SOURCE,
        accountingPeriodId: null,
        customFields,
        companyId,
        createdBy: userId
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    journalId = journal.id;
  }

  const inserts = [...amountByAccount]
    .map(([accountId, amount]) => ({ accountId, amount: round(amount) }))
    .filter((line) => line.amount !== 0)
    .map((line) => ({
      journalId,
      accountId: line.accountId,
      amount: line.amount,
      description: OPENING_TRIAL_BALANCE_DESCRIPTION,
      quantity: 0,
      journalLineReference: nanoid(),
      companyId,
      createdBy: userId
    }));
  if (inserts.length > 0) {
    await trx.insertInto("journalLine").values(inserts).execute();
  }
  return { journalId, normalizedLines };
}

/**
 * Keeps one Draft opening balance journal, dated the day before the cutover
 * with no accounting period, and replaces its lines with `lines`. Each line
 * becomes a natural-balance-signed amount on its account, and the frozen
 * source assertions (including explicit zero rows) are stored independently.
 */
export async function saveOpeningTrialBalance(
  db: CutoverDb,
  {
    companyId,
    cutoverDate,
    userId,
    lines
  }: CutoverArgs & {
    userId: string;
    lines: { accountId: string; debit: number; credit: number }[];
  }
): Promise<{ journalId: string }> {
  return withTransaction(db, async (trx) => {
    await refuseAfterCutover(trx, companyId);
    const { rows } = await sql<{
      now: string;
    }>`SELECT now()::text AS now`.execute(trx);
    const { journalId } = await writeDraftOpeningJournal(trx, {
      companyId,
      cutoverDate,
      userId,
      lines,
      assertionMeta: {
        cutoverDate,
        recordedAt: rows[0]?.now ?? "",
        recordedBy: userId,
        lines: [],
        adoptedCarbonBridge: null
      }
    });
    return { journalId };
  });
}

/**
 * Of `invoiceIds`, the invoices Carbon settles on or after the cutover: a
 * payment or memo application that is not in effect the day before it (the
 * complement of `getSettlementsBeforeCutover`, Voided documents aside), or a
 * Paid status dated on or after it. Such an invoice was open at the cutover
 * by Carbon's own record, so it cannot be ignored.
 */
async function getInvoicesSettledFromCutover(
  db: CutoverDb,
  { companyId, cutoverDate }: CutoverArgs,
  invoiceIds: string[]
): Promise<Set<string>> {
  if (invoiceIds.length === 0) return new Set();
  const [settlements, paidSales, paidPurchases] = await Promise.all([
    db
      .selectFrom("invoiceSettlement as s")
      .leftJoin("payment as p", (join) =>
        join
          .onRef("p.id", "=", "s.paymentId")
          .onRef("p.companyId", "=", "s.companyId")
      )
      .leftJoin("memo as m", (join) =>
        join
          .onRef("m.id", "=", "s.memoId")
          .onRef("m.companyId", "=", "s.companyId")
      )
      .leftJoin("payment as vp", (join) =>
        join
          .onRef("vp.id", "=", "s.appliedViaPaymentId")
          .onRef("vp.companyId", "=", "s.companyId")
      )
      .select(["s.targetSalesInvoiceId", "s.targetPurchaseInvoiceId"])
      .where("s.companyId", "=", companyId)
      .where((eb) =>
        eb.or([
          eb("s.targetSalesInvoiceId", "in", invoiceIds),
          eb("s.targetPurchaseInvoiceId", "in", invoiceIds)
        ])
      )
      .where((eb) => {
        // Draft, or Posted on or after the cutover.
        const fromCutover = (table: "p" | "m" | "vp") =>
          eb.or([
            eb(`${table}.status`, "=", "Draft"),
            eb.and([
              eb(`${table}.status`, "=", "Posted"),
              eb(`${table}.postingDate`, ">=", cutoverDate)
            ])
          ]);
        return eb.or([
          eb.and([eb("s.paymentId", "is not", null), fromCutover("p")]),
          eb.and([
            eb("s.memoId", "is not", null),
            eb("m.status", "!=", "Voided"),
            eb.or([
              fromCutover("m"),
              eb.and([
                eb("s.appliedViaPaymentId", "is", null),
                eb("s.appliedDate", ">=", cutoverDate)
              ]),
              eb.and([
                eb("s.appliedViaPaymentId", "is not", null),
                fromCutover("vp")
              ])
            ])
          ])
        ]);
      })
      .execute(),
    db
      .selectFrom("salesInvoice")
      .select("id")
      .where("companyId", "=", companyId)
      .where("id", "in", invoiceIds)
      .where("status", "=", "Paid")
      .where("datePaid", ">=", cutoverDate)
      .execute(),
    db
      .selectFrom("purchaseInvoice")
      .select("id")
      .where("companyId", "=", companyId)
      .where("id", "in", invoiceIds)
      .where("status", "=", "Paid")
      .where("datePaid", ">=", cutoverDate)
      .execute()
  ]);
  return new Set([
    ...settlements.flatMap((row) =>
      [row.targetSalesInvoiceId, row.targetPurchaseInvoiceId].filter(
        (id): id is string => id !== null
      )
    ),
    ...paidSales.map((row) => row.id),
    ...paidPurchases.map((row) => row.id)
  ]);
}

/** The invoices the user ignored on Migration Clearing. */
async function getIgnoredInvoiceIds(
  db: CutoverDb,
  companyId: string
): Promise<Set<string>> {
  const rows = await db
    .selectFrom("accountingCutoverIgnoredInvoice")
    .select("invoiceId")
    .where("companyId", "=", companyId)
    .execute();
  return new Set(rows.map((row) => row.invoiceId));
}

/**
 * Ignores an invoice on Migration Clearing, or stops ignoring it. Refused
 * after the cutover: the enable has already applied the list.
 */
export async function setCutoverInvoiceIgnored(
  db: CutoverDb,
  {
    companyId,
    userId,
    invoiceId,
    ignored
  }: { companyId: string; userId: string; invoiceId: string; ignored: boolean }
): Promise<void> {
  await withTransaction(db, async (trx) => {
    await refuseAfterCutover(trx, companyId);
    if (ignored) {
      await trx
        .insertInto("accountingCutoverIgnoredInvoice")
        .values({ companyId, invoiceId, createdBy: userId })
        .onConflict((oc) => oc.columns(["companyId", "invoiceId"]).doNothing())
        .execute();
    } else {
      await trx
        .deleteFrom("accountingCutoverIgnoredInvoice")
        .where("companyId", "=", companyId)
        .where("invoiceId", "=", invoiceId)
        .execute();
    }
  });
}

/**
 * Sets every control account on the working trial balance to Carbon's opening
 * total for it, keeping every other row and putting what that leaves out of
 * balance on retained earnings (`applyCarbonToTrialBalance`).
 *
 * When a prior source trial balance was asserted, the original frozen source
 * lines are preserved independently so adopting Carbon values never silently
 * erases source control discrepancies: activation still blocks unless an
 * explicit `reviewedBridge: true` with a non-empty `bridgeNote` is recorded.
 */
export async function applyCarbonToOpeningTrialBalance(
  db: CutoverDb,
  args: CutoverArgs & {
    userId: string;
    reviewedBridge?: boolean;
    bridgeNote?: string | null;
  }
): Promise<{ journalId: string }> {
  return withTransaction(db, async (trx) => {
    await refuseAfterCutover(trx, args.companyId);
    const trimmedNote = args.bridgeNote?.trim() || null;
    if (args.reviewedBridge && !trimmedNote) {
      throw new Error("A reviewed bridge requires an explanation note");
    }
    const [clearing, defaults, nowResult] = await Promise.all([
      getMigrationClearing(trx, args),
      trx
        .selectFrom("accountDefault")
        .select("retainedEarningsAccount")
        .where("companyId", "=", args.companyId)
        .executeTakeFirst(),
      sql<{ now: string }>`SELECT now()::text AS now`.execute(trx)
    ]);
    const retainedEarnings = defaults?.retainedEarningsAccount;
    if (!retainedEarnings) {
      throw new Error(
        "Set the Retained Earnings default account before applying Carbon's totals"
      );
    }
    const now = nowResult.rows[0]?.now ?? "";
    const workingLines = applyCarbonToTrialBalance(
      clearing.trialBalance,
      clearing.rows,
      clearing.controlAccountIds,
      retainedEarnings
    );
    const hadPriorSource = clearing.hasFrozenSource;
    const preservedLines: FrozenTrialBalanceLine[] = hadPriorSource
      ? clearing.frozenSourceTrialBalance.map(
          ({ accountId, debit, credit }) => ({
            accountId,
            debit,
            credit
          })
        )
      : [];
    const sourceEvaluation = hadPriorSource
      ? evaluateControlAccountAssertions(
          clearing.items,
          clearing.frozenSourceTrialBalance,
          clearing.controlAccountIds,
          clearing.requiredReconciliationAccountIds,
          clearing.currencyDecimals
        )
      : null;
    const adjustments: AdoptedCarbonBridgeAdjustment[] = sourceEvaluation
      ? sourceEvaluation.blockers.map((blocker) => ({
          accountId: blocker.accountId,
          sourceDebitSigned: blocker.trialBalance,
          carbonDebitSigned: blocker.carbon,
          difference: blocker.settlementDifference
        }))
      : [];
    const existingMeta = clearing.openingTrialBalanceMeta;
    const assertionMeta: FrozenTrialBalanceAssertion = {
      cutoverDate: existingMeta?.cutoverDate || args.cutoverDate,
      recordedAt: existingMeta?.recordedAt || now,
      recordedBy: existingMeta?.recordedBy || args.userId,
      lines: preservedLines,
      adoptedCarbonBridge: {
        appliedAt: now,
        appliedBy: args.userId,
        reviewedBridge: hadPriorSource ? Boolean(args.reviewedBridge) : true,
        bridgeNote: hadPriorSource
          ? trimmedNote
          : (trimmedNote ?? "Adopted Carbon balances"),
        adjustments
      }
    };
    const { journalId } = await writeDraftOpeningJournal(trx, {
      companyId: args.companyId,
      cutoverDate: args.cutoverDate,
      userId: args.userId,
      lines: workingLines,
      assertionMeta
    });
    return { journalId };
  });
}
