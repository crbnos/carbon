// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { rowRule } from "@carbon/api/permissions";
import { defineServiceFn } from "@carbon/api/service-fn.server";
import { paged, payload, run, unwrap } from "@carbon/api/service-tools.server";
import type { Database } from "@carbon/database";
import {
  fetchAllFromTable,
  fetchAllRecords,
  getCompanyTimeZone
} from "@carbon/database";
import { Permissions } from "@carbon/database/access";
import {
  ACCOUNTING_ALREADY_SET_UP,
  saveOpeningTrialBalance as persistOpeningTrialBalance,
  setCutoverItemCost as saveCutoverItemCost
} from "@carbon/database/accounting-cutover-reads";
import { classify } from "@carbon/database/database-error";
import { fixedAssetStatus, MoveRefusedError } from "@carbon/database/lifecycle";
import { Result } from "@carbon/database/postgrest";
import { round } from "@carbon/database/precision";
import type { RunType } from "@carbon/database/run-type";
import { burdenSettingsValidator } from "@carbon/ee/indirect-rates";
import {
  runIndirectRatePeriod,
  updateBurdenSettings as updateBurdenSettingsEe
} from "@carbon/ee/indirect-rates.server";
import { closeEarnedValuePeriod } from "@carbon/ee/project-control.server";
import {
  ConflictError,
  EntitlementError,
  InternalError,
  isServiceError,
  NotFoundError,
  RuleError,
  refusal,
  ValidationError,
  withFailureMessage
} from "@carbon/errors";
import { trigger } from "@carbon/jobs";
import { getLogger } from "@carbon/logger";
import { isReportDate, postingYearRefusal } from "@carbon/utils/accounting";
import { datetime } from "@carbon/utils/datetime";
import { z } from "zod";
import {
  insertPurchaseOrder,
  upsertPurchaseOrderLine
} from "~/modules/purchasing/purchasing.service";
import {
  insertSalesOrder,
  resolveSalesDocumentTaxes
} from "~/modules/sales/sales.service";
import { customFieldValues } from "~/modules/shared/shared.models";
import { invokeCreate, invokePosting } from "~/modules/shared/shared.service";
import { getUserDefaults } from "~/modules/users/users.service";
import {
  accountWriteInput,
  accountingActivationGate,
  bankAccountInput,
  bankBalanceCorrectionInput,
  bankMatchInput,
  bankReconciliationDetailInput,
  openingBankItemsInput,
  bankReconciliationInput,
  newBankReconciliationInput,
  bankStatementLinesInput,
  bankStatementFileInput,
  bankStatementImportKey,
  cutoverMigrationClearingInput,
  cutoverReadinessInput,
  enableAccountingCutoverInput,
  importHistoricalJournalsInput,
  importOpeningFixedAssetsInput,
  saveOpeningTrialBalanceInput,
  undoBankStatementGate,
  defaultAccountValidator,
  distinctIntercompanyAccounts,
  fixedAssetClassValidator,
  isRunJournalSource,
  journalLinesReadGate,
  RUN_JOURNAL_SOURCES,
  reportingViewGate,
  reportPeriodInput,
  reportRowsInput,
  taxAuthorityFields,
  taxCodeFields,
  taxCodeReadersGate,
  journalLineInput,
  taxRegistrationInput
} from "./accounting.models";
import * as service from "./accounting.service";
import {
  accountMoveRefusal,
  depreciationRunLinesMatch,
  getNextPeriodEnd,
  getNextRevenueRecognitionPeriodEnd,
  importChartOfAccountsPermission,
  monthEndOf,
  productionExceptionOptions,
  productionItemOptions,
  productionItemTotals,
  productionJobOptions,
  productionJobTotals,
  productionLineOptions,
  productionLineTotals,
  reportPage,
  salesDetailByCustomer,
  salesDetailOptions,
  salesDetailTotals
} from "./accounting.utils";

const runTypes = ["Revenue Recognition", "Lease"] as const satisfies RunType[];

const periodCloseLogger = getLogger("erp", "accounting-period-close");

/**
 * List the company's reconciliations, newest statement first.
 *
 * @mcp read
 */
export const getBankReconciliations = defineServiceFn({
  input: z.object({}),
  permission: Permissions.all(
    Permissions.Accounting.BankReconciliation.View,
    Permissions.Accounting.CompanyBankAccounts.View
  ),
  async run(ctx) {
    const refused = ctx.lacks(
      Permissions.all(
        Permissions.Accounting.BankReconciliation.View,
        Permissions.Accounting.CompanyBankAccounts.View
      )
    );
    if (refused) return refused;
    return service.getBankReconciliations(ctx.asSystem.pg, ctx.company.id);
  }
});

/**
 * Discard an unmatched reconciliation that has never been completed.
 *
 * @mcp destructive
 */
export const deleteBankReconciliation = defineServiceFn({
  input: bankReconciliationInput,
  permission: Permissions.all(
    Permissions.Accounting.BankReconciliation.Full,
    Permissions.Accounting.CompanyBankAccounts.View
  ),
  async run(ctx, input) {
    return ctx.transaction((tx) => service.deleteBankReconciliation(tx, input));
  }
});

/**
 * Open the next statement for a bank register using the prior cleared balance.
 *
 * @mcp
 */
export const createBankReconciliation = defineServiceFn({
  input: newBankReconciliationInput,
  permission: Permissions.all(
    Permissions.Accounting.BankReconciliation.Create,
    Permissions.Accounting.CompanyBankAccounts.View,
    Permissions.Accounting.JournalEntries.View
  ),
  async run(ctx, input) {
    return ctx.transaction((tx) => service.createBankReconciliation(tx, input));
  }
});

/**
 * Get the statement, eligible postings, match groups and both balance checks.
 *
 * @mcp read
 */
export const getBankReconciliation = defineServiceFn({
  input: bankReconciliationDetailInput,
  permission: Permissions.all(
    Permissions.Accounting.BankReconciliation.View,
    Permissions.Accounting.CompanyBankAccounts.View,
    Permissions.Accounting.JournalEntries.View
  ),
  async run(ctx, input) {
    const refused = ctx.lacks(
      Permissions.all(
        Permissions.Accounting.BankReconciliation.View,
        Permissions.Accounting.CompanyBankAccounts.View,
        Permissions.Accounting.JournalEntries.View
      )
    );
    if (refused) return refused;
    return ctx.transaction((tx) => service.getBankReconciliation(tx, input));
  }
});

/**
 * Clear a balanced selection of statement lines and ledger postings.
 *
 * @mcp
 */
export const matchBankReconciliationLines = defineServiceFn({
  input: bankMatchInput,
  permission: Permissions.all(
    Permissions.Accounting.BankReconciliation.Edit,
    Permissions.Accounting.CompanyBankAccounts.View,
    Permissions.Accounting.JournalEntries.View
  ),
  async run(ctx, input) {
    return ctx.transaction((tx) =>
      service.matchBankReconciliationLines(tx, input)
    );
  }
});

/**
 * Remove one match from an in-progress bank reconciliation.
 *
 * @mcp
 */
export const unmatchBankReconciliationGroup = defineServiceFn({
  input: bankReconciliationInput.extend({ matchId: z.string().min(1) }),
  permission: Permissions.all(
    Permissions.Accounting.BankReconciliation.Edit,
    Permissions.Accounting.CompanyBankAccounts.View,
    Permissions.Accounting.JournalEntries.View
  ),
  async run(ctx, input) {
    return ctx.transaction((tx) =>
      service.unmatchBankReconciliationGroup(tx, input)
    );
  }
});

/**
 * Complete a bank reconciliation after checking the statement and ledger balances.
 *
 * @mcp
 */
export const completeBankReconciliation = defineServiceFn({
  input: bankReconciliationInput,
  permission: Permissions.all(
    Permissions.Accounting.BankReconciliation.Edit,
    Permissions.Accounting.CompanyBankAccounts.View,
    Permissions.Accounting.JournalEntries.View
  ),
  async run(ctx, input) {
    return ctx.transaction((tx) =>
      service.completeBankReconciliation(tx, input)
    );
  }
});

/**
 * Reopen the latest completed reconciliation outside closed periods.
 *
 * @mcp destructive
 */
export const reopenBankReconciliation = defineServiceFn({
  input: bankReconciliationInput,
  permission: Permissions.all(
    Permissions.Accounting.BankReconciliation.Full,
    Permissions.Accounting.CompanyBankAccounts.View,
    Permissions.Accounting.JournalEntries.View
  ),
  async run(ctx, input) {
    return ctx.transaction((tx) => service.reopenBankReconciliation(tx, input));
  }
});

/**
 * Correct the ending balance of the latest reopened reconciliation.
 *
 * @remarks Supply the current ending balance, the corrected bank statement's
 * reference and the reason for the change. Matches stay in place. Complete
 * the reconciliation separately once the statement and ledger agree.
 * @mcp destructive
 */
export const correctBankReconciliationBalance = defineServiceFn({
  input: bankBalanceCorrectionInput,
  permission: Permissions.all(
    Permissions.Accounting.BankReconciliation.Full,
    Permissions.Accounting.CompanyBankAccounts.View,
    Permissions.Accounting.JournalEntries.View
  ),
  async run(ctx, input) {
    return ctx.transaction((tx) =>
      service.correctBankReconciliationBalance(tx, input)
    );
  }
});

/**
 * List the company's bank and credit card registers.
 *
 * @mcp read
 */
export const getBankAccounts = defineServiceFn({
  input: z.object({}),
  permission: Permissions.Accounting.CompanyBankAccounts.View,
  async run(ctx) {
    const refused = ctx.lacks(Permissions.Accounting.CompanyBankAccounts.View);
    if (refused) return refused;
    return service.getBankAccounts(ctx.asSystem.pg, ctx.company.id);
  }
});

/**
 * Link a company bank register to an active bank, cash or credit card ledger account.
 *
 * @remarks
 * Supply an id to edit. Opening balances are signed deposits less withdrawals
 * in the company's base currency. The opening date is the last covered day.
 *
 * @mcp
 */
export const upsertBankAccount = defineServiceFn({
  input: bankAccountInput,
  permission: Permissions.Accounting.CompanyBankAccounts.Create,
  async run(ctx, input) {
    if (input.id) {
      const refused = ctx.lacks(
        Permissions.Accounting.CompanyBankAccounts.Edit
      );
      if (refused) return refused;
    }
    if (input.reconciliationRequired === false) {
      const refused = ctx.lacks(
        Permissions.Accounting.CompanyBankAccounts.Full
      );
      if (refused) return refused;
    }
    return ctx.transaction((tx) => service.upsertBankAccount(tx, input));
  }
});

/**
 * Import up to 500 signed bank transactions with stable bank transaction IDs.
 *
 * @remarks
 * Set dryRun to true to preview. Replays skip identical lines. A changed
 * transaction with the same ID refuses the entire batch. Before activation,
 * the opening statement must end the day before an eligible cutover.
 *
 * @mcp
 */
export const importBankStatementLines = defineServiceFn({
  input: bankStatementLinesInput,
  permission: Permissions.all(
    Permissions.Accounting.BankReconciliation.Create,
    Permissions.Accounting.CompanyBankAccounts.View
  ),
  async run(ctx, input) {
    return ctx.transaction((tx) => service.importBankStatement(tx, input));
  }
});

/**
 * Carry forward outstanding checks and deposits for the first bank reconciliation.
 *
 * @remarks
 * Preview with dryRun. Before activation, send items with stable external IDs
 * and signed amounts in the register currency. The opening statement must
 * end the day before an eligible cutover. With Full access, replaceStagedItems
 * replaces this register's unposted items, or clears them with an empty items
 * array. On live books, journalLineIds adds postings that explain the opening
 * difference. Before first completion, Full access also allows replacement.
 * Send all current unmatched direct selections as expectedJournalLineIds
 * and the complete new selection as journalLineIds. An empty selection
 * must still balance. Matched items and items posted at activation stay fixed.
 *
 * @mcp
 */
export const importOpeningUnclearedBankItems = defineServiceFn({
  input: openingBankItemsInput,
  permission: Permissions.all(
    Permissions.Accounting.BankReconciliation.Edit,
    Permissions.Accounting.CompanyBankAccounts.View,
    Permissions.Accounting.JournalEntries.View
  ),
  async run(ctx, input) {
    if (input.replaceStagedItems || input.expectedJournalLineIds) {
      const refused = ctx.lacks(Permissions.Accounting.BankReconciliation.Full);
      if (refused) return refused;
    }
    return ctx.transaction((tx) =>
      service.importOpeningUnclearedBankItems(tx, input)
    );
  }
});

/** Parse and import one bank statement from the upload form. */
export const importBankStatementFile = defineServiceFn({
  input: bankStatementFileInput,
  permission: Permissions.all(
    Permissions.Accounting.BankReconciliation.Create,
    Permissions.Accounting.CompanyBankAccounts.View
  ),
  async run(ctx, input) {
    return ctx.transaction((tx) => service.importBankStatement(tx, input));
  }
});

/** List file imports that can still be undone in the upload drawer. */
export const getRemovableBankStatementImports = defineServiceFn({
  input: z.object({}),
  permission: undoBankStatementGate,
  async run(ctx) {
    return service.getRemovableBankStatementImports(
      ctx.asSystem.pg,
      ctx.company.id
    );
  }
});

/** Undo a file upload while every imported transaction is still unmatched. */
export const deleteBankStatementImport = defineServiceFn({
  input: bankStatementImportKey,
  permission: undoBankStatementGate,
  async run(ctx, input) {
    return ctx.transaction((tx) =>
      service.deleteBankStatementImport(tx, input)
    );
  }
});

// ── Depreciation runs ───────────────────────────────────────────────────────
/**
 * Create a Draft depreciation run.
 *
 * @remarks
 * `periodEnd` snaps to its month end; without it, the run is for the month
 * after the company's last depreciation run (the current month when there is
 * none). Refuses a period that does not end after the last run, a month that
 * has not started, and a period that already has a run. The run holds what
 * every active asset depreciates up to that month. With nothing to
 * depreciate, or when a later period's posted run already covers these
 * months, it refuses instead of creating a run. Refused before the company's
 * accounting cutover.
 *
 * @mcp
 */
export const createDepreciationRun = defineServiceFn({
  input: z.object({ periodEnd: z.string().optional() }),
  permission: Permissions.Accounting.Depreciation.Create,
  async run(ctx, input) {
    const client = ctx.asCaller.supabase;
    const companyId = ctx.company.id;

    const lastRun = await client
      .from("depreciationRun")
      .select("periodEnd")
      .eq("companyId", companyId)
      .order("periodEnd", { ascending: false })
      .limit(1);
    const lastPeriodEnd = lastRun.data?.[0]?.periodEnd ?? null;

    // Depreciation is monthly, so a picked date snaps to its month end, and it
    // must come after the last run: the calculation depreciates every month
    // from the last posted run up to it.
    const periodEnd = input.periodEnd
      ? monthEndOf(input.periodEnd)
      : getNextPeriodEnd(lastPeriodEnd);
    if (lastPeriodEnd && periodEnd <= lastPeriodEnd) {
      return new RuleError({
        message: "The period must end after the last depreciation run"
      });
    }

    const futureError = await service.futureRunPeriodError(
      client,
      companyId,
      periodEnd
    );
    if (futureError) return new RuleError({ message: futureError });

    const existing = await client
      .from("depreciationRun")
      .select("id")
      .eq("periodEnd", periodEnd)
      .eq("companyId", companyId);
    if (existing.data && existing.data.length > 0) {
      return new ConflictError({
        message: "A depreciation run already exists for this period"
      });
    }

    return service.createDepreciationRunAt(ctx, periodEnd);
  }
});

/**
 * Post a Draft depreciation run.
 *
 * @remarks
 * Refuses a run that is not Draft, a month that has not started, a run whose
 * months a later period's posted run already covers, and a run whose lines
 * no longer match what the assets should depreciate (recalculate it first).
 * Every asset's class must name its depreciation expense and accumulated
 * depreciation accounts. Posts one journal per month, each in its own period
 * (the run's period when that month is Closed), with the deferred tax
 * journals when tax depreciation is on, and adds the amounts to each asset's
 * accumulated depreciation. Refused before the company's accounting cutover.
 *
 * @mcp
 */
export const postDepreciationRun = defineServiceFn({
  input: z.object({ depreciationRunId: z.string() }),
  permission: Permissions.Accounting.Depreciation.Edit,
  async run(ctx, { depreciationRunId }) {
    const client = ctx.asCaller.supabase;
    const companyId = ctx.company.id;
    const companyGroupId = ctx.company.groupId;

    const run = await client
      .from("depreciationRun")
      .select("*")
      .eq("id", depreciationRunId)
      .eq("companyId", companyId)
      .maybeSingle();
    if (run.error) {
      return new InternalError({
        message: "Failed to get depreciation run",
        cause: run.error
      });
    }
    if (!run.data)
      return new NotFoundError({ message: "Depreciation run not found" });
    if (run.data.status !== "Draft") {
      return new ConflictError({ message: "Run is not in Draft status" });
    }
    const { periodEnd, depreciationRunId: readableId } = run.data;

    const futureError = await service.futureRunPeriodError(
      client,
      companyId,
      periodEnd
    );
    if (futureError) return new RuleError({ message: futureError });

    const [settings, accountDefaults] = await Promise.all([
      client
        .from("companySettings")
        .select("assetTaxDepreciationEnabled, assetTaxRate")
        .eq("id", companyId)
        .single(),
      client
        .from("accountDefault")
        .select("deferredTaxLiabilityAccountId, deferredTaxExpenseAccountId")
        .eq("companyId", companyId)
        .single()
    ]);
    const taxEnabled = settings.data?.assetTaxDepreciationEnabled ?? false;
    const taxRate = settings.data?.assetTaxRate
      ? Number(settings.data.assetTaxRate)
      : null;
    const dtlAccountId =
      accountDefaults.data?.deferredTaxLiabilityAccountId ?? null;
    const dtExpenseAccountId =
      accountDefaults.data?.deferredTaxExpenseAccountId ?? null;

    const [lines, dimensions] = await Promise.all([
      // A catch-up run holds one line per asset per month: past PostgREST's
      // 1000-row cap for a large register.
      fetchAllFromTable<{
        id: string;
        fixedAssetId: string;
        periodEnd: string | null;
        amount: number;
        taxAmount: number | null;
        fixedAsset: {
          fixedAssetId: string;
          fixedAssetClass: {
            depreciationExpenseAccountId: string | null;
            accumulatedDepreciationAccountId: string | null;
          } | null;
        } | null;
      }>(
        client,
        "depreciationRunLine",
        "id, fixedAssetId, periodEnd, amount, taxAmount, fixedAsset:fixedAssetId(fixedAssetId, fixedAssetClass:fixedAssetClassId(depreciationExpenseAccountId, accumulatedDepreciationAccountId))",
        (query: any) =>
          query
            .eq("depreciationRunId", depreciationRunId)
            .eq("companyId", companyId)
            .order("id", { ascending: true })
      ),
      client
        .from("dimension")
        .select("id, entityType")
        .eq("companyGroupId", companyGroupId)
        .eq("active", true)
    ]);
    if (lines.error || !lines.data) {
      return new InternalError({
        message: "Failed to fetch run lines",
        cause: lines.error
      });
    }

    // A line from before per-month lines has no periodEnd: it is the run's.
    const lineMonth = (line: { periodEnd: string | null }) =>
      line.periodEnd ?? periodEnd;

    // A Draft is computed once. An asset disposed, added or re-valued since —
    // or a later period posted first — makes it post the wrong depreciation.
    const proposal = await service.buildDepreciationRunLines(client, {
      companyId,
      companyGroupId,
      periodEnd,
      runId: depreciationRunId
    });
    if (!proposal.data) {
      return new InternalError({
        message: "Failed to calculate depreciation",
        cause: proposal.error
      });
    }
    if (proposal.data.laterPostedRunId) {
      return new RuleError({
        message: `${proposal.data.laterPostedRunId} is already posted for a later period and includes these months; delete ${readableId}`
      });
    }
    if (
      !depreciationRunLinesMatch(
        lines.data.map((line) => ({ ...line, periodEnd: lineMonth(line) })),
        proposal.data.lines
      )
    ) {
      return new ConflictError({
        message: `Depreciation run ${readableId} is out of date with the fixed assets; recalculate it before posting`
      });
    }

    // Each month posts in its own period (the run's when that month is Closed).
    // Accounting → Periods owns the periods this may create: resolved as
    // the system, for this company, after this run's permission.
    const periods = await service.resolveRunPostingPeriods(
      ctx.asSystem.supabase,
      {
        companyId,
        monthEnds: lines.data.map(lineMonth),
        runPeriodEnd: periodEnd
      }
    );
    if (!periods.data) {
      return new InternalError({
        message: "Failed to get accounting period",
        cause: periods.error
      });
    }

    for (const line of lines.data) {
      const assetClass = line.fixedAsset?.fixedAssetClass;
      if (
        !assetClass?.depreciationExpenseAccountId ||
        !assetClass?.accumulatedDepreciationAccountId
      ) {
        return new RuleError({
          message: `Asset ${line.fixedAsset?.fixedAssetId ?? line.fixedAssetId} is missing depreciation account configuration`
        });
      }
    }

    const dimensionId = (entityType: string) =>
      (dimensions.data ?? []).find((d) => d.entityType === entityType)?.id;

    const posted = await Result.tryPromise({
      try: () =>
        service.postDepreciationRun(ctx.asSystem.pg, {
          depreciationRunId,
          depreciationRunReadableId: readableId,
          periods: periods.data,
          lineIds: lines.data.map((line) => line.id),
          locationDimensionId: dimensionId("Location"),
          assetClassDimensionId: dimensionId("FixedAssetClass"),
          taxEnabled,
          taxRate,
          dtlAccountId,
          dtExpenseAccountId,
          companyId,
          userId: ctx.auditUserId
        }),
      catch: (error) => error
    });
    if (posted.isErr()) {
      return posted.error instanceof service.RunOutOfDateError
        ? new ConflictError({
            message: posted.error.message,
            cause: posted.error
          })
        : service.refusal(ctx, posted.error, "Failed to post depreciation run");
    }

    return { id: depreciationRunId, readableId };
  }
});

/**
 * Recalculate a Draft depreciation run.
 *
 * @remarks
 * Replaces the run's lines with what the assets should depreciate up to its
 * period end now, keeping its id and number. Refuses a run that is not Draft,
 * and one whose months a later period's posted run already covers. A run left
 * with nothing to depreciate is deleted (`deleted`); `changed` is false when
 * it already held exactly these lines.
 *
 * @mcp
 */
export const recalculateDepreciationRun = defineServiceFn({
  input: z.object({ depreciationRunId: z.string() }),
  permission: Permissions.Accounting.Depreciation.Edit,
  async run(ctx, { depreciationRunId }) {
    const client = ctx.asCaller.supabase;
    const companyId = ctx.company.id;

    const run = await client
      .from("depreciationRun")
      .select("depreciationRunId, periodEnd, status")
      .eq("id", depreciationRunId)
      .eq("companyId", companyId)
      .maybeSingle();
    if (run.error) {
      return new InternalError({
        message: "Failed to get depreciation run",
        cause: run.error
      });
    }
    if (!run.data)
      return new NotFoundError({ message: "Depreciation run not found" });
    if (run.data.status !== "Draft") {
      return new ConflictError({ message: "Run is not in Draft status" });
    }
    const readableId = run.data.depreciationRunId;

    const proposal = await service.buildDepreciationRunLines(client, {
      companyId,
      companyGroupId: ctx.company.groupId,
      periodEnd: run.data.periodEnd,
      runId: depreciationRunId
    });
    if (!proposal.data) {
      return new InternalError({
        message: "Failed to calculate depreciation",
        cause: proposal.error
      });
    }
    if (proposal.data.laterPostedRunId) {
      return new RuleError({
        message: `${proposal.data.laterPostedRunId} is already posted for a later period and includes these months; delete ${readableId}`
      });
    }

    const recalculated = await Result.tryPromise({
      try: () =>
        service.replaceDepreciationRunLines(ctx.asSystem.pg, {
          depreciationRunId,
          lines: proposal.data.lines,
          companyId,
          userId: ctx.auditUserId
        }),
      catch: (cause) =>
        new InternalError({
          message: "Failed to recalculate depreciation run",
          cause
        })
    });
    if (recalculated.isErr()) return recalculated.error;
    const result = recalculated.value;
    return {
      id: depreciationRunId,
      readableId,
      lineCount: proposal.data.lines.length,
      changed: result.changed,
      deleted: result.deleted
    };
  }
});

