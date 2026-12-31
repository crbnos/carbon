// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Source-independence and validation proofs for dual-source synthetic
// manufacturing migration fixtures (Sage 50 US 13-period numeric style vs
// NetSuite/QBD 12-period alphanumeric style).

import { expect, test } from "@tests/helpers/test";
import { describe } from "vitest";
import {
  buildNetSuiteQbdSourceSnapshot,
  buildSage50SourceSnapshot,
  type CanonicalMigrationBundle,
  measureBundlePayloads,
  measureExtractionAndPayloads,
  MIGRATION_ANCHOR_DATE,
  MIGRATION_AS_OF_DATE,
  MIGRATION_CUTOVER_DATE,
  normalizeNetSuiteQbdSnapshot,
  normalizeSage50Snapshot,
  projectEconomicEquivalence,
  resealBundleManifest,
  toCarbonOpenItems,
  validateCanonicalMigrationBundle
} from "./fixtures/migration-sources";

function validSageBundle(): CanonicalMigrationBundle {
  return normalizeSage50Snapshot(buildSage50SourceSnapshot());
}

function validNetSuiteBundle(): CanonicalMigrationBundle {
  return normalizeNetSuiteQbdSnapshot(buildNetSuiteQbdSourceSnapshot());
}

describe("dual-source synthetic migration fixtures", () => {
  test("preserves distinct source conventions and text identifiers while passing full canonical validation", () => {
    const sageRaw = buildSage50SourceSnapshot();
    const nsRaw = buildNetSuiteQbdSourceSnapshot();

    // Distinct raw ERP conventions: 13-period numeric/US-dates vs 12-period alphanumeric/ISO
    expect(sageRaw.periodsPerFiscalYear).toBe(13);
    expect(nsRaw.periodsPerYear).toBe(12);
    expect(sageRaw.companyCode).toBe("00142");
    expect(nsRaw.subsidiaryExternalId).toBe("SUB-VAQ-001");
    expect(sageRaw.asOfDateUs).toBe("09/30/2026");
    expect(nsRaw.asOfDateIso).toBe("2026-09-30");

    const sageBundle = normalizeSage50Snapshot(sageRaw);
    const nsBundle = normalizeNetSuiteQbdSnapshot(nsRaw);

    // Leading-zero text identifiers remain intact after normalization
    expect(sageBundle.manifest.sourceCompanyId).toBe("00142");
    expect(
      sageBundle.masterData.customers.find((c) => c.customerKey === "cust_apex")
        ?.sourceCustomerId
    ).toBe("00101");
    expect(
      sageBundle.masterData.suppliers.find((s) => s.supplierKey === "sup_alloy")
        ?.sourceSupplierId
    ).toBe("00501");
    expect(
      sageBundle.masterData.items.find((i) => i.itemKey === "item_al_bar")
        ?.sourceItemId
    ).toBe("00010-AL");

    // Distinct account numbers map to the same canonical account keys
    expect(
      sageBundle.chartOfAccounts.find((a) => a.accountKey === "cash_operating")
        ?.sourceAccountNumber
    ).toBe("10100");
    expect(
      nsBundle.chartOfAccounts.find((a) => a.accountKey === "cash_operating")
        ?.sourceAccountNumber
    ).toBe("GL-1010-OP");

    // Period-13 audit adjustments carry their original source period code
    expect(
      sageBundle.historicalJournals.find(
        (j) => j.journalKey === "adj_2024_12_ye"
      )?.sourcePeriodCode
    ).toBe("2024-P13");
    expect(
      nsBundle.historicalJournals.find((j) => j.journalKey === "adj_2024_12_ye")
        ?.sourcePeriodCode
    ).toBe("FY24-12");

    // Both bundles pass every canonical invariant with zero validation issues
    const sageValidation = validateCanonicalMigrationBundle(sageBundle);
    const nsValidation = validateCanonicalMigrationBundle(nsBundle);

    expect(sageValidation.issues).toEqual([]);
    expect(sageValidation.valid).toBe(true);
    expect(nsValidation.issues).toEqual([]);
    expect(nsValidation.valid).toBe(true);
    expect(sageValidation.openingJournalLines.length).toBeGreaterThan(0);
    expect(nsValidation.openingJournalLines).toEqual(
      sageValidation.openingJournalLines
    );
  });

  test("normalizes both sources to identical signed period balances, dimensions, tiers, subledgers, and zero Migration Clearing", () => {
    const sageBundle = validSageBundle();
    const nsBundle = validNetSuiteBundle();

    const sageProjection = projectEconomicEquivalence(sageBundle);
    const nsProjection = projectEconomicEquivalence(nsBundle);

    // Core source-independence proof: every canonical economic fact agrees exactly
    expect(nsProjection).toEqual(sageProjection);

    // Verify hand-computed anchor and closing balance sheet identities
    // Anchor (2023-12-31): Net Assets 246,000 = Liabilities 121,500 + Equity 124,500
    expect(sageBundle.manifest.anchorDate).toBe(MIGRATION_ANCHOR_DATE);
    expect(sageBundle.manifest.asOfDate).toBe(MIGRATION_AS_OF_DATE);
    expect(sageBundle.manifest.cutoverDate).toBe(MIGRATION_CUTOVER_DATE);
    expect(sageProjection.anchorBalances.cash_operating).toBe(62000);
    expect(sageProjection.anchorBalances.legacy_petty_cash).toBe(500);
    expect(sageProjection.anchorBalances.retained_earnings).toBe(-24500);

    // 33 canonical monthly periods (2024-01..2026-09) across two fiscal year boundaries
    const uniquePeriods = new Set(
      sageProjection.periodAccountRollforwards.map((row) => row.period)
    );
    expect(uniquePeriods.size).toBe(33);
    for (const row of sageProjection.periodAccountRollforwards) {
      expect(row.closingBalance).toBeCloseTo(
        row.openingBalance + row.debitActivity - row.creditActivity,
        5
      );
    }

    // Fiscal year net income (excluding physical YE close journals)
    // FY2024 = 24,000 | FY2025 = 30,000 | FY2026 YTD = 21,000 (total 75,000)
    expect(sageProjection.fiscalYearNetIncome).toEqual({
      FY2024: 24000,
      FY2025: 30000,
      FY2026: 21000
    });

    // Virtual fiscal-year close: Retained Earnings = 24,500 + 24,000 + 30,000 = 78,500
    expect(sageProjection.virtualClosedEquity).toEqual({
      commonStock: 100000,
      retainedEarnings: 78500,
      currentFiscalYearNetIncome: 21000,
      totalEquity: 199500
    });

    // Inactive accounts retain 2024 history and end at 0 (asset) / -600 (2024 income)
    const inactiveAccounts = sageBundle.chartOfAccounts
      .filter((acct) => !acct.active)
      .map((acct) => acct.accountKey);
    expect(inactiveAccounts).toEqual([
      "legacy_petty_cash",
      "legacy_scrap_income"
    ]);
    expect(sageProjection.closingBalancesByAccount.legacy_petty_cash).toBe(0);
    expect(sageProjection.closingBalancesByAccount.legacy_scrap_income).toBe(
      -600
    );

    // Period-13 audit adjustments land identically in 2024-12 and 2025-12 dimensions
    const dec2024AdminPayroll = sageProjection.periodDimensionMovements.find(
      (m) =>
        m.period === "2024-12" &&
        m.accountKey === "payroll_expense" &&
        m.dimensionKey === "department" &&
        m.valueKey === "admin"
    );
    // 1,000 monthly admin salary + 800 year-end audit accrual = 1,800
    expect(dec2024AdminPayroll?.debitSignedAmount).toBe(1800);

    // Multi-tier FIFO, LIFO, Standard, and Serial sequences + next-issue costs
    const fifoItem = sageProjection.inventoryTiers.find(
      (t) => t.itemKey === "item_al_bar"
    );
    expect(
      fifoItem?.tiers.map((t) => [
        t.acquisitionDate,
        t.intraDaySequence,
        t.quantity,
        t.unitCost
      ])
    ).toEqual([
      ["2026-05-01", 1, 100, 10],
      ["2026-07-01", 1, 50, 12],
      ["2026-07-01", 2, 50, 13],
      ["2026-09-01", 1, 100, 15]
    ]);
    // FIFO 120 units = 100 * $10 + 20 * $12 (seq 1 before seq 2 on 2026-07-01) = $1,240
    expect(fifoItem?.totalValue).toBe(3750);
    expect(fifoItem?.nextIssueCost).toBe(1240);

    const lifoItem = sageProjection.inventoryTiers.find(
      (t) => t.itemKey === "item_steel_plate"
    );
    expect(
      lifoItem?.tiers.map((t) => [
        t.acquisitionDate,
        t.intraDaySequence,
        t.quantity,
        t.unitCost
      ])
    ).toEqual([
      ["2026-04-15", 1, 40, 20],
      ["2026-08-10", 1, 30, 24],
      ["2026-08-10", 2, 30, 28]
    ]);
    // LIFO 40 units = 30 * $28 (seq 2 newest) + 10 * $24 (seq 1) = $1,080
    expect(lifoItem?.totalValue).toBe(2360);
    expect(lifoItem?.nextIssueCost).toBe(1080);

    const standardItem = sageProjection.inventoryTiers.find(
      (t) => t.itemKey === "item_fastener_kit"
    );
    expect(standardItem?.totalValue).toBe(1390);
    expect(standardItem?.nextIssueCost).toBe(50);

    const serialItem = sageProjection.inventoryTiers.find(
      (t) => t.itemKey === "item_servo_actuator"
    );
    expect(serialItem?.tiers.map((t) => [t.serialNumber, t.unitCost])).toEqual([
      ["SN-2026-0001", 4200],
      ["SN-2026-0002", 4800]
    ]);
    // Specific identification relieves SN-2026-0002 at its exact $4,800 cost
    expect(serialItem?.totalValue).toBe(9000);
    expect(serialItem?.nextIssueCost).toBe(4800);

    // AR/AP aging (strict due-date aging vs asOfDate 2026-09-30), partial
    // settlement links, WIP ($8,500), GR/IR ($12,000), fixed assets, and banks
    expect(
      sageProjection.arAging.map((d) => [
        d.documentKey,
        d.agingBucket,
        d.openAmount
      ])
    ).toEqual([
      ["ar_cm_01", "1-30", 2500],
      ["ar_dep_01", "1-30", 4500],
      ["ar_inv_01", "Current", 30000],
      ["ar_inv_02", "1-30", 15000]
    ]);
    expect(
      sageProjection.apAging.map((d) => [
        d.documentKey,
        d.agingBucket,
        d.openAmount
      ])
    ).toEqual([
      ["ap_dm_01", "1-30", 1500],
      ["ap_inv_01", "Current", 18000],
      ["ap_inv_02", "1-30", 12000],
      ["ap_prep_01", "1-30", 3000]
    ]);
    expect(sageProjection.partialSettlementLinks).toEqual([
      {
        settlementKey: "ap_pay_partial_01",
        partyType: "Supplier",
        partyKey: "sup_fastener",
        targetDocumentKey: "ap_inv_02",
        settlementDate: "2026-09-02",
        appliedAmount: 3000,
        paymentReference: "CHK-4088"
      },
      {
        settlementKey: "ar_pay_partial_01",
        partyType: "Customer",
        partyKey: "cust_beacon",
        targetDocumentKey: "ar_inv_02",
        settlementDate: "2026-09-05",
        appliedAmount: 5000,
        paymentReference: "WIRE-260905-BR"
      }
    ]);

    const openItems = toCarbonOpenItems(sageBundle);
    expect(
      openItems
        .filter((item) => item.documentType === "Memo")
        .map((item) => [item.documentId, item.openItemType, item.amount])
    ).toEqual([
      ["ar_cm_01", "Receivable", -2500],
      ["ap_dm_01", "Payable", -1500]
    ]);
    expect(
      openItems.find((item) => item.openItemType === "Work in Progress")
    ).toMatchObject({ documentType: null, documentId: expect.any(String) });
    const carbonGrniItems = openItems.filter(
      (item) => item.openItemType === "Received Not Invoiced"
    );
    expect(carbonGrniItems).toEqual([
      expect.objectContaining({
        documentLineReference: "receipt:po_rec_501",
        originalAmount: 9000,
        settledBeforeCutover: 0,
        amount: 9000,
        settled: null
      }),
      expect.objectContaining({
        documentLineReference: "receipt:po_rec_502",
        originalAmount: 5000,
        settledBeforeCutover: 2000,
        amount: 3000,
        settled: {
          documentLineReference: "purchase-invoice:po_rec_502",
          description: "GR/IR Clearing",
          quantity: 400
        }
      })
    ]);

    // Bank openings: $100k - $5k + $2k = $97k register AND $25k zero-outstanding register
    expect(
      sageProjection.bankOpenings.map((b) => ({
        registerKey: b.registerKey,
        statement: b.openingStatementBalance,
        uncleared: b.unclearedTotal,
        book: b.impliedBookBalance,
        outstandingCount: b.unclearedItems.length
      }))
    ).toEqual([
      {
        registerKey: "bank_operating",
        statement: 100000,
        uncleared: -3000,
        book: 97000,
        outstandingCount: 3
      },
      {
        registerKey: "bank_payroll",
        statement: 25000,
        uncleared: 0,
        book: 25000,
        outstandingCount: 0
      }
    ]);

    // Control totals and zero Migration Clearing
    expect(sageProjection.controlSummary).toEqual({
      openArNet: 42500,
      customerDeposits: 4500,
      openApNet: 28500,
      supplierPrepayments: 3000,
      rawMaterialsInventory: 7500,
      finishedGoodsInventory: 9000,
      wipTotal: 8500,
      grniTotal: 12000,
      fixedAssetCost: 180000,
      accumulatedDepreciation: 45000,
      bankBookCashTotal: 122000,
      migrationClearingTotal: 0
    });

    // Complete disposition accounting: imported, rejected, and retained_evidence all tracked
    const dispositionCounts = sageBundle.dispositions.reduce<
      Record<string, number>
    >((counts, rec) => {
      counts[rec.disposition] = (counts[rec.disposition] ?? 0) + 1;
      return counts;
    }, {});
    expect(dispositionCounts.imported).toBeGreaterThan(0);
    expect(dispositionCounts.rejected).toBe(1);
    expect(dispositionCounts.retained_evidence).toBe(3);
  });
});

