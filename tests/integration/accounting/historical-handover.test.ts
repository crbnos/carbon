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

import assert from "node:assert/strict";
import type { Database } from "@carbon/database";
import {
  HISTORICAL_RECLASS_DESCRIPTION,
  OPENING_STATEMENT_BALANCE_DESCRIPTION
} from "@carbon/database/accounting-cutover";
import {
  getCutoverFixedAssets,
  getCutoverInventoryPlan
} from "@carbon/database/accounting-cutover-reads";
import { debitSigned } from "@carbon/database/ledger";
import { round } from "@carbon/database/precision";
import { parseDate } from "@internationalized/date";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createUnbookedCompany } from "@tests/helpers/accounting-activation";
import { callersOf } from "@tests/helpers/callers";
import { seedBatch, USER } from "@tests/helpers/company";
import { systemServiceOf } from "@tests/helpers/handles";
import { runBehindWrite } from "@tests/helpers/row-lock-race";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import { beforeEach, vi } from "vitest";
import {
  completeBankReconciliation,
  correctBankReconciliationBalance,
  createBankReconciliation,
  createDepreciationRun,
  enableAccountingCutover,
  getBankReconciliation,
  getCutoverReadiness,
  getMigrationClearing,
  importBankStatementLines,
  importHistoricalJournals,
  importOpeningFixedAssets,
  matchBankReconciliationLines,
  postDepreciationRun,
  reopenBankReconciliation,
  saveOpeningTrialBalance,
  setCutoverItemCost
} from "~/modules/accounting/accounting.server";
import {
  closeAccountingPeriod,
  getActivationOpeningValidation,
  getFinancialStatementPeriodSeries,
  lockAccountingPeriod,
  signCutoverConfirmationToken
} from "~/modules/accounting/accounting.service";
import { NET_INCOME_ACCOUNT_ID } from "~/modules/accounting/types";
import { postSalesInvoice } from "~/modules/invoicing/invoicing.service";
import { importMasterDataBatch } from "~/modules/shared/shared.server";
import { invokePosting } from "~/modules/shared/shared.service";
import {
  importBundleHistoryAndAssets,
  liveGlDebitSignedThrough,
  seedCompanyFromBundle
} from "./fixtures/handover-company";
import {
  buildNetSuiteQbdSourceSnapshot,
  buildSage50SourceSnapshot,
  type CanonicalAccountKey,
  type CanonicalMigrationBundle,
  normalizeNetSuiteQbdSnapshot,
  normalizeSage50Snapshot,
  projectEconomicEquivalence
} from "./fixtures/migration-sources";

// Keep the published comparative periods fixed and exercise the real cutover window.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime("2026-12-29T18:00:00Z");
  return () => {
    vi.useRealTimers();
  };
});

// ---------------------------------------------------------------------------
// 1. Group A: Historical Journals Dry-Run Warnings, Idempotency & Conflicts
// ---------------------------------------------------------------------------

test("historical confirmation expires when the same two accounts swap numbers", async ({
  db
}) => {
  const f = await createUnbookedCompany(db);
  const ctx = systemServiceOf(f.ctx, f.groupId);
  const number = (accountId: string, number: string) =>
    db
      .updateTable("account")
      .set({ number })
      .where("companyGroupId", "=", f.groupId)
      .where("id", "=", accountId)
      .execute();
  await number(f.account("bank"), "12100");
  await number(f.account("filler"), "12101");
  const input = {
    sourceSystem: "sage50-us",
    sourceCompanyId: "00142",
    snapshotId: "number-swap",
    cutoverDate: f.cutoverDate,
    rows: [
      {
        externalId: "transfer",
        postingDate: f.beforeCutover,
        description: "Transfer",
        lines: [
          { accountNumber: "12100", debit: 25, credit: 0 },
          { accountNumber: "12101", debit: 0, credit: 25 }
        ]
      }
    ]
  };
  const preview = (
    await importHistoricalJournals(ctx, { ...input, dryRun: true })
  ).unwrap();
  assert(preview.status === "preview" && preview.confirmationToken);
  await number(f.account("bank"), "12102");
  await number(f.account("filler"), "12100");
  await number(f.account("bank"), "12101");
  expect(
    await importHistoricalJournals(ctx, {
      ...input,
      dryRun: false,
      confirmationToken: preview.confirmationToken
    })
  ).toBeRefused("StaleConfirmation");
});