/**
 * Repeat a posted depreciation run for its own period.
 *
 * @remarks
 * Creates a Draft run at the posted run's period end holding only the active
 * assets no run at that period covers yet, such as assets registered after
 * it posted. Refuses a run that is not Posted, months a later period's posted
 * run already covers, and a repeat with nothing to depreciate.
 *
 * @mcp
 */
export const repeatDepreciationRun = defineServiceFn({
  input: z.object({ depreciationRunId: z.string() }),
  permission: Permissions.Accounting.Depreciation.Create,
  async run(ctx, { depreciationRunId }) {
    const client = ctx.asCaller.supabase;
    const companyId = ctx.company.id;

    const sourceRun = await client
      .from("depreciationRun")
      .select("periodEnd, status")
      .eq("id", depreciationRunId)
      .eq("companyId", companyId)
      .maybeSingle();
    if (sourceRun.error) {
      return new InternalError({
        message: "Failed to load source run",
        cause: sourceRun.error
      });
    }
    if (!sourceRun.data) {
      return new NotFoundError({ message: "Depreciation run not found" });
    }
    if (sourceRun.data.status !== "Posted") {
      return new RuleError({ message: "Only posted runs can be repeated" });
    }
    const { periodEnd } = sourceRun.data;

    // No runId: every run already at this period covers its assets, so the
    // repeat holds only the active assets none of them does.
    const proposal = await service.buildDepreciationRunLines(client, {
      companyId,
      companyGroupId: ctx.company.groupId,
      periodEnd
    });
    if (!proposal.data) {
      return new InternalError({
        message: "Failed to calculate depreciation",
        cause: proposal.error
      });
    }
    if (proposal.data.laterPostedRunId) {
      return new RuleError({
        message: `${proposal.data.laterPostedRunId} is already posted for a later period and includes these months`
      });
    }
    const { lines } = proposal.data;
    if (lines.length === 0) {
      return new RuleError({
        message:
          "Every active asset is already covered for this period, or has nothing to depreciate"
      });
    }

    const created = await service.insertDepreciationRun(client, {
      periodEnd,
      lines,
      companyId,
      createdBy: ctx.auditUserId
    });
    if (created.error || !created.data) {
      return new InternalError({
        message: "Failed to create repeat depreciation run",
        cause: created.error
      });
    }
    return { id: created.data.id, readableId: created.data.depreciationRunId };
  }
});

/**
 * Reverse a posted depreciation run.
 *
 * @remarks
 * Only the latest posted run can be reversed. Reverses every journal the run
 * posted, each on its own date or on today when its period is Closed, takes
 * the amounts back off each asset's accumulated depreciation and returns the
 * run to Draft.
 *
 * @mcp destructive
 */
export const reverseDepreciationRun = defineServiceFn({
  input: z.object({ depreciationRunId: z.string() }),
  permission: Permissions.Accounting.Depreciation.Edit,
  async run(ctx, { depreciationRunId }) {
    const client = ctx.asCaller.supabase;
    const companyId = ctx.company.id;

    // Every journal the run posted: each month's, and each month's deferred
    // tax. One line per asset per month: past PostgREST's 1000-row cap.
    const lines = await fetchAllRecords(() =>
      client
        .from("depreciationRunLine")
        .select(
          "id, journal:journalId(postingDate), deferredTaxJournal:deferredTaxJournalId(postingDate)"
        )
        .eq("depreciationRunId", depreciationRunId)
        .eq("companyId", companyId)
        .order("id")
    );
    if (lines.error || !lines.data) {
      return new InternalError({
        message: "Failed to load depreciation run",
        cause: lines.error
      });
    }

    // Each journal reverses on its own date, or today when that period is
    // Closed.
    // Accounting → Periods owns the periods this may create: resolved as
    // the system, for this company, after this run's permission.
    const periods = await service.resolveReversalPeriods(
      ctx.asSystem.supabase,
      {
        companyId,
        postingDates: lines.data.flatMap((line) =>
          [
            line.journal?.postingDate,
            line.deferredTaxJournal?.postingDate
          ].filter((date): date is string => Boolean(date))
        )
      }
    );
    if (!periods.data) {
      return new InternalError({
        message: "Failed to get accounting period",
        cause: periods.error
      });
    }

    const reversal = await Result.tryPromise({
      try: () =>
        service.reverseDepreciationRun(ctx.asSystem.pg, {
          depreciationRunId,
          periods: periods.data,
          companyId,
          userId: ctx.auditUserId
        }),
      catch: (error) => error
    });
    if (reversal.isErr()) {
      return reversal.error instanceof service.RunReversalError ||
        reversal.error instanceof MoveRefusedError
        ? new RuleError({
            message: reversal.error.message,
            cause: reversal.error
          })
        : new InternalError({
            message: "Failed to reverse depreciation run",
            cause: reversal.error
          });
    }
    return {
      id: depreciationRunId,
      readableId: reversal.value.depreciationRunId
    };
  }
});

// ── Revenue recognition and lease runs ──────────────────────────────────────
/**
 * Create a Draft revenue recognition or lease run.
 *
 * @remarks
 * `periodEnd` snaps to its month end; without it, the run is for the month
 * after the last run of its type (the month before the current one when there
 * is none). The run claims every Planned schedule row of its type due by the
 * period end, after the type's synthesizers add contract revenue (revenue
 * runs) or rental accruals (lease runs). Refuses a month that has not
 * started, a period that already has a Draft of the type, and a period with
 * nothing due. Refused before the company's accounting cutover.
 *
 * @mcp
 */
export const createRevenueRecognitionRun = defineServiceFn({
  input: z.object({
    type: z.enum(runTypes),
    periodEnd: z.string().optional()
  }),
  permission: {
    by: "type",
    rules: {
      "Revenue Recognition": Permissions.Accounting.RevenueRecognition.Create,
      Lease: Permissions.Accounting.Leases.Create
    }
  },
  async run(ctx, { type, periodEnd }) {
    if (periodEnd) {
      // Schedule rows fall on month ends, so a picked day means its month: a
      // mid-month date would leave that month's rows out. Depreciation runs
      // snap the same way.
      return service.proposeRunAt(ctx, monthEndOf(periodEnd), type);
    }

    const client = ctx.asCaller.supabase;
    const lastRun = await client
      .from("revenueRecognitionRun")
      .select("periodEnd")
      .eq("companyId", ctx.company.id)
      .eq("type", type)
      .order("periodEnd", { ascending: false })
      .limit(1);
    return service.proposeRunAt(
      ctx,
      getNextRevenueRecognitionPeriodEnd(
        lastRun.data?.[0]?.periodEnd ?? null,
        await service.getCompanyToday(client, ctx.company.id)
      ),
      type
    );
  }
});

/**
 * Post a Draft revenue recognition or lease run.
 *
 * @remarks
 * Refuses a run that is not Draft, a month that has not started, and a run
 * that is out of date: a held row's amount or status changed, or a Planned
 * row of its type is due by its period end and not in it (recalculate it
 * first). Posts one journal per month the rows fall in, each in that month's
 * period (the run's period when that month is Closed), with the Customer,
 * Item, Location, Project, Project Element and Supplier dimensions, and marks the rows
 * Posted. Refused before the company's accounting cutover.
 *
 * @mcp
 */
export const postRevenueRecognitionRun = defineServiceFn({
  input: z.object({ runId: z.string() }),
  permission: rowRule("revenueRecognitionRun", "Edit", { id: "runId" }),
  async run(ctx, { runId }) {
    const client = ctx.asCaller.supabase;
    const companyId = ctx.company.id;

    const run = await client
      .from("revenueRecognitionRun")
      .select("periodEnd, status")
      .eq("id", runId)
      .eq("companyId", companyId)
      .maybeSingle();
    if (run.error) {
      return new InternalError({
        message: "Failed to get the run",
        cause: run.error
      });
    }
    if (!run.data) return new NotFoundError({ message: "Run not found" });
    if (run.data.status !== "Draft") {
      return new ConflictError({ message: "Run is not in Draft status" });
    }

    const futureError = await service.futureRunPeriodError(
      client,
      companyId,
      run.data.periodEnd
    );
    if (futureError) return new RuleError({ message: futureError });

    // Each row posts in the period of the month it was scheduled for (the
    // run's own period when that month is Closed).
    const [scheduledLines, dimensions] = await Promise.all([
      // A run claims every due row of the company: past PostgREST's 1000-row
      // cap, an unread month would have no period and fail the post.
      fetchAllRecords(() =>
        client
          .from("revenueRecognitionRunLine")
          .select(
            "id, schedule:revenueRecognitionSchedule!revenueRecognitionRunLine_schedule_fkey(scheduledDate)"
          )
          .eq("runId", runId)
          .eq("companyId", companyId)
          .order("id")
      ),
      client
        .from("dimension")
        .select("id, entityType")
        .eq("companyGroupId", ctx.company.groupId)
        .eq("active", true)
    ]);
    if (scheduledLines.error || !scheduledLines.data) {
      return new InternalError({
        message: "Failed to load revenue recognition run",
        cause: scheduledLines.error
      });
    }

    // Accounting → Periods owns the periods this may create: resolved as
    // the system, for this company, after this run's permission.
    const periods = await service.resolveRunPostingPeriods(
      ctx.asSystem.supabase,
      {
        companyId,
        monthEnds: scheduledLines.data.flatMap((line) =>
          line.schedule ? [monthEndOf(line.schedule.scheduledDate)] : []
        ),
        runPeriodEnd: run.data.periodEnd
      }
    );
    if (!periods.data) {
      return new InternalError({
        message: "Failed to get accounting period",
        cause: periods.error
      });
    }

    const dimensionId = (entityType: string) =>
      (dimensions.data ?? []).find((d) => d.entityType === entityType)?.id;

    const posted = await Result.tryPromise({
      try: () =>
        service.postRevenueRecognitionRun(ctx.asSystem.pg, {
          runId,
          companyId,
          userId: ctx.auditUserId,
          periods: periods.data,
          dimensionIds: {
            customer: dimensionId("Customer"),
            item: dimensionId("Item"),
            location: dimensionId("Location"),
            project: dimensionId("Project"),
            projectElement: dimensionId("ProjectElement"),
            supplier: dimensionId("Supplier")
          }
        }),
      catch: (error) => error
    });
    if (posted.isErr()) {
      return posted.error instanceof service.RunOutOfDateError
        ? new ConflictError({
            message: posted.error.message,
            cause: posted.error
          })
        : service.refusal(
            ctx,
            posted.error,
            "Failed to post revenue recognition run"
          );
    }

    return { id: runId };
  }
});

/**
 * Repeat a posted revenue recognition or lease run for the next month.
 *
 * @remarks
 * Creates a Draft run of the same type for the month after the posted run's
 * period end, claiming every Planned row of the type due by then. Refuses a
 * run that is not Posted, a month that has not started, a month that already
 * has a Draft of the type, and a month with nothing due.
 *
 * @mcp
 */
export const repeatRevenueRecognitionRun = defineServiceFn({
  input: z.object({ runId: z.string() }),
  permission: rowRule("revenueRecognitionRun", "Create", { id: "runId" }),
  async run(ctx, { runId }) {
    const sourceRun = await ctx.asCaller.supabase
      .from("revenueRecognitionRun")
      .select("periodEnd, status, type")
      .eq("id", runId)
      .eq("companyId", ctx.company.id)
      .maybeSingle();
    if (sourceRun.error) {
      return new InternalError({
        message: "Failed to load source run",
        cause: sourceRun.error
      });
    }
    if (!sourceRun.data) return new NotFoundError({ message: "Run not found" });
    if (sourceRun.data.status !== "Posted") {
      return new RuleError({ message: "Only posted runs can be repeated" });
    }
    return service.proposeRunAt(
      ctx,
      getNextPeriodEnd(sourceRun.data.periodEnd),
      sourceRun.data.type
    );
  }
});

/**
 * Reverse a posted revenue recognition or lease run.
 *
 * @remarks
 * Reverses every journal the run posted, each on its own date or on today
 * when its period is Closed, puts its rows back to Planned under the same run
 * and clears what posting stamped (lease schedule lines, contract ledger
 * entries and revenue months), then returns the run to Draft. A legacy
 * revenue run that held only lease rows gives them to the next lease run and
 * is deleted (`deleted`).
 *
 * @mcp destructive
 */
export const reverseRevenueRecognitionRun = defineServiceFn({
  input: z.object({ runId: z.string() }),
  permission: rowRule("revenueRecognitionRun", "Edit", { id: "runId" }),
  async run(ctx, { runId }) {
    const client = ctx.asCaller.supabase;
    const companyId = ctx.company.id;

    // Every journal the run posted, through the schedule rows it holds.
    const lines = await client
      .from("revenueRecognitionRunLine")
      .select(
        "schedule:revenueRecognitionSchedule!revenueRecognitionRunLine_schedule_fkey(journal:journalId(postingDate))"
      )
      .eq("runId", runId)
      .eq("companyId", companyId);
    if (lines.error) {
      return new InternalError({
        message: "Failed to load revenue recognition run",
        cause: lines.error
      });
    }

    // Each journal reverses on its own date, or today when that period is
    // Closed.
    // Accounting → Periods owns the periods this may create: resolved as
    // the system, for this company, after this run's permission.
    const periods = await service.resolveReversalPeriods(
      ctx.asSystem.supabase,
      {
        companyId,
        postingDates: lines.data.flatMap((line) =>
          line.schedule?.journal?.postingDate
            ? [line.schedule.journal.postingDate]
            : []
        )
      }
    );
    if (!periods.data) {
      return new InternalError({
        message: "Failed to get accounting period",
        cause: periods.error
      });
    }

    const reversal = await Result.tryPromise({
      try: () =>
        service.reverseRevenueRecognitionRun(ctx.asSystem.pg, {
          runId,
          periods: periods.data,
          companyId,
          userId: ctx.auditUserId
        }),
      catch: (error) => error
    });
    if (reversal.isErr()) {
      return reversal.error instanceof service.RunReversalError ||
        reversal.error instanceof MoveRefusedError
        ? new RuleError({
            message: reversal.error.message,
            cause: reversal.error
          })
        : new InternalError({
            message: "Failed to reverse revenue recognition run",
            cause: reversal.error
          });
    }
    const reversed = reversal.value;
    return {
      id: runId,
      readableId: reversed.runId,
      deleted: reversed.deleted
    };
  }
});

/**
 * Recalculate a Draft revenue recognition or lease run.
 *
 * @remarks
 * Keeps the run's id and number, releases its rows, runs its type's
 * synthesizers again and claims every Planned row of the type due by its
 * period end. A run with nothing due any more is deleted (`deleted`);
 * `changed` is false when it already held exactly these rows. Refuses a run
 * that is not Draft. Refused before the company's accounting cutover.
 *
 * @mcp
 */
export const recalculateRevenueRecognitionRun = defineServiceFn({
  input: z.object({ runId: z.string() }),
  permission: rowRule("revenueRecognitionRun", "Edit", { id: "runId" }),
  async run(ctx, { runId }) {
    // A run left with nothing due is deleted: the caller goes back to its
    // own type's list.
    const run = await ctx.asCaller.supabase
      .from("revenueRecognitionRun")
      .select("type")
      .eq("id", runId)
      .eq("companyId", ctx.company.id)
      .maybeSingle();

    const result = await invokePosting(
      ctx,
      "recalculate-revenue-recognition-run",
      { runId },
      service.recalculateRevenueRecognitionRun
    );
    if (result.error) {
      return withFailureMessage(
        result.error,
        "Failed to recalculate revenue recognition run"
      );
    }
    return {
      id: runId,
      readableId: result.data.runId,
      type: run.data?.type ?? ("Revenue Recognition" as RunType),
      lineCount: result.data.lineCount,
      changed: result.data.changed,
      deleted: result.data.deleted
    };
  }
});

/**
 * Delete a Draft revenue recognition or lease run.
 *
 * @remarks
 * Releases the rows the run claimed, so a later run can claim them again,
 * then deletes it. A Posted run is never deleted: reverse it first.
 *
 * @mcp destructive
 */
export const deleteRevenueRecognitionRun = defineServiceFn({
  input: z.object({ runId: z.string() }),
  permission: rowRule("revenueRecognitionRun", "Full", { id: "runId" }),
  async run(ctx, { runId }) {
    const run = await ctx.asCaller.supabase
      .from("revenueRecognitionRun")
      .select("type")
      .eq("id", runId)
      .eq("companyId", ctx.company.id)
      .maybeSingle();
    if (run.error) {
      return new InternalError({
        message: "Failed to get the run",
        cause: run.error
      });
    }
    if (!run.data) return new NotFoundError({ message: "Run not found" });

    const deleted = await Result.tryPromise({
      try: () =>
        service.deleteRevenueRecognitionRun(ctx.asSystem.pg, {
          runId,
          companyId: ctx.company.id,
          userId: ctx.auditUserId
        }),
      catch: (error) => error
    });
    if (deleted.isErr()) {
      return service.refusal(ctx, deleted.error, "Failed to delete the run");
    }
    return { id: runId, type: run.data.type };
  }
});

// ── Period close ────────────────────────────────────────────────────────────

/**
 * Lock an accounting period.
 *
 * @remarks
 * Only an Open period can be locked. A Locked period refuses operational
 * documents (receipts, shipments, invoices) and still takes accounting
 * adjustments such as depreciation and disposals. A period must be locked
 * before it can be closed. Refused before the company's accounting cutover.
 * When the company has an active indirect pool that applies to projects, the
 * lock starts the period's indirect rate run (a failed start never fails the
 * lock).
 *
 * @mcp
 */
export const lockPeriod = defineServiceFn({
  input: z.object({ periodId: z.string() }),
  permission: Permissions.Accounting.AccountingPeriods.Edit,
  async run(ctx, { periodId }) {
    const client = ctx.asCaller.supabase;
    const companyId = ctx.company.id;
    const result = await service.lockAccountingPeriod(client, {
      periodId,
      companyId,
      userId: ctx.auditUserId
    });
    if (result.error)
      return service.refusal(ctx, result.error, "Failed to lock period");
    // The lock is the monthly trigger of the indirect rate run
    // (Government Contracting 5b). A failed send never fails the lock.
    const sent = await Result.tryPromise({
      try: async () => {
        const pools = await client
          .from("indirectPool")
          .select("id", { count: "exact", head: true })
          .eq("companyId", companyId)
          .eq("active", true)
          .eq("appliesToProjects", true);
        if (pools.error) throw pools.error;
        if ((pools.count ?? 0) > 0) {
          await trigger("indirect-rates", {
            companyId,
            accountingPeriodId: periodId,
            userId: ctx.auditUserId
          });
        }
      },
      catch: (error) => error
    });
    if (sent.isErr()) {
      periodCloseLogger.warning("Failed to send the indirect rate run", {
        companyId,
        periodId,
        error: sent.error
      });
    }
    return { periodId, closeStatus: "Locked" as const };
  }
});

/**
 * Save the burden settings.
 *
 * @remarks
 * Which rate burdens projects (Provisional or Actual) and whether applied
 * burden posts to the ledger. Government Contracting is a commercial
 * feature: without it the call is refused.
 */
export const updateBurdenSettings = defineServiceFn({
  input: burdenSettingsValidator,
  permission: Permissions.Settings.Accounting.Edit,
  async run(ctx, input) {
    const companyId = ctx.company.id;
    const saved = await Result.tryPromise({
      try: () =>
        updateBurdenSettingsEe(ctx.asCaller.supabase, {
          ...input,
          companyId,
          userId: ctx.auditUserId
        }),
      catch: (error) => error
    });
    if (saved.isErr()) {
      if (!(saved.error instanceof EntitlementError)) throw saved.error;
      return new EntitlementError({
        message: "Upgrade to use indirect rates"
      });
    }
    const update = saved.value;
    if (update.error) {
      periodCloseLogger.error("Failed to update the burden settings", {
        companyId,
        error: update.error
      });
      return new InternalError({
        message: "Failed to save the burden settings",
        cause: update.error
      });
    }
    return { success: true, message: "Burden settings saved" };
  }
});

/**
 * Compute burden for a locked period.
 *
 * @remarks
 * Runs the period's indirect rates, posts the burden catch-up to each
 * project and bills it on Cost Plus lines (the close task "Compute burden
 * for the period"). Lock the period first. Government Contracting is a
 * commercial feature: without it the call is refused.
 */
export const computePeriodBurden = defineServiceFn({
  input: z.object({ periodId: z.string() }),
  permission: Permissions.Accounting.AccountingPeriods.Edit,
  async run(ctx, { periodId }) {
    const companyId = ctx.company.id;
    const computed = await Result.tryPromise({
      try: () =>
        runIndirectRatePeriod(ctx.asSystem.pg, {
          companyId,
          userId: ctx.auditUserId,
          accountingPeriodId: periodId
        }),
      catch: (error) => error
    });
    if (computed.isErr()) {
      if (computed.error instanceof EntitlementError) {
        return new EntitlementError({ message: computed.error.message });
      }
      periodCloseLogger.error("Failed to compute burden", {
        companyId,
        periodId,
        error: computed.error
      });
      return new InternalError({
        message: "Failed to compute burden",
        cause: computed.error
      });
    }
    const result = computed.value;
    if (result.error) return new RuleError({ message: result.error.message });
    return { periodId, burdenComputed: true as const };
  }
});

/**
 * Close earned value for a locked period.
 *
 * @remarks
 * Writes the earned value snapshot of every project with work packages for
 * the period (the close task "Close earned value for the period"). Lock the
 * period first. A project without a baseline gets no snapshot: `warnings`
 * says so. Government Contracting is a commercial feature: without it the
 * call is refused.
 */
export const closePeriodEarnedValue = defineServiceFn({
  input: z.object({ periodId: z.string() }),
  permission: Permissions.Accounting.AccountingPeriods.Edit,
  async run(ctx, { periodId }) {
    const companyId = ctx.company.id;
    const closed = await Result.tryPromise({
      try: () =>
        closeEarnedValuePeriod(ctx.asSystem.pg, {
          companyId,
          userId: ctx.auditUserId,
          accountingPeriodId: periodId
        }),
      catch: (error) => error
    });
    if (closed.isErr()) {
      if (closed.error instanceof EntitlementError) {
        return new EntitlementError({ message: closed.error.message });
      }
      periodCloseLogger.error("Failed to close earned value", {
        companyId,
        periodId,
        error: closed.error
      });
      return new InternalError({
        message: "Failed to close earned value",
        cause: closed.error
      });
    }
    const result = closed.value;
    if (result.error) return new RuleError({ message: result.error.message });
    return { periodId, ...result.data };
  }
});

/**
 * Unlock an accounting period.
 *
 * @remarks
 * Only a Locked period can be unlocked. It returns to Open.
 *
 * @mcp
 */
