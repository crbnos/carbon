// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// @vitest-environment-options {"CARBON_EDITION":"enterprise"}

// End-to-end HTTP router integration proofs for pre-cutover bulk sub-ledger
// migration operations and master-data staging through `/api/v1/{module}/{op}`
// with real API key authentication, permission gates, idempotent replay,
// conflict/cutover refusals, cross-tenant isolation, and live cutover
// activation & post-cutover operational clearing.

import "~/modules/carbon.server";
import { hashApiKey } from "@carbon/auth/auth.server";
import { buildOpeningJournalLines } from "@carbon/database/accounting-cutover";
import {
  getActivationReadiness,
  getCutoverInventory,
  getCutoverOpenItems,
  saveOpeningTrialBalance
} from "@carbon/database/accounting-cutover-reads";
import { GL_JOURNAL_STATUSES } from "@carbon/database/accounting-posting";
import { relieveLayers } from "@carbon/database/cost-relief";
import { migrationIntegrationKey } from "@carbon/database/migration-batch";
import { round } from "@carbon/database/precision";
import { parseDate } from "@internationalized/date";
import {
  createUnbookedCompany,
  type UnbookedCompany
} from "@tests/helpers/accounting-activation";
import { locationOf, seedBatch, unwrap, USER } from "@tests/helpers/company";
import { type Db, withRefusedWrites } from "@tests/helpers/database";
import { handlesOf, systemServiceOf } from "@tests/helpers/handles";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import { describe } from "vitest";
import { activateAccounting } from "~/modules/accounting/accounting.service";
import { importOpenReceivables } from "~/modules/invoicing/invoicing.server";
import { postPurchaseInvoice } from "~/modules/invoicing/invoicing.service";
import { invokePosting } from "~/modules/shared/shared.service";
import { action as api } from "~/routes/api+/v1+/$";

type PermissionLevel = "View" | "Create" | "Edit" | "Full";

interface MigrationTestFixture {
  company: UnbookedCompany;
  dates: {
    dMinus30: string;
    dMinus20: string;
    dMinus15: string;
    dMinus10: string;
    dMinus5: string;
    dMinus1: string;
    cutoverDate: string;
    today: string;
  };
  accounts: {
    customerDeposits: string;
    supplierPrepayments: string;
  };
  items: {
    fifoPartId: string;
    lifoPartId: string;
    serialPartId: string;
    batchPartId: string;
    makePartId: string;
  };
  location2Id: string;
  storageUnitId: string;
  customer2Id: string;
  supplier2Id: string;
}

const FULL_MIGRATION_GRANTS: Record<string, PermissionLevel> = {
  "sales.customers": "Edit",
  "purchasing.suppliers": "Edit",
  "purchasing.purchaseOrders": "Edit",
  "invoicing.salesInvoices": "Edit",
  "invoicing.purchaseInvoices": "Edit",
  "invoicing.payments": "Edit",
  "invoicing.creditMemos": "Edit",
  "invoicing.supplierCredits": "Edit",
  "inventory.quantities": "Edit",
  "inventory.receipts": "Edit",
  "production.jobs": "Edit",
  "accounting.journalEntries": "Edit",
  "parts.parts": "Edit",
  "resources.locations": "Edit"
};

async function setupMigrationCompany(db: Db): Promise<MigrationTestFixture> {
  const company = await createUnbookedCompany(db);
  const { prefix, companyId, groupId, account } = company;
  const customerDepositsId = `${prefix}-acct-cust-dep`;
  const supplierPrepaymentsId = `${prefix}-acct-sup-prep`;
  const fifoPartId = `${prefix}-fifo-part`;
  const lifoPartId = `${prefix}-lifo-part`;
  const serialPartId = `${prefix}-serial-part`;
  const batchPartId = `${prefix}-batch-part`;
  const makePartId = `${prefix}-make-part`;
  const location2Id = `${prefix}-location-2`;
  const storageUnitId = `${prefix}-bin-a1`;
  const customer2Id = `${prefix}-customer-2`;
  const supplier2Id = `${prefix}-supplier-2`;

  await seedBatch({ db }, async (trx) => {
    await trx
      .insertInto("account")
      .values([
        {
          id: customerDepositsId,
          number: `${prefix}-2150`,
          name: "Customer Deposits",
          class: "Liability",
          accountType: "Other Current Liability",
          incomeBalance: "Balance Sheet",
          active: true,
          isGroup: false,
          companyGroupId: groupId,
          createdBy: USER
        },
        {
          id: supplierPrepaymentsId,
          number: `${prefix}-1180`,
          name: "Supplier Prepayments",
          class: "Asset",
          accountType: "Other Current Asset",
          incomeBalance: "Balance Sheet",
          active: true,
          isGroup: false,
          companyGroupId: groupId,
          createdBy: USER
        }
      ])
      .execute();

    await trx
      .updateTable("accountDefault")
      .set({
        prepaymentAccount: customerDepositsId,
        supplierPrepaymentAccount: supplierPrepaymentsId,
        scrapAccount: account("scrap")
      })
      .where("companyId", "=", companyId)
      .execute();

    await trx
      .insertInto("currency")
      .values({
        code: "EUR",
        decimalPlaces: 2,
        active: true,
        companyGroupId: groupId,
        createdBy: USER
      })
      .onConflict((oc) => oc.doNothing())
      .execute();

    await trx
      .insertInto("location")
      .values({ ...locationOf(company, location2Id), name: "Plant 2" })
      .execute();

    await trx
      .insertInto("storageUnit")
      .values({
        id: storageUnitId,
        name: "BIN-A1",
        locationId: company.locationId,
        companyId,
        createdBy: USER
      })
      .execute();

    await trx
      .insertInto("customer")
      .values({
        id: customer2Id,
        readableId: `${prefix}-CUST-2`,
        name: `${prefix} customer 2`,
        companyId
      })
      .execute();

    await trx
      .insertInto("supplier")
      .values({
        id: supplier2Id,
        readableId: `${prefix}-SUP-2`,
        name: `${prefix} supplier 2`,
        companyId
      })
      .execute();

    await trx
      .insertInto("item")
      .values([
        {
          id: fifoPartId,
          readableId: `${prefix}-FIFO`,
          name: "FIFO Widget",
          type: "Part",
          itemTrackingType: "Inventory",
          replenishmentSystem: "Buy",
          companyId,
          createdBy: USER
        },
        {
          id: lifoPartId,
          readableId: `${prefix}-LIFO`,
          name: "LIFO Steel Bar",
          type: "Part",
          itemTrackingType: "Inventory",
          replenishmentSystem: "Buy",
          companyId,
          createdBy: USER
        },
        {
          id: serialPartId,
          readableId: `${prefix}-SER`,
          name: "Serialized Actuator",
          type: "Part",
          itemTrackingType: "Serial",
          replenishmentSystem: "Buy",
          companyId,
          createdBy: USER
        },
        {
          id: batchPartId,
          readableId: `${prefix}-BAT`,
          name: "Batch Resin",
          type: "Part",
          itemTrackingType: "Batch",
          replenishmentSystem: "Buy",
          companyId,
          createdBy: USER
        },
        {
          id: makePartId,
          readableId: `${prefix}-MAKE`,
          name: "Machined Housing",
          type: "Part",
          itemTrackingType: "Inventory",
          replenishmentSystem: "Make",
          companyId,
          createdBy: USER
        }
      ])
      .execute();

    await trx
      .updateTable("itemCost")
      .set({ costingMethod: "FIFO", unitCost: 10 })
      .where("companyId", "=", companyId)
      .where("itemId", "in", [fifoPartId, batchPartId, makePartId])
      .execute();

    await trx
      .updateTable("itemCost")
      .set({ costingMethod: "LIFO", unitCost: 30 })
      .where("companyId", "=", companyId)
      .where("itemId", "=", lifoPartId)
      .execute();

    await trx
      .updateTable("itemCost")
      .set({ costingMethod: "FIFO", unitCost: 500 })
      .where("companyId", "=", companyId)
      .where("itemId", "=", serialPartId)
      .execute();

    const sequenceSpecs: { table: string; prefix: string }[] = [
      { table: "salesInvoice", prefix: "SI-" },
      { table: "purchaseInvoice", prefix: "PI-" },
      { table: "creditMemo", prefix: "CM-" },
      { table: "debitMemo", prefix: "DM-" },
      { table: "payment", prefix: "PAY-" },
      { table: "job", prefix: "JOB-" },
      { table: "purchaseOrder", prefix: "PO-" }
    ];
    for (const spec of sequenceSpecs) {
      await trx
        .insertInto("sequence")
        .values({
          table: spec.table,
          name: spec.table,
          prefix: spec.prefix,
          next: 1,
          step: 1,
          size: 5,
          companyId,
          updatedBy: USER
        })
        .onConflict((oc) => oc.doNothing())
        .execute();
    }
  });

  const cutover = parseDate(company.cutoverDate);
  return {
    company,
    dates: {
      dMinus30: cutover.subtract({ days: 30 }).toString(),
      dMinus20: cutover.subtract({ days: 20 }).toString(),
      dMinus15: cutover.subtract({ days: 15 }).toString(),
      dMinus10: cutover.subtract({ days: 10 }).toString(),
      dMinus5: cutover.subtract({ days: 5 }).toString(),
      dMinus1: company.beforeCutover,
      cutoverDate: company.cutoverDate,
      today: company.today
    },
    accounts: {
      customerDeposits: customerDepositsId,
      supplierPrepayments: supplierPrepaymentsId
    },
    items: {
      fifoPartId,
      lifoPartId,
      serialPartId,
      batchPartId,
      makePartId
    },
    location2Id,
    storageUnitId,
    customer2Id,
    supplier2Id
  };
}

async function mintApiKey(
  company: UnbookedCompany,
  grants: Record<string, PermissionLevel>,
  label = "key"
): Promise<string> {
  const keyId = `${company.prefix}-${label}-${crypto.randomUUID().slice(0, 8)}`;
  const rawKey = `crbn_${crypto.randomUUID()}`;
  await seedBatch({ db: company.db }, async (trx) => {
    await trx
      .insertInto("apiKey")
      .values({
        id: keyId,
        name: keyId,
        companyId: company.companyId,
        keyHash: hashApiKey(rawKey),
        createdBy: USER
      })
      .execute();

    const entries = Object.entries(grants);
    if (entries.length > 0) {
      await trx
        .insertInto("permission")
        .values(
          entries.map(([page, level]) => ({
            companyId: company.companyId,
            apiKeyId: keyId,
            module:
              page.charAt(0).toUpperCase() + page.slice(1, page.indexOf(".")),
            page,
            level,
            createdBy: USER
          })) as never
        )
        .execute();
    }
  });
  return rawKey;
}

async function callV1<T = any>(
  module: string,
  operation: string,
  key: string | null,
  body: unknown
): Promise<{ status: number; json: T }> {
  const path = `/api/v1/${module}/${operation}`;
  const url = new URL(path, "http://localhost");
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json"
  };
  if (key) {
    headers.Authorization = `Bearer ${key}`;
  }
  let response: Response;
  try {
    response = await api({
      request: new Request(url, {
        method: "POST",
        headers,
        body: JSON.stringify(body)
      }),
      url,
      pattern: "/api/v1/$",
      params: { "*": `${module}/${operation}` },
      context: {} as Parameters<typeof api>[0]["context"]
    });
  } catch (thrown) {
    if (thrown instanceof Response) {
      response = thrown;
    } else {
      throw thrown;
    }
  }
  const text = await response.text();
  let parsed: unknown = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = text;
  }
  return { status: response.status, json: parsed as T };
}

function envelope<T extends Record<string, unknown>>(overrides: T) {
  return {
    sourceSystem: "sage50-us-2026",
    sourceCompanyId: "00142",
    snapshotId: "snap-2026-http",
    sourceRevision: "1",
    ...overrides
  };
}

/** Simulate a mapping correction between preview and commit without changing the set of IDs. */
async function exchangeSourceMappings(
  company: UnbookedCompany,
  source: { entityType: string; sourceSystem: string; sourceCompanyId: string }
) {
  await company.db.transaction().execute(async (tx) => {
    const relink = (from: string, to: string) =>
      tx
        .updateTable("externalIntegrationMapping")
        .set({ externalId: to, updatedBy: USER })
        .where("companyId", "=", company.companyId)
        .where(
          "integration",
          "=",
          migrationIntegrationKey(source.sourceSystem, source.sourceCompanyId)
        )
        .where("entityType", "=", source.entityType)
        .where("externalId", "=", from)
        .returning("id")
        .executeTakeFirstOrThrow();
    await relink("A", "temporary");
    await relink("B", "A");
    await relink("temporary", "B");
  });
}