test.for(["dimension", "dimensionValue", "journal"] as const)(
  "a concurrent %s import waits for the other writer and rejects an inconsistent journal tag",
  async (entityType, { db, connect }) => {
    const f = await createUnbookedCompany(db);
    const ctx = systemServiceOf(f.ctx, f.groupId);
    const source = {
      sourceSystem: "sage50-us",
      sourceCompanyId: "00142",
      snapshotId: "correction",
      dryRun: false
    };
    const dimensions = (
      await importMasterDataBatch(ctx, {
        ...source,
        entityType: "dimension",
        rows: ["DEPT", "PLANT"].map((externalId) => ({
          externalId,
          data: { name: externalId, entityType: "Custom" }
        }))
      })
    ).unwrap();
    assert(dimensions.status === "applied");
    const values = (
      await importMasterDataBatch(ctx, {
        ...source,
        entityType: "dimensionValue",
        rows: [
          {
            externalId: "North",
            parentExternalId: "DEPT",
            data: { name: "North" }
          }
        ]
      })
    ).unwrap();
    assert(values.status === "applied");
    const dimensionId = dimensions.createdIds[0]!;
    const valueId = values.createdIds[0]!;
    const journal = (tagged: boolean) =>
      importHistoricalJournals(ctx, {
        ...source,
        cutoverDate: f.cutoverDate,
        rows: [
          {
            externalId: "ops",
            postingDate: f.beforeCutover,
            description: "Operations",
            lines: [
              { accountId: f.account("bank"), debit: 600, credit: 0 },
              {
                accountId: f.account("sales"),
                debit: 0,
                credit: 600,
                dimensions: tagged ? [{ dimensionId, valueId }] : undefined
              }
            ]
          }
        ]
      });
    if (entityType === "journal") {
      // A former Custom value cannot stand in for a customer ID.
      const result = await runBehindWrite(
        connect,
        await connect(),
        (trx) =>
          trx
            .updateTable("dimension")
            .set({ entityType: "Customer" })
            .where("companyGroupId", "=", f.groupId)
            .where("id", "=", dimensionId)
            .execute(),
        () => journal(true)
      );
      expect(result).toBeRefused("MigrationDependencyMissing");
      return;
    }
    const history = (await journal(false)).unwrap();
    assert(history.status === "applied");
    const line = await db
      .selectFrom("journalLine")
      .select("id")
      .where("companyId", "=", f.companyId)
      .where("journalId", "=", history.createdIds[0]!)
      .where("accountId", "=", f.account("sales"))
      .executeTakeFirstOrThrow();
    const revision = {
      ...source,
      entityType,
      sourceRevision: "2",
      updateOnNewRevision: true,
      rows:
        entityType === "dimension"
          ? [
              {
                externalId: "DEPT",
                data: { name: "DEPT", entityType: "Customer" }
              }
            ]
          : [
              {
                externalId: "North",
                parentExternalId: "PLANT",
                data: { name: "North" }
              }
            ]
    };
    const unreferenced = (
      await importMasterDataBatch(ctx, { ...revision, dryRun: true })
    ).unwrap();
    expect(unreferenced).toMatchObject({
      canCommit: true,
      summary: { updateCount: 1 }
    });
    // Historical journals hold these shared locks before inserting the tag.
    const result = await runBehindWrite(
      connect,
      await connect(),
      async (trx) => {
        await trx
          .selectFrom("dimension")
          .select("id")
          .where("companyGroupId", "=", f.groupId)
          .where("id", "=", dimensionId)
          .forShare()
          .executeTakeFirstOrThrow();
        await trx
          .selectFrom("dimensionValue")
          .select("id")
          .where("companyGroupId", "=", f.groupId)
          .where("id", "=", valueId)
          .forShare()
          .executeTakeFirstOrThrow();
        await trx
          .insertInto("journalLineDimension")
          .values({
            companyId: f.companyId,
            journalLineId: line.id,
            dimensionId,
            valueId
          })
          .execute();
      },
      () => importMasterDataBatch(ctx, revision)
    );
    expect(result).toBeRefused("MigrationBatchInvalid");
    const preview = (
      await importMasterDataBatch(ctx, { ...revision, dryRun: true })
    ).unwrap();
    expect(preview).toMatchObject({
      canCommit: false,
      confirmationToken: null
    });
    const tag = await db
      .selectFrom("journalLineDimension as tag")
      .innerJoin("dimension as d", "d.id", "tag.dimensionId")
      .innerJoin("dimensionValue as v", "v.id", "tag.valueId")
      .select(["d.entityType", "tag.dimensionId", "v.dimensionId as parent"])
      .where("tag.companyId", "=", f.companyId)
      .where("tag.journalLineId", "=", line.id)
      .executeTakeFirstOrThrow();
    expect(tag).toEqual({
      entityType: "Custom",
      dimensionId,
      parent: dimensionId
    });
  }
);