export const unlockPeriod = defineServiceFn({
  input: z.object({ periodId: z.string() }),
  permission: Permissions.Accounting.AccountingPeriods.Edit,
  async run(ctx, { periodId }) {
    const result = await service.unlockAccountingPeriod(ctx.asCaller.supabase, {
      periodId,
      companyId: ctx.company.id,
      userId: ctx.auditUserId
    });
    if (result.error) {
      return service.refusal(ctx, result.error, "Failed to unlock period");
    }
    return { periodId, closeStatus: "Open" as const };
  }
});

/**
 * Reopen a closed accounting period.
 *
 * @remarks
 * Only a Closed period can be reopened, and only when no later period is
 * still Closed: periods reopen from the most recent close backwards. It
 * returns to Open, its close stamps are cleared, and the balance snapshots
 * of it and of every later period are deleted. Postings dated in it are
 * accepted again until it is locked and closed again. Needs Full on
 * Accounting Periods.
 *
 * @mcp
 */
export const reopenPeriod = defineServiceFn({
  input: z.object({ periodId: z.string() }),
  permission: Permissions.Accounting.AccountingPeriods.Full,
  async run(ctx, { periodId }) {
    const result = await service.reopenAccountingPeriod(ctx.asSystem.pg, {
      periodId,
      companyId: ctx.company.id,
      userId: ctx.auditUserId
    });
    if (result.error) {
      return service.refusal(ctx, result.error, "Failed to reopen period");
    }
    return { periodId, closeStatus: "Open" as const };
  }
});

/**
 * Close an accounting period.
 *
 * @remarks
 * Evaluates the period's close checklist and refuses while a Blocker check
 * fails or a required task is still Open (the refusal says which). Then it
 * records the final state of the automatic tasks, closes the period and
 * snapshots every account's balance at its end. Periods close in order.
 * Refused before the company's accounting cutover.
 *
 * @mcp
 */
export const closePeriod = defineServiceFn({
  input: z.object({ periodId: z.string() }),
  permission: Permissions.Accounting.AccountingPeriods.Edit,
  async run(ctx, { periodId }) {
    const result = await service.closePeriodWithChecklist(
      ctx.asCaller.supabase,
      ctx.asSystem.pg,
      {
        companyId: ctx.company.id,
        companyGroupId: ctx.company.groupId,
        periodId,
        userId: ctx.auditUserId
      }
    );
    if (result.error)
      return service.refusal(ctx, result.error, "Failed to close period");
    return { periodId };
  }
});

/**
 * Create the run a period close task waits on.
 *
 * @remarks
 * `run` names it: a revenue recognition, lease or depreciation run for the
 * period's end date. Refuses a period that ends in a month that has not
 * started, and a period that already has a Draft run of that kind
 * (recalculate it instead). Otherwise it creates the run, which
 * refuses a period with nothing due.
 *
 * @mcp
 */
export const createRunForPeriod = defineServiceFn({
  input: z.object({
    periodId: z.string(),
    run: z.enum([...runTypes, "Depreciation"])
  }),
  permission: {
    by: "run",
    rules: {
      "Revenue Recognition": Permissions.Accounting.RevenueRecognition.Edit,
      Lease: Permissions.Accounting.Leases.Edit,
      Depreciation: Permissions.Accounting.Depreciation.Edit
    }
  },
  async run(ctx, { periodId, run }) {
    const client = ctx.asCaller.supabase;
    const period = await client
      .from("accountingPeriod")
      .select("endDate")
      .eq("id", periodId)
      .eq("companyId", ctx.company.id)
      .maybeSingle();
    if (period.error) {
      return new InternalError({
        message: "Failed to load the period",
        cause: period.error
      });
    }
    if (!period.data) return new NotFoundError({ message: "Period not found" });
    const periodEnd = period.data.endDate;

    if (run !== "Depreciation") {
      const created = await service.proposeRunAt(ctx, periodEnd, run);
      return created instanceof Error ? created : { ...created, run };
    }

    const futureError = await service.futureRunPeriodError(
      client,
      ctx.company.id,
      periodEnd
    );
    if (futureError) return new RuleError({ message: futureError });

    // One Draft per period: recalculate it rather than make another.
    const existingDraft = await client
      .from("depreciationRun")
      .select("id, depreciationRunId")
      .eq("periodEnd", periodEnd)
      .eq("companyId", ctx.company.id)
      .eq("status", "Draft")
      .limit(1)
      .maybeSingle();
    if (existingDraft.data) {
      return new ConflictError({
        message: `${existingDraft.data.depreciationRunId} is already a draft for this period. Recalculate it instead.`,
        cause: { draftRunId: existingDraft.data.id }
      });
    }

    const created = await service.createDepreciationRunAt(ctx, periodEnd);
    return created instanceof Error ? created : { ...created, run };
  }
});

/**
 * Mark a period close task done.
 *
 * @remarks
 * For Action and Manual tasks: an automatic task is evaluated by the system
 * and cannot be completed by hand. `notes` are kept on the task. Refused
 * while the task's period is Closed.
 *
 * @mcp
 */
export const closeTaskComplete = defineServiceFn({
  input: z.object({ taskId: z.string(), notes: z.string().optional() }),
  permission: Permissions.Accounting.AccountingPeriods.Edit,
  async run(ctx, { taskId, notes }) {
    const result = await service.completeCloseTask(ctx.asCaller.supabase, {
      taskId,
      notes,
      companyId: ctx.company.id,
      userId: ctx.auditUserId
    });
    if (result.error) {
      return service.refusal(ctx, result.error, "Failed to complete task");
    }
    return { taskId, status: "Done" as const };
  }
});

/**
 * Skip a period close task, with a reason.
 *
 * @remarks
 * A Blocker task can never be skipped: resolve what it checks instead. The
 * reason is required. Refused while the task's period is Closed.
 *
 * @mcp
 */
export const closeTaskSkip = defineServiceFn({
  input: z.object({ taskId: z.string(), skippedReason: z.string() }),
  permission: Permissions.Accounting.AccountingPeriods.Edit,
  async run(ctx, { taskId, skippedReason }) {
    const result = await service.skipCloseTask(ctx.asCaller.supabase, {
      taskId,
      skippedReason,
      companyId: ctx.company.id,
      userId: ctx.auditUserId
    });
    if (result.error)
      return service.refusal(ctx, result.error, "Failed to skip task");
    return { taskId, status: "Skipped" as const };
  }
});

// ── Journal entries ─────────────────────────────────────────────────────────

/**
 * Create an empty Draft manual journal entry.
 *
 * @remarks
 * Takes the next journal entry number. Add its lines and post it with
 * `saveJournalEntry`.
 *
 * @mcp
 */
export const createJournalEntry = defineServiceFn({
  input: z.object({}),
  permission: Permissions.Accounting.JournalEntries.Create,
  async run(ctx) {
    const created = await invokeCreate(ctx, {
      type: "journalEntry"
    });
    if (created.error || !created.data) {
      return new InternalError({
        message: "Failed to create journal entry",
        cause: created.error
      });
    }
    return { id: String(created.data.id) };
  }
});

/**
 * Copy a journal entry into a new Draft.
 *
 * @remarks
 * Creates a Draft manual journal entry with the next number, dated company
 * today, with the original's description and its lines: account, description,
 * debit or credit, and dimensions. Document keys are not copied. The original
 * can have any status and is not changed. Edit the copy and post it with
 * `saveJournalEntry`.
 *
 * @param id - The journal to copy (its `id`, not its journal entry number).
 * @returns The new Draft's `id` and journal entry number.
 * @mcp
 */
export const copyJournalEntry = defineServiceFn({
  input: z.object({ id: z.string() }),
  permission: Permissions.Accounting.JournalEntries.Edit,
  async run(ctx, { id }) {
    const db = ctx.asSystem.pg;
    const postingDate = datetime
      .today(await getCompanyTimeZone(db, ctx.company.id))
      .toString();
    const copy = await service.copyJournalEntry(db, {
      id,
      companyId: ctx.company.id,
      userId: ctx.auditUserId,
      postingDate
    });
    if (!copy) return new NotFoundError({ message: "Journal entry not found" });
    return copy;
  }
});

/**
 * Save a Draft manual journal entry with its lines, and post it.
 *
 * @remarks
 * Every line needs an account and exactly one of a debit or a credit. The
 * lines replace the entry's stored lines: a line whose `id` matches a stored
 * one is updated in place, any other is inserted, and stored lines not sent
 * are deleted. Only a Draft entry of the company can be saved. With `post`
 * the entry is then posted, which refuses an entry whose debits and credits
 * differ, and refuses before the company's accounting cutover. A posting date
 * before 1900 is refused.
 *
 * @mcp destructive
 */
export const saveJournalEntry = defineServiceFn({
  input: z.object({
    journalEntryId: z.string(),
    postingDate: z.string(),
    description: z.string().optional(),
    lines: z.array(journalLineInput),
    post: z.boolean().optional()
  }),
  permission: Permissions.Accounting.JournalEntries.Edit,
  async run(ctx, { journalEntryId, postingDate, description, lines, post }) {
    if (!postingDate) {
      return new ValidationError({ message: "Posting date is required" });
    }
    for (const line of lines) {
      if (!line.accountId) {
        return new ValidationError({
          message: "Each line must have an account"
        });
      }
      if (
        (line.debit <= 0 && line.credit <= 0) ||
        (line.debit > 0 && line.credit > 0)
      ) {
        return new ValidationError({
          message: "Each line must have either a debit or credit amount"
        });
      }
    }

    const saved = await service.saveJournalEntryWithLines(
      ctx.asCaller.supabase,
      {
        journalEntryId,
        postingDate,
        description,
        updatedBy: ctx.auditUserId,
        lines,
        companyId: ctx.company.id,
        companyGroupId: ctx.company.groupId
      }
    );
    if (saved.error) {
      return service.refusal(ctx, saved.error, "Failed to save journal entry");
    }

    if (post) {
      const posted = await service.postJournalEntry(
        ctx.asCaller.supabase,
        journalEntryId,
        ctx.auditUserId
      );
      if (posted.error) {
        return service.refusal(
          ctx,
          posted.error,
          "Failed to post journal entry"
        );
      }
    }
    return { journalEntryId, posted: post === true };
  }
});

// ── Fixed assets ────────────────────────────────────────────────────────────
/**
 * Take a fixed asset out of service.
 *
 * @remarks
 * Records today (in the company's time zone) and the reason. The asset stays
 * Active and keeps depreciating; its fleet status reads In Maintenance, and
 * it cannot be returned to inventory until it is back in service. Refuses an
 * asset that is Disposed or already out of service, and a unit on rent:
 * return it from its rental agreement, which can take it out of service.
 *
 * @mcp
 */
export const takeFixedAssetOutOfService = defineServiceFn({
  input: z.object({
    fixedAssetId: z.string(),
    reason: z.string().trim().min(1, { message: "Reason is required" })
  }),
  permission: Permissions.Accounting.Assets.Edit,
  async run(ctx, { fixedAssetId, reason }) {
    const client = ctx.asCaller.supabase;
    const companyId = ctx.company.id;
    const refused = await service.outOfServiceRefusal(
      client,
      ctx.asSystem.supabase,
      fixedAssetId,
      companyId
    );
    if (refused) {
      return refusal(refused.category, {
        message: refused.message,
        cause: refused.cause
      });
    }

    const result = await service.setFixedAssetOutOfService(client, {
      id: fixedAssetId,
      companyId,
      reason,
      since: await service.getCompanyToday(client, companyId),
      updatedBy: ctx.auditUserId
    });
    if (result.error) {
      return new InternalError({
        message: "Failed to take the asset out of service",
        cause: result.error
      });
    }
    return { fixedAssetId };
  }
});

/**
 * Place a purchased fixed asset in service.
 *
 * @remarks
 * A receipt or a purchase invoice puts a fixed asset on the books at cost
 * and leaves it out of service: it does not depreciate. This sets the day it
 * went into service, and depreciation starts in that month. Refuses a date
 * after today or before the asset was acquired, an asset that is not Active
 * (capitalize an asset Under Construction instead), an asset already in
 * service on another date, and a date a Draft or Posted depreciation run
 * covers. Sending the same date again succeeds and changes nothing.
 *
 * @param inServiceDate - The day the asset went into service, YYYY-MM-DD.
 *
 * @mcp
 */
export const placeFixedAssetInService = defineServiceFn({
  input: service.placeFixedAssetInServiceInput,
  permission: Permissions.Accounting.Assets.Edit,
  async run(ctx, input) {
    return run(ctx, "place-fixed-asset-in-service", () =>
      service.placeFixedAssetInService(ctx, input)
    );
  }
});

/**
 * Return a fixed asset to service.
 *
 * @remarks
 * Clears the out-of-service date and reason. Its fleet status reads
 * Available (or On Rent / Reserved) again.
 *
 * @mcp
 */
export const returnFixedAssetToService = defineServiceFn({
  input: z.object({ fixedAssetId: z.string() }),
  permission: Permissions.Accounting.Assets.Edit,
  async run(ctx, { fixedAssetId }) {
    const result = await service.returnFixedAssetToService(
      ctx.asCaller.supabase,
      {
        id: fixedAssetId,
        companyId: ctx.company.id,
        updatedBy: ctx.auditUserId
      }
    );
    if (result.error) {
      return new InternalError({
        message: "Failed to return the asset to service",
        cause: result.error
      });
    }
    return { fixedAssetId };
  }
});

// A construction-in-progress asset collects purchased cost alongside job
// cost, so it can still be purchased while Under Construction; receipt and
// invoice posting add a CIP cost row and leave its status alone.
const PURCHASABLE_ASSET_STATUSES: string[] = ["Draft", "Under Construction"];

/**
 * Buy a fixed asset: a Draft purchase order with one Fixed Asset line.
 *
 * @remarks
 * Only a Draft or Under Construction asset can be purchased. The order is for
 * `supplierId`, at the asset's location (else the caller's default
 * location), with one line for the asset: quantity 1, price 0, to be priced
 * on the order. Receiving and invoicing the line capitalize the asset.
 *
 * @mcp
 */
export const purchaseFixedAsset = defineServiceFn({
  input: z.object({ fixedAssetId: z.string(), supplierId: z.string() }),
  permission: Permissions.Purchasing.PurchaseOrders.Create,
  async run(ctx, { fixedAssetId, supplierId }) {
    const client = ctx.asCaller.supabase;
    const companyId = ctx.company.id;

    const [asset, defaults] = await Promise.all([
      service.getFixedAsset(client, fixedAssetId, companyId),
      getUserDefaults(client, ctx.auditUserId, companyId)
    ]);
    if (asset.error || !asset.data) {
      return new NotFoundError({
        message: "Failed to get fixed asset",
        cause: asset.error
      });
    }
    if (!PURCHASABLE_ASSET_STATUSES.includes(asset.data.status)) {
      return new RuleError({
        message: "Only a Draft or Under Construction asset can be purchased"
      });
    }

    const locationId = asset.data.locationId ?? defaults.data?.locationId ?? "";

    const order = await insertPurchaseOrder(client, {
      supplierId,
      defaultSupplierParty: true,
      locationId,
      status: "Draft",
      purchaseOrderType: "Purchase",
      companyId,
      companyGroupId: ctx.company.groupId,
      createdBy: ctx.auditUserId
    });
    if (order.error || !order.data) {
      return new InternalError({
        message: "Failed to create purchase order",
        cause: order.error
      });
    }
    const purchaseOrderId = order.data.id;

    // The line takes the supplier's tax code (or bare percent). Its price is
    // entered later, so the amount stays 0 until then.
    const resolvedTax = await service.resolveLineTaxes(client, companyId, {
      source: "purchase",
      supplierId,
      date: datetime
        .today(await getCompanyTimeZone(client, companyId))
        .toString()
    });

    const line = await upsertPurchaseOrderLine(client, {
      purchaseOrderId,
      purchaseOrderLineType: "Fixed Asset",
      assetId: fixedAssetId,
      description: asset.data.name,
      locationId,
      purchaseQuantity: 1,
      supplierUnitPrice: 0,
      supplierShippingCost: 0,
      supplierTaxAmount: 0,
      taxCodeId: resolvedTax.data?.taxCodeId ?? undefined,
      taxPercent: round(resolvedTax.data?.taxPercent ?? 0),
      exchangeRate: 1,
      purchaseUnitOfMeasureCode: "EA",
      inventoryUnitOfMeasureCode: "EA",
      conversionFactor: 1,
      companyId,
      createdBy: ctx.auditUserId
    });
    if (line.error) {
      // No order without its asset line: the caller would be left with an
      // empty Draft it may not be allowed to delete.
      const removed = await ctx.asSystem.supabase
        .from("purchaseOrder")
        .delete()
        .eq("id", purchaseOrderId)
        .eq("companyId", companyId);
      return new InternalError({
        message: "Failed to add the asset to the purchase order",
        cause: { line: line.error, cleanup: removed.error }
      });
    }
    return { purchaseOrderId };
  }
});

/**
 * Sell a fixed asset: a Draft sales order with one Fixed Asset line.
 *
 * @remarks
 * Only an Active or Fully Depreciated asset can be sold. The order is for
 * `customerId`, at the asset's location (else the caller's default
 * location), with one line for the asset priced at its net book value
 * (acquisition cost less accumulated depreciation). Shipping and invoicing
 * the line dispose of the asset.
 *
 * @mcp
 */
export const sellFixedAsset = defineServiceFn({
  input: z.object({ fixedAssetId: z.string(), customerId: z.string() }),
  permission: Permissions.Sales.SalesOrders.Create,
  async run(ctx, { fixedAssetId, customerId }) {
    const client = ctx.asCaller.supabase;
    const companyId = ctx.company.id;

    const [asset, defaults] = await Promise.all([
      service.getFixedAsset(client, fixedAssetId, companyId),
      getUserDefaults(client, ctx.auditUserId, companyId)
    ]);
    if (asset.error || !asset.data) {
      return new NotFoundError({
        message: "Failed to get fixed asset",
        cause: asset.error
      });
    }
    if (!fixedAssetStatus.is("sellable", asset.data.status)) {
      return new RuleError({ message: "Only active assets can be sold" });
    }

    const order = await insertSalesOrder(client, {
      customerId,
      locationId: asset.data.locationId ?? defaults.data?.locationId ?? "",
      status: "Draft",
      companyId,
      companyGroupId: ctx.company.groupId,
      createdBy: ctx.auditUserId
    });
    if (order.error || !order.data) {
      return new InternalError({
        message: "Failed to create sales order",
        cause: order.error
      });
    }
    const salesOrderId = order.data.id;

    // The order's default tax (ship-to, then customer), as any new line takes.
    const tax = await resolveSalesDocumentTaxes(client, companyId, {
      document: "salesOrder",
      documentId: salesOrderId
    });

    const line = await client.from("salesOrderLine").insert({
      salesOrderId,
      salesOrderLineType: "Fixed Asset",
      assetId: fixedAssetId,
      description: asset.data.name,
      saleQuantity: 1,
      unitPrice: round(
        Number(asset.data.acquisitionCost) -
          Number(asset.data.accumulatedDepreciation)
      ),
      locationId: asset.data.locationId ?? "",
      taxPercent: tax.data?.document.taxPercent ?? 0,
      taxCodeId: tax.data?.document.taxCodeId ?? null,
      exchangeRate: 1,
      companyId,
      createdBy: ctx.auditUserId
    });
    if (line.error) {
      // No order without its asset line, as `purchaseFixedAsset`.
      const removed = await ctx.asSystem.supabase
        .from("salesOrder")
        .delete()
        .eq("id", salesOrderId)
        .eq("companyId", companyId);
      return new InternalError({
        message: "Failed to add the asset to the sales order",
        cause: { line: line.error, cleanup: removed.error }
      });
    }
    return { salesOrderId };
  }
});

/**
 * Scrap a fixed asset.
 *
 * @remarks
 * Only an Active or Fully Depreciated asset can be disposed. Posts the
 * disposal journal on `disposalDate`, in that date's period: Dr accumulated
 * depreciation, Dr the class's loss on disposal account for the whole net
 * book value, Cr the asset account at cost. Records the disposal (no
 * proceeds) and sets the asset Disposed. A sale goes through a sales order
 * instead (`sellFixedAsset`). Refused before the company's accounting
 * cutover.
 *
 * @mcp destructive
 */
export const disposeFixedAsset = defineServiceFn({
  input: z.object({
    fixedAssetId: z.string(),
    disposalDate: z.string().min(1, { message: "Disposal date is required" })
  }),
  permission: Permissions.Accounting.Assets.Edit,
  async run(ctx, { fixedAssetId, disposalDate }) {
    const client = ctx.asCaller.supabase;
    const companyId = ctx.company.id;

    const [asset, dimensions] = await Promise.all([
      client
        .from("fixedAsset")
        .select("*, fixedAssetClass:fixedAssetClassId(*)")
        .eq("id", fixedAssetId)
        .eq("companyId", companyId)
        .single(),
      client
        .from("dimension")
        .select("id, entityType")
        .eq("companyGroupId", ctx.company.groupId)
        .eq("active", true)
    ]);
    if (asset.error || !asset.data.fixedAssetClass) {
      return new NotFoundError({
        message: "Failed to get asset",
        cause: asset.error
      });
    }
    if (!fixedAssetStatus.next(asset.data.status).includes("Disposed")) {
      return new RuleError({
        message: "Only Active or Fully Depreciated assets can be disposed"
      });
    }
    const assetClass = asset.data.fixedAssetClass;

    // Accounting → Periods owns the period: found or created as the system,
    // for this company, after this page's permission.
    const period = await service.getOrCreateAccountingPeriod(
      ctx.asSystem.supabase,
      companyId,
      disposalDate,
      "accounting"
    );
    if (period.error || !period.data) {
      return withFailureMessage(
        refusal(period.error),
        "Failed to get accounting period"
      );
    }

    const dimensionId = (entityType: string) =>
      (dimensions.data ?? []).find((d) => d.entityType === entityType)?.id;

    const accountingPeriodId = period.data;
    const posted = await Result.tryPromise({
      try: () =>
        service.postDisposal(ctx.asSystem.pg, {
          fixedAssetId,
          fixedAssetReadableId: asset.data.fixedAssetId,
          disposalDate,
          disposalMethod: "Scrapping",
          acquisitionCost: Number(asset.data.acquisitionCost),
          accumulatedDepreciation: Number(asset.data.accumulatedDepreciation),
          locationId: asset.data.locationId,
          fixedAssetClassId: asset.data.fixedAssetClassId,
          assetAccountId: assetClass.assetAccountId,
          accumulatedDepreciationAccountId:
            assetClass.accumulatedDepreciationAccountId,
          lossOnDisposalAccountId: assetClass.lossOnDisposalAccountId,
          accountingPeriodId,
          locationDimensionId: dimensionId("Location"),
          assetClassDimensionId: dimensionId("FixedAssetClass"),
          companyId,
          userId: ctx.auditUserId
        }),
      catch: (error) => error
    });
    if (posted.isErr()) {
      return service.refusal(
        ctx,
        posted.error,
        "Failed to post asset disposal"
      );
    }
    return { fixedAssetId };
  }
});

/**
 * Register a Draft fixed asset onto the books.
 *
 * @remarks
 * Posts the acquisition journal on `acquisitionDate`: Dr the class's asset
 * account at `acquisitionCost`, Cr accumulated depreciation for an asset
 * capitalized mid-life (`accumulatedDepreciation`), Cr retained earnings for
 * the net book value. The journal is Provisional before the company's
 * accounting cutover and Posted after it, in that date's period. Then the
 * asset becomes Active, or Under Construction in a construction-in-progress
 * class, in the same transaction. Only a Draft asset can be registered.
 *
 * @mcp
 */