describe("deterministic validation failures for missing or corrupt migration detail", () => {
  test("fails with PURGED_HISTORICAL_PERIOD when a monthly period is missing or unapproved", () => {
    const missingMonth = structuredClone(validSageBundle());
    missingMonth.historicalJournals = missingMonth.historicalJournals.filter(
      (journal) => journal.journalKey !== "monthly_2024_07"
    );
    const missingResult = validateCanonicalMigrationBundle(
      resealBundleManifest(missingMonth)
    );
    expect(missingResult.valid).toBe(false);
    expect(missingResult.issues).toContainEqual(
      expect.objectContaining({
        code: "PURGED_HISTORICAL_PERIOD",
        objectKey: "2024-07"
      })
    );

    const unapprovedPurge = structuredClone(validNetSuiteBundle());
    unapprovedPurge.manifest.purgedPeriods.push({
      period: "2024-03",
      approval: null
    });
    const purgeResult = validateCanonicalMigrationBundle(
      resealBundleManifest(unapprovedPurge)
    );
    expect(purgeResult.valid).toBe(false);
    expect(purgeResult.issues).toContainEqual(
      expect.objectContaining({
        code: "PURGED_HISTORICAL_PERIOD",
        objectKey: "2024-03"
      })
    );
  });

  test("fails with PHYSICAL_YEAR_END_CLOSE_INCLUDED when a legacy physical year-end close journal leaks into GL", () => {
    const sageRaw = buildSage50SourceSnapshot();
    const yeClose = sageRaw.glJournals.find(
      (j) => j.reference === "YE-CLOSE-2024"
    )!;
    // Simulate a faulty extractor failing to flag/exclude the physical YE close
    yeClose.isPhysicalYearEndClose = false;

    const leakedBundle = normalizeSage50Snapshot(sageRaw);
    const result = validateCanonicalMigrationBundle(leakedBundle);

    expect(result.valid).toBe(false);
    expect(result.issues).toContainEqual(
      expect.objectContaining({
        code: "PHYSICAL_YEAR_END_CLOSE_INCLUDED",
        objectKey: "YE-CLOSE-2024"
      })
    );
  });

  test("fails with MISSING_COST_TIER when a tier is missing, same-day sequence collides, or a serial lacks a serialNumber", () => {
    const droppedTier = structuredClone(validSageBundle());
    droppedTier.openingInventoryLayers =
      droppedTier.openingInventoryLayers.filter(
        (layer) => layer.layerKey !== "layer_al_02"
      );
    const droppedResult = validateCanonicalMigrationBundle(
      resealBundleManifest(droppedTier)
    );
    expect(droppedResult.valid).toBe(false);
    expect(droppedResult.issues).toContainEqual(
      expect.objectContaining({
        code: "MISSING_COST_TIER",
        objectKey: "inventory_raw_materials",
        expected: 7500,
        actual: 6900
      })
    );

    const ambiguousOrder = structuredClone(validNetSuiteBundle());
    const sameDaySecond = ambiguousOrder.openingInventoryLayers.find(
      (layer) => layer.layerKey === "layer_al_03"
    )!;
    sameDaySecond.intraDaySequence = 1;
    const ambiguousResult = validateCanonicalMigrationBundle(
      resealBundleManifest(ambiguousOrder)
    );
    expect(ambiguousResult.valid).toBe(false);
    expect(ambiguousResult.issues).toContainEqual(
      expect.objectContaining({
        code: "MISSING_COST_TIER",
        objectKey: "layer_al_03"
      })
    );

    const missingSerial = structuredClone(validSageBundle());
    const serialLayer = missingSerial.openingInventoryLayers.find(
      (layer) => layer.layerKey === "layer_sa_01"
    )!;
    serialLayer.serialNumber = null;
    const serialResult = validateCanonicalMigrationBundle(
      resealBundleManifest(missingSerial)
    );
    expect(serialResult.valid).toBe(false);
    expect(serialResult.issues).toContainEqual(
      expect.objectContaining({
        code: "MISSING_COST_TIER",
        objectKey: "layer_sa_01"
      })
    );
  });

  test("fails with MISSING_OPEN_ITEM_LINK when a partial settlement or void reversal link is broken", () => {
    const droppedSettlement = structuredClone(validSageBundle());
    droppedSettlement.partialSettlements =
      droppedSettlement.partialSettlements.filter(
        (s) => s.settlementKey !== "ar_pay_partial_01"
      );
    const settlementResult = validateCanonicalMigrationBundle(
      resealBundleManifest(droppedSettlement)
    );
    expect(settlementResult.valid).toBe(false);
    expect(settlementResult.issues).toContainEqual(
      expect.objectContaining({
        code: "MISSING_OPEN_ITEM_LINK",
        objectKey: "ar_inv_02",
        expected: 5000,
        actual: 0
      })
    );

    const danglingSettlement = structuredClone(validNetSuiteBundle());
    danglingSettlement.partialSettlements.push({
      settlementKey: "ar_pay_orphan",
      sourceSettlementId: "NS-ORPHAN-1",
      partyType: "Customer",
      partyKey: "cust_apex",
      targetDocumentKey: "ar_inv_nonexistent",
      settlementDate: "2026-09-10",
      appliedAmount: 100,
      paymentReference: "WIRE-ORPHAN"
    });
    danglingSettlement.dispositions.push({
      sourceObjectType: "partial_settlement",
      sourceObjectId: "NS-ORPHAN-1",
      canonicalKey: "ar_pay_orphan",
      disposition: "imported",
      approval: null,
      notes: "Orphan settlement"
    });
    const danglingResult = validateCanonicalMigrationBundle(
      resealBundleManifest(danglingSettlement)
    );
    expect(danglingResult.valid).toBe(false);
    expect(danglingResult.issues).toContainEqual(
      expect.objectContaining({
        code: "MISSING_OPEN_ITEM_LINK",
        objectKey: "ar_pay_orphan"
      })
    );

    const brokenVoid = structuredClone(validSageBundle());
    const reversal = brokenVoid.historicalJournals.find(
      (j) => j.journalKey === "det_2026_08_void_rev"
    )!;
    reversal.reversesJournalKey = "nonexistent_void_target";
    const voidResult = validateCanonicalMigrationBundle(
      resealBundleManifest(brokenVoid)
    );
    expect(voidResult.valid).toBe(false);
    expect(voidResult.issues).toContainEqual(
      expect.objectContaining({
        code: "MISSING_OPEN_ITEM_LINK",
        objectKey: "det_2026_08_void_rev"
      })
    );
  });

  test("fails with UNBALANCED_JOURNAL when a historical journal does not balance", () => {
    const unbalanced = structuredClone(validNetSuiteBundle());
    const march2025 = unbalanced.historicalJournals.find(
      (j) => j.journalKey === "monthly_2025_03"
    )!;
    march2025.lines[0]!.credit += 0.02;
    march2025.lines[0]!.debitSignedAmount -= 0.02;

    const result = validateCanonicalMigrationBundle(
      resealBundleManifest(unbalanced)
    );
    expect(result.valid).toBe(false);
    expect(result.issues).toContainEqual(
      expect.objectContaining({
        code: "UNBALANCED_JOURNAL",
        objectKey: "monthly_2025_03"
      })
    );
  });

  test("fails with MISSING_BANK_EVIDENCE for a zero-outstanding mismatch, missing register, or post-cutover uncleared item", () => {
    // M6 guard: register with zero outstanding items whose statement ($25,060) != GL ($25,000)
    const zeroItemMismatch = structuredClone(validSageBundle());
    const payrollReg = zeroItemMismatch.bankRegisters.find(
      (r) => r.registerKey === "bank_payroll"
    )!;
    payrollReg.openingStatementBalance = 25060;
    const mismatchResult = validateCanonicalMigrationBundle(
      resealBundleManifest(zeroItemMismatch)
    );
    expect(mismatchResult.valid).toBe(false);
    expect(mismatchResult.issues).toContainEqual(
      expect.objectContaining({
        code: "MISSING_BANK_EVIDENCE",
        objectKey: "bank_payroll",
        expected: 25000,
        actual: 25060
      })
    );

    // Missing bank register for a cash GL account with balance
    const missingRegister = structuredClone(validNetSuiteBundle());
    missingRegister.bankRegisters = missingRegister.bankRegisters.filter(
      (r) => r.registerKey !== "bank_payroll"
    );
    const missingRegResult = validateCanonicalMigrationBundle(
      resealBundleManifest(missingRegister)
    );
    expect(missingRegResult.valid).toBe(false);
    expect(missingRegResult.issues).toContainEqual(
      expect.objectContaining({
        code: "MISSING_BANK_EVIDENCE",
        objectKey: "cash_payroll",
        expected: 25000,
        actual: 0
      })
    );

    // Uncleared bank item dated on cutoverDate (must predate cutover)
    const postCutoverBankItem = structuredClone(validSageBundle());
    postCutoverBankItem.bankRegisters.find(
      (r) => r.registerKey === "bank_operating"
    )!.unclearedItems[0]!.transactionDate = MIGRATION_CUTOVER_DATE;
    const postCutoverResult = validateCanonicalMigrationBundle(
      resealBundleManifest(postCutoverBankItem)
    );
    expect(postCutoverResult.valid).toBe(false);
    expect(postCutoverResult.issues).toContainEqual(
      expect.objectContaining({
        code: "MISSING_BANK_EVIDENCE",
        objectKey: "bank_operating"
      })
    );
  });

  test("fails with MIGRATION_CLEARING_NONZERO when offsetting control differences cancel to zero net clearing", () => {
    // M1 guard: raw materials short by +$100 and GR/IR short by -$100 net to $0.00 overall
    // yet BOTH control accounts fail independent reconciliation.
    const offsetting = structuredClone(validSageBundle());
    const kitLayer = offsetting.openingInventoryLayers.find(
      (l) => l.layerKey === "layer_fk_01"
    )!;
    kitLayer.quantity = 258;
    kitLayer.extendedCost = 1290; // -$100 vs $1,390

    const poRec = offsetting.openPurchaseReceipts.find(
      (r) => r.receiptKey === "po_rec_501"
    )!;
    poRec.receivedAmount = 8900;
    poRec.openGrniAmount = 8900; // +$100 debit-signed vs -$9,000

    const result = validateCanonicalMigrationBundle(
      resealBundleManifest(offsetting)
    );
    expect(result.valid).toBe(false);
    // Net clearing happens to cancel to 0, yet per-account blockers still fire
    expect(result.migrationClearing?.total).toBe(0);
    expect(result.issues).toContainEqual(
      expect.objectContaining({
        code: "MIGRATION_CLEARING_NONZERO",
        objectKey: "inventory_raw_materials",
        expected: 7500,
        actual: 7400
      })
    );
    expect(result.issues).toContainEqual(
      expect.objectContaining({
        code: "MIGRATION_CLEARING_NONZERO",
        objectKey: "grni_clearing",
        expected: -12000,
        actual: -11900
      })
    );
  });

  test("fails with UNAPPROVED_EXCLUSION or UNCLASSIFIED_SOURCE_OBJECT when disposition governance is violated", () => {
    const sageRaw = buildSage50SourceSnapshot();
    delete sageRaw.exclusionApprovals["YE-CLOSE-2024"];
    const unapprovedBundle = normalizeSage50Snapshot(sageRaw);
    const unapprovedResult = validateCanonicalMigrationBundle(unapprovedBundle);

    expect(unapprovedResult.valid).toBe(false);
    expect(unapprovedResult.issues).toContainEqual(
      expect.objectContaining({
        code: "UNAPPROVED_EXCLUSION",
        objectKey: "YE-CLOSE-2024"
      })
    );

    const unclassified = structuredClone(validNetSuiteBundle());
    unclassified.dispositions = unclassified.dispositions.filter(
      (rec) =>
        !(
          rec.sourceObjectType === "customer" &&
          rec.sourceObjectId === "CUS-APEX-01"
        )
    );
    const unclassifiedResult = validateCanonicalMigrationBundle(
      resealBundleManifest(unclassified)
    );
    expect(unclassifiedResult.valid).toBe(false);
    expect(unclassifiedResult.issues).toContainEqual(
      expect.objectContaining({
        code: "UNCLASSIFIED_SOURCE_OBJECT",
        objectType: "customer",
        objectKey: "CUS-APEX-01"
      })
    );
  });

  test("fails with manifest, basis, boundary, mapping, and duplicate-ID diagnostics when source metadata is corrupted", () => {
    // 1. Tampered payload without updating frozen snapshotDigest
    const tampered = structuredClone(validSageBundle());
    tampered.openWipJobs[0]!.jobNumber = "WO-TAMPERED";
    const digestResult = validateCanonicalMigrationBundle(tampered);
    expect(digestResult.valid).toBe(false);
    expect(digestResult.issues).toContainEqual(
      expect.objectContaining({
        code: "MANIFEST_DIGEST_MISMATCH"
      })
    );

    // 2. Cash accounting basis without an approved Accrual conversion bridge
    const cashBasis = structuredClone(validNetSuiteBundle());
    cashBasis.manifest.accountingBasis = "Cash";
    cashBasis.manifest.basisBridge = null;
    const basisResult = validateCanonicalMigrationBundle(
      resealBundleManifest(cashBasis)
    );
    expect(basisResult.valid).toBe(false);
    expect(basisResult.issues).toContainEqual(
      expect.objectContaining({
        code: "UNSUPPORTED_ACCOUNTING_BASIS",
        expected: "Accrual",
        actual: "Cash"
      })
    );

    // 3. Invalid cutover boundary (asOfDate != dayBeforeCutover(cutoverDate))
    const badBoundary = structuredClone(validSageBundle());
    badBoundary.manifest.asOfDate = "2026-09-29";
    const boundaryResult = validateCanonicalMigrationBundle(
      resealBundleManifest(badBoundary)
    );
    expect(boundaryResult.valid).toBe(false);
    expect(boundaryResult.issues).toContainEqual(
      expect.objectContaining({
        code: "INVALID_CUTOVER_BOUNDARY",
        expected: "2026-09-30",
        actual: "2026-09-29"
      })
    );

    // 4. Dropped inactive account breaks historical GL crosswalk
    const droppedInactive = structuredClone(validSageBundle());
    droppedInactive.chartOfAccounts = droppedInactive.chartOfAccounts.filter(
      (acct) => acct.accountKey !== "legacy_petty_cash"
    );
    const inactiveResult = validateCanonicalMigrationBundle(
      resealBundleManifest(droppedInactive)
    );
    expect(inactiveResult.valid).toBe(false);
    expect(inactiveResult.issues).toContainEqual(
      expect.objectContaining({
        code: "INACTIVE_ACCOUNT_UNMAPPED",
        objectKey: "anchor_2023_12_31:legacy_petty_cash"
      })
    );

    // 5. Unmapped dimension tag on a historical journal line
    const badDim = structuredClone(validNetSuiteBundle());
    badDim.historicalJournals
      .find((j) => j.journalKey === "monthly_2026_01")!
      .lines[0]!.dimensions.push({
        dimensionKey: "department",
        valueKey: "unmapped_foundry"
      });
    const dimResult = validateCanonicalMigrationBundle(
      resealBundleManifest(badDim)
    );
    expect(dimResult.valid).toBe(false);
    expect(dimResult.issues).toContainEqual(
      expect.objectContaining({
        code: "UNMAPPED_DIMENSION",
        objectKey: "monthly_2026_01:department:unmapped_foundry"
      })
    );

    // 6. Duplicate immutable text source ID
    const dupId = structuredClone(validSageBundle());
    dupId.masterData.customers[1]!.sourceCustomerId = "00101";
    const dupResult = validateCanonicalMigrationBundle(
      resealBundleManifest(dupId)
    );
    expect(dupResult.valid).toBe(false);
    expect(dupResult.issues).toContainEqual(
      expect.objectContaining({
        code: "DUPLICATE_SOURCE_ID",
        objectType: "customer",
        objectKey: "00101"
      })
    );
  });
});