test("a split historical dimension value requires its explicit Carbon ID", async ({
  db
}) => {
  const f = await createUnbookedCompany(db);
  const ctx = systemServiceOf(f.ctx, f.groupId);
  const source = {
    sourceSystem: "sage50-us",
    sourceCompanyId: "00142",
    snapshotId: "dimension-split"
  };
  const dimension = (
    await importMasterDataBatch(ctx, {
      ...source,
      dryRun: false,
      entityType: "dimension",
      rows: [
        {
          externalId: "DEPT",
          data: { name: "Department", entityType: "Custom" }
        }
      ]
    })
  ).unwrap();
  assert(dimension.status === "applied");
  const split = (
    await importMasterDataBatch(ctx, {
      ...source,
      dryRun: false,
      entityType: "dimensionValue",
      rows: ["North", "South"].map((name) => ({
        externalId: "North",
        parentExternalId: "DEPT",
        allowDuplicateExternalId: true,
        crosswalkKey: name,
        data: { name }
      }))
    })
  ).unwrap();
  assert(split.status === "applied");
  const journal = (dryRun: boolean, valueId?: string) =>
    importHistoricalJournals(ctx, {
      ...source,
      dryRun,
      cutoverDate: f.cutoverDate,
      rows: [
        {
          externalId: "ops",
          postingDate: f.beforeCutover,
          description: "Operations",
          lines: [
            { accountId: f.account("bank"), debit: 600, credit: 0 },
            {
              accountId: f.account("sales"),
              debit: 0,
              credit: 600,
              dimensions: [{ dimensionKey: "DEPT", valueKey: "North", valueId }]
            }
          ]
        }
      ]
    });
  expect((await journal(true)).unwrap()).toMatchObject({
    canCommit: false,
    confirmationToken: null
  });
  expect(await journal(false)).toBeRefused("MigrationDependencyMissing");
  const valueId = split.createdIds[1]!;
  const result = (await journal(false, valueId)).unwrap();
  assert(result.status === "applied");
  const tags = await db
    .selectFrom("journalLineDimension as d")
    .innerJoin("journalLine as l", (join) =>
      join
        .onRef("l.id", "=", "d.journalLineId")
        .onRef("l.companyId", "=", "d.companyId")
    )
    .select("d.valueId")
    .where("l.companyId", "=", f.companyId)
    .where("l.journalId", "=", result.createdIds[0]!)
    .execute();
  expect(tags).toEqual([{ valueId }]);
});

