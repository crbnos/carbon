// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Standalone manufacturing parallel close and recovery proof:
// loads multi-year historical books (Sage 50 fixture) with preserved FIFO/LIFO/
// serial inventory layers, open AR/AP with partial settlements, $8,500 open WIP,
// open GR/IR receipts, opening fixed assets, and reconciled/zero-item bank
// registers; activates once; executes the post-cutover manufacturing cycle
// (FIFO partial+final job, Standard-cost job + variance + close, preserved layer
// relief + replacement stock, GR/IR clearing to $0, AR collection, M8 service
// job revenue recognition in both orders, depreciation, bank reconciliations);
// proves M5 close completeness, controlled reopen/adjustment/re-close, and
// FY 2026 -> FY 2027 rollover across Balance Sheet, Income Statement, Trial
// Balance, Indirect Statement of Cash Flows, and as-of Inventory Tie-Out; then
// backs up and restores into a fresh target company and posts the first
// post-restore transaction cleanly with both read-only diagnostics at zero.

import type { Database } from "@carbon/database";
import { GL_JOURNAL_STATUSES } from "@carbon/database/accounting-posting";
import { round } from "@carbon/database/precision";
import { rebuildDerivedGroups } from "@carbon/jobs/backups";
import type { AccountClass } from "@carbon/utils/accounting";
import { datetime } from "@carbon/utils/datetime";
import { endOfMonth } from "@internationalized/date";
import {
  findExportScopeViolationsDetailed,
  getCompanyTableCatalog,
  readBackup,
  selectExportableTables,
  writeBackupManifest
} from "@packages/jobs/src/inngest/functions/tasks/company-backup";
import { loadSubstrateIds } from "@packages/jobs/src/inngest/functions/tasks/company-backup.transforms";
import { buildCompanyBackup } from "@packages/jobs/src/inngest/functions/tasks/company-export";
import { wipeAndLoad } from "@packages/jobs/src/inngest/functions/tasks/company-restore";
import type { SupabaseClient } from "@supabase/supabase-js";
import { callersOf } from "@tests/helpers/callers";
import {
  type AccountName,
  type Company,
  seedBatch,
  TIME_ZONE,
  unwrap,
  USER
} from "@tests/helpers/company";
import type { Db } from "@tests/helpers/database";
import { receiveFromPurchaseOrder } from "@tests/helpers/documents";
import { handlesOf } from "@tests/helpers/handles";
import {
  finishedGoods,
  outsideProcessingOrder,
  receive as receiveOutsideProcessing
} from "@tests/helpers/outside-processing";
import {
  getTestServiceRoleClient,
  operationContext
} from "@tests/helpers/supabase";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import { afterAll, beforeAll, vi } from "vitest";
import { JOURNAL_BALANCE_TOLERANCE } from "~/modules/accounting/accounting.models";
import {
  closePeriod,
  completeBankReconciliation,
  createBankReconciliation,
  createDepreciationRun,
  createFiscalYearPeriods,
  createJournalEntry,
  createRevenueRecognitionRun,
  enableAccountingCutover,
  getBankReconciliation,
  getCashFlowStatement,
  getCutoverReadiness,
  getMigrationClearing,
  importBankStatementLines,
  importHistoricalJournals,
  lockPeriod,
  matchBankReconciliationLines,
  postDepreciationRun,
  postRevenueRecognitionRun,
  reopenPeriod,
  saveJournalEntry,
  saveOpeningTrialBalance,
  unlockPeriod
} from "~/modules/accounting/accounting.server";
import { getFinancialStatementPeriodSeries } from "~/modules/accounting/accounting.service";
import { NET_INCOME_ACCOUNT_ID } from "~/modules/accounting/types";
import {
  getInventoryValuation,
  getInventoryValuationTieOut,
  postShipment
} from "~/modules/inventory/inventory.service";
import {
  postPayment,
  postPurchaseInvoice,
  postSalesInvoice
} from "~/modules/invoicing/invoicing.service";
import {
  closeJob as closeJobOperation,
  completeJob as completeJobOperation
} from "~/modules/production/production.server";
import { createServiceInvoice } from "~/modules/service/service.service";
import { invokeCreate, invokePosting } from "~/modules/shared/shared.service";
import {
  handoverCalendar,
  importBundleHistoryAndAssets,
  liveGlDebitSignedThrough,
  seedCompanyFromBundle
} from "./fixtures/handover-company";
import {
  buildSage50SourceSnapshot,
  type CanonicalAccountKey,
  normalizeSage50Snapshot,
  projectEconomicEquivalence
} from "./fixtures/migration-sources";

type BackupClient = Parameters<typeof buildCompanyBackup>[0];

/** In-memory object storage for company backup blobs (CI runs no object store). */
const storageObjects = new Map<string, ArrayBuffer>();
beforeAll(() => {
  const network = globalThis.fetch;
  vi.stubGlobal("fetch", (async (input, init) => {
    const { pathname } = new URL(
      input instanceof Request ? input.url : String(input)
    );
    const [, path] = pathname.split("/storage/v1/object/");
    if (!path) return network(input, init);
    if (init?.method === "POST") {
      storageObjects.set(path, await new Response(init.body).arrayBuffer());
      return Response.json({ Key: path, Id: path });
    }
    const body = storageObjects.get(path);
    return body
      ? new Response(body)
      : Response.json({ statusCode: "404" }, { status: 400 });
  }) satisfies typeof fetch);
});
afterAll(() => {
  storageObjects.clear();
  vi.unstubAllGlobals();
});

/** Read-only diagnostic 1: count Posted journals unbalanced beyond JOURNAL_BALANCE_TOLERANCE. */
async function countUnbalancedPostedJournals(
  db: Db,
  companyId: string,
  startDate: string,
  endDate: string
): Promise<number> {
  const { rows } = await sql<{ exceptions: number }>`
    SELECT COUNT(*)::int AS exceptions
    FROM "journalEntries" j
    WHERE j."companyId" = ${companyId}
      AND j.status = 'Posted'
      AND j."postingDate" BETWEEN ${startDate}::date AND ${endDate}::date
      AND ABS(j."totalDebits" - j."totalCredits") > ${JOURNAL_BALANCE_TOLERANCE}::numeric
  `.execute(db);
  return rows[0]!.exceptions;
}

/** Read-only diagnostic 2: Job Receipt units not covered by original Output Direct Cost layers. */
async function findUncoveredJobReceiptUnits(
  db: Db,
  companyId: string,
  asOfDate: string
) {
  const { rows } = await sql<{
    documentId: string;
    itemId: string;
    projectId: string | null;
    units: number;
    covered: number;
    gap: number;
  }>`
    WITH movement AS (
      SELECT "companyId", "documentId", "itemId", "projectId", quantity AS units, 0::numeric AS covered
      FROM "itemLedger"
      WHERE "companyId" = ${companyId}
        AND "documentType" = 'Job Receipt'
        AND "postingDate" <= ${asOfDate}::date
      UNION ALL
      SELECT "companyId", "documentId", "itemId", "projectId", 0::numeric, quantity
      FROM "costLedger"
      WHERE "companyId" = ${companyId}
        AND "documentType" = 'Job Receipt'
        AND "itemLedgerType" = 'Output'
        AND "costLedgerType" = 'Direct Cost'
        AND NOT adjustment
        AND "postingDate" <= ${asOfDate}::date
    )
    SELECT "documentId", "itemId", "projectId",
           SUM(units) AS units, SUM(covered) AS covered, SUM(units - covered) AS gap
    FROM movement
    GROUP BY "companyId", "documentId", "itemId", "projectId"
    HAVING SUM(units - covered) <> 0
  `.execute(db);
  return rows;
}

async function assertReadOnlyDiagnosticsClean(
  db: Db,
  companyId: string,
  asOfDate: string
) {
  expect(
    await countUnbalancedPostedJournals(db, companyId, "2020-01-01", asOfDate),
    "unbalanced posted journals"
  ).toBe(0);
  expect(
    await findUncoveredJobReceiptUnits(db, companyId, asOfDate),
    "uncovered positive job receipt units"
  ).toEqual([]);
}

/** Debit-signed live GL balances keyed by account number (portable across restore remapping). */
async function liveGlByAccountNumber(
  db: Db,
  companyId: string,
  groupId: string,
  asOfDate: string
): Promise<Map<string, number>> {
  const accounts = await db
    .selectFrom("account")
    .select(["id", "number", "class"])
    .where("companyGroupId", "=", groupId)
    .where("isGroup", "=", false)
    .execute();
  const classById = new Map(
    accounts.map((a) => [a.id, a.class as AccountClass])
  );
  const numberById = new Map(
    accounts.filter((a) => a.number).map((a) => [a.id, a.number!])
  );

  const byId = await liveGlDebitSignedThrough(
    db,
    companyId,
    classById,
    asOfDate
  );
  const byNumber = new Map<string, number>();
  for (const [id, num] of numberById) {
    const val = byId.get(id) ?? 0;
    if (Math.abs(val) > 0.0001) {
      byNumber.set(num, round(val));
    }
  }
  return byNumber;
}