export const registerFixedAsset = defineServiceFn({
  input: z.object({
    fixedAssetId: z.string(),
    acquisitionCost: z
      .number()
      .positive({ message: "Acquisition cost must be positive" }),
    acquisitionDate: z
      .string()
      .min(1, { message: "Acquisition date is required" }),
    accumulatedDepreciation: z
      .number()
      .min(0, { message: "Accumulated depreciation must be >= 0" }),
    depreciationStartDate: z
      .string()
      .min(1, { message: "Depreciation start date is required" })
  }),
  permission: Permissions.Accounting.Assets.Edit,
  async run(ctx, { fixedAssetId, ...registration }) {
    const client = ctx.asCaller.supabase;
    const companyId = ctx.company.id;

    const [asset, defaults, dimensions] = await Promise.all([
      client
        .from("fixedAsset")
        .select(
          "fixedAssetId, locationId, fixedAssetClassId, fixedAssetClass:fixedAssetClassId(assetAccountId, accumulatedDepreciationAccountId, isConstructionInProgress)"
        )
        .eq("id", fixedAssetId)
        .eq("companyId", companyId)
        .single(),
      service.getDefaultAccounts(client, companyId),
      client
        .from("dimension")
        .select("id, entityType")
        .eq("companyGroupId", ctx.company.groupId)
        .eq("active", true)
    ]);
    if (asset.error || !asset.data?.fixedAssetClass) {
      return new NotFoundError({
        message: "Failed to get fixed asset",
        cause: asset.error
      });
    }
    if (defaults.error) {
      return new InternalError({
        message: "Failed to get the default accounts",
        cause: defaults.error
      });
    }
    if (dimensions.error) {
      return new InternalError({
        message: "Failed to resolve dimensions",
        cause: dimensions.error
      });
    }

    const assetClass = asset.data.fixedAssetClass;
    const dimensionId = (entityType: string) =>
      dimensions.data.find((d) => d.entityType === entityType)?.id;

    // A GL entry (Dr asset / Cr owner equity) rather than a bare status
    // flip, so no capitalized asset exists without a journal. An asset in a
    // construction-in-progress class is registered as Under Construction: it
    // accumulates cost until it is capitalized into its in-service class,
    // and is not depreciated before then.
    const registered = await Result.tryPromise({
      try: () =>
        service.postAssetRegistration(ctx.asSystem.pg, {
          fixedAssetId,
          fixedAssetReadableId: asset.data.fixedAssetId,
          registration,
          posting: {
            locationId: asset.data.locationId,
            fixedAssetClassId: asset.data.fixedAssetClassId,
            assetAccountId: assetClass.assetAccountId,
            accumulatedDepreciationAccountId:
              assetClass.accumulatedDepreciationAccountId,
            offsetAccountId: defaults.data.retainedEarningsAccount,
            locationDimensionId: dimensionId("Location"),
            assetClassDimensionId: dimensionId("FixedAssetClass"),
            resolveAccountingPeriodId: async (postingDate) => {
              // Accounting → Periods owns the period: found or created as
              // the system, for this company.
              const period = await service.getOrCreateAccountingPeriod(
                ctx.asSystem.supabase,
                companyId,
                postingDate,
                "accounting"
              );
              if (period.error || !period.data) {
                throw new Error(
                  period.error?.message ?? "Failed to get accounting period"
                );
              }
              return period.data;
            }
          },
          status: assetClass.isConstructionInProgress
            ? "Under Construction"
            : "Active",
          companyId,
          userId: ctx.auditUserId
        }),
      catch: (error) => error
    });
    if (registered.isErr()) {
      return service.refusal(ctx, registered.error, "Failed to register asset");
    }
    return { fixedAssetId };
  }
});

// ── Currencies and exchange rates ───────────────────────────────────────────

/**
 * Pin a currency's exchange rate for the company.
 *
 * @remarks
 * `rate` is units of the currency per one unit of the base currency. A pin
 * always beats the daily market rate until it is reset. The base currency's
 * rate is always 1 and cannot be pinned.
 *
 * @mcp
 */
export const overrideExchangeRate = defineServiceFn({
  input: z.object({
    currencyCode: z.string().trim().min(1, { message: "Currency is required" }),
    rate: z.number().positive({ message: "Rate must be positive" })
  }),
  permission: Permissions.Accounting.ExchangeRates.Edit,
  async run(ctx, { currencyCode, rate }) {
    const client = ctx.asCaller.supabase;
    // The resolver checks base before overrides, so a pin on the base code
    // would be dead data (and turn wrong the day the base changes).
    const company = await client
      .from("company")
      .select("baseCurrencyCode")
      .eq("id", ctx.company.id)
      .single();
    if (company.data?.baseCurrencyCode === currencyCode) {
      return new RuleError({
        message: "The base currency's exchange rate is always 1"
      });
    }

    const result = await service.upsertExchangeRateOverride(client, {
      companyId: ctx.company.id,
      currencyCode,
      rate,
      createdBy: ctx.auditUserId,
      updatedBy: ctx.auditUserId
    });
    if (result.error) {
      return new InternalError({
        message: "Failed to update exchange rate",
        cause: result.error
      });
    }
    return { currencyCode, rate };
  }
});

/**
 * Reset a currency to the market exchange rate.
 *
 * @remarks
 * Removes the company's pinned rate for the currency, so the daily market
 * rate applies again.
 *
 * @mcp destructive
 */
export const resetExchangeRate = defineServiceFn({
  input: z.object({
    currencyCode: z.string().min(1, { message: "Currency code is required" })
  }),
  permission: Permissions.Accounting.ExchangeRates.Edit,
  async run(ctx, { currencyCode }) {
    const result = await service.deleteExchangeRateOverride(
      ctx.asCaller.supabase,
      ctx.company.id,
      currencyCode
    );
    if (result.error) {
      return new InternalError({
        message: "Failed to reset exchange rate",
        cause: result.error
      });
    }
    return { currencyCode };
  }
});

/**
 * Update a currency's settings, and pin its exchange rate when it was edited.
 *
 * @remarks
 * Saves the decimal places, the historical exchange rate and the custom
 * fields for the company group. `rate` is pinned as the company's rate only
 * when it differs from `displayedRate` (the rate the caller showed, so a
 * market move while editing is not an edit) and from the rate in effect,
 * compared at the internal scale; the base currency is never pinned. Both
 * writes are one transaction.
 *
 * @mcp
 */
export const updateCurrency = defineServiceFn({
  input: z.object({
    currencyId: z.string(),
    code: z.string(),
    decimalPlaces: z.number().min(0).max(4),
    historicalExchangeRate: z.number().positive().optional(),
    rate: z.number().positive().optional(),
    displayedRate: z.number().optional(),
    customFields: z
      .record(z.string(), z.union([z.string(), z.number(), z.boolean()]))
      .optional()
  }),
  permission: Permissions.Accounting.ExchangeRates.Edit,
  async run(ctx, input) {
    const companyId = ctx.company.id;
    const { rate, displayedRate } = input;

    let overrideRate: number | null = null;
    if (
      rate !== undefined &&
      (displayedRate === undefined || round(displayedRate) !== round(rate))
    ) {
      const current = await service.getExchangeRates(
        ctx.asCaller.supabase,
        companyId
      );
      if (current.error) {
        return new InternalError({
          message: "Failed to read the current exchange rate",
          cause: current.error
        });
      }
      const resolved = current.data.find((r) => r.currencyCode === input.code);
      if (
        resolved?.source !== "base" &&
        (resolved?.rate == null || round(Number(resolved.rate)) !== round(rate))
      ) {
        overrideRate = rate;
      }
    }

    const updated = await Result.tryPromise({
      try: () =>
        service.saveCurrencyWithRateOverride(ctx.asSystem.pg, {
          currencyId: input.currencyId,
          companyId,
          companyGroupId: ctx.company.groupId,
          userId: ctx.auditUserId,
          config: {
            decimalPlaces: input.decimalPlaces,
            historicalExchangeRate: input.historicalExchangeRate ?? null,
            customFields: input.customFields ?? {}
          },
          overrideRate
        }),
      catch: (cause) =>
        classify(cause)?.constraint === "currency_bank_precision"
          ? new RuleError({
              message:
                "Bank activity in this group locks the currency decimal places."
            })
          : new InternalError({ message: "Failed to update currency", cause })
    });
    if (updated.isErr()) return updated.error;
    if (!updated.value)
      return new NotFoundError({ message: "Currency not found" });
    return { currencyId: input.currencyId };
  }
});

// ── Chart of accounts ───────────────────────────────────────────────────────

/**
 * Move an account to another group in the chart of accounts.
 *
 * @remarks
 * `parentId` is the group account it moves under; without it the account
 * moves to the top of the chart. It takes the new group's class and balance
 * type (Balance Sheet or Income Statement), and a ledger account also takes
 * the group's account type. The parent must be a group of
 * the company group's chart, and not the account itself or one of its own
 * accounts.
 *
 * @mcp
 */
export const moveAccount = defineServiceFn({
  input: z.object({ accountId: z.string(), parentId: z.string().optional() }),
  permission: Permissions.Accounting.ChartOfAccounts.Edit,
  async run(ctx, { accountId, parentId }) {
    const client = ctx.asCaller.supabase;
    let update: {
      parentId: string | null;
      updatedBy: string;
      class?: Database["public"]["Enums"]["glAccountClass"];
      incomeBalance?: Database["public"]["Enums"]["glIncomeBalance"];
      accountType?: Database["public"]["Enums"]["accountType"];
      cashFlowCategory?: null;
    } = { parentId: parentId || null, updatedBy: ctx.auditUserId };

    if (parentId) {
      const accounts = await client
        .from("account")
        .select("id, parentId, isGroup, class, incomeBalance, accountType")
        .eq("companyGroupId", ctx.company.groupId);
      if (accounts.error) {
        return new InternalError({
          message: "Failed to get parent account",
          cause: accounts.error
        });
      }
      const refused = accountMoveRefusal(accounts.data, accountId, parentId);
      if (refused) return new RuleError({ message: refused });
      const parent = accounts.data.find((a) => a.id === parentId);
      const moved = accounts.data.find((a) => a.id === accountId);
      update = {
        ...update,
        class: parent?.class ?? undefined,
        incomeBalance: parent?.incomeBalance ?? undefined,
        cashFlowCategory:
          parent?.incomeBalance === "Income Statement" ? null : undefined,
        // A ledger account takes its group's type, as the account form does.
        accountType:
          moved && !moved.isGroup
            ? (parent?.accountType ?? undefined)
            : undefined
      };
    }

    const result = await client
      .from("account")
      .update(update)
      .eq("id", accountId)
      .eq("companyGroupId", ctx.company.groupId)
      .select("id")
      .single();
    if (result.error) {
      return withFailureMessage(
        refusal(result.error),
        "Failed to move account"
      );
    }
    return { accountId };
  }
});

/**
 * Preview a chart of accounts and its default mappings without changing the books.
 *
 * @remarks
 * Supply CSV text or rows for each file. Account numbers are text. The chart is
 * shared across the company group. A blank optional default clears it for
 * everyone. An omitted default keeps each company's own choice. Resolve errors
 * and replacement accounts before requesting a fresh preview for confirmation.
 *
 * @param chart - Chart CSV or rows with distinct line numbers.
 * @param defaults - Default and asset class mappings as CSV or rows.
 * @param resolutions - Map each replaced account ID to a chart line in `targets`. Start with an empty map.
 * @mcp
 */
export const previewChartOfAccountsImport = defineServiceFn({
  input: service.previewAccountImportInput,
  permission: importChartOfAccountsPermission,
  async run(ctx, input) {
    return service.previewAccountImport(ctx, input);
  }
});

/**
 * Replace the group's chart of accounts with the reviewed import.
 *
 * @remarks
 * Send the same chart, defaults and resolutions as `previewChartOfAccountsImport`,
 * its confirmation token and `dryRun: false`. This can merge or delete accounts.
 * A changed review requires another preview. Once any company in the group
 * activates accounting, the chart can no longer be replaced.
 *
 * @mcp destructive
 */
export const importChartOfAccounts = defineServiceFn({
  input: service.applyAccountImportInput,
  permission: importChartOfAccountsPermission,
  async run(ctx, input) {
    const result = await ctx.transaction((tx) =>
      service.applyAccountImport(tx, input)
    );
    return result.isErr()
      ? withFailureMessage(
          result.error,
          "Failed to import the chart of accounts"
        )
      : result.value;
  }
});

// ── Historical Migration & Accounting Cutover ───────────────────────────────

/**
 * Bulk import pre-cutover comparative Historical general ledger journals.
 *
 * @remarks
 * Stages 1 to 500 balanced `Provisional` journals with `sourceType = 'Historical'`
 * and optional dimension tags before accounting cutover. Set `dryRun: true` for a
 * side-effect-free preview returning row dispositions, a `confirmationToken`, and
 * warnings if any fiscal year-end journal posts between `retainedEarningsAccount`
 * and Income Statement accounts. Identical retries return `status: "unchanged"`;
 * mutated payloads for the same `externalId` refuse with `MigrationPayloadConflict`.
 * Refused once accounting is activated (`AlreadyActivated`).
 *
 * @mcp
 */
export const importHistoricalJournals = defineServiceFn({
  input: importHistoricalJournalsInput,
  permission: Permissions.Accounting.JournalEntries.Create,
  async run(ctx, input) {
    return service.importHistoricalJournals(ctx, input);
  }
});

/**
 * Bulk import pre-cutover opening fixed assets.
 *
 * @remarks
 * Registers 1 to 500 `Active` or `Under Construction` fixed assets acquired before
 * cutover with opening `acquisitionCost` and `accumulatedDepreciation` as of
 * `D - 1`. Set `dryRun: true` for a side-effect-free preview and confirmation
 * token. Identical retries return `status: "unchanged"` with zero duplicates;
 * mutated payloads refuse with `MigrationPayloadConflict`. Refused once accounting
 * is activated (`AlreadyActivated`).
 *
 * @mcp
 */
export const importOpeningFixedAssets = defineServiceFn({
  input: importOpeningFixedAssetsInput,
  permission: Permissions.Accounting.Assets.Create,
  async run(ctx, input) {
    return service.importOpeningFixedAssets(ctx, input);
  }
});

/**
 * Check accounting cutover readiness, bank opening tie-out, and staged history.
 *
 * @remarks
 * Runs all pre-cutover readiness checks (account defaults, fiscal settings,
 * cutover date window, pending pre-cutover documents, legacy open jobs,
 * posted opening balance, and bank register opening tie-outs) plus staged
 * `'Historical'` GL summary metadata. Each journal and month must balance.
 * Bank details require View on Company Bank Accounts and Bank Reconciliation.
 * Without both grants, check bankOpening.passed. Detail lists and counts are empty.
 *
 * @param cutoverDate - Target accounting cutover date (first day of a period, YYYY-MM-DD).
 *
 * @mcp read
 */
export const getCutoverReadiness = defineServiceFn({
  input: cutoverReadinessInput,
  permission: { anyOf: accountingActivationGate("View") },
  async run(ctx, input) {
    return service.getCutoverReadinessReport(ctx, input);
  }
});

/**
 * Preview Migration Clearing, Historical GL tie-out, and activation token.
 *
 * @remarks
 * Computes per-control-account comparisons between asserted opening balances
 * (or staged `'Historical'` GL ending balances) and Carbon open sub-ledger
 * items, validates bank register tie-outs, summarizes opening inventory layers,
 * and signs a fresh HMAC `confirmationToken` for `accounting_enableAccountingCutover`
 * when every check passes. Bank details require View on Company Bank Accounts
 * and Bank Reconciliation. Other callers can still check bankOpening.passed.
 *
 * @param cutoverDate - Target accounting cutover date (YYYY-MM-DD).
 * @param preservePreCutoverLayers - Optional inventory layer preservation mode preview.
 *
 * @mcp read
 */
export const getMigrationClearing = defineServiceFn({
  input: cutoverMigrationClearingInput,
  permission: { anyOf: accountingActivationGate("View") },
  async run(ctx, input) {
    return service.getCutoverClearingPreview(ctx, input);
  }
});

/**
 * Save the opening trial balance assertion as of the day before cutover.
 *
 * @remarks
 * Stores the prior system's opening trial balance on the Draft `Opening Balance`
 * journal dated `D - 1` and preserves frozen source assertions for control
 * reconciliation (or historical GL verification). Refused after accounting is
 * activated (`AlreadyActivated`).
 *
 * @param cutoverDate - Target accounting cutover date (YYYY-MM-DD).
 * @param lines - Debit/credit rows per active posting account.
 *
 * @mcp
 */
export const saveOpeningTrialBalance = defineServiceFn({
  input: saveOpeningTrialBalanceInput,
  permission: { anyOf: accountingActivationGate("Edit") },
  async run(ctx, input) {
    const saved = await Result.tryPromise({
      try: () =>
        persistOpeningTrialBalance(ctx.asSystem.pg, {
          companyId: ctx.company.id,
          cutoverDate: input.cutoverDate,
          userId: ctx.auditUserId,
          lines: input.lines
        }),
      catch: (cause) => cause
    });
    if (saved.isErr()) {
      const message =
        saved.error instanceof Error
          ? saved.error.message
          : "Failed to save opening trial balance";
      if (message === ACCOUNTING_ALREADY_SET_UP) {
        return new service.AlreadyActivated({ message });
      }
      return new ValidationError({ message });
    }
    return {
      journalId: saved.value.journalId,
      cutoverDate: input.cutoverDate,
      lineCount: input.lines.length
    };
  }
});

/**
 * Enable accounting from a cutover date.
 *
 * @remarks
 * One-way, atomic activation. `confirmation` must equal the company's name.
 * API key callers must supply a fresh `confirmationToken` from
 * `accounting_getMigrationClearing`; stale state since preview is refused with
 * `StaleConfirmation`. When staged `'Historical'` journals exist, verifies
 * optional `expectedTrialBalance`, promotes historical journals into closed
 * monthly periods with snapshots, and posts a zero-net control handover on
 * `D - 1`. Pass `idempotencyKey` to recover safely from network timeouts on
 * retry; any other second activation refuses with `AlreadyActivated`.
 *
 * @mcp destructive
 */
export const enableAccountingCutover = defineServiceFn({
  input: enableAccountingCutoverInput,
  permission: { anyOf: accountingActivationGate("Edit") },
  async run(ctx, input) {
    const result = await invokePosting(
      ctx,
      "activate-accounting",
      {
        ...input,
        requireConfirmationToken: ctx.actor.type === "apiKey"
      },
      service.activateAccounting
    );
    if (result.error) {
      return withFailureMessage(result.error, "Failed to enable accounting");
    }
    return result.data;
  }
});

/**
 * Set the opening unit cost of a FIFO or LIFO item.
 *
 * @remarks
 * Cutover state for the enable: the item opens at this cost instead of the
 * value of its cost layers. A null unit cost clears it. Refused after the
 * cutover, and for an item that is not FIFO or LIFO. Never changes the item's
 * own unit cost.
 *
 * @param itemId - FIFO or LIFO item ID.
 * @param unitCost - Opening unit cost (>= 0), or null to clear the override.
 *
 * @mcp
 */
export const setCutoverItemCost = defineServiceFn({
  input: z.object({
    itemId: z.string(),
    unitCost: z.number().min(0).nullable()
  }),
  permission: { anyOf: accountingActivationGate("Edit") },
  async run(ctx, input) {
    const refusal = await saveCutoverItemCost(ctx.asSystem.pg, {
      companyId: ctx.company.id,
      userId: ctx.auditUserId,
      itemId: input.itemId,
      unitCost: input.unitCost
    });
    if (refusal) {
      if (refusal === ACCOUNTING_ALREADY_SET_UP) {
        return new service.AlreadyActivated({ message: refusal });
      }
      return new RuleError({ message: refusal });
    }
    return { itemId: input.itemId };
  }
});

/**
 * List the journal lines of one account, newest first.
 *
 * @remarks
 * Pages through the lines of `accountId` for the company between `startDate`
 * and `endDate`.
 *
 * @param accountId - The account.
 * @param startDate - First posting date, YYYY-MM-DD. Null: 50 years back.
 * @param endDate - Last posting date, YYYY-MM-DD. Null: today.
 *
 * @mcp read
 */
export const getAccountLedger = defineServiceFn({
  input: z.looseObject({
    accountId: z.string(),
    companyIds: z.array(z.string()).optional(),
    startDate: z.string().nullable(),
    endDate: z.string().nullable(),
    limit: z.number(),
    offset: z.number()
  }),
  // The ledger lists journal lines: journalLinesReadGate, written out for the manifest.
  permission: Permissions.all(
    Permissions.Accounting.ChartOfAccounts.View,
    Permissions.Accounting.JournalEntries.View
  ),
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getAccountLedger(
        ctx.asCaller.supabase,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * Get an account's opening balance, net change and closing balance over a date range.
 *
 * @remarks
 * The opening balance is the closing balance less the net change.
 *
 * @param accountId - The account.
 * @param startDate - First posting date, YYYY-MM-DD. Null: 50 years back.
 * @param endDate - Last posting date, YYYY-MM-DD. Null: today.
 *
 * @mcp read
 */
export const getAccountLedgerSummary = defineServiceFn({
  input: z.looseObject({
    accountId: z.string(),
    startDate: z.string().nullable(),
    endDate: z.string().nullable()
  }),
  permission: Permissions.Accounting.ChartOfAccounts.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getAccountLedgerSummary(
        ctx.asCaller.supabase,
        ctx.company.groupId,
        ctx.company.id,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * List every account of the company group with its balance over a date range.
 *
 * @remarks
 * Each row is an account with `netChange` (the movement in the range),
 * `balance` and `balanceAtDate`. With `includeCurrentYearEarnings`, a
 * computed Net Income line is added to equity so a balance sheet balances.
 *
 * @param startDate - First posting date, YYYY-MM-DD. Send null for 50 years back.
 * @param endDate - Last posting date, YYYY-MM-DD. Send null for today.
 * @param includeCurrentYearEarnings - Balance sheet only: add a Net Income equity line, the net result of the income statement accounts.
 *
 * @mcp read
 */
export const getFinancialStatementBalances = defineServiceFn({
  input: z.looseObject({
    startDate: z.string().nullable(),
    endDate: z.string().nullable(),
    includeCurrentYearEarnings: z.boolean().optional()
  }),
  permission: Permissions.Accounting.Reporting.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getFinancialStatementBalances(
        ctx.asCaller.supabase,
        ctx.company.groupId,
        ctx.company.id,
        {
          startDate: input.startDate,
          endDate: input.endDate,
          includeCurrentYearEarnings: input.includeCurrentYearEarnings
        }
      )
    );
  }
});

/**
 * List account balances with one column per period bucket.
 *
 * @remarks
 * Gives each account a balance for every bucket, as
 * `getFinancialStatementBalances` does for one range. With `translate`, the
 * balances are converted to `targetCurrency`. No buckets gives an empty
 * list.
 *
 * @param buckets - The columns. Each has a `key`, `start` and `end` (YYYY-MM-DD), a `fiscalYear`, an optional `quarter`, and `isPartial`.
 * @param includeCurrentYearEarnings - Balance sheet only: add a Net Income equity line to each bucket.
 * @param translate - Send `{ targetCurrency }`, an ISO currency code, to convert the balances to it.
 *
 * @mcp read
 */
export const getFinancialStatementPeriodSeries = defineServiceFn({
  input: z.looseObject({
    buckets: z.array(
      z.looseObject({
        key: z.string(),
        start: z.string(),
        end: z.string(),
        fiscalYear: z.number(),
        quarter: z.number().nullable().optional(),
        isPartial: z.boolean()
      })
    ),
    includeCurrentYearEarnings: z.boolean().optional(),
    translate: z.looseObject({ targetCurrency: z.string() }).optional()
  }),
  permission: Permissions.Accounting.Reporting.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getFinancialStatementPeriodSeries(
        ctx.asCaller.supabase,
        ctx.company.groupId,
        ctx.company.id,
        {
          buckets: input.buckets,
          includeCurrentYearEarnings: input.includeCurrentYearEarnings,
          translate: input.translate
        }
      )
    );
  }
});

/**
 * Build the multi-period Indirect Method Statement of Cash Flows.
 *
 * @remarks
 * Computes Operating Activities (Net Income, adjustments for non-cash items,
 * and changes in operating assets and liabilities), Investing Activities,
 * Financing Activities, Effect of Exchange Rate Changes on Cash (when
 * translated or consolidated), Beginning Cash, Net Change in Cash, and Ending
 * Cash across every period column. Reads real posted balances with
 * `includeCurrentYearEarnings: false` so Net Income is never double-counted
 * across fiscal year boundaries. Needs View on Reporting.
 *
 * @param startDate - First date of the range (YYYY-MM-DD). Defaults to the trailing six months.
 * @param endDate - Last date of the range (YYYY-MM-DD). Defaults to today in the company's timezone.
 * @param columns - Column granularity: `"month"`, `"quarter"`, `"year"`, or `"total"`. Defaults to `"month"`.
 * @param companies - Company id, or `"all"` to consolidate every active company in the group. Defaults to the caller's company.
 * @param showTranslated - When true for a foreign-currency single company, translate figures to the parent company's currency.
 * @param includeZeroAccounts - Include Balance Sheet accounts with zero cash effect in every period.
 *
 * @mcp read
 */
export const getCashFlowStatement = defineServiceFn({
  input: z.object({
    startDate: z.iso.date().optional(),
    endDate: z.iso.date().optional(),
    columns: z.enum(["month", "quarter", "year", "total"]).optional(),
    companies: z.string().optional(),
    showTranslated: z.boolean().optional(),
    includeZeroAccounts: z.boolean().optional()
  }),
  permission: Permissions.Accounting.Reporting.View,
  async run(ctx, input) {
    const refused = ctx.lacks(reportingViewGate);
    if (refused) return refused;

    if (input.startDate && !isReportDate(input.startDate)) {
      return new ValidationError({
        message: "Start date must be a valid date from 1900 onward"
      });
    }
    if (input.endDate && !isReportDate(input.endDate)) {
      return new ValidationError({
        message: "End date must be a valid date from 1900 onward"
      });
    }

    return service.loadCashFlowStatement(
      ctx.asSystem.pg,
      ctx.asCaller.supabase,
      ctx.company.groupId,
      ctx.company.id,
      input,
      ctx.asSystem.supabase
    );
  }
});

/**
 * List the reports the caller has pinned or unpinned.
 *
 * @remarks
 * Returns `reportKey` and `pinned` for each report the caller has set. A
 * report with no row keeps its default: the core financial statements
 * default to pinned.
 *
 * @mcp read
 */
export const getReportPins = defineServiceFn({
  input: z.record(z.string(), z.unknown()),
  permission: Permissions.Accounting.Reporting.View,
  async run(ctx) {
    return unwrap(
      ctx,
      await service.getReportPins(
        ctx.asCaller.supabase,
        ctx.auditUserId,
        ctx.company.id
      )
    );
  }
});

/**
 * Pin or unpin a report for the caller.
 *
 * @remarks
 * Saves the caller's choice for `reportKey`; the choice is per user.
 *
 * @param reportKey - The report.
 * @param pinned - True pins the report; false unpins it.
 *
 * @mcp
 */
export const upsertReportPin = defineServiceFn({
  input: z.looseObject({ reportKey: z.string(), pinned: z.boolean() }),
  permission: Permissions.Accounting.Reporting.Edit,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertReportPin(
        ctx.asCaller.supabase,
        payload(ctx, input).withUser().forUpsert()
      )
    );
  }
});