test.for([
  { issue: "reclassified journal", months: [1, 2], amount: 25 },
  // Two 0.0008 differences are individually within tolerance. Together they exceed 0.001.
  { issue: "monthly drift", months: [1, 1, 2, 2], amount: 0.0004 }
])(
  "offsetting errors from $issue block historical cutover even when the ending trial balance ties",
  async ({ months, amount }, { db }) => {
    const f = await createUnbookedCompany(db);
    const ctx = systemServiceOf(f.ctx, f.groupId);
    await db
      .updateTable("accountDefault")
      .set({ scrapAccount: f.account("scrap") })
      .where("companyId", "=", f.companyId)
      .execute();
    const input = {
      sourceSystem: "sage50-us",
      sourceCompanyId: "00142",
      snapshotId: "monthly-errors",
      cutoverDate: f.cutoverDate,
      rows: months.map((month, index) => ({
        externalId: "transfer-" + index,
        postingDate: parseDate(f.cutoverDate)
          .subtract({ months: month })
          .toString(),
        description: "Transfer",
        lines: [
          {
            accountId: f.account("bank"),
            debit: month === 1 ? amount : 0,
            credit: month === 1 ? 0 : amount
          },
          {
            accountId: f.account("filler"),
            debit: month === 1 ? 0 : amount,
            credit: month === 1 ? amount : 0
          }
        ]
      }))
    };
    const preview = (
      await importHistoricalJournals(ctx, { ...input, dryRun: true })
    ).unwrap();
    assert(preview.status === "preview" && preview.confirmationToken);
    (
      await importHistoricalJournals(ctx, {
        ...input,
        dryRun: false,
        confirmationToken: preview.confirmationToken
      })
    ).unwrap();
    const args = { cutoverDate: f.cutoverDate };
    const valid = (await getMigrationClearing(ctx, args)).unwrap();
    expect(valid.canActivate).toBe(true);
    // A legacy chart merge moved the asset amounts to a liability, reversing their debit signs.
    await db
      .updateTable("journalLine")
      .set({ accountId: f.account("card") })
      .where("companyId", "=", f.companyId)
      .where("accountId", "=", f.account("bank"))
      .execute();
    const report = (await getCutoverReadiness(ctx, args)).unwrap();
    expect(report.historicalGl.imbalance).toBe(0);
    expect(
      report.checks.find((c) => c.key === "historical-journal-balance")
    ).toMatchObject({ passed: false, count: 2 });
    expect(report.passed).toBe(false);
    const blocked = (await getMigrationClearing(ctx, args)).unwrap();
    expect(blocked.confirmationToken).toBeNull();
    expect(
      await enableAccountingCutover(ctx, {
        ...args,
        confirmation: f.companyName
      })
    ).toBeRefused("HistoricalTrialBalanceMismatch");
  }
);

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

  assert(dryRunWithYeClose.status === "preview");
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
  assert(preview.status === "preview");
  expect(preview.warnings).toEqual([]);
  const committed = (
    await importHistoricalJournals(seeded.ctx, {
      ...cleanBatch,
      confirmationToken: preview.confirmationToken!
    })
  ).unwrap();
  assert(committed.status === "applied");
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
  assert(replay.status === "unchanged");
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
  assert(preview.status === "preview");
  expect(preview.canCommit).toBe(true);
  expect(preview.summary.createCount).toBe(3);

  const taxChanges = [
    { accumulatedTaxDepreciation: 900 },
    { taxDepreciationMethod: "MACRS" },
    { taxUsefulLifeMonths: 71 },
    { taxResidualValuePercent: 7 },
    { macrsPropertyClass: "5" },
    { macrsConvention: "Mid-Quarter" },
    { bonusDepreciationPercent: 25 }
  ] as const;
  const changedBatches = taxChanges.map((change) => ({
    ...batch,
    rows: [{ ...batch.rows[0]!, ...change }, ...batch.rows.slice(1)]
  }));
  for (const changed of changedBatches) {
    const stale = await importOpeningFixedAssets(seeded.ctx, {
      ...changed,
      confirmationToken: preview.confirmationToken!
    });
    expect(stale).toBeRefused("StaleConfirmation");
  }
  expect(
    await db
      .selectFrom("fixedAsset")
      .select("id")
      .where("companyId", "=", seeded.companyId)
      .execute()
  ).toEqual([]);

  const committed = (
    await importOpeningFixedAssets(seeded.ctx, {
      ...batch,
      confirmationToken: preview.confirmationToken!
    })
  ).unwrap();
  assert(committed.status === "applied");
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
  assert(replay.status === "unchanged");
  expect(replay.createdIds).toEqual([]);
  expect(replay.skippedExternalIds).toHaveLength(3);
  for (const changed of changedBatches) {
    expect(await importOpeningFixedAssets(seeded.ctx, changed)).toBeRefused(
      "MigrationPayloadConflict"
    );
  }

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
  const outstanding = bundle.bankRegisters.flatMap(
    (bank) => bank.unclearedItems
  );
  [
    OPENING_STATEMENT_BALANCE_DESCRIPTION,
    HISTORICAL_RECLASS_DESCRIPTION
  ].forEach((description, i) => {
    Object.assign(outstanding[i]!, {
      description,
      checkNumber: null,
      reference: null
    });
  });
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
  expect(clearingPreview.inventory.hasImportedOpeningLayers).toBe(true);
  const switched = await enableAccountingCutover(seeded.ctx, {
    cutoverDate: seeded.cutoverDate,
    confirmation: seeded.companyName,
    confirmationToken: clearingPreview.confirmationToken!,
    preservePreCutoverLayers: false
  });
  expect(switched).toBeRefused("StaleConfirmation");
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

  const opening = await db
    .selectFrom("bankReconciliation")
    .select(["id", "bankAccountId", "endingStatementBalance"])
    .where("companyId", "=", seeded.companyId)
    .where("accountingPeriodId", "=", lastHistoricalPeriod.id)
    .executeTakeFirstOrThrow();
  const openingKey = { id: opening.id, bankAccountId: opening.bankAccountId };
  expect(await reopenBankReconciliation(seeded.ctx, openingKey)).toBeRefused(
    "Rule"
  );
  expect(
    await correctBankReconciliationBalance(seeded.ctx, {
      ...openingKey,
      expectedEndingStatementBalance: opening.endingStatementBalance,
      endingStatementBalance: opening.endingStatementBalance + 1,
      statementReference: "Correction 1",
      reason: "Incorrect opening statement balance"
    })
  ).toBeRefused("Rule");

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