/** Trial balance verification via `accountActivityByCompany`: debits === credits and ties to live GL. */
async function verifyTrialBalance(
  db: Db,
  groupId: string,
  companyId: string,
  asOfDate: string
) {
  const accounts = await db
    .selectFrom("account")
    .select(["id", "number", "class"])
    .where("companyGroupId", "=", groupId)
    .where("isGroup", "=", false)
    .execute();
  const classById = new Map(
    accounts.map((a) => [a.id, a.class as AccountClass])
  );
  const liveGl = await liveGlDebitSignedThrough(
    db,
    companyId,
    classById,
    asOfDate
  );

  const { rows } = await sql<{
    accountId: string;
    debits: number;
    credits: number;
  }>`
    SELECT "accountId", "debits", "credits"
    FROM "accountActivityByCompany"(
      ${groupId},
      ${companyId},
      '2023-01-01'::date,
      ${asOfDate}::date
    )
  `.execute(db);

  const sumDebits = round(
    rows.reduce((sum, r) => sum + Number(r.debits ?? 0), 0)
  );
  const sumCredits = round(
    rows.reduce((sum, r) => sum + Number(r.credits ?? 0), 0)
  );
  expect(sumDebits).toBeGreaterThan(0);
  expect(sumDebits).toBeCloseTo(sumCredits, 2);

  for (const row of rows) {
    const netTb = round(Number(row.debits ?? 0) - Number(row.credits ?? 0));
    expect(netTb, `TB vs GL for ${row.accountId}`).toBeCloseTo(
      liveGl.get(row.accountId) ?? 0,
      2
    );
  }
  return { sumDebits, sumCredits };
}