/**
 * List the active leaf accounts that fall inside a report's account scope.
 *
 * @remarks
 * Group accounts are left out. The result is ordered by account number.
 *
 * @param scope - Which accounts: `{ classes }` for account classes, `{ types }` for account types, or `{ source: "scrapAccounts" }` for the accounts in `scrapAccountIds`.
 * @param scrapAccountIds - The scrap account ids, read when the scope is `scrapAccounts`. See `getScrapAccountIds`.
 *
 * @mcp read
 */
export const getAccountsInScope = defineServiceFn({
  input: z.looseObject({
    scope: z.union([
      z.looseObject({
        classes: z.array(
          z.enum(["Asset", "Liability", "Equity", "Revenue", "Expense"])
        )
      }),
      z.looseObject({
        types: z.array(
          z.enum([
            "Bank",
            "Cash",
            "Accounts Receivable",
            "Accounts Payable",
            "Inventory",
            "Fixed Asset",
            "Accumulated Depreciation",
            "Other Current Asset",
            "Other Asset",
            "Other Current Liability",
            "Credit Card",
            "Long Term Liability",
            "Equity - No Close",
            "Equity - Close",
            "Retained Earnings",
            "Income",
            "Cost of Goods Sold",
            "Expense",
            "Other Income",
            "Other Expense",
            "Tax",
            "Investments"
          ])
        )
      }),
      z.looseObject({ source: z.literal("scrapAccounts") })
    ]),
    scrapAccountIds: z.array(z.string()).optional()
  }),
  permission: Permissions.Accounting.ChartOfAccounts.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getAccountsInScope(
        ctx.asCaller.supabase,
        ctx.company.groupId,
        payload(ctx, input.scope).build(),
        payload(ctx, input.scrapAccountIds).build()
      )
    );
  }
});

/**
 * Sum journal-line amounts by one or two dimensions, by period or by a third dimension.
 *
 * @remarks
 * Reads the lines of the accounts in the report's scope between `startDate`
 * and `endDate`. A line with no value for a dimension falls in an Unassigned
 * bucket.
 *
 * @param report - The report to pivot: its `key` (revenue, expenses, assets, inventory-change or scrap), its `accountScope` (`classes`, `types` or `source: scrapAccounts`) and its `defaultRows`.
 * @param scrapAccountIds - The scrap account ids. Needed when `accountScope` is `source: scrapAccounts`; with none, the result is empty. See `getScrapAccountIds`.
 * @param startDate - First posting date, YYYY-MM-DD. Required.
 * @param endDate - Last posting date, YYYY-MM-DD. Required.
 * @param periodEnds - The period end dates (YYYY-MM-DD) for the columns, when the column axis is a period.
 * @param state - The layout: `rows` (up to two dimension ids), `columnAxis` (a period `bucket` of month, quarter or year, or a `dimensionId`), `measure` (amount, quantity or count), `percentOfTotal`, `sort`, `filters` and `accountIds`.
 *
 * @mcp read
 */
export const getDimensionPivot = defineServiceFn({
  input: z.looseObject({
    report: z.looseObject({
      key: z.enum([
        "revenue",
        "expenses",
        "assets",
        "inventory-change",
        "scrap"
      ]),
      accountScope: z.union([
        z.looseObject({
          classes: z.array(
            z.enum(["Asset", "Liability", "Equity", "Revenue", "Expense"])
          )
        }),
        z.looseObject({
          types: z.array(
            z.enum([
              "Bank",
              "Cash",
              "Accounts Receivable",
              "Accounts Payable",
              "Inventory",
              "Fixed Asset",
              "Accumulated Depreciation",
              "Other Current Asset",
              "Other Asset",
              "Other Current Liability",
              "Credit Card",
              "Long Term Liability",
              "Equity - No Close",
              "Equity - Close",
              "Retained Earnings",
              "Income",
              "Cost of Goods Sold",
              "Expense",
              "Other Income",
              "Other Expense",
              "Tax",
              "Investments"
            ])
          )
        }),
        z.looseObject({ source: z.literal("scrapAccounts") })
      ]),
      defaultRows: z.array(z.string())
    }),
    scrapAccountIds: z.array(z.string()).optional(),
    startDate: z.string(),
    endDate: z.string(),
    periodEnds: z.array(z.string()).optional(),
    state: z.looseObject({
      rows: z.array(z.string().min(1)).max(2).default([]),
      columnAxis: z
        .union([
          z.looseObject({
            type: z.literal("period"),
            bucket: z.enum(["month", "quarter", "year"])
          }),
          z.looseObject({
            type: z.literal("dimension"),
            dimensionId: z.string().min(1)
          })
        ])
        .default({ type: "period", bucket: "month" }),
      measure: z.enum(["amount", "quantity", "count"]).default("amount"),
      percentOfTotal: z.boolean().default(false),
      sort: z
        .looseObject({
          key: z.string().min(1),
          direction: z.enum(["asc", "desc"])
        })
        .nullable()
        .default(null),
      filters: z
        .array(
          z.looseObject({
            dimensionId: z.string().min(1),
            valueIds: z.array(z.string()).min(1)
          })
        )
        .default([]),
      accountIds: z.array(z.string().min(1)).default([])
    })
  }),
  permission: Permissions.Accounting.Dimensions.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getDimensionPivot(
        ctx.asCaller.supabase,
        payload(ctx, input).withGroup().build()
      )
    );
  }
});

/**
 * List the journal lines behind one cell of a dimension pivot.
 *
 * @remarks
 * Send the same `report`, dates and `filters` as the pivot, then name the
 * cell with the row, column or period fields. A dimension sent with no
 * value, or with its `IsNull` flag true, matches lines with no value for it
 * (Unassigned). Leave an axis out to leave it unconstrained.
 *
 * @param report - The report to pivot: its `key` (revenue, expenses, assets, inventory-change or scrap), its `accountScope` (`classes`, `types` or `source: scrapAccounts`) and its `defaultRows`.
 * @param scrapAccountIds - The scrap account ids. Needed when `accountScope` is `source: scrapAccounts`; with none, the result is empty. See `getScrapAccountIds`.
 * @param startDate - First posting date, YYYY-MM-DD. Required.
 * @param endDate - Last posting date, YYYY-MM-DD. Required.
 * @param filters - The pivot's dimension filters, each a `dimensionId` and its `valueIds`.
 * @param rowDimension1 - The first row dimension of the cell.
 * @param rowValue1 - The cell's value of the first row dimension.
 * @param rowDimension2 - The second row dimension of the cell.
 * @param rowValue2 - The cell's value of the second row dimension.
 * @param columnDimension - The column dimension of the cell.
 * @param columnValue - The cell's value of the column dimension.
 * @param columnPeriodStart - First date of the cell's period column, YYYY-MM-DD.
 * @param columnPeriodEnd - Last date of the cell's period column, YYYY-MM-DD.
 * @param accountIds - Only lines on these accounts.
 *
 * @mcp read
 */
export const getDimensionPivotLines = defineServiceFn({
  input: z.looseObject({
    report: z.looseObject({
      key: z.enum([
        "revenue",
        "expenses",
        "assets",
        "inventory-change",
        "scrap"
      ]),
      accountScope: z.union([
        z.looseObject({
          classes: z.array(
            z.enum(["Asset", "Liability", "Equity", "Revenue", "Expense"])
          )
        }),
        z.looseObject({
          types: z.array(
            z.enum([
              "Bank",
              "Cash",
              "Accounts Receivable",
              "Accounts Payable",
              "Inventory",
              "Fixed Asset",
              "Accumulated Depreciation",
              "Other Current Asset",
              "Other Asset",
              "Other Current Liability",
              "Credit Card",
              "Long Term Liability",
              "Equity - No Close",
              "Equity - Close",
              "Retained Earnings",
              "Income",
              "Cost of Goods Sold",
              "Expense",
              "Other Income",
              "Other Expense",
              "Tax",
              "Investments"
            ])
          )
        }),
        z.looseObject({ source: z.literal("scrapAccounts") })
      ]),
      defaultRows: z.array(z.string())
    }),
    scrapAccountIds: z.array(z.string()).optional(),
    startDate: z.string(),
    endDate: z.string(),
    filters: z.array(
      z.looseObject({ dimensionId: z.string(), valueIds: z.array(z.string()) })
    ),
    rowDimension1: z.string().optional(),
    rowValue1: z.string().optional(),
    rowValue1IsNull: z.boolean().optional(),
    rowDimension2: z.string().optional(),
    rowValue2: z.string().optional(),
    rowValue2IsNull: z.boolean().optional(),
    columnDimension: z.string().optional(),
    columnValue: z.string().optional(),
    columnValueIsNull: z.boolean().optional(),
    columnPeriodStart: z.string().optional(),
    columnPeriodEnd: z.string().optional(),
    accountIds: z.array(z.string()).optional()
  }),
  // The pivot lists journal lines: journalLinesReadGate, written out for the manifest.
  permission: Permissions.all(
    Permissions.Accounting.Dimensions.View,
    Permissions.Accounting.JournalEntries.View
  ),
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getDimensionPivotLines(
        ctx.asCaller.supabase,
        payload(ctx, input).withGroup().build()
      )
    );
  }
});

/**
 * Sum purchase-line amounts by one or two fields, by period or by a third field.
 *
 * @remarks
 * Reads the company's purchase lines between `startDate` and `endDate`.
 * Fields include supplier, supplierType, item, itemPostingGroup and
 * costCenter.
 *
 * @param startDate - First date, YYYY-MM-DD. Required.
 * @param endDate - Last date, YYYY-MM-DD. Required.
 * @param periodEnds - The period end dates (YYYY-MM-DD) for the columns, when the column axis is a period.
 * @param state - The layout: `rows` (up to two fields), `columnAxis` (a period `bucket` of month, quarter or year, or a `dimensionId`), `measure` (amount, quantity or count), `percentOfTotal`, `sort`, `filters` and `accountIds`.
 *
 * @mcp read
 */
export const getPurchaseLinePivot = defineServiceFn({
  input: z.looseObject({
    startDate: z.string(),
    endDate: z.string(),
    periodEnds: z.array(z.string()).optional(),
    state: z.looseObject({
      rows: z.array(z.string().min(1)).max(2).default([]),
      columnAxis: z
        .union([
          z.looseObject({
            type: z.literal("period"),
            bucket: z.enum(["month", "quarter", "year"])
          }),
          z.looseObject({
            type: z.literal("dimension"),
            dimensionId: z.string().min(1)
          })
        ])
        .default({ type: "period", bucket: "month" }),
      measure: z.enum(["amount", "quantity", "count"]).default("amount"),
      percentOfTotal: z.boolean().default(false),
      sort: z
        .looseObject({
          key: z.string().min(1),
          direction: z.enum(["asc", "desc"])
        })
        .nullable()
        .default(null),
      filters: z
        .array(
          z.looseObject({
            dimensionId: z.string().min(1),
            valueIds: z.array(z.string()).min(1)
          })
        )
        .default([]),
      accountIds: z.array(z.string().min(1)).default([])
    })
  }),
  permission: Permissions.Accounting.Reporting.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getPurchaseLinePivot(
        ctx.asCaller.supabase,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * List the purchase lines behind one cell of a purchase-line pivot.
 *
 * @remarks
 * Send the same dates as the pivot, then name the cell with the row, column
 * or period fields. A field sent with no value matches lines with no value
 * for it. Leave an axis out to leave it unconstrained.
 *
 * @param startDate - First date, YYYY-MM-DD. Required.
 * @param endDate - Last date, YYYY-MM-DD. Required.
 * @param rowField1 - The first row field of the cell.
 * @param rowValue1 - The cell's value of the first row field.
 * @param rowField2 - The second row field of the cell.
 * @param rowValue2 - The cell's value of the second row field.
 * @param columnField - The column field of the cell.
 * @param columnValue - The cell's value of the column field.
 * @param columnPeriodStart - First date of the cell's period column, YYYY-MM-DD.
 * @param columnPeriodEnd - Last date of the cell's period column, YYYY-MM-DD.
 *
 * @mcp read
 */
export const getPurchaseLinePivotLines = defineServiceFn({
  input: z.looseObject({
    startDate: z.string(),
    endDate: z.string(),
    rowField1: z.string().optional(),
    rowValue1: z.string().optional(),
    rowField2: z.string().optional(),
    rowValue2: z.string().optional(),
    columnField: z.string().optional(),
    columnValue: z.string().optional(),
    columnPeriodStart: z.string().optional(),
    columnPeriodEnd: z.string().optional()
  }),
  permission: Permissions.Accounting.Reporting.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getPurchaseLinePivotLines(
        ctx.asCaller.supabase,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * List the saved views of the reports, by name.
 *
 * @remarks
 * Private views are visible to their creator only; Company views to every
 * employee.
 *
 * @param reportKey - Only the views of this report.
 *
 * @mcp read
 */
export const getReportViews = defineServiceFn({
  input: z.looseObject({ reportKey: z.string().optional() }),
  permission: Permissions.Accounting.Reporting.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getReportViews(
        ctx.asCaller.supabase,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * Save a named view of a report.
 *
 * @remarks
 * `visibility` is Private (only the creator sees it) or Company (every
 * employee reads it). `config` holds the settings of the report: the pivot of
 * an analytics report, or the tab, filters, sorts and columns of Sales Detail
 * and Production. Returns the new view.
 *
 * @mcp
 */
export const createReportView = defineServiceFn({
  input: z.looseObject({
    reportKey: z.string(),
    name: z.string(),
    visibility: z.enum(["Private", "Company"]),
    config: z.record(z.string(), z.json())
  }),
  permission: Permissions.Accounting.Reporting.Create,
  async run(ctx, input) {
    // A create only creates: an `id` would make the upsert below change
    // an existing record instead.
    const { id: _id, ...fields } = input;
    return unwrap(
      ctx,
      await service.upsertReportView(
        ctx.asCaller.supabase,
        payload(ctx, fields).forCreate()
      )
    );
  }
});

/**
 * Change the name, visibility and settings of a saved view.
 *
 * @remarks
 * Changes the view with `id`. Only its owner can write it.
 *
 * @mcp
 */
export const updateReportView = defineServiceFn({
  input: z.looseObject({
    id: z.string(),
    reportKey: z.string(),
    name: z.string(),
    visibility: z.enum(["Private", "Company"]),
    config: z.record(z.string(), z.json()).optional()
  }),
  permission: Permissions.Accounting.Reporting.Edit,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertReportView(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate()
      )
    );
  }
});

/**
 * Delete a saved view.
 *
 * @remarks
 * Removes the view with `id`. Refused when the company has no such view.
 *
 * @mcp destructive
 */
export const deleteReportView = defineServiceFn({
  input: z.looseObject({ id: z.string() }),
  permission: Permissions.Accounting.Reporting.Full,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteReportView(
        ctx.asCaller.supabase,
        input.id,
        ctx.company.id
      )
    );
  }
});

/**
 * List the active companies of the caller's company group, by name.
 *
 * @remarks
 * Returns id, name, base currency, time zone and parent company. Elimination
 * entities are left out.
 *
 * @mcp read
 */
export const getCompaniesInGroup = defineServiceFn({
  input: z.record(z.string(), z.unknown()),
  permission: "employee",
  async run(ctx) {
    return unwrap(
      ctx,
      await service.getCompaniesInGroup(
        ctx.asCaller.supabase,
        ctx.company.groupId
      )
    );
  }
});

/**
 * Delete a ledger account.
 *
 * @remarks
 * Removes the account row with `accountId`; it is not deactivated. Refused
 * when no such account exists.
 *
 * @mcp destructive
 */
export const deleteAccount = defineServiceFn({
  input: z.looseObject({ accountId: z.string() }),
  permission: Permissions.Accounting.ChartOfAccounts.Full,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteAccount(ctx.asCaller.supabase, input.accountId)
    );
  }
});

/**
 * Deactivate a payment term.
 *
 * @remarks
 * Marks the payment term with `paymentTermId` inactive. The row stays.
 * Refused when no such term exists.
 *
 * @mcp destructive
 */
export const deletePaymentTerm = defineServiceFn({
  input: z.looseObject({ paymentTermId: z.string() }),
  permission: Permissions.Accounting.PaymentTerms.Full,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deletePaymentTerm(
        ctx.asCaller.supabase,
        input.paymentTermId
      )
    );
  }
});

/**
 * Get one account by id, with all its fields.
 *
 * @mcp read
 */
export const getAccount = defineServiceFn({
  input: z.looseObject({ accountId: z.string() }),
  permission: Permissions.Accounting.ChartOfAccounts.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getAccount(ctx.asCaller.supabase, input.accountId)
    );
  }
});

/**
 * List the group's active accounts as id, number, name, class and type.
 *
 * @remarks
 * Ordered by number. Group accounts are included unless `isGroup` says
 * otherwise.
 *
 * @param isGroup - True lists group accounts only; false lists ledger accounts only.
 * @param incomeBalance - Only Balance Sheet or only Income Statement accounts.
 * @param classes - Only accounts of these classes.
 *
 * @mcp read
 */
export const getAccountsList = defineServiceFn({
  input: z.looseObject({
    isGroup: z.boolean().nullable().optional(),
    incomeBalance: z
      .enum(["Balance Sheet", "Income Statement"])
      .nullable()
      .optional(),
    classes: z
      .array(z.enum(["Asset", "Liability", "Equity", "Revenue", "Expense"]))
      .optional()
  }),
  permission: "employee",
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getAccountsList(
        ctx.asCaller.supabase,
        ctx.company.groupId,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * List the group's active group (parent) accounts, by name.
 *
 * @mcp read
 */
export const getGroupAccounts = defineServiceFn({
  input: z.record(z.string(), z.unknown()),
  permission: "employee",
  async run(ctx) {
    return unwrap(
      ctx,
      await service.getGroupAccounts(ctx.asCaller.supabase, ctx.company.groupId)
    );
  }
});

/**
 * Get the company's base currency.
 *
 * @remarks
 * Returns the currency row of the company group that matches the company's
 * base currency code.
 *
 * @mcp read
 */
export const getBaseCurrency = defineServiceFn({
  input: z.record(z.string(), z.unknown()),
  permission: "employee",
  async run(ctx) {
    return unwrap(
      ctx,
      await service.getBaseCurrency(ctx.asCaller.supabase, ctx.company.id)
    );
  }
});

/**
 * List the group's active accounts with their balances over a date range.
 *
 * @remarks
 * Ordered by account number.
 *
 * @param incomeBalance - Only Balance Sheet or only Income Statement accounts. Send null for both.
 * @param startDate - First posting date, YYYY-MM-DD. Send null for 50 years back.
 * @param endDate - Last posting date, YYYY-MM-DD. Send null for today.
 *
 * @mcp read
 */
export const getChartOfAccounts = defineServiceFn({
  input: z.looseObject({
    incomeBalance: z.enum(["Income Statement", "Balance Sheet"]).nullable(),
    startDate: z.string().nullable(),
    endDate: z.string().nullable()
  }),
  permission: Permissions.Accounting.ChartOfAccounts.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getChartOfAccounts(
        ctx.asCaller.supabase,
        ctx.company.groupId,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * Get one currency of the company group by id.
 *
 * @param currencyId - The currency row id, not its code.
 *
 * @mcp read
 */
export const getCurrency = defineServiceFn({
  input: z.looseObject({ currencyId: z.string() }),
  permission: Permissions.Accounting.ExchangeRates.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getCurrency(ctx.asCaller.supabase, input.currencyId)
    );
  }
});

/**
 * Get one currency of the company group by its code.
 *
 * @param currencyCode - The ISO code, for example EUR.
 *
 * @mcp read
 */
export const getCurrencyByCode = defineServiceFn({
  input: z.looseObject({ currencyCode: z.string() }),
  permission: Permissions.Accounting.ExchangeRates.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getCurrencyByCode(
        ctx.asCaller.supabase,
        ctx.company.groupId,
        input.currencyCode
      )
    );
  }
});

/**
 * Get how many units of a currency equal one unit of the company's base currency.
 *
 * @remarks
 * The base currency is 1. Next a rate pinned for the company wins; otherwise
 * the rate is the ratio of the two market rates. A currency with no rate is
 * an error, never 1.
 *
 * @param currencyCode - The ISO code, for example EUR.
 *
 * @mcp read
 */
export const getExchangeRate = defineServiceFn({
  input: z.looseObject({ currencyCode: z.string() }),
  permission: Permissions.Accounting.ExchangeRates.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getExchangeRate(
        ctx.asCaller.supabase,
        ctx.company.id,
        input.currencyCode
      )
    );
  }
});