function partiallyPaidInvoices(f: MigrationTestFixture, count: number) {
  return Array.from({ length: count }, (_, i) => ({
    externalId: `AR-${i}`,
    documentType: "Invoice" as const,
    documentNumber: `SI-MIG-${i}`,
    customerId: f.company.customerId,
    postingDate: f.dates.dMinus20,
    originalAmount: 1500,
    partialSettlements: Array.from({ length: 50 }, (_, j) => ({
      settlementDate: f.dates.dMinus10,
      amount: 10,
      paymentReference: `SI-MIG-${i}/${j}`
    }))
  }));
}

/** Save a balanced opening trial balance matching the supplied debit/credit lines. */
async function seedBalancedOpeningTrialBalance(
  company: UnbookedCompany,
  lines: { accountId: string; debit: number; credit: number }[]
) {
  const totalDebit = round(lines.reduce((s, l) => s + l.debit, 0));
  const totalCredit = round(lines.reduce((s, l) => s + l.credit, 0));
  const diff = round(totalDebit - totalCredit);
  const balancedLines = [...lines];
  if (Math.abs(diff) > 0.001) {
    balancedLines.push({
      accountId: company.account("retained-earnings"),
      debit: diff < 0 ? round(-diff) : 0,
      credit: diff > 0 ? round(diff) : 0
    });
  }
  await saveOpeningTrialBalance(company.db, {
    companyId: company.companyId,
    cutoverDate: company.cutoverDate,
    userId: USER,
    lines: balancedLines
  });
}