/** Ships `qty` of `itemId` on a new sales order and posts the shipment. */
async function shipUnits(
  f: Company,
  { key, itemId, qty }: { key: string; itemId: string; qty: number }
): Promise<string> {
  const salesOrderId = `${f.prefix}-so-${key}`;
  await seedBatch(f, async (trx) => {
    await trx
      .insertInto("salesOrder")
      .values({
        id: salesOrderId,
        salesOrderId: `SO-${key}`,
        customerId: f.customerId,
        currencyCode: "USD",
        exchangeRate: 1,
        locationId: f.locationId,
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("salesOrderShipment")
      .values({ id: salesOrderId, companyId: f.companyId })
      .execute();
    await trx
      .insertInto("salesOrderLine")
      .values({
        salesOrderId,
        salesOrderLineType: "Part",
        itemId,
        saleQuantity: qty,
        unitPrice: 25,
        methodType: "Pull from Inventory",
        unitOfMeasureCode: "EA",
        locationId: f.locationId,
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
  });
  const shipment = unwrap(
    await invokeCreate(handlesOf(f.ctx), {
      type: "shipmentFromSalesOrder",
      salesOrderId,
      locationId: f.locationId
    })
  );
  unwrap(
    await invokePosting(
      handlesOf(f.ctx),
      "post-shipment",
      { type: "post", shipmentId: shipment.id },
      postShipment
    )
  );
  return shipment.id;
}

/** Snapshot of open inventory valuation & layers by item name (portable across restore). */
async function inventorySummaryByName(
  db: Db,
  client: SupabaseClient<Database>,
  companyId: string,
  asOfDate?: string
) {
  const val = await getInventoryValuation(client, companyId, {
    asOfDate: asOfDate ?? null
  });
  expect(val.error).toBeNull();

  const items = await db
    .selectFrom("item")
    .select(["id", "name"])
    .where("companyId", "=", companyId)
    .execute();
  const nameById = new Map(items.map((i) => [i.id, i.name]));

  const valuationByName = Object.fromEntries(
    (val.data ?? [])
      .map((row) => [
        nameById.get(row.itemId) ?? row.itemId,
        {
          qty: round(Number(row.quantityOnHand)),
          value: round(Number(row.totalValue))
        }
      ])
      .filter(([, v]) => (v as { qty: number }).qty !== 0)
      .sort(([a], [b]) => String(a).localeCompare(String(b)))
  );

  const openLayers = await db
    .selectFrom("costLedger as cl")
    .innerJoin("item as i", (join) =>
      join
        .onRef("i.id", "=", "cl.itemId")
        .onRef("i.companyId", "=", "cl.companyId")
    )
    .select([
      "i.name",
      sql<string>`cl."postingDate"::text`.as("postingDate"),
      "cl.quantity",
      "cl.remainingQuantity",
      "cl.cost"
    ])
    .where("cl.companyId", "=", companyId)
    .where("cl.remainingQuantity", ">", 0)
    .orderBy("i.name")
    .orderBy("cl.postingDate")
    .orderBy("cl.cost")
    .execute();

  return {
    valuationByName,
    openLayers: openLayers.map((l) => ({
      name: l.name,
      postingDate: l.postingDate,
      quantity: round(Number(l.quantity)),
      remainingQuantity: round(Number(l.remainingQuantity)),
      cost: round(Number(l.cost))
    }))
  };
}

test("a pre-activation restore preserves opening layers and replay checkpoints, leaving live integrations alone", async ({
  db,
  otherCompany: target,
  client,
  onTestFinished
}) => {
  // The original October cutover falls outside the three-period window in February.
  vi.useFakeTimers({ toFake: ["Date"] });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  vi.setSystemTime("2027-02-15T18:00:00Z");
  const bundle = normalizeSage50Snapshot(buildSage50SourceSnapshot());
  const source = await seedCompanyFromBundle(
    db,
    bundle,
    handoverCalendar(datetime.today(TIME_ZONE))
  );
  expect(source.cutoverDate).toBe("2026-12-01");
  expect(source.asOfDate).toBe("2026-11-30");
  const { journalBatch, journalCommit } = await importBundleHistoryAndAssets(
    source,
    bundle
  );
  const receipt = await db
    .selectFrom("purchaseOrderLine as po")
    .innerJoin("receiptLine as r", (join) =>
      join
        .onRef("po.id", "=", "r.lineId")
        .onRef("po.companyId", "=", "r.companyId")
    )
    .select(["po.purchaseOrderId", "po.id as lineId", "r.receiptId"])
    .where("po.companyId", "=", source.companyId)
    .executeTakeFirstOrThrow();
  const mapping = (companyId: string, integration: string) => ({
    companyId,
    integration,
    entityType: "test",
    entityId: companyId,
    externalId: "test",
    createdBy: USER,
    updatedBy: USER
  });
  await db
    .insertInto("externalIntegrationMapping")
    .values([
      mapping(source.companyId, "source-only"),
      {
        ...mapping(source.companyId, "migration:sage50:receipt"),
        entityType: "openingPurchaseReceipt",
        entityId: receipt.purchaseOrderId,
        // Source IDs can coincide with Carbon IDs. Only the latter move.
        externalId: receipt.receiptId,
        metadata: {
          sourceCompanyId: receipt.purchaseOrderId,
          provenance: {
            purchaseOrderId: receipt.purchaseOrderId,
            receiptId: receipt.receiptId,
            purchaseOrderLineIds: [receipt.lineId]
          }
        }
      },
      mapping(target.companyId, "target-only"),
      mapping(target.companyId, "migration:old:co")
    ])
    .execute();
  const backupClient = client as unknown as BackupClient;
  const catalog = await getCompanyTableCatalog(db);
  const { name, manifest } = await buildCompanyBackup(backupClient, db, {
    companyId: source.companyId,
    userId: USER,
    includeStorage: "none"
  });
  await writeBackupManifest(backupClient, source.companyId, name, manifest);
  const backup = await readBackup(backupClient, source.companyId, name);
  const markers = (companyId: string) =>
    db
      .selectFrom("externalIntegrationMapping")
      .select([
        "integration",
        "entityType",
        "externalId",
        "entityId",
        sql<string | null>`metadata #>> '{dispositions,0,entityId}'`.as(
          "checkpointTarget"
        )
      ])
      .where("companyId", "=", companyId)
      .where("integration", "like", "migration:%")
      .orderBy("entityType")
      .orderBy("externalId")
      .execute();
  const before = await markers(source.companyId);
  expect(before.some((m) => m.checkpointTarget)).toBe(true);
  for (const company of [target, source]) {
    const remap = company.companyId !== source.companyId;
    if (!remap)
      await db
        .deleteFrom("externalIntegrationMapping")
        .where("companyId", "=", company.companyId)
        .where("integration", "like", "migration:%")
        .execute();
    const { idRewrite } = await wipeAndLoad(db, catalog, backup, {
      companyId: company.companyId,
      userId: USER,
      remap,
      includeGroup: true,
      targetGroupId: company.groupId,
      substrateIds: await loadSubstrateIds(db, catalog, backup.data)
    });
    const targetId = (id: string) => (remap ? idRewrite.get(id) : id);
    expect(await markers(company.companyId)).toEqual(
      before.map((row) => ({
        ...row,
        entityId:
          row.entityType === "migrationCheckpoint"
            ? row.entityId
            : targetId(row.entityId),
        checkpointTarget: row.checkpointTarget
          ? targetId(row.checkpointTarget)
          : null
      }))
    );
    const restored = await db
      .selectFrom("externalIntegrationMapping")
      .select("metadata")
      .where("companyId", "=", company.companyId)
      .where("integration", "=", "migration:sage50:receipt")
      .executeTakeFirstOrThrow();
    expect(restored.metadata).toEqual({
      sourceCompanyId: receipt.purchaseOrderId,
      provenance: {
        purchaseOrderId: targetId(receipt.purchaseOrderId),
        receiptId: targetId(receipt.receiptId),
        purchaseOrderLineIds: [targetId(receipt.lineId)]
      }
    });
    const ctx = operationContext(
      { ...company, db },
      client as unknown as SupabaseClient<Database>,
      USER
    );
    const replay = (
      await importHistoricalJournals(ctx, {
        ...journalBatch,
        batchId: journalCommit.batchId
      })
    ).unwrap();
    expect(replay.status).toBe("unchanged");
    const clearing = (
      await getMigrationClearing(ctx, {
        cutoverDate: source.cutoverDate,
        preservePreCutoverLayers: false
      })
    ).unwrap();
    expect(clearing.inventory.hasImportedOpeningLayers).toBe(true);
    expect(clearing.canActivate).toBe(false);
    expect(clearing.inventory.preservationIssues).toContainEqual(
      expect.objectContaining({
        code: "PRESERVATION_REQUIRED_FOR_IMPORTED_LAYERS"
      })
    );
  }
  const integrations = await db
    .selectFrom("externalIntegrationMapping")
    .select("integration")
    .where("companyId", "=", target.companyId)
    .where("integration", "in", ["source-only", "target-only"])
    .execute();
  expect(integrations).toEqual([{ integration: "target-only" }]);
});

test("standalone manufacturing parallel close, controlled reopen, fiscal rollover, full financial statements, and backup/restore recovery", async ({
  db,
  otherCompany: target,
  client
}) => {
  const sb = client as unknown as SupabaseClient<Database>;

  // =========================================================================
  // 1. Historical Cutover with Preserved FIFO / LIFO / Serial Layers
  // =========================================================================
  const bundle = normalizeSage50Snapshot(buildSage50SourceSnapshot());
  const projection = projectEconomicEquivalence(bundle);
  // Date labels in this scenario refer to the source calendar. Shift its
  // December to the actual manufacturing month, preserving the year rollover.
  const today = datetime.today(TIME_ZONE);
  const todayStr = today.toString();
  const on = handoverCalendar(today);
  const period = (month: string) => on(month + "-01").slice(0, 7);
  const s = await seedCompanyFromBundle(db, bundle, on);
  const {
    rows: [sqlClock]
  } = await sql<{ day: string }>`
    SELECT company_today(${s.companyId})::text AS day
  `.execute(db);
  expect(sqlClock?.day).toBe(todayStr);
  await importBundleHistoryAndAssets(s, bundle);

  const acct = (key: CanonicalAccountKey) => s.accountByKey.get(key)!;
  const acctNum = (key: CanonicalAccountKey) =>
    bundle.chartOfAccounts.find((a) => a.accountKey === key)!
      .sourceAccountNumber;

  const readiness = (
    await getCutoverReadiness(s.ctx, { cutoverDate: s.cutoverDate })
  ).unwrap();
  expect(readiness.passed).toBe(true);
  expect(readiness.bankOpening.passed).toBe(true);
  expect(readiness.bankOpening.stagedItemCount).toBe(3);

  (
    await saveOpeningTrialBalance(s.ctx, {
      cutoverDate: s.cutoverDate,
      lines: []
    })
  ).unwrap();

  const resetPreview = (
    await getMigrationClearing(s.ctx, {
      cutoverDate: s.cutoverDate,
      preservePreCutoverLayers: false
    })
  ).unwrap();
  expect(resetPreview.inventory.hasImportedOpeningLayers).toBe(true);
  expect(resetPreview.inventory.preservationIssues).toContainEqual(
    expect.objectContaining({
      code: "PRESERVATION_REQUIRED_FOR_IMPORTED_LAYERS"
    })
  );
  expect(resetPreview.canActivate).toBe(false);
  expect(resetPreview.confirmationToken).toBeNull();

  const clearingPreview = (
    await getMigrationClearing(s.ctx, {
      cutoverDate: s.cutoverDate,
      preservePreCutoverLayers: true
    })
  ).unwrap();
  expect(clearingPreview.canActivate).toBe(true);
  expect(clearingPreview.isClearingZero).toBe(true);
  expect(clearingPreview.reconciliationBlockers).toEqual([]);

  const expectedTrialBalance = Object.entries(
    projection.closingBalancesByAccount
  )
    .filter(([, bal]) => Math.abs(bal) > 0.0001)
    .map(([key, bal]) => ({
      accountId: acct(key as CanonicalAccountKey),
      debit: bal > 0 ? round(bal) : 0,
      credit: bal < 0 ? round(-bal) : 0
    }));

  const activation = {
    cutoverDate: s.cutoverDate,
    confirmation: s.companyName,
    confirmationToken: clearingPreview.confirmationToken!,
    idempotencyKey: `activation-${s.prefix}`,
    preservePreCutoverLayers: true,
    expectedTrialBalance
  };
  const activated = (await enableAccountingCutover(s.ctx, activation)).unwrap();
  expect(activated.historicalPeriodsClosed).toBe(34);
  expect(activated.historicalJournalsPromoted).toBe(
    bundle.historicalJournals.length
  );

  // Opening diagnostics and control tie-out at cutover
  await assertReadOnlyDiagnosticsClean(db, s.companyId, s.asOfDate);
  const glAtCutover = await liveGlDebitSignedThrough(
    db,
    s.companyId,
    s.accountClassById,
    s.asOfDate
  );
  expect(glAtCutover.get(acct("migration_clearing")) ?? 0).toBe(0);
  expect(glAtCutover.get(acct("work_in_process"))).toBeCloseTo(8500, 2);
  expect(glAtCutover.get(acct("grni_clearing"))).toBeCloseTo(-12000, 2);
  expect(glAtCutover.get(acct("cash_operating"))).toBeCloseTo(97000, 2);
  expect(glAtCutover.get(acct("cash_payroll"))).toBeCloseTo(25000, 2);

  const caller = callersOf(
    { db, companyId: s.companyId, groupId: s.groupId },
    client
  ).system();
  const handles = handlesOf({
    db,
    companyId: s.companyId,
    userId: USER,
    companyGroupId: s.groupId
  });
  const opCtx = operationContext(
    { db, companyId: s.companyId, groupId: s.groupId },
    getTestServiceRoleClient(),
    USER
  );

  // Ensure FY 2026 periods through December exist
  (await createFiscalYearPeriods(caller, { fiscalYear: today.year })).unwrap();

  const periodIdFor = async (startDate: string) =>
    (
      await db
        .selectFrom("accountingPeriod")
        .select("id")
        .where("companyId", "=", s.companyId)
        .where("startDate", "=", startDate)
        .executeTakeFirstOrThrow()
    ).id;

  const reconcileBank = async (
    bankAccountId: string,
    statementDate: string,
    endingStatementBalance: number,
    lines: { externalId: string; transactionDate: string; amount: number }[]
  ) => {
    if (lines.length > 0) {
      (
        await importBankStatementLines(caller, {
          bankAccountId,
          dryRun: false,
          lines: lines.map((l) => ({ ...l, currencyCode: "USD" }))
        })
      ).unwrap();
    }
    const rec = (
      await createBankReconciliation(caller, {
        bankAccountId,
        statementDate,
        endingStatementBalance
      })
    ).unwrap();
    const detail = (
      await getBankReconciliation(caller, { bankAccountId, id: rec.id })
    ).unwrap();
    if (detail.journalLines.length > 0) {
      (
        await matchBankReconciliationLines(caller, {
          bankAccountId,
          id: rec.id,
          statementLineIds: detail.statementLines.map((l) => l.id),
          journalLineIds: detail.journalLines.map((l) => l.id)
        })
      ).unwrap();
    }
    (
      await completeBankReconciliation(caller, { bankAccountId, id: rec.id })
    ).unwrap();
    return detail;
  };

  // =========================================================================
  // 2. October 2026: M5 Close Completeness, Opening Bank Recon & Depreciation
  // =========================================================================
  const octPeriodId = await periodIdFor(on("2026-10-01"));
  const octDep = (
    await createDepreciationRun(caller, { periodEnd: on("2026-10-31") })
  ).unwrap();

  // M5 gate: closing October MUST be refused while depreciation is Draft and
  // bank reconciliations are incomplete.
  (await lockPeriod(caller, { periodId: octPeriodId })).unwrap();
  const octBlocked = await closePeriod(caller, { periodId: octPeriodId });
  expect(octBlocked).toBeRefused({ category: "rule" });
  (await unlockPeriod(caller, { periodId: octPeriodId })).unwrap();

  // Post October depreciation ($1,500), match the 3 opening uncleared bank
  // items ($100k - $4k - $1k + $2k = $97k) and zero-item Payroll ($25k).
  (
    await postDepreciationRun(caller, { depreciationRunId: octDep.id })
  ).unwrap();
  const octOpDetail = await reconcileBank(
    s.operatingBankId,
    on("2026-10-31"),
    97000,
    [
      {
        externalId: "oct-chk-1",
        transactionDate: on("2026-10-03"),
        amount: -4000
      },
      {
        externalId: "oct-chk-2",
        transactionDate: on("2026-10-04"),
        amount: -1000
      },
      {
        externalId: "oct-dep-1",
        transactionDate: on("2026-10-02"),
        amount: 2000
      }
    ]
  );
  expect(octOpDetail.beginningBalance).toBe(100000);
  expect(
    octOpDetail.journalLines.map((l) => Number(l.amount)).sort((a, b) => a - b)
  ).toEqual([-4000, -1000, 2000]);

  const octPrDetail = await reconcileBank(
    s.payrollBankId,
    on("2026-10-31"),
    25000,
    []
  );
  expect(octPrDetail.journalLines).toEqual([]);

  (await lockPeriod(caller, { periodId: octPeriodId })).unwrap();
  (await closePeriod(caller, { periodId: octPeriodId })).unwrap();

  // =========================================================================
  // 3. November 2026: AR Clearing, M8 Both Orders, Depreciation & Close
  // =========================================================================
  const customerIdOf = (key: string) => s.customerIdByKey.get(key)!;
  const openReceivables = bundle.openReceivables.filter(
    (d) => d.documentType === "Receivable"
  );
  const primaryCustomerKey = openReceivables[0]!.partyKey;

  let receiptSeq = 0;
  const collectPayment = async (
    partyKey: string,
    invoiceId: string,
    amount: number,
    date: string
  ) => {
    receiptSeq += 1;
    const paymentId = `${s.prefix}-rcpt-${receiptSeq}`;
    await seedBatch({ db }, async (trx) => {
      await trx
        .insertInto("payment")
        .values({
          id: paymentId,
          paymentId: `RCPT-${receiptSeq}`,
          paymentType: "Receipt",
          paymentMethod: "ACH",
          customerId: customerIdOf(partyKey),
          paymentDate: date,
          postingDate: date,
          currencyCode: "USD",
          totalAmount: amount,
          exchangeRate: 1,
          bankAccount: acct("cash_operating"),
          status: "Draft",
          companyId: s.companyId,
          createdBy: USER
        })
        .execute();
      await trx
        .insertInto("invoiceSettlement")
        .values({
          paymentId,
          targetSalesInvoiceId: invoiceId,
          sourceAmount: amount,
          appliedAmount: amount,
          sourceExchangeRate: 1,
          targetExchangeRate: 1,
          appliedDate: date,
          companyId: s.companyId,
          createdBy: USER
        })
        .execute();
    });
    const posted = await invokePosting(
      handles,
      "post-payment",
      { type: "post", paymentId },
      postPayment
    );
    expect(posted.error).toBeNull();
  };

  // Collect both open receivables ($30,000 + $15,000 = $45,000) in November
  for (const doc of openReceivables) {
    await collectPayment(
      doc.partyKey,
      `${s.prefix}-${doc.documentKey}`,
      doc.openAmount,
      on("2026-11-10")
    );
  }
  const glAfterArCollect = await liveGlDebitSignedThrough(
    db,
    s.companyId,
    s.accountClassById,
    on("2026-11-15")
  );
  // Only the unapplied $2,500 customer credit memo remains in AR
  expect(glAfterArCollect.get(acct("accounts_receivable"))).toBeCloseTo(
    -2500,
    2
  );

  // M8: Two November Billable service jobs billed in December in OPPOSITE
  // orders (Job B invoice-first, Job A accrual-first).
  await seedBatch({ db }, (trx) =>
    trx
      .insertInto("sequence")
      .values({
        table: "revenueRecognitionRun",
        name: "Revenue Recognition Run",
        prefix: "RR-",
        companyId: s.companyId
      })
      .onConflict((oc) => oc.doNothing())
      .execute()
  );

  const addServiceJob = async (key: string, hours: number) => {
    const job = await db
      .insertInto("serviceJob")
      .values({
        serviceJobId: `SJ-${key}`,
        status: "Completed",
        coverage: "Billable",
        billingMethod: "Time and Materials",
        laborBillRate: 95,
        customerId: customerIdOf(primaryCustomerKey),
        locationId: s.locationId,
        createdAt: on("2026-11-01") + "T12:00:00Z",
        companyId: s.companyId,
        createdBy: USER
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    await db
      .insertInto("serviceJobTime")
      .values({
        serviceJobId: job.id,
        employeeId: USER,
        entryDate: on("2026-11-05"),
        hours,
        companyId: s.companyId,
        createdBy: USER
      })
      .execute();
    return job.id;
  };

  const billServiceJob = async (serviceJobId: string) => {
    const created = await invokePosting(
      handles,
      "create-service-invoice",
      { serviceJobId },
      createServiceInvoice
    );
    expect(created.error).toBeNull();
    const posted = await invokePosting(
      handles,
      "post-sales-invoice",
      { type: "post", invoiceId: created.data!.salesInvoiceId },
      postSalesInvoice
    );
    expect(posted.error).toBeNull();
    return created.data!.salesInvoiceId;
  };

  const svcJobA = await addServiceJob("ACCRUAL-FIRST", 10); // $950
  const svcJobB = await addServiceJob("INVOICE-FIRST", 4); // $380

  // Order 1 (invoice-first): bill Job B in December BEFORE Nov recognition run
  await billServiceJob(svcJobB);

  // Run & post November revenue recognition (accrues Job A $950 + reclassifies Job B $380)
  const novRevRun = (
    await createRevenueRecognitionRun(caller, {
      type: "Revenue Recognition",
      periodEnd: on("2026-11-30")
    })
  ).unwrap();
  (await postRevenueRecognitionRun(caller, { runId: novRevRun.id })).unwrap();

  // Order 2 (accrual-first): bill Job A in December AFTER Nov recognition run
  await billServiceJob(svcJobA);

  // Verify M8 per-period invariance across Nov and Dec for both event orders:
  // Nov recognizes full $1,330 ($950 + $380) in Service Revenue & Contract Assets;
  // Dec clears Contract Assets (-$1,330 -> $0 net), posts $1,330 AR, and nets $0 Service Revenue!
  const m8PeriodActivity = async (start: string, end: string) => {
    const rows = await db
      .selectFrom("journalLine as l")
      .innerJoin("journal as j", (join) =>
        join
          .onRef("j.id", "=", "l.journalId")
          .onRef("j.companyId", "=", "l.companyId")
      )
      .select([
        "l.accountId",
        sql<number>`coalesce(sum(l.amount), 0)`.as("total")
      ])
      .where("l.companyId", "=", s.companyId)
      .where("j.status", "in", [...GL_JOURNAL_STATUSES])
      .where("j.sourceType", "in", ["Sales Invoice", "Revenue Recognition"])
      .where("j.postingDate", ">=", start)
      .where("j.postingDate", "<=", end)
      .groupBy("l.accountId")
      .execute();
    return new Map(rows.map((r) => [r.accountId!, round(Number(r.total))]));
  };
  const contractAssetAcct = `${s.prefix}-acct-filler-asset`;
  const novM8 = await m8PeriodActivity(on("2026-11-01"), on("2026-11-30"));
  expect(novM8.get(acct("service_revenue"))).toBe(1330);
  expect(novM8.get(contractAssetAcct)).toBe(1330);

  const decM8 = await m8PeriodActivity(on("2026-12-01"), on("2026-12-31"));
  expect(decM8.get(acct("accounts_receivable"))).toBe(1330);
  expect(decM8.get(contractAssetAcct)).toBe(-1330);
  expect(decM8.get(acct("service_revenue")) ?? 0).toBe(0);

  // November depreciation, bank recons ($97k + $45k = $142k), lock & close
  const novDep = (
    await createDepreciationRun(caller, { periodEnd: on("2026-11-30") })
  ).unwrap();
  (
    await postDepreciationRun(caller, { depreciationRunId: novDep.id })
  ).unwrap();

  await reconcileBank(s.operatingBankId, on("2026-11-30"), 142000, [
    {
      externalId: "nov-ar-1",
      transactionDate: on("2026-11-10"),
      amount: 30000
    },
    { externalId: "nov-ar-2", transactionDate: on("2026-11-10"), amount: 15000 }
  ]);
  await reconcileBank(s.payrollBankId, on("2026-11-30"), 25000, []);

  const novPeriodId = await periodIdFor(on("2026-11-01"));
  (await lockPeriod(caller, { periodId: novPeriodId })).unwrap();
  (await closePeriod(caller, { periodId: novPeriodId })).unwrap();

  // =========================================================================
  // 4. Controlled Period Reopen, Dated Adjustment in Permitted Period & Re-Close
  // =========================================================================
  // Posting into Closed November MUST be refused.
  const closedDraft = (await createJournalEntry(caller, {})).unwrap();
  const refusedClosedJe = await saveJournalEntry(caller, {
    journalEntryId: closedDraft.id,
    postingDate: on("2026-11-25"),
    description: "Refused adjustment in closed period",
    lines: [
      { accountId: acct("manufacturing_overhead"), debit: 250, credit: 0 },
      { accountId: acct("accrued_payroll"), debit: 0, credit: 250 }
    ],
    post: true
  });
  expect(refusedClosedJe).toBeRefused({ category: "rule" });

  // Controlled reopen of November clears its snapshot and returns it to Open.
  const reopenedNov = (
    await reopenPeriod(caller, { periodId: novPeriodId })
  ).unwrap();
  expect(reopenedNov.closeStatus).toBe("Open");
  const clearedSnapshots = await db
    .selectFrom("accountingPeriodBalance")
    .select("accountId")
    .where("companyId", "=", s.companyId)
    .where("accountingPeriodId", "=", novPeriodId)
    .execute();
  expect(clearedSnapshots).toHaveLength(0);

  // Post the dated adjusting journal entry inside reopened November
  (
    await saveJournalEntry(caller, {
      journalEntryId: closedDraft.id,
      postingDate: on("2026-11-25"),
      description: "Controller-approved Nov overhead accrual adjustment",
      lines: [
        { accountId: acct("manufacturing_overhead"), debit: 250, credit: 0 },
        { accountId: acct("accrued_payroll"), debit: 0, credit: 250 }
      ],
      post: true
    })
  ).unwrap();

  // Re-lock and re-close November; verify snapshot includes the $250 accrual
  (await lockPeriod(caller, { periodId: novPeriodId })).unwrap();
  (await closePeriod(caller, { periodId: novPeriodId })).unwrap();
  const novAccruedSnap = await db
    .selectFrom("accountingPeriodBalance")
    .select("endingBalance")
    .where("companyId", "=", s.companyId)
    .where("accountingPeriodId", "=", novPeriodId)
    .where("accountId", "=", acct("accrued_payroll"))
    .executeTakeFirstOrThrow();
  const cutoverAccruedNatural = Math.abs(
    projection.closingBalancesByAccount.accrued_payroll!
  );
  expect(Number(novAccruedSnap.endingBalance)).toBeCloseTo(
    cutoverAccruedNatural + 250,
    2
  );

  // =========================================================================
  // 5. December 2026 Manufacturing Cycle: M7 FIFO, M4 Standard, Preserved
  //    FIFO/LIFO Relief, Replacement Stock, GR/IR Clearing, Sales, Close
  // =========================================================================
  const findBundleItemId = (
    pred: (i: (typeof bundle.masterData.items)[number]) => boolean
  ) => `${s.prefix}-${bundle.masterData.items.find(pred)!.itemKey}`;

  const fifoRawItemId = findBundleItemId(
    (i) => i.costingMethod === "FIFO" && i.trackingType === "None"
  );
  const lifoRawItemId = findBundleItemId((i) => i.costingMethod === "LIFO");
  const primarySupplierId = s.supplierIdByKey.get(
    bundle.masterData.suppliers[0]!.supplierKey
  )!;

  // Non-inventory Service item for December service billing + two manufactured items
  const serviceBillingItemId = `${s.prefix}-svc-consulting`;
  const makeManufacturedItem = async (
    key: string,
    costingMethod: "FIFO" | "Standard",
    standardCost: number
  ) => {
    const id = `${s.prefix}-${key}`;
    await seedBatch({ db }, async (trx) => {
      await trx
        .insertInto("item")
        .values({
          id,
          readableId: `${s.prefix}-${key.toUpperCase()}`,
          name: `Manufactured ${key}`,
          type: "Part",
          itemTrackingType: "Inventory",
          replenishmentSystem: "Make",
          companyId: s.companyId,
          createdBy: USER
        })
        .execute();
      await trx
        .updateTable("itemCost")
        .set({ costingMethod, standardCost, unitCost: standardCost })
        .where("itemId", "=", id)
        .where("companyId", "=", s.companyId)
        .execute();
    });
    return id;
  };
  await seedBatch({ db }, async (trx) => {
    await trx
      .insertInto("item")
      .values({
        id: serviceBillingItemId,
        readableId: `${s.prefix}-SVC-BILL`,
        name: "Engineering Consulting Service",
        type: "Service",
        itemTrackingType: "Non-Inventory",
        replenishmentSystem: "Buy",
        companyId: s.companyId,
        createdBy: USER
      })
      .execute();
  });

  const accountFor: Record<AccountName, string> = {
    filler: `${s.prefix}-acct-filler-asset`,
    inventory: acct("inventory_raw_materials"),
    "finished-goods": acct("inventory_finished_goods"),
    wip: acct("work_in_process"),
    receivables: acct("accounts_receivable"),
    bank: acct("cash_operating"),
    grni: acct("grni_clearing"),
    payables: acct("accounts_payable"),
    "retained-earnings": acct("retained_earnings"),
    sales: acct("sales_revenue"),
    cogs: acct("cost_of_goods_sold"),
    "adjustment-variance": `${s.prefix}-acct-filler-expense`,
    "sales-discount": `${s.prefix}-acct-filler-revenue`,
    supplies: `${s.prefix}-acct-filler-expense`,
    scrap: `${s.prefix}-acct-filler-expense`,
    "labor-absorption": `${s.prefix}-acct-filler-expense`
  };
  const asCompany = (assemblyId: string): Company => ({
    db,
    ctx: {
      db,
      companyId: s.companyId,
      userId: USER,
      companyGroupId: s.groupId
    },
    service: s.ctx,
    today: todayStr,
    cutoverDate: s.cutoverDate,
    beforeCutover: s.asOfDate,
    periodEnd: endOfMonth(today).toString(),
    fiscalYear: today.year,
    periodNumber: 12,
    prefix: s.prefix,
    companyId: s.companyId,
    groupId: s.groupId,
    locationId: s.locationId,
    otherLocationId: s.locationId,
    partId: fifoRawItemId,
    assemblyId,
    serviceId: serviceBillingItemId,
    customerId: customerIdOf(primaryCustomerKey),
    supplierId: primarySupplierId,
    account: (name) => accountFor[name]
  });

  const liveBalance = async (key: CanonicalAccountKey, date = todayStr) => {
    const map = await liveGlDebitSignedThrough(
      db,
      s.companyId,
      s.accountClassById,
      date
    );
    return map.get(acct(key)) ?? 0;
  };

  // --- M7: FIFO job partial (5 of 10) + final (10 of 10) completion ---
  const fifoAssemblyId = await makeManufacturedItem("bracket-fifo", "FIFO", 0);
  const fifoCo = asCompany(fifoAssemblyId);
  const fifoOrder = await outsideProcessingOrder(fifoCo, {
    key: "fifo",
    thenInHouse: true,
    unitPrice: 10
  });
  await receiveOutsideProcessing(fifoCo, fifoOrder.purchaseOrderId, 10);
  expect(await liveBalance("work_in_process")).toBeCloseTo(8600, 2);

  const fifoPartial = (
    await completeJobOperation(opCtx, {
      jobId: fifoOrder.jobId,
      quantityComplete: 5,
      locationId: s.locationId,
      completionMode: "partial"
    })
  ).unwrap();
  expect(fifoPartial.warning).toBeNull();
  expect(await liveBalance("work_in_process")).toBeCloseTo(8550, 2);

  const fifoFinal = (
    await completeJobOperation(opCtx, {
      jobId: fifoOrder.jobId,
      quantityComplete: 10,
      locationId: s.locationId,
      completionMode: "final"
    })
  ).unwrap();
  expect(fifoFinal.warning).toBeNull();
  expect(await liveBalance("work_in_process")).toBeCloseTo(8500, 2);
  expect((await finishedGoods(fifoCo, fifoOrder.jobId)).layers).toEqual([
    { quantity: 5, cost: 50 },
    { quantity: 5, cost: 50 }
  ]);

  // --- M4: Standard-cost job ($10 std vs $12 actual OP) partial + final + close ---
  const stdAssemblyId = await makeManufacturedItem(
    "bracket-std",
    "Standard",
    10
  );
  const stdCo = asCompany(stdAssemblyId);
  const stdOrder = await outsideProcessingOrder(stdCo, {
    key: "std",
    thenInHouse: true,
    unitPrice: 12
  });
  await receiveOutsideProcessing(stdCo, stdOrder.purchaseOrderId, 10);
  expect(await liveBalance("work_in_process")).toBeCloseTo(8620, 2);

  const varianceBefore = await liveBalance("material_usage_variance");
  for (const [quantityComplete, completionMode] of [
    [5, "partial"],
    [10, "final"]
  ] as const) {
    expect(
      (
        await completeJobOperation(opCtx, {
          jobId: stdOrder.jobId,
          quantityComplete,
          locationId: s.locationId,
          completionMode
        })
      ).unwrap().warning
    ).toBeNull();
  }
  const stdClosed = (
    await closeJobOperation(opCtx, { jobId: stdOrder.jobId })
  ).unwrap();
  expect(stdClosed).toEqual({
    jobId: stdOrder.jobId,
    status: "Closed",
    warning: null
  });
  expect(await liveBalance("work_in_process")).toBeCloseTo(8500, 2);
  // Signed unfavorable variance = 10 * ($12 - $10) = +$20
  expect(
    round((await liveBalance("material_usage_variance")) - varianceBefore)
  ).toBe(20);

  // Ship all 10 FIFO and all 10 Standard manufactured units -> FG returns to
  // exact $9,000 opening serial FG (zero residual on manufactured SKUs!)
  await shipUnits(fifoCo, {
    key: "fifo-all",
    itemId: fifoAssemblyId,
    qty: 10
  });
  await shipUnits(stdCo, {
    key: "std-all",
    itemId: stdAssemblyId,
    qty: 10
  });
  expect(await liveBalance("inventory_finished_goods")).toBeCloseTo(9000, 2);

  // Ship preserved FIFO (120 units -> 100@$10 + 20@$12 = $1,240) and LIFO
  // (40 units -> 30@$28 + 10@$24 = $1,080), then receive replacement stock @ $20
  const fifoShipId = await shipUnits(fifoCo, {
    key: "al-120",
    itemId: fifoRawItemId,
    qty: 120
  });
  const lifoShipId = await shipUnits(fifoCo, {
    key: "st-40",
    itemId: lifoRawItemId,
    qty: 40
  });
  const shipmentCogs = async (shipmentId: string) =>
    round(
      Number(
        (
          await db
            .selectFrom("journalLine")
            .select((eb) => eb.fn.sum<number>("amount").as("amount"))
            .where("companyId", "=", s.companyId)
            .where("documentId", "=", shipmentId)
            .where("accountId", "=", acct("cost_of_goods_sold"))
            .executeTakeFirstOrThrow()
        ).amount
      )
    );
  expect(await shipmentCogs(fifoShipId)).toBe(1240);
  expect(await shipmentCogs(lifoShipId)).toBe(1080);

  // Replacement receipt: 10 units of 6061 Aluminum Bar Stock @ $20 = $200
  const replacementReceiptId = await receiveFromPurchaseOrder(
    fifoCo,
    "replacement",
    20
  );

  // As-of Inventory Valuation & Tie-Out:
  // 1) As of 2026-09-30 (cutover), AFTER later relief & $20 replacement -> exact $7,500 RM & $9,000 FG, $0 variance!
  const tieOutCutover = await getInventoryValuationTieOut(
    sb,
    s.companyId,
    s.asOfDate
  );
  expect(tieOutCutover.error).toBeNull();
  for (const row of tieOutCutover.data ?? []) {
    expect(
      round(Number(row.variance)),
      `Cutover tie-out ${row.accountKind}`
    ).toBe(0);
  }
  const rmCutover = tieOutCutover.data!.find(
    (r) => r.accountKind === "rawMaterials"
  )!;
  const fgCutover = tieOutCutover.data!.find(
    (r) => r.accountKind === "finishedGoods"
  )!;
  expect(round(Number(rmCutover.subledgerValue))).toBe(7500);
  expect(round(Number(fgCutover.subledgerValue))).toBe(9000);

  // 2) As of today (2026-12-29): RM = 7500 - 1240 - 1080 + 200 = $5,380, FG = $9,000, BOTH $0 variance!
  const tieOutToday = await getInventoryValuationTieOut(
    sb,
    s.companyId,
    todayStr
  );
  expect(tieOutToday.error).toBeNull();
  for (const row of tieOutToday.data ?? []) {
    expect(
      round(Number(row.variance)),
      `Current tie-out ${row.accountKind}`
    ).toBe(0);
  }
  const rmToday = tieOutToday.data!.find(
    (r) => r.accountKind === "rawMaterials"
  )!;
  const fgToday = tieOutToday.data!.find(
    (r) => r.accountKind === "finishedGoods"
  )!;
  expect(round(Number(rmToday.subledgerValue))).toBe(5380);
  expect(round(Number(rmToday.glBalance))).toBe(5380);
  expect(round(Number(fgToday.subledgerValue))).toBe(9000);
  expect(round(Number(fgToday.glBalance))).toBe(9000);

  // --- Supplier invoices clearing ALL GR/IR (opening + OP + replacement) to $0.00 ---
  let piSeq = 0;
  const invoicePurchaseOrder = async (
    purchaseOrderId: string,
    quantity?: number
  ) => {
    piSeq += 1;
    const invoiceId = `${s.prefix}-pi-${piSeq}`;
    const po = await db
      .selectFrom("purchaseOrder")
      .select("supplierId")
      .where("id", "=", purchaseOrderId)
      .executeTakeFirstOrThrow();
    const lines = await db
      .selectFrom("purchaseOrderLine")
      .select(["id", "itemId", "purchaseQuantity", "supplierUnitPrice"])
      .where("purchaseOrderId", "=", purchaseOrderId)
      .where("companyId", "=", s.companyId)
      .execute();
    await seedBatch({ db }, async (trx) => {
      const interaction = await trx
        .insertInto("supplierInteraction")
        .values({ supplierId: po.supplierId, companyId: s.companyId })
        .returning("id")
        .executeTakeFirstOrThrow();
      await trx
        .insertInto("purchaseInvoice")
        .values({
          id: invoiceId,
          invoiceId: `PI-DEC-${piSeq}`,
          supplierId: po.supplierId,
          supplierInteractionId: interaction.id,
          currencyCode: "USD",
          exchangeRate: 1,
          status: "Draft",
          companyId: s.companyId,
          createdBy: USER
        })
        .execute();
      await trx
        .insertInto("purchaseInvoiceDelivery")
        .values({ id: invoiceId, companyId: s.companyId })
        .execute();
      await trx
        .insertInto("purchaseInvoiceLine")
        .values(
          lines.map((line) => ({
            invoiceId,
            invoiceLineType: "Part" as const,
            itemId: line.itemId,
            purchaseOrderId,
            purchaseOrderLineId: line.id,
            quantity: quantity ?? Number(line.purchaseQuantity),
            supplierUnitPrice: Number(line.supplierUnitPrice),
            exchangeRate: 1,
            conversionFactor: 1,
            inventoryUnitOfMeasureCode: "EA",
            purchaseUnitOfMeasureCode: "EA",
            locationId: s.locationId,
            companyId: s.companyId,
            createdBy: USER
          }))
        )
        .execute();
    });
    const posted = await invokePosting(
      handles,
      "post-purchase-invoice",
      { type: "post", invoiceId },
      postPurchaseInvoice
    );
    expect(posted.error).toBeNull();
  };

  for (const r of bundle.openPurchaseReceipts) {
    await invoicePurchaseOrder(
      `${s.prefix}-po-${r.receiptKey}`,
      round(r.openGrniAmount / r.unitCost)
    );
  }
  await invoicePurchaseOrder(fifoOrder.purchaseOrderId);
  await invoicePurchaseOrder(stdOrder.purchaseOrderId);
  const replacementPo = await db
    .selectFrom("receipt")
    .select("sourceDocumentId")
    .where("id", "=", replacementReceiptId)
    .executeTakeFirstOrThrow();
  await invoicePurchaseOrder(replacementPo.sourceDocumentId!);

  // Opening GR/IR ($12,000) + post-cutover receipts ($420) cleared to EXACT $0.00!
  expect(await liveBalance("grni_clearing")).toBe(0);

  // --- December Service Sales Invoice ($5,000) & Cash Receipt ---
  const decInvoiceId = `${s.prefix}-dec-inv`;
  await seedBatch({ db }, async (trx) => {
    const opp = await trx
      .insertInto("opportunity")
      .values({
        companyId: s.companyId,
        customerId: customerIdOf(primaryCustomerKey)
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    await trx
      .insertInto("salesInvoice")
      .values({
        id: decInvoiceId,
        invoiceId: "SINV-DEC-001",
        customerId: customerIdOf(primaryCustomerKey),
        opportunityId: opp.id,
        currencyCode: "USD",
        exchangeRate: 1,
        status: "Draft",
        companyId: s.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("salesInvoiceShipment")
      .values({ id: decInvoiceId, companyId: s.companyId, createdBy: USER })
      .execute();
    await trx
      .insertInto("salesInvoiceLine")
      .values({
        invoiceId: decInvoiceId,
        invoiceLineType: "Service",
        itemId: serviceBillingItemId,
        quantity: 1,
        unitPrice: 5000,
        exchangeRate: 1,
        unitOfMeasureCode: "EA",
        companyId: s.companyId,
        createdBy: USER
      })
      .execute();
  });
  expect(
    (
      await invokePosting(
        handles,
        "post-sales-invoice",
        { type: "post", invoiceId: decInvoiceId },
        postSalesInvoice
      )
    ).error
  ).toBeNull();
  await collectPayment(primaryCustomerKey, decInvoiceId, 5000, todayStr);

  // December depreciation ($1,500) and bank reconciliations through today ($142k -> $147k)
  const decDep = (
    await createDepreciationRun(caller, { periodEnd: on("2026-12-31") })
  ).unwrap();
  (
    await postDepreciationRun(caller, { depreciationRunId: decDep.id })
  ).unwrap();

  await reconcileBank(s.operatingBankId, todayStr, 147000, [
    { externalId: "dec-ar-1", transactionDate: todayStr, amount: 5000 }
  ]);
  await reconcileBank(s.payrollBankId, todayStr, 25000, []);

  // A statement dated before Dec 31 does not yet cover period end, so M5
  // refuses closing December early; on Dec 31 it closes cleanly.
  const decPeriodId = await periodIdFor(on("2026-12-01"));
  (await lockPeriod(caller, { periodId: decPeriodId })).unwrap();
  const decCloseResult = await closePeriod(caller, { periodId: decPeriodId });
  if (todayStr === on("2026-12-31")) {
    decCloseResult.unwrap();
  } else {
    expect(decCloseResult).toBeRefused({ category: "rule" });
    (await unlockPeriod(caller, { periodId: decPeriodId })).unwrap();
  }

  // =========================================================================
  // 6. Fiscal Year Rollover (2026 -> 2027) & Full Financial Statements
  // =========================================================================
  (
    await createFiscalYearPeriods(caller, { fiscalYear: today.year + 1 })
  ).unwrap();

  const jan2027Je = (await createJournalEntry(caller, {})).unwrap();
  (
    await saveJournalEntry(caller, {
      journalEntryId: jan2027Je.id,
      postingDate: on("2027-01-15"),
      description: "FY 2027 opening period revenue receipt",
      lines: [
        { accountId: acct("cash_operating"), debit: 1000, credit: 0 },
        { accountId: acct("sales_revenue"), debit: 0, credit: 1000 }
      ],
      post: true
    })
  ).unwrap();

  // Both read-only diagnostics MUST be 0 across the entire manufacturing lifecycle!
  await assertReadOnlyDiagnosticsClean(db, s.companyId, on("2027-01-31"));

  // Trial Balance across full history + FY 2027 rollover
  const sourceTb = await verifyTrialBalance(
    db,
    s.groupId,
    s.companyId,
    on("2027-01-31")
  );

  // Comparative Balance Sheet & Income Statement across 2024..2027 boundaries
  // (strictly non-overlapping buckets: FY2024, FY2025, 2026 Q1-Q3, 2026 Q4, Jan 2027)
  const statementBuckets = [
    { key: "fy2024", start: on("2024-01-01"), end: on("2024-12-31") },
    { key: "fy2025", start: on("2025-01-01"), end: on("2025-12-31") },
    { key: "ytd2026q3", start: on("2026-01-01"), end: on("2026-09-30") },
    { key: "q4_2026", start: on("2026-10-01"), end: on("2026-12-31") },
    { key: "jan2027", start: on("2027-01-01"), end: on("2027-01-31") }
  ] as const;

  const fsSeries = await getFinancialStatementPeriodSeries(
    sb,
    s.groupId,
    s.companyId,
    {
      buckets: [...statementBuckets],
      includeCurrentYearEarnings: true
    }
  );
  expect(fsSeries.error).toBeNull();
  const fsRows = fsSeries.data!;
  const fsRow = (id: string) => fsRows.find((r) => r.id === id);

  const bsRoot = fsRow(`${s.prefix}-root-bs`)!;
  const isRoot = fsRow(`${s.prefix}-root-is`)!;
  const reRow = fsRow(acct("retained_earnings"))!;
  const niRow = fsRow(NET_INCOME_ACCOUNT_ID)!;
  const equityRow = fsRow(`${s.prefix}-grp-equity`)!;
  const cashOpRow = fsRow(acct("cash_operating"))!;
  const cashPrRow = fsRow(acct("cash_payroll"))!;

  // Assets === Liabilities + Equity (Balance Sheet root === 0) at EVERY boundary
  for (const b of statementBuckets) {
    expect(
      bsRoot.periods[b.key]?.balanceAtDate ?? NaN,
      `BS root at ${b.key}`
    ).toBeCloseTo(0, 2);
  }

  // Exact FY 2026 Net Income:
  //   Cutover YTD Q1-Q3 NI ($21,000)
  // + Q4: Nov service rev ($1,330) + Dec sales ($5,000)
  //       - Oct/Nov/Dec depreciation ($4,500) - Nov accrual ($250)
  //       - Manufactured COGS ($200) - Standard variance ($20) - Preserved FIFO/LIFO COGS ($1,240 + $1,080)
  //       = -$960
  // = $20,040
  const expectedFy2026Ni = 20040;
  expect(reRow.periods.q4_2026?.balanceAtDate).toBeCloseTo(78500, 2);
  expect(niRow.periods.ytd2026q3?.balanceAtDate).toBeCloseTo(21000, 2);
  expect(niRow.periods.q4_2026?.balanceAtDate).toBeCloseTo(expectedFy2026Ni, 2);
  expect(isRoot.periods.ytd2026q3?.netChange).toBeCloseTo(21000, 2);
  expect(isRoot.periods.q4_2026?.netChange).toBeCloseTo(-960, 2);
  expect(
    round(
      (isRoot.periods.ytd2026q3?.netChange ?? 0) +
        (isRoot.periods.q4_2026?.netChange ?? 0)
    )
  ).toBe(expectedFy2026Ni);

  // Fiscal Year Rollover (2026 -> 2027):
  // FY 2026 Net Income rolls into 2027 Retained Earnings ($78,500 + $20,040 = $98,540);
  // FY 2027 Net Income starts fresh with ONLY Jan 2027 ($1,000)!
  expect(reRow.periods.jan2027?.balanceAtDate).toBeCloseTo(
    78500 + expectedFy2026Ni,
    2
  );
  expect(niRow.periods.jan2027?.balanceAtDate).toBeCloseTo(1000, 2);
  expect(isRoot.periods.jan2027?.netChange).toBeCloseTo(1000, 2);

  const sourceEndingEquity = round(
    equityRow.periods.jan2027?.balanceAtDate ?? 0
  );
  const sourceEndingCash = round(
    (cashOpRow.periods.jan2027?.balanceAtDate ?? 0) +
      (cashPrRow.periods.jan2027?.balanceAtDate ?? 0)
  );
  expect(sourceEndingCash).toBe(173000);

  // Indirect Statement of Cash Flows across 2026-10..2027-01 (crossing FY rollover!)
  const sourceCf = unwrap(
    await getCashFlowStatement(caller, {
      startDate: on("2026-10-01"),
      endDate: on("2027-01-31"),
      columns: "month"
    })
  ).statement;
  expect(sourceCf.bucketKeys).toEqual([
    period("2026-10"),
    period("2026-11"),
    period("2026-12"),
    period("2027-01")
  ]);
  for (const key of sourceCf.bucketKeys) {
    const net = round(
      (sourceCf.operatingTotal[key] ?? 0) +
        (sourceCf.investingTotal[key] ?? 0) +
        (sourceCf.financingTotal[key] ?? 0) +
        (sourceCf.fxEffectOnCash[key] ?? 0)
    );
    expect(net, `Cash flow sum for ${key}`).toBeCloseTo(
      sourceCf.netChangeInCash[key] ?? NaN,
      2
    );
    expect(
      round(
        (sourceCf.beginningCash[key] ?? 0) +
          (sourceCf.netChangeInCash[key] ?? 0)
      ),
      `Ending cash rollforward for ${key}`
    ).toBeCloseTo(sourceCf.endingCash[key] ?? NaN, 2);
  }
  expect(sourceCf.beginningCash[period("2026-10")]).toBe(122000);
  expect(sourceCf.endingCash[period("2026-10")]).toBe(122000);
  expect(sourceCf.endingCash[period("2026-11")]).toBe(167000);
  expect(sourceCf.endingCash[period("2026-12")]).toBe(172000);
  expect(sourceCf.endingCash[period("2027-01")]).toBe(sourceEndingCash);

  // =========================================================================
  // 7. Backup & Restore Recovery Rehearsal into a Fresh Target Company
  // =========================================================================
  await rebuildDerivedGroups(db, s.companyId, []);
  await rebuildDerivedGroups(db, target.companyId, []);

  const sourceGlByNum = await liveGlByAccountNumber(
    db,
    s.companyId,
    s.groupId,
    on("2027-01-31")
  );
  const sourceInvCutover = await inventorySummaryByName(
    db,
    sb,
    s.companyId,
    s.asOfDate
  );
  const sourceInvCurrent = await inventorySummaryByName(db, sb, s.companyId);

  const backupClient = client as unknown as BackupClient;
  const catalog = await getCompanyTableCatalog(db);
  const { name: backupName, manifest } = await buildCompanyBackup(
    backupClient,
    db,
    {
      companyId: s.companyId,
      userId: USER,
      includeStorage: "none"
    }
  );
  await writeBackupManifest(backupClient, s.companyId, backupName, manifest);
  const backup = await readBackup(backupClient, s.companyId, backupName);

  await wipeAndLoad(db, catalog, backup, {
    companyId: s.companyId,
    userId: USER,
    remap: false,
    includeGroup: true,
    targetGroupId: s.groupId
  });
  expect((await enableAccountingCutover(s.ctx, activation)).unwrap()).toEqual({
    ...activated,
    replayed: true
  });

  await wipeAndLoad(db, catalog, backup, {
    companyId: target.companyId,
    userId: USER,
    remap: true,
    includeGroup: true,
    targetGroupId: target.groupId,
    substrateIds: await loadSubstrateIds(db, catalog, backup.data)
  });

  // Zero export scope violations in the restored target company
  const foreignActivation = await db
    .selectFrom("externalIntegrationMapping")
    .select("id")
    .where("companyId", "=", target.companyId)
    .where("integration", "=", "migration:accounting-cutover")
    .execute();
  expect(foreignActivation).toEqual([]);
  const byName = new Map(catalog.tables.map((t) => [t.name, t]));
  const { violations } = await findExportScopeViolationsDetailed(
    db,
    selectExportableTables(catalog).exportable,
    byName,
    target.companyId,
    target.groupId
  );
  expect(violations).toEqual([]);

  // Equal GL Trial Balance & control schedules (by portable account number)
  const targetGlByNum = await liveGlByAccountNumber(
    db,
    target.companyId,
    target.groupId,
    on("2027-01-31")
  );
  expect(Object.fromEntries(targetGlByNum)).toEqual(
    Object.fromEntries(sourceGlByNum)
  );
  expect(targetGlByNum.get(acctNum("work_in_process"))).toBe(8500);
  expect(targetGlByNum.get(acctNum("grni_clearing")) ?? 0).toBe(0);
  expect(targetGlByNum.get(acctNum("cash_operating"))).toBe(148000);
  expect(targetGlByNum.get(acctNum("cash_payroll"))).toBe(25000);
  expect(targetGlByNum.get(acctNum("fixed_assets_machinery"))).toBe(180000);
  expect(targetGlByNum.get(acctNum("accumulated_depreciation_machinery"))).toBe(
    -49500
  );

  const targetTb = await verifyTrialBalance(
    db,
    target.groupId,
    target.companyId,
    on("2027-01-31")
  );
  expect(targetTb).toEqual(sourceTb);

  // Equal Inventory Valuation, preserved cost layers, and $0 tie-out on restored company
  expect(
    await inventorySummaryByName(db, sb, target.companyId, s.asOfDate)
  ).toEqual(sourceInvCutover);
  expect(await inventorySummaryByName(db, sb, target.companyId)).toEqual(
    sourceInvCurrent
  );
  for (const date of [s.asOfDate, todayStr]) {
    const targetTieOut = await getInventoryValuationTieOut(
      sb,
      target.companyId,
      date
    );
    expect(targetTieOut.error).toBeNull();
    for (const row of targetTieOut.data ?? []) {
      expect(
        round(Number(row.variance)),
        `Restored tie-out ${row.accountKind} @ ${date}`
      ).toBe(0);
    }
  }

  // Equal Comparative Balance Sheet (Retained Earnings, Net Income, Equity) & Cash Flow
  const targetAccounts = await db
    .selectFrom("account")
    .select(["id", "name", "number", "isGroup", "parentId"])
    .where("companyGroupId", "=", target.groupId)
    .execute();
  const targetAcctByNum = new Map(
    targetAccounts.filter((a) => a.number).map((a) => [a.number!, a.id])
  );
  const targetBsRootId = targetAccounts.find(
    (a) => a.isGroup && a.parentId === null && a.name === "Balance Sheet"
  )!.id;
  const targetEquityId = targetAccounts.find(
    (a) => a.isGroup && a.name === "Equity"
  )!.id;

  const targetFs = await getFinancialStatementPeriodSeries(
    sb,
    target.groupId,
    target.companyId,
    {
      buckets: [
        { key: "fy2026", start: on("2026-01-01"), end: on("2026-12-31") },
        { key: "jan2027", start: on("2027-01-01"), end: on("2027-01-31") }
      ],
      includeCurrentYearEarnings: true
    }
  );
  expect(targetFs.error).toBeNull();
  const tRow = (id: string) => targetFs.data!.find((r) => r.id === id)!;
  expect(tRow(targetBsRootId).periods.fy2026?.balanceAtDate).toBeCloseTo(0, 2);
  expect(tRow(targetBsRootId).periods.jan2027?.balanceAtDate).toBeCloseTo(0, 2);
  expect(
    tRow(targetAcctByNum.get(acctNum("retained_earnings"))!).periods.jan2027
      ?.balanceAtDate
  ).toBeCloseTo(78500 + expectedFy2026Ni, 2);
  expect(
    tRow(NET_INCOME_ACCOUNT_ID).periods.jan2027?.balanceAtDate
  ).toBeCloseTo(1000, 2);
  expect(tRow(targetEquityId).periods.jan2027?.balanceAtDate).toBeCloseTo(
    sourceEndingEquity,
    2
  );

  const targetCaller = callersOf(
    { db, companyId: target.companyId, groupId: target.groupId },
    client
  ).system();
  const targetCf = unwrap(
    await getCashFlowStatement(targetCaller, {
      startDate: on("2026-10-01"),
      endDate: on("2027-01-31"),
      columns: "month"
    })
  ).statement;
  expect(targetCf.operatingTotal).toEqual(sourceCf.operatingTotal);
  expect(targetCf.beginningCash).toEqual(sourceCf.beginningCash);
  expect(targetCf.netChangeInCash).toEqual(sourceCf.netChangeInCash);
  expect(targetCf.endingCash).toEqual(sourceCf.endingCash);

  // Both read-only diagnostics = 0 on restored target company
  await assertReadOnlyDiagnosticsClean(db, target.companyId, on("2027-01-31"));

  // First subsequent post-restore transaction posts cleanly in target without touching source!
  const postRestoreJe = (await createJournalEntry(targetCaller, {})).unwrap();
  (
    await saveJournalEntry(targetCaller, {
      journalEntryId: postRestoreJe.id,
      postingDate: on("2027-01-20"),
      description: "First post-restore operational transaction",
      lines: [
        {
          accountId: targetAcctByNum.get(acctNum("cash_operating"))!,
          debit: 500,
          credit: 0
        },
        {
          accountId: targetAcctByNum.get(acctNum("sales_revenue"))!,
          debit: 0,
          credit: 500
        }
      ],
      post: true
    })
  ).unwrap();

  const targetCfAfter = unwrap(
    await getCashFlowStatement(targetCaller, {
      startDate: on("2026-10-01"),
      endDate: on("2027-01-31"),
      columns: "month"
    })
  ).statement;
  expect(targetCfAfter.endingCash[period("2027-01")]).toBe(173500);
  // Source company remained completely untouched
  expect(
    (
      await liveGlByAccountNumber(db, s.companyId, s.groupId, on("2027-01-31"))
    ).get(acctNum("cash_operating"))
  ).toBe(148000);
  await verifyTrialBalance(
    db,
    target.groupId,
    target.companyId,
    on("2027-01-31")
  );
  await assertReadOnlyDiagnosticsClean(db, target.companyId, on("2027-01-31"));
});