/**
 * List every active currency of the group with its rate for this company.
 *
 * @remarks
 * Each row says where the rate comes from: `base`, `override` (pinned for
 * the company), `market` or `missing`.
 *
 * @mcp read
 */
export const getExchangeRates = defineServiceFn({
  input: z.record(z.string(), z.unknown()),
  permission: Permissions.Accounting.ExchangeRates.View,
  async run(ctx) {
    return unwrap(
      ctx,
      await service.getExchangeRates(ctx.asCaller.supabase, ctx.company.id)
    );
  }
});

/**
 * List the active currencies of the company group, with paging and search.
 *
 * @remarks
 * `search` matches the currency name.
 *
 * @mcp read
 */
export const getCurrencies = defineServiceFn({
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional()
  }),
  permission: Permissions.Accounting.ExchangeRates.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getCurrencies(
        ctx.asCaller.supabase,
        ctx.company.groupId,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * List every ISO currency with the group's decimal places.
 *
 * @remarks
 * `decimalPlaces` is null for a currency the group has not set up.
 *
 * @mcp read
 */
export const getCurrenciesList = defineServiceFn({
  input: z.record(z.string(), z.unknown()),
  permission: Permissions.Accounting.ExchangeRates.View,
  async run(ctx) {
    return unwrap(
      ctx,
      await service.getCurrenciesList(
        ctx.asCaller.supabase,
        ctx.company.groupId
      )
    );
  }
});

/**
 * List the company's accounting periods, newest first.
 *
 * @remarks
 * Each row has the dates, `status`, `closeStatus`, fiscal year, period
 * number and the lock and close stamps.
 *
 * @mcp read
 */
export const getAccountingPeriods = defineServiceFn({
  input: z.record(z.string(), z.unknown()),
  permission: Permissions.Accounting.AccountingPeriods.View,
  async run(ctx) {
    return unwrap(
      ctx,
      await service.getAccountingPeriods(ctx.asCaller.supabase, ctx.company.id)
    );
  }
});

/**
 * Tell whether an accounting period can be deleted, and why not.
 *
 * @remarks
 * Returns `canDelete`, the `reason` when it is false, `closeStatus` and
 * `journalCount`. Only an Open period with no journal posted to it can be
 * deleted.
 *
 * @param periodId - The accounting period.
 *
 * @mcp read
 */
export const getAccountingPeriodDeletability = defineServiceFn({
  input: z.looseObject({ periodId: z.string() }),
  permission: Permissions.Accounting.AccountingPeriods.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getAccountingPeriodDeletability(
        ctx.asCaller.supabase,
        input.periodId,
        ctx.company.id
      )
    );
  }
});

/**
 * Delete an accounting period.
 *
 * @remarks
 * Refused unless the period is Open and no journal is posted to it. Its
 * close checklist tasks go with it.
 *
 * @param periodId - The accounting period.
 *
 * @mcp destructive
 */
export const deleteAccountingPeriod = defineServiceFn({
  input: z.looseObject({ periodId: z.string() }),
  permission: Permissions.Accounting.AccountingPeriods.Full,
  async run(ctx, input) {
    return await service.deleteAccountingPeriod(
      ctx.asCaller.supabase,
      payload(ctx, input).build()
    );
  }
});

/**
 * Tell whether the fiscal calendar is committed.
 *
 * @remarks
 * Returns `committed`: true once any period is Locked or Closed, or any
 * journal has posted. After that the fiscal year start month is fixed.
 *
 * @mcp read
 */
export const getFiscalCalendarCommitted = defineServiceFn({
  input: z.record(z.string(), z.unknown()),
  permission: Permissions.Accounting.FiscalYear.View,
  async run(ctx) {
    return unwrap(
      ctx,
      await service.getFiscalCalendarCommitted(
        ctx.asCaller.supabase,
        ctx.company.id
      )
    );
  }
});

/**
 * Create the missing monthly accounting periods of a fiscal year.
 *
 * @remarks
 * Creates the fiscal year's monthly accounting periods that do not exist yet,
 * from the fiscal year settings' start month. Returns the new periods' ids;
 * none when the year is already complete. With `startMonth`, the call is
 * refused when the settings start the year in another month.
 *
 * @param fiscalYear - The fiscal year, named by the calendar year it ends in (2000 to 2200).
 * @param startMonth - The month (1 to 12) the year is expected to start in. Left out, the settings' month is used.
 *
 * @mcp
 */
export const createFiscalYearPeriods = defineServiceFn({
  input: z.looseObject({
    fiscalYear: z.number().int().min(2000).max(2200),
    startMonth: z.number().int().min(1).max(12).optional()
  }),
  permission: Permissions.Accounting.AccountingPeriods.Create,
  async run(ctx, input) {
    const created = unwrap(
      ctx,
      await service.createFiscalYearPeriods(
        ctx.asCaller.supabase,
        payload(ctx, input).withUser().forUpsert(),
        ctx.asSystem.supabase
      )
    );
    if (isServiceError(created)) return created;
    return { ids: created.map((period) => period.id) };
  }
});

/**
 * Get a period's close checklist, creating it on first call.
 *
 * @remarks
 * Creates the period's task rows from the active task definitions when they
 * are missing, then returns the tasks with their live readiness, `canClose`,
 * `blockingReason` and `autoTaskStates`.
 *
 * @param periodId - The accounting period.
 *
 * @mcp
 */
export const getPeriodCloseChecklist = defineServiceFn({
  input: z.looseObject({ periodId: z.string() }),
  permission: Permissions.Accounting.AccountingPeriods.Edit,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getPeriodCloseChecklist(
        ctx.asCaller.supabase,
        ctx.asSystem.pg,
        payload(ctx, input).withGroup().withUser().build()
      )
    );
  }
});

/**
 * Get the company's default posting accounts.
 *
 * @remarks
 * Returns one row with an account id for each default.
 *
 * @mcp read
 */
export const getDefaultAccounts = defineServiceFn({
  input: z.record(z.string(), z.unknown()),
  permission: Permissions.Accounting.DefaultAccounts.View,
  async run(ctx) {
    return unwrap(
      ctx,
      await service.getDefaultAccounts(ctx.asCaller.supabase, ctx.company.id)
    );
  }
});

/**
 * List the account ids that scrap postings offset to.
 *
 * @remarks
 * Empty when no scrap account is set.
 *
 * @mcp read
 */
export const getScrapAccountIds = defineServiceFn({
  input: z.record(z.string(), z.unknown()),
  permission: Permissions.Accounting.Reporting.View,
  async run(ctx) {
    return unwrap(
      ctx,
      await service.getScrapAccountIds(ctx.asCaller.supabase, ctx.company.id)
    );
  }
});

/**
 * Get the company's fiscal year settings.
 *
 * @remarks
 * Returns the fiscal year start month and the tax year start month.
 *
 * @mcp read
 */
export const getFiscalYearSettings = defineServiceFn({
  input: z.record(z.string(), z.unknown()),
  permission: Permissions.Accounting.FiscalYear.View,
  async run(ctx) {
    return unwrap(
      ctx,
      await service.getFiscalYearSettings(ctx.asCaller.supabase, ctx.company.id)
    );
  }
});

/**
 * Get one payment term by id.
 *
 * @mcp read
 */
export const getPaymentTerm = defineServiceFn({
  input: z.looseObject({ paymentTermId: z.string() }),
  permission: Permissions.Accounting.PaymentTerms.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getPaymentTerm(ctx.asCaller.supabase, input.paymentTermId)
    );
  }
});

/**
 * List the company's payment terms, with paging and search.
 *
 * @mcp read
 */
export const getPaymentTerms = defineServiceFn({
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional()
  }),
  permission: Permissions.Accounting.PaymentTerms.View,
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getPaymentTerms(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * List the company's active payment terms as id and name.
 *
 * @mcp read
 */
export const getPaymentTermsList = defineServiceFn({
  input: z.record(z.string(), z.unknown()),
  permission: Permissions.Accounting.PaymentTerms.View,
  async run(ctx) {
    return unwrap(
      ctx,
      await service.getPaymentTermsList(ctx.asCaller.supabase, ctx.company.id)
    );
  }
});

const nullableDefaultAccount = z
  .string()
  .nullable()
  .transform((id) => id ?? "")
  .optional();

/**
 * Update the company's default posting accounts.
 *
 * @remarks
 * Send an account ID to set a mapping. Omit an optional account to keep
 * its mapping. Send an empty string to clear a nullable mapping. Project,
 * contract loss, warranty and service mappings also accept null to clear.
 * Sales and Shipping Revenue must use distinct active Revenue leaf
 * accounts in the company group. Omit Shipping Revenue to keep it.
 *
 * @mcp
 */
export const updateDefaultAccounts = defineServiceFn({
  input: z.looseObject({
    ...defaultAccountValidator.shape,
    projectWorkInProgressAccount: nullableDefaultAccount,
    contractLossProvisionAccount: nullableDefaultAccount,
    projectExpenseAccount: nullableDefaultAccount,
    warrantyExpenseAccount: nullableDefaultAccount,
    costOfServiceAccount: nullableDefaultAccount,
    serviceRevenueAccount: nullableDefaultAccount
  }),
  permission: Permissions.Accounting.DefaultAccounts.Edit,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.updateDefaultAccounts(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate()
      )
    );
  }
});

/**
 * Set the fiscal year start month and the tax year start month.
 *
 * @remarks
 * Saves `startMonth` and `taxStartMonth` for the company.
 *
 * @mcp
 */
export const updateFiscalYearSettings = defineServiceFn({
  input: z.looseObject({
    startMonth: z.enum([
      "January",
      "February",
      "March",
      "April",
      "May",
      "June",
      "July",
      "August",
      "September",
      "October",
      "November",
      "December"
    ]),
    taxStartMonth: z.enum([
      "January",
      "February",
      "March",
      "April",
      "May",
      "June",
      "July",
      "August",
      "September",
      "October",
      "November",
      "December"
    ])
  }),
  permission: Permissions.Accounting.FiscalYear.Edit,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.updateFiscalYearSettings(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate()
      )
    );
  }
});

/**
 * Create a ledger account or a group account in the chart of accounts.
 *
 * @remarks
 * Set `isGroup` for a group account. `parentId` places it under a group. The
 * class and `incomeBalance` must agree: Asset, Liability and Equity are
 * Balance Sheet; Revenue and Expense are Income Statement. Returns the new
 * account.
 *
 * @mcp
 */
export const createAccount = defineServiceFn({
  input: accountWriteInput.safeExtend({
    id: z.string().describe("Leave out. The id is generated.").optional()
  }),
  permission: Permissions.Accounting.ChartOfAccounts.Create,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertAccount(
        ctx.asCaller.supabase,
        payload(ctx, input).withoutCompany().withGroup().forCreate()
      )
    );
  }
});

/**
 * Change the details of an account.
 *
 * @remarks
 * Changes the account with `id`. The class and `incomeBalance` must agree,
 * as for `createAccount`.
 *
 * @mcp
 */
export const updateAccount = defineServiceFn({
  input: accountWriteInput.safeExtend({
    id: z.string().describe("The account to change.")
  }),
  permission: Permissions.Accounting.ChartOfAccounts.Edit,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertAccount(
        ctx.asCaller.supabase,
        payload(ctx, input).withoutCompany().withGroup().forUpdate()
      )
    );
  }
});

/**
 * Create a payment term.
 *
 * @remarks
 * `daysDue` is when payment is due. `daysDiscount` and `discountPercentage`
 * set an early-payment discount. `calculationMethod` is Net, End of Month or
 * Day of Month. Returns the new term's id.
 *
 * @mcp
 */
export const createPaymentTerm = defineServiceFn({
  input: z.looseObject({
    name: z.string().min(1),
    daysDue: z.number().min(0),
    daysDiscount: z.number().min(0),
    discountPercentage: z.number().min(0).max(100),
    calculationMethod: z.enum(["Net", "End of Month", "Day of Month"]),
    customFields: customFieldValues.optional(),
    id: z.string().describe("Leave out. The id is generated.").optional()
  }),
  permission: Permissions.Accounting.PaymentTerms.Create,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertPaymentTerm(
        ctx.asCaller.supabase,
        payload(ctx, input).forCreate()
      )
    );
  }
});

/**
 * Change a payment term.
 *
 * @remarks
 * Changes the payment term with `id`.
 *
 * @mcp
 */
export const updatePaymentTerm = defineServiceFn({
  input: z
    .looseObject({
      name: z.string().min(1),
      daysDue: z.number().min(0),
      daysDiscount: z.number().min(0),
      discountPercentage: z.number().min(0).max(100),
      calculationMethod: z.enum(["Net", "End of Month", "Day of Month"]),
      customFields: customFieldValues.optional(),
      id: z.string().describe("The payment term to change.").optional()
    })
    .required({ id: true }),
  permission: Permissions.Accounting.PaymentTerms.Edit,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertPaymentTerm(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate()
      )
    );
  }
});

/**
 * Delete a cost center.
 *
 * @remarks
 * Removes the cost center with `costCenterId`. Refused when no such cost
 * center exists.
 *
 * @mcp destructive
 */
export const deleteCostCenter = defineServiceFn({
  input: z.looseObject({ costCenterId: z.string() }),
  permission: Permissions.Accounting.CostCenters.Full,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteCostCenter(ctx.asCaller.supabase, input.costCenterId)
    );
  }
});

/**
 * Get one cost center by id.
 *
 * @mcp read
 */
export const getCostCenter = defineServiceFn({
  input: z.looseObject({ costCenterId: z.string() }),
  permission: Permissions.Accounting.CostCenters.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getCostCenter(ctx.asCaller.supabase, input.costCenterId)
    );
  }
});

/**
 * List the company's cost centers as id and name.
 *
 * @mcp read
 */
export const getCostCentersList = defineServiceFn({
  input: z.record(z.string(), z.unknown()),
  permission: "employee",
  async run(ctx) {
    return unwrap(
      ctx,
      await service.getCostCentersList(ctx.asCaller.supabase, ctx.company.id)
    );
  }
});

/**
 * List the company's cost centers with their parent and owner.
 *
 * @remarks
 * Each row has `parentCostCenterId` for the tree, and the owner's name.
 *
 * @mcp read
 */
export const getCostCentersTree = defineServiceFn({
  input: z.record(z.string(), z.unknown()),
  permission: Permissions.Accounting.CostCenters.View,
  async run(ctx) {
    return unwrap(
      ctx,
      await service.getCostCentersTree(ctx.asCaller.supabase, ctx.company.id)
    );
  }
});

/**
 * Create a cost center.
 *
 * @remarks
 * `parentCostCenterId` places it in the cost center tree. Returns the new
 * cost center's id.
 *
 * @mcp
 */
export const createCostCenter = defineServiceFn({
  input: z.looseObject({
    name: z.string().min(1),
    parentCostCenterId: z.string().optional(),
    ownerId: z.string().min(1),
    customFields: customFieldValues.optional(),
    id: z.string().describe("Leave out. The id is generated.").optional()
  }),
  permission: Permissions.Accounting.CostCenters.Create,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertCostCenter(
        ctx.asCaller.supabase,
        payload(ctx, input).forCreate()
      )
    );
  }
});

/**
 * Change a cost center.
 *
 * @remarks
 * Changes the cost center with `id`.
 *
 * @mcp
 */
export const updateCostCenter = defineServiceFn({
  input: z
    .looseObject({
      name: z.string().min(1),
      parentCostCenterId: z.string().optional(),
      ownerId: z.string().min(1),
      customFields: customFieldValues.optional(),
      id: z.string().describe("The cost center to change.").optional()
    })
    .required({ id: true }),
  permission: Permissions.Accounting.CostCenters.Edit,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertCostCenter(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate()
      )
    );
  }
});

/**
 * List the company group's dimensions with their values, with paging and search.
 *
 * @mcp read
 */
export const getDimensions = defineServiceFn({
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional()
  }),
  permission: Permissions.Accounting.Dimensions.View,
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getDimensions(
        ctx.asCaller.supabase,
        ctx.company.groupId,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * Get one dimension with its values.
 *
 * @mcp read
 */
export const getDimension = defineServiceFn({
  input: z.looseObject({ dimensionId: z.string() }),
  permission: Permissions.Accounting.Dimensions.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getDimension(ctx.asCaller.supabase, input.dimensionId)
    );
  }
});

/**
 * Create an accounting dimension.
 *
 * @remarks
 * Inserts the dimension. For a Custom dimension, `dimensionValues` become
 * its values. Other entity types take their values from the company's
 * records, so `dimensionValues` is ignored.
 *
 * @mcp destructive
 */
export const createDimension = defineServiceFn({
  input: z.looseObject({
    name: z.string().min(1),
    entityType: z.enum([
      "CostCenter",
      "Custom",
      "Customer",
      "CustomerType",
      "Department",
      "Employee",
      "FixedAssetClass",
      "Item",
      "ItemPostingGroup",
      "Location",
      "Process",
      "Project",
      "ScrapReason",
      "Supplier",
      "SupplierType",
      "WorkCenter"
    ]),
    active: z.boolean().optional(),
    required: z.boolean().optional(),
    dimensionValues: z.array(z.string()).optional()
  }),
  permission: Permissions.Accounting.Dimensions.Create,
  async run(ctx, input) {
    const { dimensionValues, ...dimension } = input;
    return unwrap(
      ctx,
      await service.upsertDimension(
        ctx.asCaller.supabase,
        payload(ctx, dimension).withoutCompany().withGroup().forCreate(),
        dimensionValues
      )
    );
  }
});

/**
 * Change a dimension, and replace a Custom dimension's values.
 *
 * @remarks
 * Changes the dimension with `id`. For a Custom dimension, `dimensionValues`
 * replaces its values by name: values not sent are deleted and new names are
 * added. Left out, the values stay. Other entity types ignore it.
 *
 * @mcp destructive
 */
export const updateDimension = defineServiceFn({
  input: z.looseObject({
    name: z.string().min(1),
    entityType: z.enum([
      "CostCenter",
      "Custom",
      "Customer",
      "CustomerType",
      "Department",
      "Employee",
      "FixedAssetClass",
      "Item",
      "ItemPostingGroup",
      "Location",
      "Process",
      "Project",
      "ScrapReason",
      "Supplier",
      "SupplierType",
      "WorkCenter"
    ]),
    active: z.boolean().optional(),
    required: z.boolean().optional(),
    id: z.string(),
    dimensionValues: z.array(z.string()).optional()
  }),
  permission: Permissions.Accounting.Dimensions.Edit,
  async run(ctx, input) {
    const { dimensionValues, ...dimension } = input;
    return unwrap(
      ctx,
      await service.upsertDimension(
        ctx.asCaller.supabase,
        payload(ctx, dimension).withoutCompany().withGroup().forUpdate(),
        dimensionValues
      )
    );
  }
});

/**
 * Deactivate a dimension.
 *
 * @remarks
 * Marks the dimension inactive. The row and its values stay. Refused when no
 * such dimension exists.
 *
 * @mcp destructive
 */
export const deleteDimension = defineServiceFn({
  input: z.looseObject({ dimensionId: z.string() }),
  permission: Permissions.Accounting.Dimensions.Full,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteDimension(ctx.asCaller.supabase, input.dimensionId)
    );
  }
});

/**
 * List the active dimensions with the values each one offers.
 *
 * @remarks
 * A Custom dimension lists its stored values. Other dimensions list the
 * company's records of their entity type; Customer, Supplier and Item return
 * none.
 *
 * @mcp read
 */
export const getActiveDimensionsWithValues = defineServiceFn({
  input: z.record(z.string(), z.unknown()),
  permission: "employee",
  async run(ctx) {
    return unwrap(
      ctx,
      await service.getActiveDimensionsWithValues(
        ctx.asCaller.supabase,
        ctx.company.groupId,
        ctx.company.id
      )
    );
  }
});

/**
 * List the dimension values set on journal lines.
 *
 * @remarks
 * The result is keyed by journal line id. Each entry has `dimensionId`,
 * `dimensionName`, `valueId` and `valueName`.
 *
 * @param journalLineIds - The journal lines to read.
 *
 * @mcp read
 */
export const getJournalLineDimensions = defineServiceFn({
  input: z.looseObject({ journalLineIds: z.array(z.string()) }),
  permission: Permissions.Accounting.JournalEntries.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getJournalLineDimensions(
        ctx.asCaller.supabase,
        payload(ctx, input.journalLineIds).build()
      )
    );
  }
});

/**
 * Replace the dimension values of a journal line.
 *
 * @remarks
 * Replaces the line's dimensions with `dimensions`; ones not sent are
 * removed. An empty list clears them all.
 *
 * @param journalLineId - The journal line.
 * @param dimensions - The new set, each a `dimensionId` and a `valueId`.
 *
 * @mcp destructive
 */
export const saveJournalLineDimensions = defineServiceFn({
  input: z.looseObject({
    journalLineId: z.string(),
    dimensions: z.array(
      z.looseObject({ dimensionId: z.string(), valueId: z.string() })
    )
  }),
  permission: Permissions.Accounting.JournalEntries.Edit,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.saveJournalLineDimensions(
        ctx.asCaller.supabase,
        input.journalLineId,
        ctx.company.id,
        payload(ctx, input.dimensions).build()
      )
    );
  }
});

/**
 * Compute account balances in another currency at consolidation rates.
 *
 * @remarks
 * Computes each leaf account's balance in `targetCurrency` at the
 * consolidation rates for the period, plus the currency translation
 * adjustment (CTA) that closes them. Saves nothing. Refused when the company
 * has no consolidation rates.
 *
 * @param targetCurrency - The ISO currency code to translate to.
 * @param periodStart - First date of the period, YYYY-MM-DD.
 * @param periodEnd - Last date of the period, YYYY-MM-DD.
 * @param balances - The balances to translate, as `getFinancialStatementBalances` returns them for the same dates: `id`, `balanceAtDate`, `consolidatedRate`, `isGroup` and `class`.
 *
 * @mcp
 */
export const translateCompanyBalances = defineServiceFn({
  input: z.looseObject({
    targetCurrency: z.string(),
    periodEnd: z.string(),
    periodStart: z.string(),
    balances: z.array(
      z.looseObject({
        id: z.string(),
        balanceAtDate: z.number(),
        consolidatedRate: z.string().nullable(),
        isGroup: z.boolean().nullable(),
        class: z.string().nullable()
      })
    )
  }),
  permission: Permissions.Accounting.Intercompany.Edit,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.translateCompanyBalances(
        ctx.asCaller.supabase,
        ctx.company.groupId,
        ctx.company.id,
        input.targetCurrency,
        input.periodEnd,
        input.periodStart,
        payload(ctx, input.balances).build()
      )
    );
  }
});

/**
 * List the company group's intercompany transactions.
 *
 * @remarks
 * Each transaction is Unmatched, Matched or Eliminated.
 *
 * @param status - Only transactions with this status.
 *
 * @mcp read
 */