describe("HTTP /api/v1 bulk migration & sub-ledger APIs", () => {
  test("shared_importMasterDataBatch: HTTP auth, dry-run preview, atomic commit, idempotent retry, conflict & stale token", async ({
    db
  }) => {
    const f = await setupMigrationCompany(db);
    const fullKey = await mintApiKey(f.company, FULL_MIGRATION_GRANTS, "full");
    const viewOnlyKey = await mintApiKey(
      f.company,
      { "sales.customers": "View" },
      "view"
    );

    const payload = envelope({
      entityType: "customer",
      dryRun: true,
      rows: [
        {
          externalId: "CUST-001",
          sourceObjectType: "customer",
          data: { name: "Acme Aerospace", currencyCode: "USD" }
        },
        {
          externalId: "CUST-002",
          sourceObjectType: "customer",
          data: { name: "Beta Robotics", currencyCode: "EUR" }
        }
      ]
    });

    // Unauthenticated -> 401
    const unauth = await callV1(
      "shared",
      "importMasterDataBatch",
      null,
      payload
    );
    expect(unauth.status).toBe(401);

    // Insufficient grant -> 403
    const forbidden = await callV1(
      "shared",
      "importMasterDataBatch",
      viewOnlyKey,
      payload
    );
    expect(forbidden.status).toBe(403);

    // Side-effect-free dry-run preview
    const preview = await callV1(
      "shared",
      "importMasterDataBatch",
      fullKey,
      payload
    );
    expect(preview.status).toBe(200);
    expect(preview.json.status).toBe("preview");
    expect(preview.json.canCommit).toBe(true);
    expect(preview.json.confirmationToken).toMatch(
      /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/
    );
    expect(preview.json.summary.createCount).toBe(2);

    const countBeforeCommit = await f.company.db
      .selectFrom("customer")
      .select(sql<number>`count(*)::int`.as("count"))
      .where("companyId", "=", f.company.companyId)
      .where("name", "in", ["Acme Aerospace", "Beta Robotics"])
      .executeTakeFirstOrThrow();
    expect(Number(countBeforeCommit.count)).toBe(0);

    // Commit with confirmationToken
    const commit = await callV1("shared", "importMasterDataBatch", fullKey, {
      ...payload,
      dryRun: false,
      confirmationToken: preview.json.confirmationToken
    });
    expect(commit.status).toBe(200);
    expect(commit.json.status).toBe("applied");
    expect(commit.json.createdIds).toHaveLength(2);
    expect(commit.json.createdIds).toEqual(
      expect.arrayContaining([
        commit.json.entityIdByExternalId["CUST-001"],
        commit.json.entityIdByExternalId["CUST-002"]
      ])
    );

    // Identical retry -> unchanged, zero duplicates
    const retry = await callV1("shared", "importMasterDataBatch", fullKey, {
      ...payload,
      dryRun: false,
      confirmationToken: preview.json.confirmationToken
    });
    expect(retry.status).toBe(200);
    expect(retry.json.status).toBe("unchanged");
    expect(retry.json.createdIds).toHaveLength(0);
    expect(retry.json.skippedExternalIds).toEqual(["CUST-001", "CUST-002"]);

    // Mutated payload on same externalId + same revision -> 409 MigrationPayloadConflict
    const conflict = await callV1("shared", "importMasterDataBatch", fullKey, {
      ...payload,
      dryRun: false,
      rows: [
        {
          externalId: "CUST-001",
          sourceObjectType: "customer",
          data: { name: "Acme Aerospace RENAMED", currencyCode: "USD" }
        }
      ]
    });
    expect(conflict.status).toBe(409);
    expect(conflict.json.data?.code).toBe("MigrationPayloadConflict");

    // Stale confirmationToken: preview a 3rd customer, mutate DB before commit, then commit with old token
    const preview3 = await callV1(
      "shared",
      "importMasterDataBatch",
      fullKey,
      envelope({
        entityType: "customer",
        dryRun: true,
        rows: [
          {
            externalId: "CUST-003",
            sourceObjectType: "customer",
            data: { name: "Gamma Precision", currencyCode: "USD" }
          }
        ]
      })
    );
    expect(preview3.status).toBe(200);
    const preview3Token = preview3.json.confirmationToken as string;

    // Commit CUST-003 without the token so state advances
    const sideCommit = await callV1(
      "shared",
      "importMasterDataBatch",
      fullKey,
      envelope({
        entityType: "customer",
        dryRun: false,
        rows: [
          {
            externalId: "CUST-003",
            sourceObjectType: "customer",
            data: { name: "Gamma Precision", currencyCode: "USD" }
          },
          {
            externalId: "CUST-004",
            sourceObjectType: "customer",
            data: { name: "Delta Optics", currencyCode: "USD" }
          }
        ]
      })
    );
    expect(sideCommit.status).toBe(200);

    // Committing a different set using preview3Token -> 409 StaleConfirmation
    const stale = await callV1(
      "shared",
      "importMasterDataBatch",
      fullKey,
      envelope({
        entityType: "customer",
        dryRun: false,
        confirmationToken: preview3Token,
        rows: [
          {
            externalId: "CUST-005",
            sourceObjectType: "customer",
            data: { name: "Epsilon CNC", currencyCode: "USD" }
          }
        ]
      })
    );
    expect(stale.status).toBe(409);
    expect(stale.json.data?.code).toBe("StaleConfirmation");
  });

  test("invoicing_postPayment: pre-cutover backdated postingDate, backward-compatible omit, 2-line opening contract, and post-cutover refusal", async ({
    db
  }) => {
    const f = await setupMigrationCompany(db);
    const payOnlyKey = await mintApiKey(
      f.company,
      { "invoicing.payments": "Edit", "invoicing.salesInvoices": "Edit" },
      "pay-only"
    );
    const payAndJeKey = await mintApiKey(
      f.company,
      {
        "invoicing.payments": "Edit",
        "invoicing.salesInvoices": "Edit",
        "accounting.journalEntries": "Edit"
      },
      "pay-je"
    );

    // Stage an open pre-cutover AR invoice ($1,000 dated dMinus20) via HTTP
    const invRes = await callV1(
      "invoicing",
      "importOpenReceivables",
      payAndJeKey,
      envelope({
        dryRun: false,
        cutoverDate: f.dates.cutoverDate,
        rows: [
          {
            externalId: "AR-BP-1",
            documentType: "Invoice",
            documentNumber: "SI-BP-001",
            customerId: f.company.customerId,
            issueDate: f.dates.dMinus20,
            dueDate: f.dates.dMinus1,
            postingDate: f.dates.dMinus20,
            originalAmount: 1000,
            currencyCode: "USD",
            exchangeRate: 1
          }
        ]
      })
    );
    expect(invRes.status).toBe(200);
    const salesInvoiceId = invRes.json.entityIdByExternalId[
      "AR-BP-1"
    ] as string;

    // Seed two Draft payments: (1) partial settlement $400, (2) unapplied deposit $250
    const partialPaymentId = `${f.company.prefix}-pay-partial`;
    const unappliedPaymentId = `${f.company.prefix}-pay-unapplied`;
    await seedBatch({ db }, async (trx) => {
      await trx
        .insertInto("payment")
        .values([
          {
            id: partialPaymentId,
            paymentId: "PAY-BP-001",
            paymentType: "Receipt",
            customerId: f.company.customerId,
            paymentDate: f.dates.dMinus10,
            currencyCode: "USD",
            exchangeRate: 1,
            totalAmount: 400,
            bankAccount: f.company.account("bank"),
            status: "Draft",
            companyId: f.company.companyId,
            createdBy: USER
          },
          {
            id: unappliedPaymentId,
            paymentId: "PAY-BP-002",
            paymentType: "Receipt",
            customerId: f.company.customerId,
            paymentDate: f.dates.dMinus15,
            currencyCode: "USD",
            exchangeRate: 1,
            totalAmount: 250,
            bankAccount: f.company.account("bank"),
            status: "Draft",
            companyId: f.company.companyId,
            createdBy: USER
          }
        ])
        .execute();

      await trx
        .insertInto("invoiceSettlement")
        .values({
          paymentId: partialPaymentId,
          targetSalesInvoiceId: salesInvoiceId,
          appliedDate: f.dates.dMinus10,
          appliedAmount: 400,
          sourceAmount: 400,
          sourceExchangeRate: 1,
          targetExchangeRate: 1,
          discountAmount: 0,
          writeOffAmount: 0,
          fxGainLossAmount: 0,
          companyId: f.company.companyId,
          createdBy: USER
        })
        .execute();
    });

    // Backdated postingDate without accounting.journalEntries: Edit -> refused (403)
    const noJePerm = await callV1("invoicing", "postPayment", payOnlyKey, {
      paymentId: partialPaymentId,
      postingDate: f.dates.dMinus5
    });
    expect(noJePerm.status).toBe(403);

    // Backdated postingDate WITH accounting.journalEntries: Edit -> 200 Provisional on dMinus5
    const backdated = await callV1("invoicing", "postPayment", payAndJeKey, {
      paymentId: partialPaymentId,
      postingDate: f.dates.dMinus5
    });
    expect(backdated.status).toBe(200);

    const postedPartial = await db
      .selectFrom("payment")
      .innerJoin("journal", (j) =>
        j
          .onRef("journal.id", "=", "payment.journalId")
          .onRef("journal.companyId", "=", "payment.companyId")
      )
      .select([
        "payment.status",
        "payment.postingDate",
        "journal.status as journalStatus",
        "journal.postingDate as journalPostingDate"
      ])
      .where("payment.id", "=", partialPaymentId)
      .where("payment.companyId", "=", f.company.companyId)
      .executeTakeFirstOrThrow();
    expect(postedPartial).toEqual({
      status: "Posted",
      postingDate: f.dates.dMinus5,
      journalStatus: "Provisional",
      journalPostingDate: f.dates.dMinus5
    });

    // Omitting postingDate works with invoicing.payments: Edit alone (backward compatibility)
    const omitted = await callV1("invoicing", "postPayment", payOnlyKey, {
      paymentId: unappliedPaymentId
    });
    expect(omitted.status).toBe(200);
    const postedUnapplied = await db
      .selectFrom("payment")
      .select(["status", "postingDate"])
      .where("id", "=", unappliedPaymentId)
      .where("companyId", "=", f.company.companyId)
      .executeTakeFirstOrThrow();
    expect(postedUnapplied).toEqual({
      status: "Posted",
      postingDate: f.dates.dMinus15
    });

    // Verify open-items.ts emits exact 2-line opening contract for partially settled invoice + unapplied credit
    const openItems = await getCutoverOpenItems(db, {
      companyId: f.company.companyId,
      cutoverDate: f.dates.cutoverDate
    });
    const invoiceItem = openItems.find(
      (item) => item.documentId === salesInvoiceId
    );
    expect(invoiceItem).toMatchObject({
      openItemType: "Receivable",
      originalAmount: 1000,
      settledBeforeCutover: 400
    });
    const unappliedItem = openItems.find(
      (item) => item.documentId === unappliedPaymentId
    );
    expect(unappliedItem).toMatchObject({
      openItemType: "Unapplied Credit",
      originalAmount: -250,
      settledBeforeCutover: 0
    });

    const openingLines = buildOpeningJournalLines(
      openItems,
      [],
      new Set(openItems.map((i) => i.accountId)),
      {
        accountId: f.company.account("migration-clearing"),
        accountClass: "Equity"
      }
    );
    const invOpeningLines = openingLines.filter(
      (l) => l.documentId === salesInvoiceId
    );
    expect(invOpeningLines).toHaveLength(2);
    expect(invOpeningLines.map((l) => l.amount).sort((a, b) => a - b)).toEqual([
      -400, 1000
    ]);

    // Activate accounting cutover (net AR open = 1000 - 400 - 250 = 350)
    await seedBalancedOpeningTrialBalance(f.company, [
      { accountId: f.company.account("receivables"), debit: 350, credit: 0 }
    ]);
    unwrap(
      await invokePosting(
        handlesOf(f.company.ctx),
        "activate-accounting",
        {
          type: "activate",
          cutoverDate: f.dates.cutoverDate,
          confirmation: f.company.companyName
        },
        activateAccounting
      )
    );

    // Post-cutover: postPayment with postingDate MUST refuse; without postingDate succeeds
    const postCutoverPayId = `${f.company.prefix}-pay-post`;
    await seedBatch({ db }, (trx) =>
      trx
        .insertInto("payment")
        .values({
          id: postCutoverPayId,
          paymentId: "PAY-POST-001",
          paymentType: "Receipt",
          customerId: f.company.customerId,
          paymentDate: f.dates.cutoverDate,
          currencyCode: "USD",
          exchangeRate: 1,
          totalAmount: 100,
          bankAccount: f.company.account("bank"),
          status: "Draft",
          companyId: f.company.companyId,
          createdBy: USER
        })
        .execute()
    );

    const refusedAfterCutover = await callV1(
      "invoicing",
      "postPayment",
      payAndJeKey,
      {
        paymentId: postCutoverPayId,
        postingDate: f.dates.dMinus1
      }
    );
    expect(refusedAfterCutover.status).toBe(400);
    expect(refusedAfterCutover.json.message).toMatch(
      /posts on its payment date/
    );

    const okAfterCutover = await callV1(
      "invoicing",
      "postPayment",
      payAndJeKey,
      { paymentId: postCutoverPayId }
    );
    expect(okAfterCutover.status).toBe(200);
  });

  test.for(["customer", "supplier"] as const)(
    "invoice Edit alone can import a %s invoice but cannot post cash, settlements or memos",
    async (party, { db }) => {
      const f = await setupMigrationCompany(db);
      const isAR = party === "customer";
      const operation = isAR ? "importOpenReceivables" : "importOpenPayables";
      const key = await mintApiKey(
        f.company,
        {
          [isAR ? "invoicing.salesInvoices" : "invoicing.purchaseInvoices"]:
            "Edit",
          [isAR ? "invoicing.supplierCredits" : "invoicing.creditMemos"]: "Edit"
        },
        "invoices-only"
      );
      const invoice = {
        externalId: "opening-invoice",
        documentType: "Invoice",
        [`${party}Id`]: isAR ? f.company.customerId : f.company.supplierId,
        postingDate: f.dates.dMinus10,
        originalAmount: 100
      };
      const blocked = [
        { documentType: "Unapplied Payment" },
        { documentType: isAR ? "Customer Deposit" : "Supplier Prepayment" },
        { documentType: "Credit Memo" },
        { documentType: "Debit Memo" },
        {
          partialSettlements: [{ settlementDate: f.dates.dMinus5, amount: 20 }]
        }
      ];
      for (const [index, row] of blocked.entries()) {
        const rows = [
          invoice,
          { ...invoice, externalId: `blocked-${index}`, ...row }
        ];
        for (const dryRun of [true, false]) {
          const result = await callV1(
            "invoicing",
            operation,
            key,
            envelope({ dryRun, rows })
          );
          expect(result.status).toBe(403);
        }
      }
      const plain = await callV1(
        "invoicing",
        operation,
        key,
        envelope({ dryRun: false, rows: [invoice] })
      );
      expect(plain.json.createdIds).toHaveLength(1);
    }
  );

  test.for(["customer", "supplier"] as const)(
    "an ambiguous %s external ID requires a direct Carbon ID before importing debt",
    async (entityType, { db }) => {
      const f = await setupMigrationCompany(db);
      const key = await mintApiKey(
        f.company,
        FULL_MIGRATION_GRANTS,
        "ambiguous"
      );
      const parties = await callV1(
        "shared",
        "importMasterDataBatch",
        key,
        envelope({
          entityType,
          dryRun: false,
          rows: ["North", "South"].map((crosswalkKey) => ({
            externalId: "001",
            allowDuplicateExternalId: true,
            crosswalkKey,
            data: { name: `Acme ${crosswalkKey}` }
          }))
        })
      );
      expect(parties.json.createdIds).toHaveLength(2);
      const send = (dryRun: boolean, id?: string) =>
        callV1(
          "invoicing",
          entityType === "customer"
            ? "importOpenReceivables"
            : "importOpenPayables",
          key,
          envelope({
            dryRun,
            rows: [
              {
                externalId: "invoice-1",
                documentType: "Invoice",
                postingDate: f.dates.dMinus10,
                originalAmount: 125,
                [`${entityType}ExternalId`]: "001",
                [`${entityType}Id`]: id
              }
            ]
          })
        );
      expect((await send(true)).json).toMatchObject({
        canCommit: false,
        confirmationToken: null,
        errors: [{ code: "MigrationDependencyMissing" }]
      });
      expect((await send(false)).status).toBe(400);
      const id = parties.json.createdIds[1];
      expect((await send(false, id)).json.status).toBe("applied");
      const posted =
        entityType === "customer"
          ? await db
              .selectFrom("salesInvoice")
              .select("customerId as partyId")
              .where("companyId", "=", f.company.companyId)
              .execute()
          : await db
              .selectFrom("purchaseInvoice")
              .select("supplierId as partyId")
              .where("companyId", "=", f.company.companyId)
              .execute();
      expect(posted).toEqual([{ partyId: id }]);
    }
  );

  test.for(["customer", "supplier"] as const)(
    "swapping two %s mappings expires the confirmed invoice assignments",
    async (entityType, { db }) => {
      const f = await setupMigrationCompany(db);
      const key = await mintApiKey(
        f.company,
        FULL_MIGRATION_GRANTS,
        "reassigned"
      );
      const source = envelope({
        entityType,
        dryRun: false,
        rows: ["A", "B"].map((externalId) => ({
          externalId,
          data: { name: `Trading ${externalId}` }
        }))
      });
      const created = await callV1(
        "shared",
        "importMasterDataBatch",
        key,
        source
      );
      expect(created.json.createdIds).toHaveLength(2);
      const operation =
        entityType === "customer"
          ? "importOpenReceivables"
          : "importOpenPayables";
      const input = envelope({
        rows: source.rows.map(({ externalId }, i) => ({
          externalId: `invoice-${externalId}`,
          documentNumber: `D-${externalId}`,
          documentType: "Invoice",
          postingDate: f.dates.dMinus10,
          originalAmount: i === 0 ? 100 : 600,
          [`${entityType}ExternalId`]: externalId
        }))
      });
      const preview = await callV1("invoicing", operation, key, {
        ...input,
        dryRun: true
      });
      expect(preview.json.projectedTotals.toCreate).toBe(2);
      expect(preview.json.confirmationToken).toMatch(
        /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/
      );
      await exchangeSourceMappings(f.company, source);
      const stale = await callV1("invoicing", operation, key, {
        ...input,
        dryRun: false,
        confirmationToken: preview.json.confirmationToken
      });
      expect(stale.status).toBe(409);
      expect(stale.json.data?.code).toBe("StaleConfirmation");
      const invoices = await db
        .selectFrom(
          entityType === "customer" ? "salesInvoice" : "purchaseInvoice"
        )
        .select("id")
        .where("companyId", "=", f.company.companyId)
        .execute();
      expect(invoices).toEqual([]);
    }
  );

  test("swapping sales and discount accounts expires a confirmed opening invoice", async ({
    db
  }) => {
    const f = await setupMigrationCompany(db);
    const { customerId, companyId, account } = f.company;
    const key = await mintApiKey(
      f.company,
      FULL_MIGRATION_GRANTS,
      "account-swap"
    );
    const accounts = (reversed: boolean) =>
      db
        .updateTable("accountDefault")
        .set({
          salesAccount: account(reversed ? "shipping-revenue" : "sales"),
          customerPaymentDiscountAccount: account(
            reversed ? "sales" : "shipping-revenue"
          ),
          updatedBy: USER
        })
        .where("companyId", "=", companyId)
        .executeTakeFirstOrThrow();
    await accounts(false);
    const input = envelope({
      rows: [
        {
          externalId: "invoice",
          documentType: "Invoice",
          customerId,
          postingDate: f.dates.dMinus10,
          originalAmount: 125
        }
      ]
    });
    const preview = await callV1("invoicing", "importOpenReceivables", key, {
      ...input,
      dryRun: true
    });
    expect(preview.json.projectedTotals.toCreate).toBe(1);
    expect(preview.json.confirmationToken).toMatch(
      /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/
    );
    await accounts(true);
    const stale = await callV1("invoicing", "importOpenReceivables", key, {
      ...input,
      dryRun: false,
      confirmationToken: preview.json.confirmationToken
    });
    expect(stale.status).toBe(409);
    expect(stale.json.data?.code).toBe("StaleConfirmation");
  });

  test.for([
    {
      module: "inventory",
      operation: "importOpeningLayers",
      entityType: "location"
    },
    {
      module: "production",
      operation: "importOpeningWipJobs",
      entityType: "location"
    },
    {
      module: "purchasing",
      operation: "importOpeningPurchaseReceipts",
      entityType: "location"
    },
    {
      module: "purchasing",
      operation: "importOpeningPurchaseReceipts",
      entityType: "item"
    }
  ])(
    "swapping $entityType mappings invalidates the $operation preview",
    async ({ module, operation, entityType }, { db }) => {
      const f = await setupMigrationCompany(db);
      const key = await mintApiKey(
        f.company,
        FULL_MIGRATION_GRANTS,
        "opening-swap"
      );
      const source = envelope({
        entityType,
        dryRun: false,
        rows: ["A", "B"].map((externalId) => ({
          externalId,
          data:
            entityType === "item"
              ? {
                  name: `Part ${externalId}`,
                  readableId: `P-${externalId}`,
                  type: "Part"
                }
              : { name: `Site ${externalId}` }
        }))
      });
      const created = await callV1(
        "shared",
        "importMasterDataBatch",
        key,
        source
      );
      expect(created.json).toMatchObject({
        status: "applied",
        summary: { createCount: 2 }
      });
      const receipt = {
        supplierId: f.company.supplierId,
        orderDate: f.dates.dMinus15,
        receiptDate: f.dates.dMinus5,
        createInventoryLayers: false
      };
      const line = (quantity: number) => ({
        orderQuantity: quantity,
        receivedQuantity: quantity,
        unitCost: 100
      });
      const rows =
        entityType === "item"
          ? [
              {
                ...receipt,
                externalId: "goods",
                locationId: f.company.locationId,
                lines: source.rows.map(({ externalId }, i) => ({
                  ...line(i === 0 ? 1 : 12),
                  itemExternalId: externalId
                }))
              }
            ]
          : source.rows.map(({ externalId }, i) => {
              const base = {
                externalId: `balance-${externalId}`,
                locationExternalId: externalId
              };
              const quantity = i === 0 ? 1 : 12;
              if (module === "purchasing")
                return {
                  ...base,
                  ...receipt,
                  lines: [{ ...line(quantity), itemId: f.items.fifoPartId }]
                };
              const postingDate = f.dates.dMinus5;
              if (module === "production")
                return {
                  ...base,
                  postingDate,
                  itemId: f.items.makePartId,
                  status: "In Progress",
                  startedDate: f.dates.dMinus10,
                  quantityOrdered: quantity,
                  wipBalance: 100 * quantity
                };
              return {
                ...base,
                postingDate,
                itemId: f.items.fifoPartId,
                quantity,
                unitCost: 100
              };
            });
      const input = envelope({ cutoverDate: f.dates.cutoverDate, rows });
      const preview = await callV1(module, operation, key, {
        ...input,
        dryRun: true
      });
      expect(preview.json).toMatchObject({
        status: "preview",
        canCommit: true,
        confirmationToken: expect.any(String)
      });
      await exchangeSourceMappings(f.company, source);
      const stale = await callV1(module, operation, key, {
        ...input,
        dryRun: false,
        confirmationToken: preview.json.confirmationToken
      });
      expect(stale).toMatchObject({
        status: 409,
        json: { data: { code: "StaleConfirmation" } }
      });
      const written = await db
        .selectFrom("externalIntegrationMapping")
        .select("entityType")
        .where("companyId", "=", f.company.companyId)
        .where(
          "externalId",
          "in",
          rows.map((row) => row.externalId)
        )
        .execute();
      expect(written).toEqual([]);
    }
  );

  test("stock, WIP and receipt previews reject an item ID that maps to two parts", async ({
    db
  }) => {
    const f = await setupMigrationCompany(db);
    const key = await mintApiKey(f.company, FULL_MIGRATION_GRANTS, "stock-ids");
    const itemExternalId = "split-part";
    const parts = await callV1(
      "shared",
      "importMasterDataBatch",
      key,
      envelope({
        dryRun: false,
        entityType: "item",
        rows: ["North", "South"].map((crosswalkKey) => ({
          externalId: itemExternalId,
          crosswalkKey,
          allowDuplicateExternalId: true,
          data: { readableId: crosswalkKey, name: crosswalkKey, type: "Part" }
        }))
      })
    );
    expect(parts.json.createdIds).toHaveLength(2);
    const base = { externalId: "balance", locationId: f.company.locationId };
    const balance = { ...base, itemExternalId, postingDate: f.dates.dMinus10 };
    const preview = (module: string, operation: string, row: unknown) =>
      callV1(module, operation, key, envelope({ dryRun: true, rows: [row] }));
    const previews = await Promise.all([
      preview("inventory", "importOpeningLayers", {
        ...balance,
        quantity: 1,
        unitCost: 100
      }),
      preview("production", "importOpeningWipJobs", {
        ...balance,
        quantityOrdered: 1,
        wipBalance: 100
      }),
      preview("purchasing", "importOpeningPurchaseReceipts", {
        ...base,
        receiptDate: f.dates.dMinus10,
        supplierId: f.company.supplierId,
        lines: [
          {
            itemExternalId,
            orderQuantity: 1,
            receivedQuantity: 1,
            unitCost: 100
          }
        ]
      })
    ]);
    for (const result of previews)
      expect(result.json).toMatchObject({
        canCommit: false,
        confirmationToken: null,
        errors: [{ code: "MigrationDependencyMissing" }]
      });
  });

  test.for([
    ["Credit Memo", "Debit Memo"],
    ["Unapplied Payment", "Customer Deposit"]
  ])(
    "opening %s and %s cannot reuse the same document number",
    async (types, { db }) => {
      const f = await setupMigrationCompany(db);
      const key = await mintApiKey(
        f.company,
        FULL_MIGRATION_GRANTS,
        "duplicate"
      );
      const payload = envelope({
        dryRun: true,
        rows: types.map((documentType, i) => ({
          externalId: `doc-${i}`,
          documentType,
          documentNumber: "REF-1",
          customerId: f.company.customerId,
          postingDate: f.dates.dMinus10,
          originalAmount: 125
        }))
      });
      const preview = await callV1(
        "invoicing",
        "importOpenReceivables",
        key,
        payload
      );
      expect(preview.json).toMatchObject({
        canCommit: false,
        confirmationToken: null,
        errors: [{ index: 1, code: "MigrationBatchInvalid" }]
      });
      const commit = await callV1("invoicing", "importOpenReceivables", key, {
        ...payload,
        dryRun: false
      });
      expect(commit.json.data.code).toBe("MigrationBatchInvalid");
    }
  );

  test("invoicing_importOpenReceivables & importOpenPayables: aging, multi-currency, unapplied cash, deposits, 2-line partial settlements, replay, conflict & cutover refusal", async ({
    db
  }) => {
    const f = await setupMigrationCompany(db);
    const key = await mintApiKey(f.company, FULL_MIGRATION_GRANTS, "ar-ap");

    const arPayload = envelope({
      dryRun: true,
      cutoverDate: f.dates.cutoverDate,
      rows: [
        {
          externalId: "AR-INV-USD",
          documentType: "Invoice",
          documentNumber: "SI-OPEN-001",
          customerId: f.company.customerId,
          issueDate: f.dates.dMinus20,
          dueDate: f.dates.dMinus5,
          postingDate: f.dates.dMinus20,
          originalAmount: 1500,
          currencyCode: "USD",
          exchangeRate: 1,
          partialSettlements: [
            {
              settlementDate: f.dates.dMinus10,
              amount: 500,
              paymentReference: "CHK-1001"
            }
          ]
        },
        {
          externalId: "AR-INV-EUR",
          documentType: "Invoice",
          documentNumber: "SI-OPEN-002",
          customerId: f.customer2Id,
          issueDate: f.dates.dMinus15,
          dueDate: f.dates.dMinus1,
          postingDate: f.dates.dMinus15,
          originalAmount: 800,
          currencyCode: "EUR",
          exchangeRate: 0.8,
          partialSettlements: [
            {
              settlementDate: f.dates.dMinus5,
              amount: 200,
              paymentReference: "WIRE-EUR-1"
            }
          ]
        },
        {
          externalId: "AR-CM-1",
          documentType: "Credit Memo",
          documentNumber: "CM-OPEN-001",
          customerId: f.company.customerId,
          issueDate: f.dates.dMinus10,
          postingDate: f.dates.dMinus10,
          originalAmount: 150,
          currencyCode: "USD",
          exchangeRate: 1
        },
        {
          externalId: "AR-DM-1",
          documentType: "Debit Memo",
          documentNumber: "DM-OPEN-001",
          customerId: f.customer2Id,
          issueDate: f.dates.dMinus5,
          postingDate: f.dates.dMinus5,
          originalAmount: 75,
          currencyCode: "USD",
          exchangeRate: 1
        },
        {
          externalId: "AR-UNAPPLIED-1",
          documentType: "Unapplied Payment",
          documentNumber: "PAY-AR-UNAPP-1",
          customerId: f.company.customerId,
          issueDate: f.dates.dMinus15,
          postingDate: f.dates.dMinus15,
          originalAmount: 300,
          currencyCode: "USD",
          exchangeRate: 1
        },
        {
          externalId: "AR-DEPOSIT-1",
          documentType: "Customer Deposit",
          documentNumber: "PAY-AR-DEP-1",
          customerId: f.customer2Id,
          issueDate: f.dates.dMinus10,
          postingDate: f.dates.dMinus10,
          originalAmount: 400,
          currencyCode: "USD",
          exchangeRate: 1
        }
      ]
    });

    // AR dryRun preview: zero DB side effects
    const arPreview = await callV1(
      "invoicing",
      "importOpenReceivables",
      key,
      arPayload
    );
    expect(arPreview.status).toBe(200);
    expect(arPreview.json.status).toBe("preview");
    expect(arPreview.json.canCommit).toBe(true);
    expect(arPreview.json.confirmationToken).toMatch(
      /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/
    );
    expect(arPreview.json.projectedTotals.toCreate).toBe(6);

    const invoicesBeforeAr = await db
      .selectFrom("salesInvoice")
      .select(sql<number>`count(*)::int`.as("count"))
      .where("companyId", "=", f.company.companyId)
      .executeTakeFirstOrThrow();
    expect(Number(invoicesBeforeAr.count)).toBe(0);

    // Commit AR
    const arCommit = await callV1("invoicing", "importOpenReceivables", key, {
      ...arPayload,
      dryRun: false,
      confirmationToken: arPreview.json.confirmationToken
    });
    expect(arCommit.status).toBe(200);
    expect(arCommit.json.status).toBe("applied");
    expect(arCommit.json.createdIds).toHaveLength(6);
    expect(arCommit.json.settlementPaymentIds).toHaveLength(2);

    // Verify every imported AR invoice minted a real opportunityId
    const usdInvId = arCommit.json.entityIdByExternalId["AR-INV-USD"] as string;
    const eurInvId = arCommit.json.entityIdByExternalId["AR-INV-EUR"] as string;
    const invOpps = await db
      .selectFrom("salesInvoice as si")
      .innerJoin("opportunity as o", (j) =>
        j
          .onRef("o.id", "=", "si.opportunityId")
          .onRef("o.companyId", "=", "si.companyId")
      )
      .select(["si.id", "si.opportunityId"])
      .where("si.companyId", "=", f.company.companyId)
      .where("si.id", "in", [usdInvId, eurInvId])
      .execute();
    expect(invOpps).toHaveLength(2);

    // Commit AP batch (preview + commit)
    const apPayload = envelope({
      dryRun: true,
      cutoverDate: f.dates.cutoverDate,
      rows: [
        {
          externalId: "AP-INV-USD",
          documentType: "Invoice",
          documentNumber: "PI-OPEN-001",
          supplierId: f.company.supplierId,
          issueDate: f.dates.dMinus20,
          dueDate: f.dates.dMinus5,
          postingDate: f.dates.dMinus20,
          originalAmount: 2000,
          currencyCode: "USD",
          exchangeRate: 1,
          partialSettlements: [
            {
              settlementDate: f.dates.dMinus10,
              amount: 600,
              paymentReference: "ACH-2001"
            }
          ]
        },
        {
          externalId: "AP-INV-EUR",
          documentType: "Invoice",
          documentNumber: "PI-OPEN-002",
          supplierId: f.supplier2Id,
          issueDate: f.dates.dMinus15,
          dueDate: f.dates.dMinus1,
          postingDate: f.dates.dMinus15,
          originalAmount: 400,
          currencyCode: "EUR",
          exchangeRate: 0.8
        },
        {
          externalId: "AP-CM-1",
          documentType: "Credit Memo",
          documentNumber: "CM-AP-001",
          supplierId: f.company.supplierId,
          issueDate: f.dates.dMinus10,
          postingDate: f.dates.dMinus10,
          originalAmount: 120,
          currencyCode: "USD",
          exchangeRate: 1
        },
        {
          externalId: "AP-DM-1",
          documentType: "Debit Memo",
          documentNumber: "DM-AP-001",
          supplierId: f.supplier2Id,
          issueDate: f.dates.dMinus5,
          postingDate: f.dates.dMinus5,
          originalAmount: 80,
          currencyCode: "USD",
          exchangeRate: 1
        },
        {
          externalId: "AP-UNAPPLIED-1",
          documentType: "Unapplied Payment",
          documentNumber: "PAY-AP-UNAPP-1",
          supplierId: f.company.supplierId,
          issueDate: f.dates.dMinus15,
          postingDate: f.dates.dMinus15,
          originalAmount: 250,
          currencyCode: "USD",
          exchangeRate: 1
        },
        {
          externalId: "AP-PREPAY-1",
          documentType: "Supplier Prepayment",
          documentNumber: "PAY-AP-PREP-1",
          supplierId: f.supplier2Id,
          issueDate: f.dates.dMinus10,
          postingDate: f.dates.dMinus10,
          originalAmount: 350,
          currencyCode: "USD",
          exchangeRate: 1
        }
      ]
    });

    const apPreview = await callV1(
      "invoicing",
      "importOpenPayables",
      key,
      apPayload
    );
    expect(apPreview.status).toBe(200);
    expect(apPreview.json.status).toBe("preview");
    expect(apPreview.json.canCommit).toBe(true);

    const apCommit = await callV1("invoicing", "importOpenPayables", key, {
      ...apPayload,
      dryRun: false,
      confirmationToken: apPreview.json.confirmationToken
    });
    expect(apCommit.status).toBe(200);
    expect(apCommit.json.status).toBe("applied");
    expect(apCommit.json.createdIds).toHaveLength(6);
    expect(apCommit.json.settlementPaymentIds).toHaveLength(1);

    // Exact AR aging by party/document/currency/dueDate
    const arAging = await sql<{
      customerId: string;
      documentNumber: string;
      documentType: string;
      currencyCode: string;
      dateDue: string | null;
      openInCurrency: string;
      openInBase: string;
    }>`
      SELECT "customerId", "documentNumber", "documentType", "currencyCode",
             "dateDue"::text AS "dateDue",
             "openInCurrency"::text AS "openInCurrency",
             "openInBase"::text AS "openInBase"
      FROM get_ar_open_by_customer(${f.company.companyId}, ${f.dates.dMinus1}::date)
    `.execute(db);
    const arByDoc = new Map(arAging.rows.map((r) => [r.documentNumber, r]));
    expect(Number(arByDoc.get("SI-OPEN-001")?.openInCurrency)).toBe(1000);
    expect(Number(arByDoc.get("SI-OPEN-001")?.openInBase)).toBe(1000);
    expect(arByDoc.get("SI-OPEN-001")?.dateDue).toBe(f.dates.dMinus5);
    expect(arByDoc.get("SI-OPEN-002")?.currencyCode).toBe("EUR");
    expect(Number(arByDoc.get("SI-OPEN-002")?.openInCurrency)).toBe(600);
    expect(Number(arByDoc.get("SI-OPEN-002")?.openInBase)).toBe(750);
    expect(Number(arByDoc.get("CM-OPEN-001")?.openInBase)).toBe(-150);
    expect(Number(arByDoc.get("DM-OPEN-001")?.openInBase)).toBe(75);

    // Exact AP aging by party/document/currency/dueDate
    const apAging = await sql<{
      supplierId: string;
      documentNumber: string;
      documentType: string;
      currencyCode: string;
      dateDue: string | null;
      openInCurrency: string;
      openInBase: string;
    }>`
      SELECT "supplierId", "documentNumber", "documentType", "currencyCode",
             "dateDue"::text AS "dateDue",
             "openInCurrency"::text AS "openInCurrency",
             "openInBase"::text AS "openInBase"
      FROM get_ap_open_by_supplier(${f.company.companyId}, ${f.dates.dMinus1}::date)
    `.execute(db);
    const apByDoc = new Map(apAging.rows.map((r) => [r.documentNumber, r]));
    expect(Number(apByDoc.get("PI-OPEN-001")?.openInCurrency)).toBe(1400);
    expect(Number(apByDoc.get("PI-OPEN-001")?.openInBase)).toBe(1400);
    expect(apByDoc.get("PI-OPEN-002")?.currencyCode).toBe("EUR");
    expect(Number(apByDoc.get("PI-OPEN-002")?.openInCurrency)).toBe(400);
    expect(Number(apByDoc.get("PI-OPEN-002")?.openInBase)).toBe(500);
    expect(Number(apByDoc.get("CM-AP-001")?.openInBase)).toBe(120);
    expect(Number(apByDoc.get("DM-AP-001")?.openInBase)).toBe(-80);

    // Verify open-items.ts 2-line opening contract for partially settled invoices + deposits/unapplied cash
    const openItems = await getCutoverOpenItems(db, {
      companyId: f.company.companyId,
      cutoverDate: f.dates.cutoverDate
    });
    const openingLines = buildOpeningJournalLines(
      openItems,
      [],
      new Set(openItems.map((i) => i.accountId)),
      {
        accountId: f.company.account("migration-clearing"),
        accountClass: "Equity"
      }
    );
    const apUsdId = apCommit.json.entityIdByExternalId["AP-INV-USD"] as string;
    const arDepositId = arCommit.json.entityIdByExternalId[
      "AR-DEPOSIT-1"
    ] as string;
    const apPrepayId = apCommit.json.entityIdByExternalId[
      "AP-PREPAY-1"
    ] as string;

    expect(
      openingLines
        .filter((l) => l.documentId === usdInvId)
        .map((l) => l.amount)
        .sort((a, b) => a - b)
    ).toEqual([-500, 1500]);
    expect(
      openingLines
        .filter((l) => l.documentId === eurInvId)
        .map((l) => l.amount)
        .sort((a, b) => a - b)
    ).toEqual([-250, 1000]);
    expect(
      openingLines
        .filter((l) => l.documentId === apUsdId)
        .map((l) => l.amount)
        .sort((a, b) => a - b)
    ).toEqual([-600, 2000]);
    expect(openItems.find((i) => i.documentId === arDepositId)).toMatchObject({
      openItemType: "Customer Deposit",
      accountId: f.accounts.customerDeposits,
      originalAmount: 400
    });
    expect(openItems.find((i) => i.documentId === apPrepayId)).toMatchObject({
      openItemType: "Supplier Prepayment",
      accountId: f.accounts.supplierPrepayments,
      originalAmount: 350
    });

    // Idempotent retry -> unchanged, zero duplicates
    const arRetry = await callV1("invoicing", "importOpenReceivables", key, {
      ...arPayload,
      dryRun: false
    });
    expect(arRetry.status).toBe(200);
    expect(arRetry.json.status).toBe("unchanged");
    expect(arRetry.json.createdIds).toHaveLength(0);

    const apRetry = await callV1("invoicing", "importOpenPayables", key, {
      ...apPayload,
      dryRun: false
    });
    expect(apRetry.status).toBe(200);
    expect(apRetry.json.status).toBe("unchanged");
    expect(apRetry.json.createdIds).toHaveLength(0);

    // Payload conflict -> 409
    const arConflict = await callV1("invoicing", "importOpenReceivables", key, {
      ...arPayload,
      dryRun: false,
      rows: [
        {
          ...arPayload.rows[0],
          originalAmount: 1999
        }
      ]
    });
    expect(arConflict.status).toBe(409);
    expect(arConflict.json.data?.code).toBe("MigrationPayloadConflict");

    const apConflict = await callV1("invoicing", "importOpenPayables", key, {
      ...apPayload,
      dryRun: false,
      rows: [
        {
          ...apPayload.rows[0],
          originalAmount: 2999
        }
      ]
    });
    expect(apConflict.status).toBe(409);
    expect(apConflict.json.data?.code).toBe("MigrationPayloadConflict");

    // Activate cutover and confirm both sub-ledger loaders refuse with AlreadyActivated (422)
    // Net AR = 1000 + 750 - 150 + 75 - 300 = 1375; Customer Deposits = 400 (Cr)
    // Net AP = 1400 + 500 + 120 - 80 - 250 = 1690 (Cr); Supplier Prepayments = 350 (Dr)
    await seedBalancedOpeningTrialBalance(f.company, [
      { accountId: f.company.account("receivables"), debit: 1375, credit: 0 },
      { accountId: f.accounts.supplierPrepayments, debit: 350, credit: 0 },
      { accountId: f.company.account("payables"), debit: 0, credit: 1690 },
      { accountId: f.accounts.customerDeposits, debit: 0, credit: 400 }
    ]);
    unwrap(
      await invokePosting(
        handlesOf(f.company.ctx),
        "activate-accounting",
        {
          type: "activate",
          cutoverDate: f.dates.cutoverDate,
          confirmation: f.company.companyName
        },
        activateAccounting
      )
    );

    const arAfter = await callV1("invoicing", "importOpenReceivables", key, {
      ...arPayload,
      dryRun: false,
      rows: [
        {
          externalId: "AR-LATE",
          documentType: "Invoice",
          customerId: f.company.customerId,
          postingDate: f.dates.dMinus1,
          originalAmount: 100
        }
      ]
    });
    expect(arAfter.status).toBe(422);
    expect(arAfter.json.data?.code).toBe("AlreadyActivated");

    const apAfter = await callV1("invoicing", "importOpenPayables", key, {
      ...apPayload,
      dryRun: false,
      rows: [
        {
          externalId: "AP-LATE",
          documentType: "Invoice",
          supplierId: f.company.supplierId,
          postingDate: f.dates.dMinus1,
          originalAmount: 100
        }
      ]
    });
    expect(apAfter.status).toBe(422);
    expect(apAfter.json.data?.code).toBe("AlreadyActivated");
  });

  test("100 invoices with 50 payments each keep the right settlements and open balances after replay", async ({
    db
  }) => {
    const f = await setupMigrationCompany(db);
    const { companyId } = f.company;
    const key = await mintApiKey(f.company, FULL_MIGRATION_GRANTS, "bulk-ar");
    const payload = envelope({
      dryRun: true,
      cutoverDate: f.dates.cutoverDate,
      rows: partiallyPaidInvoices(f, 100)
    });
    const preview = await callV1(
      "invoicing",
      "importOpenReceivables",
      key,
      payload
    );
    // Each $1,500 invoice has $500 applied and $1,000 still due.
    expect(preview.json).toMatchObject({
      canCommit: true,
      projectedTotals: {
        totalOriginalBase: 150000,
        totalSettledBase: 50000,
        totalOpenBase: 100000
      }
    });
    const commit = {
      ...payload,
      dryRun: false,
      confirmationToken: preview.json.confirmationToken
    };
    const applied = await callV1(
      "invoicing",
      "importOpenReceivables",
      key,
      commit
    );
    expect(applied.status).toBe(200);
    expect(applied.json.createdIds).toHaveLength(100);
    expect(new Set(applied.json.settlementPaymentIds).size).toBe(5000);
    const retry = await callV1(
      "invoicing",
      "importOpenReceivables",
      key,
      commit
    );
    expect(retry.json).toMatchObject({
      status: "unchanged",
      createdIds: [],
      settlementPaymentIds: []
    });

    const [invoices, payments, settlements, lines] = await Promise.all([
      db
        .selectFrom("salesInvoice")
        .select(["id", "invoiceId"])
        .where("companyId", "=", companyId)
        .execute(),
      db
        .selectFrom("payment")
        .select(["id", "reference", "journalId"])
        .where("companyId", "=", companyId)
        .execute(),
      db
        .selectFrom("invoiceSettlement")
        .select(["paymentId", "targetSalesInvoiceId"])
        .where("companyId", "=", companyId)
        .execute(),
      db
        .selectFrom("journalLine")
        .select(["documentId", "journalId"])
        .where("companyId", "=", companyId)
        .where("documentType", "=", "Payment")
        .execute()
    ]);
    expect(invoices).toHaveLength(100);
    expect(payments).toHaveLength(5000);
    expect(settlements).toHaveLength(5000);
    expect(new Set(settlements.map((s) => s.paymentId)).size).toBe(5000);
    expect(lines).toHaveLength(10000);
    const paymentById = new Map(payments.map((p) => [p.id, p]));
    expect(new Set(payments.map((p) => p.journalId)).size).toBe(5000);
    expect(
      lines.every(
        (l) => paymentById.get(l.documentId!)?.journalId === l.journalId
      )
    ).toBe(true);
    const invoiceNumbers = new Map(invoices.map((i) => [i.id, i.invoiceId]));
    expect(
      settlements.every(
        (s) =>
          paymentById.get(s.paymentId!)?.reference?.split("/")[0] ===
          invoiceNumbers.get(s.targetSalesInvoiceId!)
      )
    ).toBe(true);
    const aging = await sql`
      SELECT count(*)::int AS invoices, SUM("openInBase")::int AS total, MIN("openInBase")::int AS minimum
      FROM get_ar_open_by_customer(${companyId}, ${f.dates.dMinus1}::date)
    `.execute(db);
    expect(aging.rows).toEqual([
      { invoices: 100, total: 100000, minimum: 1000 }
    ]);
  });

  test("a refused application near the end of the batch rolls back all earlier settlements and invoices", async ({
    db
  }) => {
    const f = await setupMigrationCompany(db);
    const { ctx, groupId, companyId } = f.company;
    const rows = partiallyPaidInvoices(f, 12);
    rows.at(-1)!.partialSettlements.at(-1)!.amount = 11;
    const result = await withRefusedWrites(
      db,
      "invoiceSettlement",
      sql`"companyId" = ${sql.lit(companyId)} AND "appliedAmount" = 11`,
      () =>
        importOpenReceivables(
          systemServiceOf(ctx, groupId),
          envelope({
            dryRun: false,
            cutoverDate: f.dates.cutoverDate,
            rows
          })
        )
    );
    expect(result).toBeRefused({
      cause: expect.objectContaining({ code: "44000" })
    });
    const counts = await sql`
      SELECT (SELECT count(*)::int FROM "salesInvoice" WHERE "companyId" = ${companyId}) AS invoices,
             (SELECT count(*)::int FROM payment WHERE "companyId" = ${companyId}) AS payments,
             (SELECT count(*)::int FROM "invoiceSettlement" WHERE "companyId" = ${companyId}) AS settlements,
             (SELECT count(*)::int FROM journal WHERE "companyId" = ${companyId}) AS journals
    `.execute(db);
    expect(counts.rows).toEqual([
      { invoices: 0, payments: 0, settlements: 0, journals: 0 }
    ]);
  });

  test("inventory_importOpeningLayers: FIFO/LIFO/serial/batch tiers, same-day chronology, dry-run/retry/conflict & post-cutover refusal", async ({
    db
  }) => {
    const f = await setupMigrationCompany(db);
    const key = await mintApiKey(f.company, FULL_MIGRATION_GRANTS, "inv");

    const payload = envelope({
      dryRun: true,
      cutoverDate: f.dates.cutoverDate,
      rows: [
        // FIFO same-day tie #1 ($10) before #2 ($15), then later day #3 ($20)
        {
          externalId: "LYR-FIFO-1",
          itemId: f.items.fifoPartId,
          locationId: f.company.locationId,
          storageUnitId: f.storageUnitId,
          postingDate: f.dates.dMinus20,
          quantity: 10,
          unitCost: 10
        },
        {
          externalId: "LYR-FIFO-2",
          itemId: f.items.fifoPartId,
          locationId: f.company.locationId,
          storageUnitId: f.storageUnitId,
          postingDate: f.dates.dMinus20,
          quantity: 10,
          unitCost: 15
        },
        {
          externalId: "LYR-FIFO-3",
          itemId: f.items.fifoPartId,
          locationId: f.location2Id,
          postingDate: f.dates.dMinus10,
          quantity: 5,
          unitCost: 20
        },
        // LIFO two tiers ($30 earlier, $45 later)
        {
          externalId: "LYR-LIFO-1",
          itemId: f.items.lifoPartId,
          locationId: f.company.locationId,
          postingDate: f.dates.dMinus20,
          quantity: 4,
          unitCost: 30
        },
        {
          externalId: "LYR-LIFO-2",
          itemId: f.items.lifoPartId,
          locationId: f.company.locationId,
          postingDate: f.dates.dMinus10,
          quantity: 6,
          unitCost: 45
        },
        // Serial specific cost layers
        {
          externalId: "LYR-SER-1",
          itemId: f.items.serialPartId,
          locationId: f.company.locationId,
          postingDate: f.dates.dMinus15,
          quantity: 1,
          unitCost: 500,
          trackedEntity: { readableId: "SN-MIG-001" }
        },
        {
          externalId: "LYR-SER-2",
          itemId: f.items.serialPartId,
          locationId: f.company.locationId,
          postingDate: f.dates.dMinus15,
          quantity: 1,
          unitCost: 620,
          trackedEntity: { readableId: "SN-MIG-002" }
        },
        // Batch tracked layer
        {
          externalId: "LYR-BAT-1",
          itemId: f.items.batchPartId,
          locationId: f.company.locationId,
          postingDate: f.dates.dMinus5,
          quantity: 20,
          unitCost: 12,
          trackedEntity: { readableId: "LOT-MIG-A" }
        }
      ]
    });

    // Side-effect-free dryRun preview
    const preview = await callV1(
      "inventory",
      "importOpeningLayers",
      key,
      payload
    );
    expect(preview.status).toBe(200);
    expect(preview.json.status).toBe("preview");
    expect(preview.json.canCommit).toBe(true);
    expect(preview.json.confirmationToken).toMatch(
      /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/
    );
    expect(preview.json.projectedTotals.totalQuantity).toBe(57);
    // 100 + 150 + 100 + 120 + 270 + 500 + 620 + 240 = 2100
    expect(preview.json.projectedTotals.totalCost).toBe(2100);

    const beforeLayers = await db
      .selectFrom("costLedger")
      .select(sql<number>`count(*)::int`.as("count"))
      .where("companyId", "=", f.company.companyId)
      .executeTakeFirstOrThrow();
    expect(Number(beforeLayers.count)).toBe(0);

    // Commit layers
    const commit = await callV1("inventory", "importOpeningLayers", key, {
      ...payload,
      dryRun: false,
      confirmationToken: preview.json.confirmationToken
    });
    expect(commit.status).toBe(200);
    expect(commit.json.status).toBe("applied");
    expect(commit.json.createdIds).toHaveLength(8);
    expect(commit.json.trackedEntityIds).toHaveLength(3);

    // Verify itemLedger has documentType = null and historical posting dates
    const itemLedgers = await db
      .selectFrom("itemLedger")
      .select(["externalDocumentId", "documentType", "postingDate", "quantity"])
      .where("companyId", "=", f.company.companyId)
      .execute();
    expect(itemLedgers).toHaveLength(8);
    for (const il of itemLedgers) {
      expect(il.documentType).toBeNull();
    }

    // Verify strict chronological createdAt order for same-day FIFO ties
    const fifoLayers = await db
      .selectFrom("costLedger")
      .select([
        "id",
        "externalDocumentId",
        "postingDate",
        "createdAt",
        "quantity",
        "remainingQuantity",
        "cost"
      ])
      .where("companyId", "=", f.company.companyId)
      .where("itemId", "=", f.items.fifoPartId)
      .orderBy("postingDate", "asc")
      .orderBy("createdAt", "asc")
      .execute();
    expect(fifoLayers.map((l) => l.externalDocumentId)).toEqual([
      "LYR-FIFO-1",
      "LYR-FIFO-2",
      "LYR-FIFO-3"
    ]);
    expect(fifoLayers[0]!.createdAt < fifoLayers[1]!.createdAt).toBe(true);
    expect(fifoLayers[1]!.createdAt < fifoLayers[2]!.createdAt).toBe(true);

    // Verify FIFO relief consumes tier 1 ($10) before same-day tier 2 ($15)
    const fifoRelief = relieveLayers(
      fifoLayers.map((l) => ({
        id: l.id,
        quantity: Number(l.quantity),
        remainingQuantity: Number(l.remainingQuantity),
        cost: Number(l.cost),
        trackedEntityId: null,
        children: []
      })),
      "FIFO",
      { quantity: 14, trackedEntityIds: [] },
      0
    );
    // 10 @ $10 ($100) + 4 @ $15 ($60) = $160
    expect(round(fifoRelief.totalCost)).toBe(160);

    // Verify LIFO relief consumes newer tier ($45) before older tier ($30)
    const lifoLayers = await db
      .selectFrom("costLedger")
      .select(["id", "quantity", "remainingQuantity", "cost"])
      .where("companyId", "=", f.company.companyId)
      .where("itemId", "=", f.items.lifoPartId)
      .orderBy("postingDate", "asc")
      .orderBy("createdAt", "asc")
      .execute();
    const lifoRelief = relieveLayers(
      lifoLayers.map((l) => ({
        id: l.id,
        quantity: Number(l.quantity),
        remainingQuantity: Number(l.remainingQuantity),
        cost: Number(l.cost),
        trackedEntityId: null,
        children: []
      })),
      "LIFO",
      { quantity: 7, trackedEntityIds: [] },
      0
    );
    // 6 @ $45 ($270) + 1 @ $30 ($30) = $300
    expect(round(lifoRelief.totalCost)).toBe(300);

    // Verify Specific serial layer carries trackedEntityId and relieves at exact unit cost
    const serialLayers = await db
      .selectFrom("costLedger as cl")
      .innerJoin("trackedEntity as te", (j) =>
        j
          .onRef("te.id", "=", "cl.trackedEntityId")
          .onRef("te.companyId", "=", "cl.companyId")
      )
      .select([
        "cl.id",
        "cl.quantity",
        "cl.remainingQuantity",
        "cl.cost",
        "cl.trackedEntityId",
        "te.readableId",
        "te.sourceDocument",
        "te.sourceDocumentId"
      ])
      .where("cl.companyId", "=", f.company.companyId)
      .where("cl.itemId", "=", f.items.serialPartId)
      .execute();
    const sn2 = serialLayers.find((s) => s.readableId === "SN-MIG-002")!;
    expect(sn2.sourceDocument).toBe("Item");
    expect(sn2.sourceDocumentId).toBe(f.items.serialPartId);
    const serialRelief = relieveLayers(
      serialLayers.map((l) => ({
        id: l.id,
        quantity: Number(l.quantity),
        remainingQuantity: Number(l.remainingQuantity),
        cost: Number(l.cost),
        trackedEntityId: l.trackedEntityId,
        children: []
      })),
      "FIFO",
      { quantity: 1, trackedEntityIds: [sn2.trackedEntityId!] },
      0
    );
    expect(round(serialRelief.totalCost)).toBe(620);

    // Verify externalIntegrationMapping entityType = "openingInventoryLayer"
    const integration = migrationIntegrationKey("sage50-us-2026", "00142");
    const mappings = await db
      .selectFrom("externalIntegrationMapping")
      .select(["externalId", "entityId", "entityType"])
      .where("companyId", "=", f.company.companyId)
      .where("integration", "=", integration)
      .where("entityType", "=", "openingInventoryLayer")
      .execute();
    expect(mappings).toHaveLength(8);

    // Verify getCutoverInventory sees exact total value ($2,100)
    const cutoverInv = await getCutoverInventory(db, {
      companyId: f.company.companyId,
      cutoverDate: f.dates.cutoverDate
    });
    const totalInvValue = round(
      cutoverInv.reduce((sum, item) => sum + item.quantity * item.unitCost, 0)
    );
    expect(totalInvValue).toBe(2100);

    // Identical retry -> unchanged, zero duplicates
    const retry = await callV1("inventory", "importOpeningLayers", key, {
      ...payload,
      dryRun: false
    });
    expect(retry.status).toBe(200);
    expect(retry.json.status).toBe("unchanged");
    expect(retry.json.createdIds).toHaveLength(0);

    // Mutated payload -> 409 MigrationPayloadConflict
    const conflict = await callV1("inventory", "importOpeningLayers", key, {
      ...payload,
      dryRun: false,
      rows: [{ ...payload.rows[0], unitCost: 99 }]
    });
    expect(conflict.status).toBe(409);
    expect(conflict.json.data?.code).toBe("MigrationPayloadConflict");

    // Activate cutover with preserved historical cost layers and confirm post-cutover refusal
    await seedBalancedOpeningTrialBalance(f.company, [
      { accountId: f.company.account("inventory"), debit: 2100, credit: 0 }
    ]);
    unwrap(
      await invokePosting(
        handlesOf(f.company.ctx),
        "activate-accounting",
        {
          type: "activate",
          cutoverDate: f.dates.cutoverDate,
          confirmation: f.company.companyName,
          preservePreCutoverLayers: true
        },
        activateAccounting
      )
    );

    const afterCutover = await callV1("inventory", "importOpeningLayers", key, {
      ...payload,
      dryRun: false,
      rows: [
        {
          externalId: "LYR-LATE",
          itemId: f.items.fifoPartId,
          locationId: f.company.locationId,
          postingDate: f.dates.dMinus1,
          quantity: 1,
          unitCost: 10
        }
      ]
    });
    expect(afterCutover.status).toBe(422);
    expect(afterCutover.json.data?.code).toBe("AlreadyActivated");
  });

  test("production_importOpeningWipJobs: $8,500 in WIP carries forward once and only the six remaining units enter stock", async ({
    db
  }) => {
    const f = await setupMigrationCompany(db);
    const key = await mintApiKey(f.company, FULL_MIGRATION_GRANTS, "wip");

    const payload = envelope({
      dryRun: true,
      cutoverDate: f.dates.cutoverDate,
      rows: [
        {
          externalId: "WIP-JOB-8500",
          jobNumber: "JOB-MIG-8500",
          itemId: f.items.makePartId,
          locationId: f.company.locationId,
          quantityOrdered: 10 - 4,
          supportingReferences: [
            {
              refType: "workOrder",
              refId: "WO-8500",
              label: "10 ordered, 4 already in opening stock"
            }
          ],
          status: "In Progress",
          startedDate: f.dates.dMinus20,
          dueDate: f.dates.cutoverDate,
          postingDate: f.dates.dMinus5,
          wipBalance: 8500
        },
        {
          externalId: "WIP-JOB-READY",
          jobNumber: "JOB-MIG-READY",
          itemId: f.items.makePartId,
          locationId: f.company.locationId,
          quantityOrdered: 10,
          status: "Released",
          startedDate: f.dates.dMinus10,
          postingDate: f.dates.dMinus5,
          wipBalance: 0
        }
      ]
    });

    // Side-effect-free dryRun preview
    const preview = await callV1(
      "production",
      "importOpeningWipJobs",
      key,
      payload
    );
    expect(preview.status).toBe(200);
    expect(preview.json.status).toBe("preview");
    expect(preview.json.canCommit).toBe(true);
    expect(preview.json.confirmationToken).toMatch(
      /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/
    );
    expect(preview.json.projectedTotals.totalWipBalance).toBe(8500);

    const jobsBefore = await db
      .selectFrom("job")
      .select(sql<number>`count(*)::int`.as("count"))
      .where("companyId", "=", f.company.companyId)
      .executeTakeFirstOrThrow();
    expect(Number(jobsBefore.count)).toBe(0);

    // Commit
    const commit = await callV1("production", "importOpeningWipJobs", key, {
      ...payload,
      dryRun: false,
      confirmationToken: preview.json.confirmationToken
    });
    expect(commit.status).toBe(200);
    expect(commit.json.status).toBe("applied");
    expect(commit.json.createdIds).toHaveLength(2);
    expect(commit.json.journalIds).toHaveLength(1);

    const wipJobId = commit.json.entityIdByExternalId["WIP-JOB-8500"] as string;
    const readyJobId = commit.json.entityIdByExternalId[
      "WIP-JOB-READY"
    ] as string;

    const dbJobs = await db
      .selectFrom("job")
      .select(["id", "jobId", "status"])
      .where("companyId", "=", f.company.companyId)
      .where("id", "in", [wipJobId, readyJobId])
      .execute();
    expect(dbJobs.find((j) => j.id === wipJobId)?.status).toBe("In Progress");
    expect(dbJobs.find((j) => j.id === readyJobId)?.status).toBe("Ready");

    // Readiness check passes `legacy-jobs` (no getLegacyOpenJobs blocker!)
    const readiness = await getActivationReadiness(db, {
      companyId: f.company.companyId,
      cutoverDate: f.dates.cutoverDate
    });
    const legacyJobsCheck = readiness.checks.find(
      (c) => c.key === "legacy-jobs"
    );
    expect(legacyJobsCheck?.passed).toBe(true);
    expect(legacyJobsCheck?.count).toBe(0);

    // getCutoverOpenItems lifts exact $8,500 WIP keyed to job.id
    const openItems = await getCutoverOpenItems(db, {
      companyId: f.company.companyId,
      cutoverDate: f.dates.cutoverDate
    });
    const wipItems = openItems.filter(
      (i) => i.openItemType === "Work in Progress"
    );
    expect(wipItems).toHaveLength(1);
    expect(wipItems[0]).toMatchObject({
      accountId: f.company.account("wip"),
      documentId: wipJobId,
      description: "WIP Account",
      originalAmount: 8500,
      settledBeforeCutover: 0
    });

    // Idempotent retry -> unchanged; conflict -> 409
    const retry = await callV1("production", "importOpeningWipJobs", key, {
      ...payload,
      dryRun: false
    });
    expect(retry.status).toBe(200);
    expect(retry.json.status).toBe("unchanged");
    expect(retry.json.createdIds).toHaveLength(0);

    const conflict = await callV1("production", "importOpeningWipJobs", key, {
      ...payload,
      dryRun: false,
      rows: [{ ...payload.rows[0], wipBalance: 9999 }]
    });
    expect(conflict.status).toBe(409);
    expect(conflict.json.data?.code).toBe("MigrationPayloadConflict");

    // Activate accounting cutover and prove zero WIP duplication
    await seedBalancedOpeningTrialBalance(f.company, [
      { accountId: f.company.account("wip"), debit: 8500, credit: 0 }
    ]);
    unwrap(
      await invokePosting(
        handlesOf(f.company.ctx),
        "activate-accounting",
        {
          type: "activate",
          cutoverDate: f.dates.cutoverDate,
          confirmation: f.company.companyName
        },
        activateAccounting
      )
    );

    const wipGl = await db
      .selectFrom("journalLine as line")
      .innerJoin("journal", (j) =>
        j
          .onRef("journal.id", "=", "line.journalId")
          .onRef("journal.companyId", "=", "line.companyId")
      )
      .select([
        sql<number>`coalesce(sum("line"."amount"), 0)`.as("balance"),
        sql<number>`count(*)::int`.as("lineCount")
      ])
      .where("line.companyId", "=", f.company.companyId)
      .where("line.accountId", "=", f.company.account("wip"))
      .where("line.documentId", "=", wipJobId)
      .where("journal.status", "in", [...GL_JOURNAL_STATUSES])
      .executeTakeFirstOrThrow();
    expect(round(Number(wipGl.balance))).toBe(8500);
    expect(Number(wipGl.lineCount)).toBe(1);

    const jobWipRpc = await sql<{ balance: string }>`
      SELECT job_wip_balance(${wipJobId}, ${f.company.companyId}) AS balance
    `.execute(db);
    expect(round(Number(jobWipRpc.rows[0]?.balance ?? 0))).toBe(8500);

    const mapping = await db
      .selectFrom("externalIntegrationMapping")
      .select("metadata")
      .where("companyId", "=", f.company.companyId)
      .where("entityId", "=", wipJobId)
      .where("externalId", "=", "WIP-JOB-8500")
      .executeTakeFirstOrThrow();
    expect(mapping.metadata).toMatchObject({
      provenance: {
        quantityOrdered: 6,
        supportingReferences: [
          { refId: "WO-8500", label: "10 ordered, 4 already in opening stock" }
        ]
      }
    });
    await sql`SELECT complete_job_to_inventory(
      ${wipJobId}, 6, NULL, ${f.company.locationId}, ${f.company.companyId}, ${USER}
    )`.execute(db);
    const receipts = await db
      .selectFrom("itemLedger")
      .select("quantity")
      .where("companyId", "=", f.company.companyId)
      .where("documentType", "=", "Job Receipt")
      .where("documentId", "=", wipJobId)
      .execute();
    expect(receipts.map((row) => Number(row.quantity))).toEqual([6]);

    // Post-cutover call refuses with AlreadyActivated
    const afterCutover = await callV1(
      "production",
      "importOpeningWipJobs",
      key,
      {
        ...payload,
        dryRun: false,
        rows: [
          {
            externalId: "WIP-LATE",
            itemId: f.items.makePartId,
            locationId: f.company.locationId,
            quantityOrdered: 1,
            postingDate: f.dates.dMinus1,
            wipBalance: 100
          }
        ]
      }
    );
    expect(afterCutover.status).toBe(422);
    expect(afterCutover.json.data?.code).toBe("AlreadyActivated");
  });

  test.for(["serialPartId", "batchPartId"] as const)(
    "opening receipts refuse inline stock for %s before writing either ledger",
    async (item, { db }) => {
      const f = await setupMigrationCompany(db);
      const key = await mintApiKey(
        f.company,
        FULL_MIGRATION_GRANTS,
        "tracked-po"
      );
      const row = {
        externalId: "OPEN-PO-TRACKED",
        supplierId: f.company.supplierId,
        locationId: f.company.locationId,
        receiptDate: f.dates.dMinus5,
        createInventoryLayers: true,
        lines: [
          {
            itemId: f.items[item],
            orderQuantity: 10,
            receivedQuantity: 10,
            unitCost: 125
          }
        ]
      };
      const payload = envelope({
        dryRun: true,
        cutoverDate: f.dates.cutoverDate,
        rows: [row]
      });
      const send = (body: unknown) =>
        callV1("purchasing", "importOpeningPurchaseReceipts", key, body);
      const preview = await send(payload);
      const commit = await send({ ...payload, dryRun: false });
      expect(preview.status).toBe(200);
      expect(preview.json).toMatchObject({
        canCommit: false,
        confirmationToken: null,
        errors: [{ code: "MigrationBatchInvalid", externalId: row.externalId }]
      });
      expect(commit.status).toBe(400);
      expect(commit.json.data.code).toBe("MigrationBatchInvalid");
      const { companyId } = f.company;
      const stock = await sql`
        SELECT (SELECT count(*)::int FROM "itemLedger" WHERE "companyId" = ${companyId}) AS movements,
               (SELECT count(*)::int FROM "costLedger" WHERE "companyId" = ${companyId}) AS costs,
               (SELECT count(*)::int FROM receipt WHERE "companyId" = ${companyId}) AS receipts
      `.execute(db);
      expect(stock.rows).toEqual([{ movements: 0, costs: 0, receipts: 0 }]);
      const separate = await send({
        ...payload,
        rows: [{ ...row, createInventoryLayers: false }]
      });
      expect(separate.json.canCommit).toBe(true);
    }
  );

  test("purchasing_importOpeningPurchaseReceipts: open PO + pre-cutover Posted receipt lifts into getReceivedNotInvoicedItems and post-cutover supplier invoice clears GR/IR to $0.00", async ({
    db
  }) => {
    const f = await setupMigrationCompany(db);
    const key = await mintApiKey(f.company, FULL_MIGRATION_GRANTS, "po-grir");

    // Stage the opening inventory layer separately via importOpeningLayers
    // so purchasing_importOpeningPurchaseReceipts (createInventoryLayers: false)
    // does not double-count stock while still lifting open GR/IR.
    const layerCommit = await callV1(
      "inventory",
      "importOpeningLayers",
      key,
      envelope({
        dryRun: false,
        cutoverDate: f.dates.cutoverDate,
        rows: [
          {
            externalId: "LYR-FOR-PO-1",
            itemId: f.items.fifoPartId,
            locationId: f.company.locationId,
            postingDate: f.dates.dMinus5,
            quantity: 10,
            unitCost: 125
          }
        ]
      })
    );
    expect(layerCommit.status).toBe(200);

    const payload = envelope({
      dryRun: true,
      cutoverDate: f.dates.cutoverDate,
      rows: [
        {
          externalId: "OPEN-PO-GRIR-1",
          purchaseOrderNumber: "PO-MIG-100",
          receiptNumber: "RCV-MIG-100",
          supplierId: f.company.supplierId,
          locationId: f.company.locationId,
          orderDate: f.dates.dMinus15,
          receiptDate: f.dates.dMinus5,
          currencyCode: "USD",
          exchangeRate: 1,
          createInventoryLayers: false,
          lines: [
            {
              itemId: f.items.fifoPartId,
              orderQuantity: 10,
              receivedQuantity: 10,
              unitCost: 125,
              description: "Pre-cutover received stock awaiting invoice"
            }
          ]
        }
      ]
    });

    // Side-effect-free dryRun preview
    const preview = await callV1(
      "purchasing",
      "importOpeningPurchaseReceipts",
      key,
      payload
    );
    expect(preview.status).toBe(200);
    expect(preview.json.status).toBe("preview");
    expect(preview.json.canCommit).toBe(true);
    expect(preview.json.confirmationToken).toMatch(
      /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/
    );
    expect(preview.json.projectedTotals.totalGrniBase).toBe(1250);

    const posBefore = await db
      .selectFrom("purchaseOrder")
      .select(sql<number>`count(*)::int`.as("count"))
      .where("companyId", "=", f.company.companyId)
      .executeTakeFirstOrThrow();
    expect(Number(posBefore.count)).toBe(0);

    // Commit
    const commit = await callV1(
      "purchasing",
      "importOpeningPurchaseReceipts",
      key,
      {
        ...payload,
        dryRun: false,
        confirmationToken: preview.json.confirmationToken
      }
    );
    expect(commit.status).toBe(200);
    expect(commit.json.status).toBe("applied");
    expect(commit.json.createdIds).toHaveLength(1);
    expect(commit.json.receiptIds).toHaveLength(1);
    expect(
      commit.json.purchaseOrderLineIdsByExternalId["OPEN-PO-GRIR-1"]
    ).toHaveLength(1);

    const poId = commit.json.createdIds[0] as string;
    const poLineId = commit.json.purchaseOrderLineIdsByExternalId[
      "OPEN-PO-GRIR-1"
    ][0] as string;

    // Verify no extra itemLedger/costLedger rows were written (still 1 from importOpeningLayers)
    const ledgerCount = await db
      .selectFrom("itemLedger")
      .select(sql<number>`count(*)::int`.as("count"))
      .where("companyId", "=", f.company.companyId)
      .where("itemId", "=", f.items.fifoPartId)
      .executeTakeFirstOrThrow();
    expect(Number(ledgerCount.count)).toBe(1);

    // Verify getCutoverOpenItems lifts open GR/IR = $1,250 under `receipt:<poLineId>`
    const openItems = await getCutoverOpenItems(db, {
      companyId: f.company.companyId,
      cutoverDate: f.dates.cutoverDate
    });
    const rni = openItems.filter(
      (i) => i.openItemType === "Received Not Invoiced"
    );
    expect(rni).toHaveLength(1);
    expect(rni[0]).toMatchObject({
      accountId: f.company.account("grni"),
      documentLineReference: `receipt:${poLineId}`,
      description: "Goods Received Not Invoiced",
      originalAmount: 1250,
      settledBeforeCutover: 0,
      quantity: 10
    });

    // Idempotent retry -> unchanged; conflict -> 409
    const retry = await callV1(
      "purchasing",
      "importOpeningPurchaseReceipts",
      key,
      { ...payload, dryRun: false }
    );
    expect(retry.status).toBe(200);
    expect(retry.json.status).toBe("unchanged");
    expect(retry.json.createdIds).toHaveLength(0);

    const conflict = await callV1(
      "purchasing",
      "importOpeningPurchaseReceipts",
      key,
      {
        ...payload,
        dryRun: false,
        rows: [
          {
            ...payload.rows[0],
            lines: [
              {
                ...payload.rows[0]!.lines[0],
                unitCost: 200
              }
            ]
          }
        ]
      }
    );
    expect(conflict.status).toBe(409);
    expect(conflict.json.data?.code).toBe("MigrationPayloadConflict");

    // Activate accounting cutover with Inventory $1,250 Dr and GR/IR $1,250 Cr
    await seedBalancedOpeningTrialBalance(f.company, [
      { accountId: f.company.account("inventory"), debit: 1250, credit: 0 },
      { accountId: f.company.account("grni"), debit: 0, credit: 1250 }
    ]);
    unwrap(
      await invokePosting(
        handlesOf(f.company.ctx),
        "activate-accounting",
        {
          type: "activate",
          cutoverDate: f.dates.cutoverDate,
          confirmation: f.company.companyName,
          preservePreCutoverLayers: true
        },
        activateAccounting
      )
    );

    const grirBeforeInvoice = await db
      .selectFrom("journalLine as line")
      .innerJoin("journal", (j) =>
        j
          .onRef("journal.id", "=", "line.journalId")
          .onRef("journal.companyId", "=", "line.companyId")
      )
      .select(sql<number>`coalesce(sum("line"."amount"), 0)`.as("balance"))
      .where("line.companyId", "=", f.company.companyId)
      .where("line.accountId", "=", f.company.account("grni"))
      .where("journal.status", "in", [...GL_JOURNAL_STATUSES])
      .executeTakeFirstOrThrow();
    expect(round(Number(grirBeforeInvoice.balance))).toBe(1250);

    // Post supplier invoice after cutover matching the pre-cutover received PO line
    const postCutoverInvId = `${f.company.prefix}-pi-clear-grir`;
    await seedBatch({ db }, async (trx) => {
      const interaction = await trx
        .insertInto("supplierInteraction")
        .values({
          supplierId: f.company.supplierId,
          companyId: f.company.companyId
        })
        .returning("id")
        .executeTakeFirstOrThrow();

      await trx
        .insertInto("purchaseInvoice")
        .values({
          id: postCutoverInvId,
          invoiceId: "PI-CLEAR-GRIR",
          supplierId: f.company.supplierId,
          invoiceSupplierId: f.company.supplierId,
          supplierInteractionId: interaction.id,
          currencyCode: "USD",
          exchangeRate: 1,
          dateIssued: f.dates.cutoverDate,
          dateDue: f.dates.cutoverDate,
          status: "Draft",
          subtotal: 1250,
          totalAmount: 1250,
          totalDiscount: 0,
          totalTax: 0,
          companyId: f.company.companyId,
          createdBy: USER
        })
        .execute();

      await trx
        .insertInto("purchaseInvoiceDelivery")
        .values({
          id: postCutoverInvId,
          locationId: f.company.locationId,
          supplierShippingCost: 0,
          companyId: f.company.companyId
        })
        .execute();

      await trx
        .insertInto("purchaseInvoiceLine")
        .values({
          invoiceId: postCutoverInvId,
          invoiceLineType: "Part",
          itemId: f.items.fifoPartId,
          purchaseOrderId: poId,
          purchaseOrderLineId: poLineId,
          description: "Invoice clearing pre-cutover GR/IR",
          quantity: 10,
          supplierUnitPrice: 125,
          supplierShippingCost: 0,
          supplierTaxAmount: 0,
          exchangeRate: 1,
          conversionFactor: 1,
          inventoryUnitOfMeasureCode: "EA",
          purchaseUnitOfMeasureCode: "EA",
          locationId: f.company.locationId,
          companyId: f.company.companyId,
          createdBy: USER
        })
        .execute();
    });

    unwrap(
      await invokePosting(
        handlesOf(f.company.ctx),
        "post-purchase-invoice",
        {
          type: "post",
          invoiceId: postCutoverInvId,
          postingDate: f.dates.cutoverDate
        },
        postPurchaseInvoice
      )
    );

    // GR/IR clears to exact $0.00!
    const grirAfterInvoice = await db
      .selectFrom("journalLine as line")
      .innerJoin("journal", (j) =>
        j
          .onRef("journal.id", "=", "line.journalId")
          .onRef("journal.companyId", "=", "line.companyId")
      )
      .select(sql<number>`coalesce(sum("line"."amount"), 0)`.as("balance"))
      .where("line.companyId", "=", f.company.companyId)
      .where("line.accountId", "=", f.company.account("grni"))
      .where("journal.status", "in", [...GL_JOURNAL_STATUSES])
      .executeTakeFirstOrThrow();
    expect(round(Number(grirAfterInvoice.balance))).toBe(0);

    // Post-cutover call refuses with AlreadyActivated
    const afterCutover = await callV1(
      "purchasing",
      "importOpeningPurchaseReceipts",
      key,
      {
        ...payload,
        dryRun: false,
        rows: [{ ...payload.rows[0], externalId: "OPEN-PO-LATE" }]
      }
    );
    expect(afterCutover.status).toBe(422);
    expect(afterCutover.json.data?.code).toBe("AlreadyActivated");
  });

  test("cross-tenant refusal and API key permission enforcement across all 6 sub-ledger operations", async ({
    db
  }) => {
    const fA = await setupMigrationCompany(db);
    const fB = await setupMigrationCompany(db);
    const keyA = await mintApiKey(fA.company, FULL_MIGRATION_GRANTS, "tenantA");

    // Seed a Draft payment in tenant B
    const paymentB = `${fB.company.prefix}-pay-foreign`;
    await seedBatch({ db }, (trx) =>
      trx
        .insertInto("payment")
        .values({
          id: paymentB,
          paymentId: "PAY-B-1",
          paymentType: "Receipt",
          customerId: fB.company.customerId,
          paymentDate: fB.dates.dMinus10,
          currencyCode: "USD",
          exchangeRate: 1,
          totalAmount: 100,
          bankAccount: fB.company.account("bank"),
          status: "Draft",
          companyId: fB.company.companyId,
          createdBy: USER
        })
        .execute()
    );

    // Cross-tenant calls from tenant A referencing tenant B records MUST fail with zero writes
    const xPostPay = await callV1("invoicing", "postPayment", keyA, {
      paymentId: paymentB,
      postingDate: fA.dates.dMinus5
    });
    expect(xPostPay.status).toBe(404);

    const xAr = await callV1(
      "invoicing",
      "importOpenReceivables",
      keyA,
      envelope({
        dryRun: false,
        rows: [
          {
            externalId: "X-AR-1",
            documentType: "Invoice",
            customerId: fB.company.customerId,
            postingDate: fA.dates.dMinus10,
            originalAmount: 100
          }
        ]
      })
    );
    expect(xAr.status).toBe(400);
    expect(xAr.json.data?.code).toBe("MigrationDependencyMissing");

    const xAp = await callV1(
      "invoicing",
      "importOpenPayables",
      keyA,
      envelope({
        dryRun: false,
        rows: [
          {
            externalId: "X-AP-1",
            documentType: "Invoice",
            supplierId: fB.company.supplierId,
            postingDate: fA.dates.dMinus10,
            originalAmount: 100
          }
        ]
      })
    );
    expect(xAp.status).toBe(400);
    expect(xAp.json.data?.code).toBe("MigrationDependencyMissing");

    const xInv = await callV1(
      "inventory",
      "importOpeningLayers",
      keyA,
      envelope({
        dryRun: false,
        rows: [
          {
            externalId: "X-LYR-1",
            itemId: fB.items.fifoPartId,
            locationId: fA.company.locationId,
            postingDate: fA.dates.dMinus10,
            quantity: 5,
            unitCost: 10
          }
        ]
      })
    );
    expect(xInv.status).toBe(400);
    expect(xInv.json.data?.code).toBe("MigrationDependencyMissing");

    const xWip = await callV1(
      "production",
      "importOpeningWipJobs",
      keyA,
      envelope({
        dryRun: false,
        rows: [
          {
            externalId: "X-WIP-1",
            itemId: fB.items.makePartId,
            locationId: fA.company.locationId,
            quantityOrdered: 5,
            postingDate: fA.dates.dMinus10,
            wipBalance: 500
          }
        ]
      })
    );
    expect(xWip.status).toBe(400);
    expect(xWip.json.data?.code).toBe("MigrationDependencyMissing");

    const xPo = await callV1(
      "purchasing",
      "importOpeningPurchaseReceipts",
      keyA,
      envelope({
        dryRun: false,
        rows: [
          {
            externalId: "X-PO-1",
            supplierId: fB.company.supplierId,
            locationId: fA.company.locationId,
            receiptDate: fA.dates.dMinus10,
            lines: [
              {
                itemId: fA.items.fifoPartId,
                orderQuantity: 2,
                receivedQuantity: 2,
                unitCost: 10
              }
            ]
          }
        ]
      })
    );
    expect(xPo.status).toBe(400);
    expect(xPo.json.data?.code).toBe("MigrationDependencyMissing");

    // Verify tenant B's Draft payment stayed untouched
    const foreignPay = await db
      .selectFrom("payment")
      .select("status")
      .where("id", "=", paymentB)
      .where("companyId", "=", fB.company.companyId)
      .executeTakeFirstOrThrow();
    expect(foreignPay.status).toBe("Draft");

    // Permission enforcement: insufficient or partial grants -> 403 Forbidden
    const viewAllKey = await mintApiKey(
      fA.company,
      {
        "invoicing.payments": "View",
        "invoicing.salesInvoices": "View",
        "invoicing.purchaseInvoices": "View",
        "inventory.quantities": "View",
        "production.jobs": "View",
        "purchasing.purchaseOrders": "View",
        "inventory.receipts": "View"
      },
      "view-all"
    );
    const poOnlyKey = await mintApiKey(
      fA.company,
      { "purchasing.purchaseOrders": "Create" },
      "po-only"
    );
    const receiptOnlyKey = await mintApiKey(
      fA.company,
      { "inventory.receipts": "Create" },
      "rcv-only"
    );

    const arDenied = await callV1(
      "invoicing",
      "importOpenReceivables",
      viewAllKey,
      envelope({
        dryRun: true,
        rows: [
          {
            externalId: "P-AR",
            documentType: "Invoice",
            customerId: fA.company.customerId,
            postingDate: fA.dates.dMinus10,
            originalAmount: 10
          }
        ]
      })
    );
    expect(arDenied.status).toBe(403);

    const apDenied = await callV1(
      "invoicing",
      "importOpenPayables",
      viewAllKey,
      envelope({
        dryRun: true,
        rows: [
          {
            externalId: "P-AP",
            documentType: "Invoice",
            supplierId: fA.company.supplierId,
            postingDate: fA.dates.dMinus10,
            originalAmount: 10
          }
        ]
      })
    );
    expect(apDenied.status).toBe(403);

    const invDenied = await callV1(
      "inventory",
      "importOpeningLayers",
      viewAllKey,
      envelope({
        dryRun: true,
        rows: [
          {
            externalId: "P-LYR",
            itemId: fA.items.fifoPartId,
            locationId: fA.company.locationId,
            postingDate: fA.dates.dMinus10,
            quantity: 1,
            unitCost: 10
          }
        ]
      })
    );
    expect(invDenied.status).toBe(403);

    const wipDenied = await callV1(
      "production",
      "importOpeningWipJobs",
      viewAllKey,
      envelope({
        dryRun: true,
        rows: [
          {
            externalId: "P-WIP",
            itemId: fA.items.makePartId,
            locationId: fA.company.locationId,
            quantityOrdered: 1,
            postingDate: fA.dates.dMinus10,
            wipBalance: 100
          }
        ]
      })
    );
    expect(wipDenied.status).toBe(403);

    const payDenied = await callV1("invoicing", "postPayment", viewAllKey, {
      paymentId: "pay-none"
    });
    expect(payDenied.status).toBe(403);

    const poSample = envelope({
      dryRun: true,
      rows: [
        {
          externalId: "P-PO",
          supplierId: fA.company.supplierId,
          locationId: fA.company.locationId,
          receiptDate: fA.dates.dMinus10,
          lines: [
            {
              itemId: fA.items.fifoPartId,
              orderQuantity: 1,
              receivedQuantity: 1,
              unitCost: 10
            }
          ]
        }
      ]
    });
    expect(
      (
        await callV1(
          "purchasing",
          "importOpeningPurchaseReceipts",
          poOnlyKey,
          poSample
        )
      ).status
    ).toBe(403);
    expect(
      (
        await callV1(
          "purchasing",
          "importOpeningPurchaseReceipts",
          receiptOnlyKey,
          poSample
        )
      ).status
    ).toBe(403);
  });
});