describe("offline extraction and payload byte/count measurement helpers", () => {
  test("measures extraction timing, record counts, byte sizes, and batch chunks independently of HTTP writes", () => {
    let fakeNow = 100;
    const deterministicClock = () => {
      const current = fakeNow;
      fakeNow += 17.25;
      return current;
    };

    const sageMeasured = measureExtractionAndPayloads(
      () => {
        const raw = buildSage50SourceSnapshot();
        return { raw, bundle: normalizeSage50Snapshot(raw) };
      },
      { nowMs: deterministicClock }
    );
    const nsMeasured = measureExtractionAndPayloads(
      () => {
        const raw = buildNetSuiteQbdSourceSnapshot();
        return { raw, bundle: normalizeNetSuiteQbdSnapshot(raw) };
      },
      { nowMs: deterministicClock }
    );

    expect(sageMeasured.measurement.measurementPhase).toBe(
      "offline_extraction_and_staging_plan"
    );
    expect(sageMeasured.measurement.extractionDurationMs).toBe(17.25);
    expect(nsMeasured.measurement.extractionDurationMs).toBe(17.25);
    expect(sageMeasured.rawPayloadBytes).toBeGreaterThan(10_000);
    expect(nsMeasured.rawPayloadBytes).toBeGreaterThan(10_000);
    expect(sageMeasured.measurement.oversizedFamilies).toEqual([]);
    expect(nsMeasured.measurement.oversizedFamilies).toEqual([]);

    // Both sources produce identical per-family canonical record counts
    const countsByFamily = (
      families: typeof sageMeasured.measurement.families
    ) => Object.fromEntries(families.map((f) => [f.family, f.recordCount]));

    expect(countsByFamily(nsMeasured.measurement.families)).toEqual(
      countsByFamily(sageMeasured.measurement.families)
    );
    expect(countsByFamily(sageMeasured.measurement.families)).toEqual({
      chartOfAccounts: 32,
      masterData: 22,
      historicalJournals: 42,
      openReceivables: 4,
      openPayables: 4,
      openingInventoryLayers: 10,
      openWipJobs: 1,
      openPurchaseReceipts: 2,
      openingFixedAssets: 2,
      bankOpeningItems: 2,
      attachments: 1
    });
    expect(sageMeasured.measurement.totalRecordCount).toBe(122);

    // Batch chunking respects explicit family row limits and flags tight byte budgets
    const chunked = measureBundlePayloads(sageMeasured.bundle, {
      familyRowLimits: { historicalJournals: 10, openingInventoryLayers: 4 },
      maxBatchBytes: 15_000
    });
    const journalFamily = chunked.families.find(
      (f) => f.family === "historicalJournals"
    )!;
    const layerFamily = chunked.families.find(
      (f) => f.family === "openingInventoryLayers"
    )!;
    const chartFamily = chunked.families.find(
      (f) => f.family === "chartOfAccounts"
    )!;

    // 42 historical journals at 10/batch -> 5 batches; 10 layers at 4/batch -> 3 batches
    expect(journalFamily.batchCount).toBe(5);
    expect(journalFamily.batchByteSizes).toHaveLength(5);
    expect(journalFamily.largestBatchBytes).toBeGreaterThan(15_000);
    expect(journalFamily.exceedsMaxBatchBytes).toBe(true);
    expect(layerFamily.batchCount).toBe(3);
    expect(layerFamily.batchByteSizes).toHaveLength(3);
    expect(layerFamily.exceedsMaxBatchBytes).toBe(false);
    expect(chartFamily.largestBatchBytes).toBeLessThan(15_000);
    expect(chunked.oversizedFamilies).toEqual(["historicalJournals"]);

    // A tighter byte cap flags chartOfAccounts too unless chunked into smaller batches
    const tightCap = measureBundlePayloads(sageMeasured.bundle, {
      familyRowLimits: { historicalJournals: 10 },
      maxBatchBytes: 5_000
    });
    expect(tightCap.oversizedFamilies).toContain("chartOfAccounts");
    expect(tightCap.oversizedFamilies).toContain("historicalJournals");
  });
});