export const getIntercompanyTransactions = defineServiceFn({
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    status: z.string().nullable().optional()
  }),
  permission: Permissions.Accounting.Intercompany.View,
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getIntercompanyTransactions(
        ctx.asCaller.supabase,
        ctx.company.groupId,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * Record an intercompany transaction between two companies of the group.
 *
 * @remarks
 * Creates a journal on the source company with a debit line on
 * `debitAccountId` and a credit line on `creditAccountId` for `amount`. Both
 * lines name the target company as the intercompany partner. The transaction
 * starts Unmatched. Returns the new transaction's id.
 *
 * Books the journal on the current company (the source) as the system, so
 * Intercompany Create is enough. The target company and both accounts must be
 * of the group.
 *
 * @param targetCompanyId - The partner company, another company of the group.
 * @param postingDate - The journal date, YYYY-MM-DD, from 1900 on. Left out, today in the source company's time zone.
 *
 * @mcp
 */
export const createIntercompanyTransaction = defineServiceFn({
  input: z
    .looseObject({
      targetCompanyId: z.string().min(1),
      amount: z.number().gt(0),
      currencyCode: z.string().min(1),
      description: z.string().min(1),
      debitAccountId: z.string().min(1),
      creditAccountId: z.string().min(1),
      postingDate: z.string().optional()
    })
    .refine(
      distinctIntercompanyAccounts.check,
      distinctIntercompanyAccounts.params
    ),
  permission: Permissions.Accounting.Intercompany.Create,
  async run(ctx, input) {
    // The date is checked before any record is read: a bad year is the
    // caller's to fix whatever the companies and accounts are.
    const yearRefusal = input.postingDate
      ? postingYearRefusal(input.postingDate)
      : null;
    if (yearRefusal) return new RuleError({ message: yearRefusal });
    if (input.targetCompanyId === ctx.company.id) {
      return new ValidationError({
        message: "The target company must be another company of the group"
      });
    }
    // Accounts belong to the company group, so `refuseUnlessOwned` (a
    // company-scoped check) cannot read them.
    const records = await service.intercompanyAccountClasses(
      ctx.asSystem.pg,
      ctx.company.groupId,
      input
    );
    if (records.missing) {
      return new NotFoundError({
        message: `The ${records.missing} could not be found. It may have been deleted, or it belongs to another company group.`
      });
    }
    return await service.createIntercompanyTransaction(ctx.asSystem.pg, {
      ...input,
      accountClasses: records.accountClasses,
      companyId: ctx.company.id,
      companyGroupId: ctx.company.groupId,
      userId: ctx.auditUserId
    });
  }
});

/**
 * Match the group's reciprocal Unmatched intercompany transactions.
 *
 * @remarks
 * Pairs Unmatched transactions one to one when each company is the other's
 * partner and the amount and currency are equal, and sets both Matched. A
 * transaction with no counterpart stays Unmatched. Returns every transaction
 * of the group, newest first. Refused before the group's accounting cutover.
 *
 * @mcp
 */
export const runIntercompanyMatching = defineServiceFn({
  input: z.record(z.string(), z.unknown()),
  permission: Permissions.Accounting.Intercompany.Edit,
  async run(ctx) {
    return unwrap(
      ctx,
      await service.runIntercompanyMatching(
        ctx.asCaller.supabase,
        ctx.company.groupId
      )
    );
  }
});

/**
 * Post elimination journals for the group's Matched intercompany pairs.
 *
 * @remarks
 * Posts eliminations on the group's elimination entity, sets the pairs
 * Eliminated and returns the number of journals created. Refused before the
 * group's accounting cutover, and when the elimination entity's period is
 * Locked or Closed.
 *
 * @param regenerate - True first reverses the existing elimination journals that sit in an Open period, sets Eliminated transactions back to Matched, then generates them again.
 *
 * @mcp
 */
export const generateEliminations = defineServiceFn({
  input: z.looseObject({ regenerate: z.boolean().optional() }),
  permission: Permissions.Accounting.Intercompany.Create,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.generateEliminations(
        ctx.asCaller.supabase,
        ctx.company.groupId,
        ctx.auditUserId,
        input.regenerate
      )
    );
  }
});

/**
 * List a currency's daily market rates for about the last six months.
 *
 * @remarks
 * Returns up to 180 daily rows, oldest first. Rates are anchored to USD, not
 * to the company's base currency.
 *
 * @param currencyCode - The ISO code, for example EUR.
 *
 * @mcp read
 */
export const getExchangeRateHistory = defineServiceFn({
  input: z.looseObject({ currencyCode: z.string() }),
  permission: Permissions.Accounting.ExchangeRates.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getExchangeRateHistory(
        ctx.asCaller.supabase,
        input.currencyCode
      )
    );
  }
});

/**
 * List the company's journal entries, newest first.
 *
 * @param search - Matches the journal entry number or description.
 * @param status - Only entries with this status.
 *
 * @mcp read
 */
export const getJournalEntries = defineServiceFn({
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional(),
    status: z.string().nullable().optional()
  }),
  permission: Permissions.Accounting.JournalEntries.View,
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getJournalEntries(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * Get one journal entry with its lines.
 *
 * @param id - The journal's `id`, not its journal entry number.
 *
 * @mcp read
 */
export const getJournalEntry = defineServiceFn({
  input: z.looseObject({ id: z.string() }),
  permission: Permissions.Accounting.JournalEntries.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getJournalEntry(ctx.asCaller.supabase, input.id)
    );
  }
});

/**
 * Delete a Draft journal entry.
 *
 * @remarks
 * Deletes the entry with `id` only when it is Draft. An entry in any other
 * status is refused and kept: reverse a Posted entry with
 * `reverseJournalEntry`.
 *
 * @param id - The journal's `id`, not its journal entry number.
 *
 * @mcp destructive
 */
export const deleteJournalEntry = defineServiceFn({
  input: z.looseObject({ id: z.string() }),
  permission: Permissions.Accounting.JournalEntries.Full,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteJournalEntry(ctx.asCaller.supabase, input.id)
    );
  }
});

/**
 * Post a Draft journal entry; only a reversal undoes it.
 *
 * @remarks
 * Sets the entry Posted in the period of its posting date (today in the
 * company's time zone when it has none). Refused before the accounting
 * cutover, for an entry that is not Draft, one with no lines, one whose
 * debits differ from its credits, a posting date before 1900, and a Closed
 * period.
 *
 * @param id - The journal's `id`, not its journal entry number.
 *
 * @mcp
 */
export const postJournalEntry = defineServiceFn({
  input: z.looseObject({ id: z.string() }),
  permission: Permissions.Accounting.JournalEntries.Edit,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.postJournalEntry(
        ctx.asCaller.supabase,
        input.id,
        ctx.auditUserId
      )
    );
  }
});

/**
 * Reverse a posted journal entry with a new, negated entry.
 *
 * @remarks
 * Posts a new entry with every line negated (dimensions and document keys
 * kept) and marks the original Reversed. `data.postingDate` dates the
 * reversal (YYYY-MM-DD; default company today); it cannot be before the
 * original's posting date, and a Closed period refuses it.
 *
 * @mcp
 */
export const reverseJournalEntry = defineServiceFn({
  input: z.looseObject({
    id: z.string(),
    data: z.looseObject({
      journalEntryId: z.string().optional(),
      postingDate: z.iso.date("Use a real date in YYYY-MM-DD form").optional()
    })
  }),
  // The reversal writes as the system, so this gate stands in for the RLS it
  // skips: inserting the journal and its lines (create) and marking the
  // original Reversed (update). Edit is the lowest level that holds both.
  permission: Permissions.Accounting.JournalEntries.Edit,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.reverseJournalEntry(
        ctx.asCaller.supabase,
        ctx.asSystem.pg,
        input.id,
        payload(ctx, input.data).withUser().build()
      )
    );
  }
});

/**
 * List the company's fixed asset classes, with paging and search.
 *
 * @mcp read
 */
export const getFixedAssetClasses = defineServiceFn({
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional()
  }),
  permission: Permissions.Accounting.AssetClasses.View,
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getFixedAssetClasses(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * Get one fixed asset class by id.
 *
 * @mcp read
 */
export const getFixedAssetClass = defineServiceFn({
  input: z.looseObject({ id: z.string() }),
  permission: Permissions.Accounting.AssetClasses.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getFixedAssetClass(ctx.asCaller.supabase, input.id)
    );
  }
});

/**
 * List the fixed asset classes with their depreciation defaults, by name.
 *
 * @mcp read
 */
export const getFixedAssetClassesList = defineServiceFn({
  input: z.record(z.string(), z.unknown()),
  permission: Permissions.Accounting.AssetClasses.View,
  async run(ctx) {
    return unwrap(
      ctx,
      await service.getFixedAssetClassesList(
        ctx.asCaller.supabase,
        ctx.company.id
      )
    );
  }
});

/**
 * Create a fixed asset class.
 *
 * @remarks
 * A class holds the depreciation defaults and accounts that its assets use.
 * Returns the new class's id.
 *
 * @mcp
 */
export const createFixedAssetClass = defineServiceFn({
  input: fixedAssetClassValidator.omit({ id: true }),
  permission: Permissions.Accounting.AssetClasses.Create,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertFixedAssetClass(
        ctx.asCaller.supabase,
        payload(ctx, input).forCreate()
      )
    );
  }
});

/**
 * Change a fixed asset class.
 *
 * @remarks
 * Changes the class with `id`. A field left out keeps its value.
 *
 * @mcp
 */
export const updateFixedAssetClass = defineServiceFn({
  input: fixedAssetClassValidator.partial().extend({ id: z.string() }),
  permission: Permissions.Accounting.AssetClasses.Edit,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertFixedAssetClass(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate()
      )
    );
  }
});

/**
 * Delete a fixed asset class.
 *
 * @remarks
 * Removes the class with `id`. Refused when no such class exists.
 *
 * @mcp destructive
 */
export const deleteFixedAssetClass = defineServiceFn({
  input: z.looseObject({ id: z.string() }),
  permission: Permissions.Accounting.AssetClasses.Full,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteFixedAssetClass(ctx.asCaller.supabase, input.id)
    );
  }
});

/**
 * List the company's fixed assets, with paging, search and a status filter.
 *
 * @param status - Only assets in this status.
 *
 * @mcp read
 */
export const getFixedAssets = defineServiceFn({
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional(),
    status: z
      .enum([
        "Draft",
        "Active",
        "Fully Depreciated",
        "Disposed",
        "Under Construction"
      ])
      .nullable()
      .optional()
  }),
  permission: Permissions.Accounting.Assets.View,
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getFixedAssets(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * Get one fixed asset by id.
 *
 * @mcp read
 */
export const getFixedAsset = defineServiceFn({
  input: z.looseObject({ id: z.string() }),
  permission: Permissions.Accounting.Assets.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getFixedAsset(
        ctx.asCaller.supabase,
        input.id,
        ctx.company.id
      )
    );
  }
});

/**
 * Create a Draft fixed asset.
 *
 * @remarks
 * Takes the next asset number from the sequence unless `fixedAssetId` is
 * sent. Put a Draft asset on the books with `registerFixedAsset`. Returns
 * `id` and `fixedAssetId`.
 *
 * @param fixedAssetId - The asset number. Left out, the next number in the sequence.
 * @param fixedAssetClassId - The class that supplies the accounts and defaults.
 * @param status - Leave out or send the string `Draft`.
 *
 * @mcp
 */
export const insertFixedAsset = defineServiceFn({
  input: z.looseObject({
    fixedAssetId: z.string().optional(),
    fixedAssetClassId: z.string(),
    name: z.string(),
    description: z.string().optional(),
    serialNumber: z.string().optional(),
    depreciationMethod: z.string(),
    usefulLifeMonths: z.number(),
    residualValuePercent: z.number(),
    assetLifetimeUsage: z.number().nullable().optional(),
    locationId: z.string().optional(),
    workCenterId: z.string().nullable().optional(),
    status: z
      .string()
      .refine((status) => status === "Draft", {
        error:
          "Fixed assets are created as Draft. Use registerFixedAsset to put the asset on the books."
      })
      .optional(),
    taxDepreciationMethod: z.string().nullable().optional(),
    taxUsefulLifeMonths: z.number().nullable().optional(),
    taxResidualValuePercent: z.number().nullable().optional(),
    macrsPropertyClass: z.string().nullable().optional(),
    macrsConvention: z.string().nullable().optional(),
    bonusDepreciationPercent: z.number().nullable().optional()
  }),
  permission: Permissions.Accounting.Assets.Create,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.insertFixedAsset(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpsert()
      )
    );
  }
});

/**
 * Change the details of a fixed asset.
 *
 * @remarks
 * Changes the asset with `id`. A field left out keeps its value. A nullable
 * field sent as null is cleared. Use the asset's posting operations to change
 * its lifecycle or booked cost.
 *
 * @mcp
 */
export const updateFixedAsset = defineServiceFn({
  input: z.strictObject({
    id: z.string(),
    fixedAssetClassId: z.string().optional(),
    name: z.string().optional(),
    description: z.string().nullable().optional(),
    serialNumber: z.string().nullable().optional(),
    depreciationMethod: z
      .enum(["Straight Line", "Declining Balance", "Units of Production"])
      .optional(),
    usefulLifeMonths: z.number().optional(),
    residualValuePercent: z.number().optional(),
    assetLifetimeUsage: z.number().nullable().optional(),
    locationId: z.string().nullable().optional(),
    workCenterId: z.string().nullable().optional(),
    taxDepreciationMethod: z
      .enum(["Straight Line", "Declining Balance", "MACRS"])
      .nullable()
      .optional(),
    taxUsefulLifeMonths: z.number().nullable().optional(),
    taxResidualValuePercent: z.number().nullable().optional(),
    macrsPropertyClass: z
      .enum(["3", "5", "7", "10", "15", "20", "27.5", "39"])
      .nullable()
      .optional(),
    macrsConvention: z.enum(["Half-Year", "Mid-Quarter"]).nullable().optional(),
    bonusDepreciationPercent: z.number().nullable().optional(),
    customFields: customFieldValues.nullable().optional()
  }),
  permission: Permissions.Accounting.Assets.Edit,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.updateFixedAsset(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate()
      )
    );
  }
});

/**
 * Delete a Draft fixed asset.
 *
 * @remarks
 * Deletes the asset with `id` only when it is Draft. An asset in any other
 * status is refused and kept.
 *
 * @mcp destructive
 */
export const deleteFixedAsset = defineServiceFn({
  input: z.looseObject({ id: z.string() }),
  permission: Permissions.Accounting.Assets.Full,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteFixedAsset(ctx.asCaller.supabase, input.id)
    );
  }
});

/**
 * Delete a Draft depreciation run.
 *
 * @remarks
 * Deletes the run with `id` and its lines only when it is Draft. A Posted
 * run is refused and kept: reverse it first.
 *
 * @mcp destructive
 */
export const deleteDepreciationRun = defineServiceFn({
  input: z.looseObject({ id: z.string() }),
  permission: Permissions.Accounting.Depreciation.Full,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteDepreciationRun(ctx.asCaller.supabase, input.id)
    );
  }
});

/**
 * List the company's depreciation runs, newest first.
 *
 * @remarks
 * `search` matches the run number.
 *
 * @mcp read
 */
export const getDepreciationRuns = defineServiceFn({
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional()
  }),
  permission: Permissions.Accounting.Depreciation.View,
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getDepreciationRuns(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * Get one depreciation run by id.
 *
 * @mcp read
 */
export const getDepreciationRun = defineServiceFn({
  input: z.looseObject({ id: z.string() }),
  permission: Permissions.Accounting.Depreciation.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getDepreciationRun(ctx.asCaller.supabase, input.id)
    );
  }
});

/**
 * List the lines of a depreciation run.
 *
 * @remarks
 * A run holds one line per asset per month.
 *
 * @param depreciationRunId - The depreciation run.
 *
 * @mcp read
 */
export const getDepreciationRunLines = defineServiceFn({
  input: z.looseObject({ depreciationRunId: z.string() }),
  permission: Permissions.Accounting.Depreciation.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getDepreciationRunLines(
        ctx.asCaller.supabase,
        input.depreciationRunId
      )
    );
  }
});

/**
 * Get one revenue recognition or lease run by id.
 *
 * @mcp read
 */
export const getRevenueRecognitionRun = defineServiceFn({
  input: z.looseObject({ id: z.string() }),
  permission: rowRule("revenueRecognitionRun", "View", { id: "id" }),
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getRevenueRecognitionRun(
        ctx.asCaller.supabase,
        input.id,
        ctx.company.id
      )
    );
  }
});

/**
 * List the schedule rows of a revenue recognition or lease run.
 *
 * @param runId - The run.
 *
 * @mcp read
 */
export const getRevenueRecognitionRunLines = defineServiceFn({
  input: z.looseObject({ runId: z.string() }),
  permission: rowRule("revenueRecognitionRun", "View", { id: "runId" }),
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getRevenueRecognitionRunLines(
        ctx.asCaller.supabase,
        input.runId,
        ctx.company.id
      )
    );
  }
});

/**
 * Get the period and journal entries around a depreciation or revenue recognition run.
 *
 * @remarks
 * Returns the accounting period its `periodEnd` falls in, and the journal
 * entries it posted.
 *
 * @param periodEnd - The run's period end, YYYY-MM-DD.
 * @param journalIds - The journals the run posted.
 *
 * @mcp read
 */
export const getPeriodRunRelatedItems = defineServiceFn({
  input: z.looseObject({
    periodEnd: z.string(),
    journalIds: z.array(z.string())
  }),
  permission: Permissions.some(
    Permissions.Accounting.Depreciation.View,
    Permissions.Accounting.RevenueRecognition.View,
    Permissions.Accounting.Leases.View
  ),
  async run(ctx, input) {
    // The ids come from the caller: name only run journals of a run page it holds.
    const sourceTypes = Object.keys(RUN_JOURNAL_SOURCES)
      .filter(isRunJournalSource)
      .filter((source) =>
        ctx.can({ [RUN_JOURNAL_SOURCES[source].page]: "View" })
      );
    return await service.getPeriodRunRelatedItems(
      ctx.asCaller.supabase,
      ctx.company.id,
      input.periodEnd,
      input.journalIds,
      sourceTypes
    );
  }
});

/**
 * Total the planned revenue still to be recognized, by month and type.
 *
 * @remarks
 * Adds up the Planned revenue schedule rows dated on or after `asOf`. Rows
 * of lessee leases are left out. Each result row has a `bucket` (YYYY-MM), a
 * `type` and an `amount`.
 *
 * @param asOf - The first scheduled date to include, YYYY-MM-DD. Required.
 *
 * @mcp read
 */