test("a cost transfer between opening FIFO tiers invalidates confirmation even when inventory totals agree", async ({
  db
}) => {
  const bundle = normalizeSage50Snapshot(buildSage50SourceSnapshot());
  const s = await seedCompanyFromBundle(db, bundle);
  await importBundleHistoryAndAssets(s, bundle);
  const options = {
    cutoverDate: s.cutoverDate,
    preservePreCutoverLayers: true
  };
  const before = (await getMigrationClearing(s.ctx, options)).unwrap();
  expect(before.canActivate).toBe(true);

  // The two July receipts contain 50 units each. Swap their $12 and $13 costs.
  const swapped = await db
    .updateTable("costLedger")
    .set({
      cost: sql<number>`1250 - cost`,
      nominalCost: sql<number>`1250 - "nominalCost"`
    })
    .where("companyId", "=", s.companyId)
    .where("externalDocumentId", "in", ["S50-TIER-02", "S50-TIER-03"])
    .returning("cost")
    .execute();
  expect(swapped.map(({ cost }) => cost).sort()).toEqual([600, 650]);
  const after = (await getMigrationClearing(s.ctx, options)).unwrap();
  expect(after.canActivate).toBe(true);
  expect(after.inventory.accounts).toEqual(before.inventory.accounts);
  expect(
    await enableAccountingCutover(s.ctx, {
      ...options,
      confirmation: s.companyName,
      confirmationToken: before.confirmationToken!
    })
  ).toBeRefused("StaleConfirmation");
});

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
  const scope = { companyId: f.companyId, cutoverDate: f.cutoverDate };
  const [openingValidation, inventory] = await Promise.all([
    getActivationOpeningValidation(db, scope),
    getCutoverInventoryPlan(db, {
      ...scope,
      preservePreCutoverLayers: true,
      includeResetPreview: true
    })
  ]);
  const tokenFor = (inventoryPlan: typeof inventory.plan) =>
    signCutoverConfirmationToken(ctx, {
      cutoverDate: f.cutoverDate,
      readinessPassed: true,
      openingValidation,
      inventoryPlan
    });
  expect(tokenFor(inventory.resetPreview!)).toBe(clearing.confirmationToken);
  expect(tokenFor(inventory.plan)).not.toBe(clearing.confirmationToken);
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