export const getDeferredRevenueWaterfall = defineServiceFn({
  input: z.looseObject({ asOf: z.string() }),
  permission: Permissions.Accounting.Reporting.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getDeferredRevenueWaterfall(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * Get time and dollar utilization of the rental fleet over a date range.
 *
 * @remarks
 * Per fleet asset: days in the fleet, days on rent, recognized income and
 * dollar utilization, which is the income scaled to a year and divided by
 * cost. Totals per class are included. Both dates are inclusive. A `to`
 * before `from` returns no assets.
 *
 * @param from - First date, YYYY-MM-DD.
 * @param to - Last date, YYYY-MM-DD.
 * @param fixedAssetClassId - Only assets of this class.
 *
 * @mcp read
 */
export const getRentalUtilization = defineServiceFn({
  input: z.looseObject({
    from: z.string(),
    to: z.string(),
    fixedAssetClassId: z.string().nullable().optional()
  }),
  permission: Permissions.Accounting.Reporting.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getRentalUtilization(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * Get the lessor's net investment in sales-type leases as of a date.
 *
 * @remarks
 * Per sale line that is still live on `asOf`: the net investment at start
 * less the principal posted so far, the next interest, and the payments
 * still to come by fiscal year. A line already sold is left out.
 *
 * @param asOf - The date, YYYY-MM-DD. Required.
 *
 * @mcp read
 */
export const getLeaseNetInvestment = defineServiceFn({
  input: z.looseObject({ asOf: z.string() }),
  permission: Permissions.Accounting.Reporting.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getLeaseNetInvestment(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * The lessee's Lease Liabilities report (ASC 842-20-50) as of `asOf`.
 *
 * @remarks
 * The balances, maturity analysis and weighted averages as of `asOf`, and the
 * lease cost and cash paid for `[from, to]`. `from` defaults to the first day
 * of the fiscal year `asOf` falls in, `to` to `asOf`. Cost reads the lease
 * rows the lease run posted and the Lease lines of posted purchase invoices,
 * both dated in the range. The lease tables need purchasing view: without it
 * the report is empty.
 *
 * @mcp read
 */
export const getLeaseLiabilities = defineServiceFn({
  input: z.looseObject({
    asOf: z.string(),
    from: z.string().optional(),
    to: z.string().optional()
  }),
  permission: Permissions.Accounting.Reporting.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getLeaseLiabilities(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * List the depreciation run lines of one asset, newest month first.
 *
 * @param fixedAssetId - The fixed asset.
 *
 * @mcp read
 */
export const getAssetDepreciationHistory = defineServiceFn({
  input: z.looseObject({ fixedAssetId: z.string() }),
  permission: Permissions.Accounting.Assets.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getAssetDepreciationHistory(
        ctx.asCaller.supabase,
        input.fixedAssetId
      )
    );
  }
});

/**
 * Get the disposal record of a fixed asset.
 *
 * @remarks
 * Null when the asset was not disposed.
 *
 * @param fixedAssetId - The fixed asset.
 *
 * @mcp read
 */
export const getFixedAssetDisposal = defineServiceFn({
  input: z.looseObject({ fixedAssetId: z.string() }),
  permission: Permissions.Accounting.Assets.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getFixedAssetDisposal(
        ctx.asCaller.supabase,
        input.fixedAssetId
      )
    );
  }
});

/**
 * List the rental fleet's assets, with paging and search.
 *
 * @remarks
 * `search` matches the name, asset number, serial number or item.
 *
 * @param fleetStatus - Only assets with this fleet status.
 *
 * @mcp read
 */
export const getFleetAssets = defineServiceFn({
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional(),
    fleetStatus: z.string().nullable().optional()
  }),
  permission: Permissions.Accounting.Fleet.View,
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getFleetAssets(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * List the transfers recorded for one fixed asset, newest first.
 *
 * @param fixedAssetId - The fixed asset.
 *
 * @mcp read
 */
export const getFixedAssetTransfers = defineServiceFn({
  input: z.looseObject({ fixedAssetId: z.string() }),
  permission: Permissions.Accounting.Assets.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getFixedAssetTransfers(
        ctx.asCaller.supabase,
        input.fixedAssetId,
        ctx.company.id
      )
    );
  }
});

/**
 * List the costs capitalized into an asset under construction, by date.
 *
 * @param fixedAssetId - The fixed asset.
 *
 * @mcp read
 */
export const getFixedAssetCipCosts = defineServiceFn({
  input: z.looseObject({ fixedAssetId: z.string() }),
  permission: Permissions.Accounting.Assets.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getFixedAssetCipCosts(
        ctx.asCaller.supabase,
        input.fixedAssetId,
        ctx.company.id
      )
    );
  }
});

/**
 * Get the capital tied up in a work center.
 *
 * @remarks
 * Lists every non-disposed asset assigned to the work center, with its net
 * book value and, for a straight-line asset, the depreciation it carries
 * each month.
 *
 * @param workCenterId - The work center.
 *
 * @mcp read
 */
export const getWorkCenterCapitalCost = defineServiceFn({
  input: z.looseObject({ workCenterId: z.string() }),
  permission: Permissions.Accounting.Assets.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getWorkCenterCapitalCost(
        ctx.asCaller.supabase,
        input.workCenterId,
        ctx.company.id
      )
    );
  }
});

/**
 * Capitalize a unit, return an asset to inventory, attach a job to a CIP asset, or capitalize a CIP asset.
 *
 * @remarks
 * Runs as the caller: the caller needs the transfer's permission, and
 * accounting update too when a capitalization enters its own cost.
 *
 * @mcp
 */
export const invokeAssetTransfer = defineServiceFn({
  input: service.postAssetTransferInput,
  permission: Permissions.Accounting.Assets.Edit,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.invokeAssetTransfer(
        ctx.asCaller.supabase,
        ctx.asSystem.pg,
        payload(ctx, input).withUser().build()
      )
    );
  }
});

/**
 * List the sync tie-out cells of the company, newest period first.
 *
 * @remarks
 * Each cell is joined with its account and period.
 *
 * @param integration - Only cells of this integration, or of any in the list.
 * @param accountingPeriodId - Only cells of this period.
 * @param accountId - Only cells of this account, or of any in the list.
 *
 * @mcp read
 */
export const getAccountingSyncTieOut = defineServiceFn({
  input: z.looseObject({
    integration: z
      .union([z.string(), z.array(z.string())])
      .nullable()
      .optional(),
    accountingPeriodId: z.string().nullable().optional(),
    accountId: z
      .union([z.string(), z.array(z.string())])
      .nullable()
      .optional()
  }),
  permission: Permissions.Accounting.SyncTieOut.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getAccountingSyncTieOut(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * Get one tie-out cell with the journals behind it.
 *
 * @remarks
 * Lists the posted journals dated in the cell's period with a line on the
 * cell's account, each with its latest sync disposition for the cell's
 * integration. A reversal journal's disposition is read under the original
 * journal's `<id>:reversal` entity id. Returns the newest journals only, up
 * to a fixed limit.
 *
 * @param cellId - The tie-out cell.
 *
 * @mcp read
 */
export const getAccountingSyncTieOutCell = defineServiceFn({
  input: z.looseObject({ cellId: z.string() }),
  // The cell lists journal lines: journalLinesReadGate, written out for the manifest.
  permission: Permissions.all(
    Permissions.Accounting.SyncTieOut.View,
    Permissions.Accounting.JournalEntries.View
  ),
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getAccountingSyncTieOutCell(
        ctx.asCaller.supabase,
        ctx.company.id,
        input.cellId
      )
    );
  }
});

// ── Tax codes, authorities and registrations ────────────────────────────────

/** The `custom-*` fields of a form, by field id (`setCustomFields`). */
const taxCustomFieldsInput = z
  .record(z.string(), z.union([z.string(), z.number(), z.boolean()]))
  .optional();

const taxPagedInput = z.looseObject({
  limit: z
    .number()
    .int()
    .describe("Rows per page. Left out, the read is not paged.")
    .optional(),
  offset: z.number().int().default(0),
  search: z.string().nullable().optional()
});

const taxCodeInput = z.object({
  ...taxCodeFields,
  customFields: taxCustomFieldsInput
});

const taxAuthorityInput = z.object({
  ...taxAuthorityFields,
  customFields: taxCustomFieldsInput
});

const taxRegistrationWithFields = taxRegistrationInput.safeExtend({
  customFields: taxCustomFieldsInput
});

/**
 * List the company's tax codes with their components, with paging and search.
 *
 * @remarks
 * `search` matches the code name.
 *
 * @mcp read
 */
export const getTaxCodes = defineServiceFn({
  input: taxPagedInput,
  permission: Permissions.Accounting.TaxCodes.View,
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getTaxCodes(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * List the active tax codes with their components, by name.
 *
 * @remarks
 * With `includeRetired`, retired codes are listed too, flagged by `active`.
 *
 * @param includeRetired - True also lists retired codes.
 *
 * @mcp read
 */
export const getTaxCodesList = defineServiceFn({
  input: z.looseObject({ includeRetired: z.boolean().optional() }),
  permission: { anyOf: taxCodeReadersGate },
  async run(ctx, { includeRetired }) {
    return unwrap(
      ctx,
      await service.getTaxCodesList(ctx.asCaller.supabase, ctx.company.id, {
        includeRetired
      })
    );
  }
});

/**
 * Get one tax code with its components.
 *
 * @mcp read
 */
export const getTaxCode = defineServiceFn({
  input: z.object({ taxCodeId: z.string() }),
  permission: Permissions.Accounting.TaxCodes.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getTaxCode(ctx.asCaller.supabase, input.taxCodeId)
    );
  }
});

/**
 * Create a tax code
 *
 * @remarks
 * Creates the code and its components in one transaction. Refuses a tax
 * account outside the company's group.
 *
 * @mcp
 */
export const createTaxCode = defineServiceFn({
  input: taxCodeInput,
  permission: Permissions.Accounting.TaxCodes.Create,
  async run(ctx, { components, customFields, ...taxCode }) {
    const result = await service.upsertTaxCode(ctx.asSystem.pg, {
      companyId: ctx.company.id,
      companyGroupId: ctx.company.groupId,
      userId: ctx.auditUserId,
      taxCode,
      components,
      customFields
    });
    if (result.error || !result.data) {
      return new InternalError({
        message: "Failed to create tax code",
        cause: result.error
      });
    }
    return result.data;
  }
});

/**
 * Update a tax code and replace its components
 *
 * @remarks
 * In one transaction: a component that keeps its id is updated, one with no
 * id (or an id that is not this code's) is added, and a component missing
 * from the list is deleted. Refuses a tax account outside the company's
 * group.
 *
 * @mcp destructive
 */
export const updateTaxCode = defineServiceFn({
  input: taxCodeInput.safeExtend({ id: z.string() }),
  permission: Permissions.Accounting.TaxCodes.Edit,
  async run(ctx, { components, customFields, ...taxCode }) {
    const result = await service.upsertTaxCode(ctx.asSystem.pg, {
      companyId: ctx.company.id,
      companyGroupId: ctx.company.groupId,
      userId: ctx.auditUserId,
      taxCode,
      components,
      customFields
    });
    if (result.error || !result.data) {
      return new InternalError({
        message: "Failed to update tax code",
        cause: result.error
      });
    }
    return result.data;
  }
});

/**
 * Retire a tax code
 *
 * @remarks
 * Lines that name the code keep it, so it is never deleted: it is made
 * inactive and can no longer be chosen on new lines. Refused while a
 * customer, a supplier or a ship-to location still names it (the message
 * gives the counts): they would keep giving it to new lines.
 *
 * @mcp
 */
export const deleteTaxCode = defineServiceFn({
  input: z.object({ taxCodeId: z.string() }),
  permission: Permissions.Accounting.TaxCodes.Full,
  async run(ctx, input) {
    const result = await service.deleteTaxCode(
      ctx.asCaller.supabase,
      ctx.asSystem.pg,
      {
        taxCodeId: input.taxCodeId,
        companyId: ctx.company.id,
        userId: ctx.auditUserId
      }
    );
    if (result.error !== null) return new RuleError({ message: result.error });
    return result.data;
  }
});

/**
 * Suggest tax codes for an address
 *
 * @remarks
 * The active codes of the country, the state's own first, then the
 * country-wide ones. No country, no suggestions.
 *
 * @mcp read
 */
export const suggestTaxCodes = defineServiceFn({
  input: z.object({
    countryCode: z.string().nullable(),
    state: z.string().nullable()
  }),
  permission: { anyOf: taxCodeReadersGate },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.suggestTaxCodes(
        ctx.asCaller.supabase,
        ctx.company.id,
        input
      )
    );
  }
});

/**
 * Resolve the tax a new document line takes
 *
 * @remarks
 * In order: an exempt customer, a non-taxable item, the ship-to location's
 * code (sales only), the party's code, and last the party's bare percent.
 *
 * @param date - The document's date (YYYY-MM-DD): the components in effect on it.
 *
 * @mcp read
 */
export const resolveLineTaxes = defineServiceFn({
  input: z.object({
    source: z.enum(["sales", "purchase"]),
    customerId: z.string().nullish(),
    customerLocationId: z.string().nullish(),
    supplierId: z.string().nullish(),
    itemId: z.string().nullish(),
    date: z.string()
  }),
  permission: { anyOf: taxCodeReadersGate },
  async run(ctx, input) {
    const result = await service.resolveLineTaxes(
      ctx.asCaller.supabase,
      ctx.company.id,
      input
    );
    if (result.error) {
      return new InternalError({
        message: "Failed to resolve the line's tax",
        cause: {
          message: result.error
        }
      });
    }
    return result.data;
  }
});

/**
 * List the company's tax authorities, with paging and search.
 *
 * @mcp read
 */
export const getTaxAuthorities = defineServiceFn({
  input: taxPagedInput,
  permission: Permissions.Accounting.TaxAuthorities.View,
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getTaxAuthorities(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * List the company's tax authorities as id and name, by name.
 *
 * @mcp read
 */
export const getTaxAuthoritiesList = defineServiceFn({
  input: z.record(z.string(), z.unknown()),
  permission: { anyOf: taxCodeReadersGate },
  async run(ctx) {
    return unwrap(
      ctx,
      await service.getTaxAuthoritiesList(ctx.asCaller.supabase, ctx.company.id)
    );
  }
});

/**
 * Get one tax authority by id.
 *
 * @mcp read
 */
export const getTaxAuthority = defineServiceFn({
  input: z.object({ taxAuthorityId: z.string() }),
  permission: Permissions.Accounting.TaxAuthorities.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getTaxAuthority(ctx.asCaller.supabase, input.taxAuthorityId)
    );
  }
});

/**
 * Create a tax authority.
 *
 * @remarks
 * Returns the new authority's id.
 *
 * @mcp
 */
export const createTaxAuthority = defineServiceFn({
  input: taxAuthorityInput,
  permission: Permissions.Accounting.TaxAuthorities.Create,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertTaxAuthority(ctx.asCaller.supabase, {
        ...input,
        companyId: ctx.company.id,
        createdBy: ctx.auditUserId
      })
    );
  }
});

/**
 * Change a tax authority.
 *
 * @remarks
 * Changes the authority with `id`.
 *
 * @mcp
 */
export const updateTaxAuthority = defineServiceFn({
  input: taxAuthorityInput.safeExtend({ id: z.string() }),
  permission: Permissions.Accounting.TaxAuthorities.Edit,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertTaxAuthority(ctx.asCaller.supabase, {
        ...input,
        updatedBy: ctx.auditUserId
      })
    );
  }
});

/**
 * Delete a tax authority.
 *
 * @remarks
 * Refused while a tax code component or a posted tax ledger row uses the
 * authority; the message gives the counts.
 *
 * @mcp destructive
 */
export const deleteTaxAuthority = defineServiceFn({
  input: z.object({ taxAuthorityId: z.string() }),
  permission: Permissions.Accounting.TaxAuthorities.Full,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteTaxAuthority(
        ctx.asSystem.supabase,
        ctx.company.id,
        input.taxAuthorityId
      )
    );
  }
});

/**
 * List the company's tax registrations, with paging and search.
 *
 * @remarks
 * `search` matches the registration number. Ordered by country.
 *
 * @mcp read
 */
export const getTaxRegistrations = defineServiceFn({
  input: taxPagedInput,
  permission: Permissions.Accounting.TaxRegistrations.View,
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getTaxRegistrations(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * Get one tax registration by id.
 *
 * @mcp read
 */
export const getTaxRegistration = defineServiceFn({
  input: z.object({ taxRegistrationId: z.string() }),
  permission: Permissions.Accounting.TaxRegistrations.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getTaxRegistration(
        ctx.asCaller.supabase,
        input.taxRegistrationId
      )
    );
  }
});

/**
 * Create a tax registration for the company.
 *
 * @mcp
 */
export const createTaxRegistration = defineServiceFn({
  input: taxRegistrationWithFields,
  permission: Permissions.Accounting.TaxRegistrations.Create,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertTaxRegistration(ctx.asCaller.supabase, {
        ...input,
        companyId: ctx.company.id,
        createdBy: ctx.auditUserId
      })
    );
  }
});

/**
 * Change a tax registration.
 *
 * @remarks
 * Changes the registration with `id`.
 *
 * @mcp
 */
export const updateTaxRegistration = defineServiceFn({
  input: taxRegistrationWithFields.safeExtend({ id: z.string() }),
  permission: Permissions.Accounting.TaxRegistrations.Edit,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertTaxRegistration(ctx.asCaller.supabase, {
        ...input,
        updatedBy: ctx.auditUserId
      })
    );
  }
});

/**
 * Delete a tax registration.
 *
 * @remarks
 * Removes the registration with `taxRegistrationId`.
 *
 * @mcp destructive
 */
export const deleteTaxRegistration = defineServiceFn({
  input: z.object({ taxRegistrationId: z.string() }),
  permission: Permissions.Accounting.TaxRegistrations.Full,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteTaxRegistration(
        ctx.asCaller.supabase,
        input.taxRegistrationId
      )
    );
  }
});

/**
 * Get the tax liability per authority and component
 *
 * @remarks
 * From the tax ledger of Posted journals dated in the range: taxable and
 * exempt sales, tax collected, taxable purchases, self-assessed tax (reverse
 * charge and use tax), recoverable tax, and the net due.
 *
 * @param startDate - The first posting date (YYYY-MM-DD).
 * @param endDate - The last posting date (YYYY-MM-DD).
 *
 * @mcp read
 */
export const getTaxLiability = defineServiceFn({
  input: z.object({
    startDate: z.string(),
    endDate: z.string(),
    taxAuthorityId: z.string().nullish()
  }),
  permission: Permissions.Accounting.TaxLiability.View,
  async run(ctx, input) {
    return service.getTaxLiability(ctx.asSystem.pg, ctx.company.id, input);
  }
});

/**
 * List the sales detail of a period, one row per posted invoice line and memo
 *
 * @remarks
 * Dates are posting dates, both inclusive. Amounts are in base currency, as the
 * posting booked them; `documentTotal` is in the document's own. A credit memo
 * is negative. A void is its own row with the opposite sign, on the day it
 * posted. `shipDate` is the latest shipment behind the line and `shipmentCount`
 * how many there are. `count` is every row that matches, not only the page.
 * Needs View on Reporting.
 *
 * @param startDate - The first posting date (YYYY-MM-DD).
 * @param endDate - The last posting date (YYYY-MM-DD).
 * @param search - Matches the document, customer, reference, order, shipment or item.
 *
 * @mcp read
 */
export const getSalesDetail = defineServiceFn({
  input: reportRowsInput,
  permission: Permissions.Accounting.Reporting.View,
  async run(ctx, { startDate, endDate, limit, offset, ...query }) {
    const refused = ctx.lacks(reportingViewGate);
    if (refused) return refused;
    const { rows } = await service.loadSalesDetail(
      ctx.asSystem.pg,
      { companyId: ctx.company.id, startDate, endDate },
      query
    );
    return reportPage(rows, { limit, offset });
  }
});

/**
 * Get the sales detail totals of a period, by customer, and their tie-out
 *
 * @remarks
 * The totals follow the filters. The tie-out is always the whole period's:
 * sales, tax and the receivable against what the documents' journals posted,
 * and each revenue, returns, discount, shipping and deferred revenue account
 * against the Trial Balance, with what other sources posted to it. It is null
 * before accounting is set up and "unavailable" when it could not be read.
 * Needs View on Reporting.
 *
 * @param startDate - The first posting date (YYYY-MM-DD).
 * @param endDate - The last posting date (YYYY-MM-DD).
 *
 * @mcp read
 */
export const getSalesDetailSummary = defineServiceFn({
  input: reportPeriodInput,
  permission: Permissions.Accounting.Reporting.View,
  async run(ctx, { startDate, endDate, ...query }) {
    const refused = ctx.lacks(reportingViewGate);
    if (refused) return refused;
    const { rows, tieOut } = await service.loadSalesDetail(
      ctx.asSystem.pg,
      { companyId: ctx.company.id, startDate, endDate },
      query,
      true
    );
    return {
      totals: salesDetailTotals(rows),
      customers: salesDetailByCustomer(rows),
      tieOut
    };
  }
});

/**
 * The Sales Detail page's first load: one read of the period for the rows on
 * screen, the totals, the customers, the filter lists and the tie-out. Later
 * pages and the downloads call `getSalesDetail` and `getSalesDetailSummary`.
 */
export const getSalesDetailReport = defineServiceFn({
  input: reportRowsInput,
  permission: Permissions.Accounting.Reporting.View,
  async run(ctx, { startDate, endDate, limit, offset, ...query }) {
    const refused = ctx.lacks(reportingViewGate);
    if (refused) return refused;
    const { all, rows, tieOut } = await service.loadSalesDetail(
      ctx.asSystem.pg,
      { companyId: ctx.company.id, startDate, endDate },
      query,
      true
    );
    return {
      ...reportPage(rows, { limit, offset }),
      totals: salesDetailTotals(rows),
      customers: salesDetailByCustomer(rows),
      options: await service.nameFilteredValues(
        ctx.asSystem.pg,
        ctx.company.id,
        salesDetailOptions(all),
        query.filters
      ),
      tieOut
    };
  }
});

/**
 * Get a period's opening to closing work in progress by movement
 *
 * @remarks
 * From posted journals, by posting date. The movements add up from `opening`
 * to `closing`. The tie-out compares both with the Trial Balance, time absorbed
 * with the absorption accounts, and material issued and received with the stock
 * accounts. It is null before accounting is set up and "unavailable" when it
 * could not be read. `cutoverDate` is the day the ledger starts. Needs View on
 * Reporting.
 *
 * @param startDate - The first posting date (YYYY-MM-DD).
 * @param endDate - The last posting date (YYYY-MM-DD).
 *
 * @mcp read
 */
export const getProductionReport = defineServiceFn({
  input: z.object({ startDate: z.iso.date(), endDate: z.iso.date() }),
  permission: Permissions.Accounting.Reporting.View,
  async run(ctx, { startDate, endDate }) {
    const refused = ctx.lacks(reportingViewGate);
    if (refused) return refused;
    return service.loadProductionReport(ctx.asSystem.pg, {
      companyId: ctx.company.id,
      startDate,
      endDate
    });
  }
});

/**
 * List the work in progress of each job in a period, by movement
 *
 * @remarks
 * Jobs with a balance at either end of the period or a movement in it, newest
 * first. `daysSinceLastActivity` counts from the job's last posting to
 * `endDate`. Needs View on Reporting.
 *
 * @param startDate - The first posting date (YYYY-MM-DD).
 * @param endDate - The last posting date (YYYY-MM-DD).
 * @param search - Matches the job, item, customer or sales order.
 *
 * @mcp read
 */
export const getProductionReportJobs = defineServiceFn({
  input: reportRowsInput,
  permission: Permissions.Accounting.Reporting.View,
  async run(ctx, { startDate, endDate, limit, offset, ...query }) {
    const refused = ctx.lacks(reportingViewGate);
    if (refused) return refused;
    const { rows } = await service.loadProductionReportJobs(
      ctx.asSystem.pg,
      { companyId: ctx.company.id, startDate, endDate },
      query
    );
    return reportPage(rows, { limit, offset });
  }
});

/**
 * List what jobs consumed and produced in a period, by item
 *
 * @remarks
 * Quantity and cost on each side, with the account across from work in
 * progress. Quantities include issues and receipts that carried no cost.
 * Needs View on Reporting.
 *
 * @param startDate - The first posting date (YYYY-MM-DD).
 * @param endDate - The last posting date (YYYY-MM-DD).
 * @param search - Matches the item or the account.
 *
 * @mcp read
 */
export const getProductionReportItems = defineServiceFn({
  input: reportRowsInput,
  permission: Permissions.Accounting.Reporting.View,
  async run(ctx, { startDate, endDate, limit, offset, ...query }) {
    const refused = ctx.lacks(reportingViewGate);
    if (refused) return refused;
    const { rows } = await service.loadProductionReportItems(
      ctx.asSystem.pg,
      { companyId: ctx.company.id, startDate, endDate },
      query
    );
    return reportPage(rows, { limit, offset });
  }
});

/**
 * List the ledger lines behind a period's work in progress movements
 *
 * @remarks
 * In posting order, with the day the work was done beside the day it posted.
 * The reversal of an edited time entry is one line in the ledger and one row
 * per movement here. People are named only to a caller who can view employees.
 * Needs View on Reporting and Journal Entries.
 *
 * @param startDate - The first posting date (YYYY-MM-DD).
 * @param endDate - The last posting date (YYYY-MM-DD).
 * @param search - Matches the job, journal entry, item, operation or customer.
 *
 * @mcp read
 */
export const getProductionReportLines = defineServiceFn({
  input: reportRowsInput,
  // The rows are journal lines: journalLinesReadGate, written out for the manifest.
  permission: Permissions.all(
    Permissions.Accounting.Reporting.View,
    Permissions.Accounting.JournalEntries.View
  ),
  async run(ctx, { startDate, endDate, limit, offset, ...query }) {
    const { rows } = await service.loadProductionReportLines(
      ctx.asSystem.pg,
      { companyId: ctx.company.id, startDate, endDate },
      query,
      ctx.can(Permissions.People.Employees.View)
    );
    return reportPage(rows, { limit, offset });
  }
});

/**
 * List the production of a period that left no cost in the ledger, and closed jobs that hold WIP
 *
 * @remarks
 * Material issued or goods received at no cost, finished time with no cost or
 * never posted, and scrap with no posting. Time is in hours. A closed job that
 * held WIP at the end of the period and still does is listed with that WIP as
 * its `amount`, dated its last posting in the period or before it. Newest first.
 * Needs View on Reporting.
 *
 * @param startDate - The first date (YYYY-MM-DD).
 * @param endDate - The last date (YYYY-MM-DD).
 * @param search - Matches the job, item, operation or work center.
 *
 * @mcp read
 */
export const getProductionReportExceptions = defineServiceFn({
  input: reportRowsInput,
  permission: Permissions.Accounting.Reporting.View,
  async run(ctx, { startDate, endDate, limit, offset, ...query }) {
    const refused = ctx.lacks(reportingViewGate);
    if (refused) return refused;
    const { rows } = await service.loadProductionReportExceptions(
      ctx.asSystem.pg,
      { companyId: ctx.company.id, startDate, endDate },
      query
    );
    return reportPage(rows, { limit, offset });
  }
});

/**
 * The first load of a Production list: one read of the period for the rows on
 * screen, their totals and the filter lists. Later pages and the downloads
 * call the list's own operation. The Lines tab also needs View on Journal
 * Entries, as `getProductionReportLines` does.
 */
export const getProductionReportTab = defineServiceFn({
  input: reportRowsInput.extend({
    tab: z.enum(["jobs", "items", "lines", "exceptions"])
  }),
  permission: Permissions.Accounting.Reporting.View,
  async run(ctx, { tab, startDate, endDate, limit, offset, ...query }) {
    const refused = ctx.lacks(reportingViewGate);
    if (refused) return refused;
    const db = ctx.asSystem.pg;
    const args = { companyId: ctx.company.id, startDate, endDate };
    const page = { limit, offset };
    switch (tab) {
      case "jobs": {
        const { all, rows } = await service.loadProductionReportJobs(
          db,
          args,
          query
        );
        return {
          tab,
          ...reportPage(rows, page),
          totals: productionJobTotals(rows),
          options: await service.nameFilteredValues(
            db,
            ctx.company.id,
            productionJobOptions(all),
            query.filters
          )
        };
      }
      case "items": {
        const { all, rows } = await service.loadProductionReportItems(
          db,
          args,
          query
        );
        return {
          tab,
          ...reportPage(rows, page),
          totals: productionItemTotals(rows),
          options: await service.nameFilteredValues(
            db,
            ctx.company.id,
            productionItemOptions(all),
            query.filters
          )
        };
      }
      case "lines": {
        const lacking = ctx.lacks(journalLinesReadGate);
        if (lacking) return lacking;
        const { all, rows } = await service.loadProductionReportLines(
          db,
          args,
          query,
          ctx.can(Permissions.People.Employees.View)
        );
        return {
          tab,
          ...reportPage(rows, page),
          totals: productionLineTotals(rows),
          options: await service.nameFilteredValues(
            db,
            ctx.company.id,
            productionLineOptions(all),
            query.filters
          )
        };
      }
      case "exceptions": {
        const { all, rows } = await service.loadProductionReportExceptions(
          db,
          args,
          query
        );
        return {
          tab,
          ...reportPage(rows, page),
          options: await service.nameFilteredValues(
            db,
            ctx.company.id,
            productionExceptionOptions(all),
            query.filters
          )
        };
      }
    }
  }
});
