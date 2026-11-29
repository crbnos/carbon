// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

// A bill goes to the accounting provider as the accounts its posted journal
// booked. What each row becomes is tested by value in
// packages/ee/src/accounting/core/document-costing.test.ts; here, which rows
// are read, and one bill pushed to Xero end to end.

import {
  BillSyncer,
  DEFAULT_SYNC_CONFIG,
  loadBillCostingLines,
  upsertAccountMappings,
  XeroProvider
} from "@carbon/ee/accounting";
import { sql } from "kysely";
import { afterAll, expect, vi } from "vitest";
import { databaseTest } from "../../fixtures/local-database";
import { paymentFixture } from "../../fixtures/payment";

type Fixture = Awaited<ReturnType<typeof paymentFixture>>;

type Lines = [account: string, amount: number, description: string][];

async function billFixture(
  posting: { tax: number; lines: Lines; untaxedLine?: boolean } = {
    tax: 160,
    lines: [
      ["travel", 1000, "Travel"],
      ["control", 200, "Tax Paid"],
      ["employee-payable", 1200, "Accounts Payable"]
    ]
  }
) {
  const f = await paymentFixture();
  const key = (name: string) => `${f.companyId}-${name}`;
  const billId = key("bill");
  await f.db.transaction().execute(async (trx) => {
    await sql`SET LOCAL "app.sync_in_progress" = 'true'`.execute(trx);
    await trx
      .insertInto("supplier")
      .values({ id: key("supplier"), name: key("s"), companyId: f.companyId })
      .execute();
    await trx
      .insertInto("supplierInteraction")
      .values({
        id: key("interaction"),
        supplierId: key("supplier"),
        companyId: f.companyId
      })
      .execute();
    await trx
      .insertInto("purchaseInvoice")
      .values({
        id: billId,
        invoiceId: "AP-1",
        supplierId: key("supplier"),
        supplierInteractionId: key("interaction"),
        currencyCode: "EUR",
        exchangeRate: 0.8,
        dateIssued: "2026-09-01",
        dateDue: "2026-10-01",
        postingDate: "2026-09-07",
        status: "Open",
        companyId: f.companyId,
        createdBy: "system"
      })
      .execute();
    await trx
      .insertInto("purchaseInvoiceLine")
      .values([
        {
          id: key("line"),
          invoiceId: billId,
          invoiceLineType: "G/L Account",
          accountId: f.account("travel"),
          quantity: 1,
          supplierUnitPrice: 800,
          supplierTaxAmount: posting.tax,
          taxPercent: 0.2,
          exchangeRate: 0.8,
          companyId: f.companyId,
          createdBy: "system"
        },
        {
          id: key("comment"),
          invoiceId: billId,
          invoiceLineType: "Comment",
          description: "Thank you",
          quantity: 1,
          supplierUnitPrice: 99,
          exchangeRate: 0.8,
          companyId: f.companyId,
          createdBy: "system"
        }
      ])
      .execute();
    if (posting.untaxedLine)
      await trx
        .insertInto("purchaseInvoiceLine")
        .values({
          invoiceId: billId,
          invoiceLineType: "G/L Account",
          accountId: f.account("discount"),
          quantity: 1,
          supplierUnitPrice: 80,
          taxPercent: 0,
          exchangeRate: 0.8,
          companyId: f.companyId,
          createdBy: "system"
        })
        .execute();
  });
  const journalId = await journal(f, billId, { lines: posting.lines });
  return { ...f, key, billId, journalId, cleanup: () => f.cleanup() };
}

async function journal(
  f: Fixture,
  documentId: string,
  options: {
    lines: Lines;
    status?: "Draft" | "Posted" | "Provisional" | "Superseded";
    sourceType?: "Purchase Invoice" | "Purchase Receipt";
    documentType?: "Invoice" | "Receipt";
    }
) {
  const period = await f.db
    .selectFrom("accountingPeriod")
    .select("id")
    .where("companyId", "=", f.companyId)
    .executeTakeFirstOrThrow();
  return f.db.transaction().execute(async (trx) => {
    await sql`SET LOCAL "app.sync_in_progress" = 'true'`.execute(trx);
    const { id } = await trx
      .insertInto("journal")
      .values({
        journalEntryId: crypto.randomUUID(),
        accountingPeriodId: period.id,
        companyId: f.companyId,
        sourceType: options.sourceType ?? "Purchase Invoice",
        status: "Draft",
        postingDate: "2026-09-07",
        createdBy: "system"
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    await trx
      .insertInto("journalLine")
      .values(
        options.lines.map(([account, amount, description], i) => ({
          accountId: f.account(account),
          description,
          amount,
          quantity: 1,
          documentType: options.documentType ?? "Invoice",
          documentId,
          journalLineReference: `${id}-${i}`,
          journalId: id,
          companyId: f.companyId
        }))
      )
      .execute();
    await trx
      .updateTable("journal")
      .set({ status: options.status ?? "Posted" })
      .where("id", "=", id)
      .execute();
    return id;
  });
}

function taxLedger(
  f: Fixture,
  billId: string,
  journalId: string,
  row: { source?: "Sales" | "Purchase"; recoverableAmount?: number } = {}
) {
  return f.db
    .insertInto("taxLedger")
    .values({
      companyId: f.companyId,
      source: row.source ?? "Purchase",
      documentType: "Purchase Invoice",
      documentId: billId,
      documentLineId: `${f.companyId}-line`,
      journalId,
      postingDate: "2026-09-07",
      taxPercent: 0.2,
      taxableAmount: 1000,
      taxAmount: 200,
      recoverableAmount: row.recoverableAmount ?? 200,
      createdBy: "system"
    })
    .execute();
}

databaseTest(
  "a bill costs its own company's Posted Purchase Invoice journal, and nothing else that names it",
  async () => {
    const f = await billFixture();
    const other = await paymentFixture();
    try {
      const decoy = [["sales", 5, "Decoy"]] as Lines;
      await journal(f, f.billId, { lines: decoy, status: "Draft" });
      await journal(f, f.billId, { lines: decoy, status: "Superseded" });
      await journal(f, f.billId, {
        lines: decoy,
        sourceType: "Purchase Receipt"
      });
      await journal(f, f.billId, { lines: decoy, documentType: "Receipt" });
      await journal(f, f.invoiceId, { lines: decoy });
      const otherJournal = await journal(other, f.billId, { lines: decoy });

      const dimension = await f.db
        .insertInto("dimension")
        .values({
          name: f.key("dimension"),
          companyGroupId: f.groupId,
          createdBy: "system"
        })
        .returning("id")
        .executeTakeFirstOrThrow();
      const travel = await f.db
        .selectFrom("journalLine")
        .select("id")
        .where("journalId", "=", f.journalId)
        .where("description", "=", "Travel")
        .executeTakeFirstOrThrow();
      await f.db
        .insertInto("journalLineDimension")
        .values({
          journalLineId: travel.id,
          dimensionId: dimension.id,
          valueId: "north",
          companyId: f.companyId
        })
        .execute();

      await taxLedger(f, f.billId, f.journalId);
      await taxLedger(f, f.billId, f.journalId, {
        source: "Sales",
        recoverableAmount: 1
      });
      await taxLedger(f, f.billId, otherJournal, { recoverableAmount: 2 });
      await taxLedger(other, f.billId, f.journalId, { recoverableAmount: 3 });

      await expect(
        loadBillCostingLines(f.db, {
          companyId: f.companyId,
          billId: f.billId
        })
      ).resolves.toEqual({
        lines: [
          {
            id: travel.id,
            accountId: f.account("travel"),
            amount: 1000,
            description: "Travel",
            dimensions: [{ dimensionId: dimension.id, valueId: "north" }],
            tax: { taxCodeId: null, taxPercent: 0.2 }
          },
          {
            id: expect.any(String),
            accountId: f.account("control"),
            amount: 200,
            description: "Tax Paid",
            taxLeg: true,
            tax: null
          }
        ],
        payablesAccountId: f.account("employee-payable"),
        currencyCode: "EUR",
        exchangeRate: 0.8,
        documentTotal: 960,
        decimalPlaces: 2,
        baseCurrencyCode: "USD",
        postingDate: "2026-09-07",
        taxLedger: [
          {
            documentLineId: f.key("line"),
            taxCodeId: null,
            taxCodeComponentId: null,
            taxPercent: 0.2,
            taxableAmount: 1000,
            taxAmount: 200,
            recoverableAmount: 200
          }
        ]
      });
    } finally {
      await f.cleanup();
      await other.cleanup();
    }
  }
);

databaseTest("another company cannot read the bill's costing", async () => {
  const f = await billFixture();
  const other = await paymentFixture();
  try {
    await expect(
      loadBillCostingLines(f.db, {
        companyId: other.companyId,
        billId: f.billId
      })
    ).rejects.toThrow("are required");
  } finally {
    await f.cleanup();
    await other.cleanup();
  }
});

databaseTest(
  "a bill whose journal was superseded waits for its repost",
  async () => {
    const f = await billFixture();
    try {
      await f.db.transaction().execute(async (trx) => {
        await sql`SET LOCAL "app.sync_in_progress" = 'true'`.execute(trx);
        await sql`SET LOCAL session_replication_role = replica`.execute(trx);
        await trx
          .updateTable("journal")
          .set({ status: "Superseded" })
          .where("id", "=", f.journalId)
          .execute();
      });
      await expect(
        loadBillCostingLines(f.db, {
          companyId: f.companyId,
          billId: f.billId
        })
      ).rejects.toMatchObject({
        failure: { errorCode: "UNMAPPED_ACCOUNTS", warning: true }
      });
    } finally {
      await f.cleanup();
    }
  }
);

databaseTest(
  "a bill in a currency its group does not hold borrows no other group's precision",
  async () => {
    const f = await billFixture();
    const other = await paymentFixture();
    try {
      await f.db
        .deleteFrom("currency")
        .where("code", "=", "EUR")
        .where("companyGroupId", "=", f.groupId)
        .execute();
      await expect(
        loadBillCostingLines(f.db, {
          companyId: f.companyId,
          billId: f.billId
        })
      ).rejects.toThrow("Bill currency precision is required");
    } finally {
      await f.cleanup();
      await other.cleanup();
    }
  }
);

databaseTest("a base-currency bill off rate 1 is refused", async () => {
  const f = await billFixture();
  try {
    await f.db
      .updateTable("purchaseInvoice")
      .set({ currencyCode: "USD" })
      .where("id", "=", f.billId)
      .execute();
    await expect(
      loadBillCostingLines(f.db, { companyId: f.companyId, billId: f.billId })
    ).rejects.toThrow("identity exchange rate");
  } finally {
    await f.cleanup();
  }
});

// ---------------------------------------------------------------------------
// One bill, to Xero
// ---------------------------------------------------------------------------

const realFetch = globalThis.fetch;
const sent: { tenant: string | null; path: string; body: unknown }[] = [];
vi.stubGlobal("fetch", async (input: RequestInfo, init: RequestInit = {}) => {
  const url = new URL(String(input instanceof Request ? input.url : input));
  if (url.host !== "api.xero.com") return realFetch(input, init);
  const path = url.pathname.replace("/api.xro/2.0", "");
  sent.push({
    tenant: new Headers(init.headers).get("xero-tenant-id"),
    path,
    body: init.body ? JSON.parse(String(init.body)) : undefined
  });
  if (path === "/Accounts") return Response.json({ Accounts: [] });
  if (path === "/TaxRates")
    return Response.json({
      TaxRates: [
        {
          TaxType: "INPUT2",
          Name: "20% (VAT on Expenses)",
          Status: "ACTIVE",
          EffectiveRate: 20,
          CanApplyToExpenses: true
        }
      ]
    });
  return Response.json({ Invoices: [{ InvoiceID: "xero-bill" }] });
});
afterAll(() => vi.unstubAllGlobals());

/** Pushes the bill to the company's Xero, whose vendor, accounts and tax codes
 *  are mapped; answers what was sent. */
async function pushToXero(
  f: Awaited<ReturnType<typeof billFixture>>,
  calculationType: "Normal" | "Reverse Charge"
) {
  await f.db
    .insertInto("taxCode")
    .values({
      id: f.key("vat"),
      name: "VAT 20%",
      calculationType,
      companyId: f.companyId,
      createdBy: "system"
    })
    .execute();
  await f.db
    .updateTable("purchaseInvoiceLine")
    .set({ taxCodeId: f.key("vat") })
    .where("id", "=", f.key("line"))
    .execute();
  await taxLedger(f, f.billId, f.journalId);
  await f.db
    .updateTable("taxLedger")
    .set({ taxCodeId: f.key("vat") })
    .where("companyId", "=", f.companyId)
    .execute();
  await upsertAccountMappings(f.db, {
    companyId: f.companyId,
    integration: "xero",
    userId: "system",
    mappings: ["travel", "control", "writeoff", "discount"].map((account, i) => ({
      accountId: f.account(account),
      externalId: `xero-${account}`,
      externalCode: `49${i}`,
      externalName: account
    }))
  });
  const tax = (taxCodeId: string, externalId: string, externalRate: number) => ({
    entityType: "taxCode",
    entityId: `${taxCodeId}:purchase`,
    integration: "xero",
    externalId,
    metadata: { externalName: externalId, externalRate } as never,
    companyId: f.companyId
  });
  await f.db
    .insertInto("externalIntegrationMapping")
    .values([
      {
        entityType: "vendor",
        entityId: f.key("supplier"),
        integration: "xero",
        externalId: "xero-contact",
        companyId: f.companyId
      },
      tax(f.key("vat"), "INPUT2", 0.2),
      tax("noTaxCode", "EXEMPTEXPENSES", 0)
    ])
    .execute();

  await expect(
    new BillSyncer({
      database: f.db,
      companyId: f.companyId,
      provider: new XeroProvider({
        companyId: f.companyId,
        clientId: "client-id",
        clientSecret: "client-secret",
        accessToken: "token",
        refreshToken: "refresh",
        tenantId: f.companyId,
        syncConfig: DEFAULT_SYNC_CONFIG
      }),
      config: { enabled: true, direction: "two-way", owner: "accounting" },
      entityType: "bill"
    }).pushToAccounting(f.billId)
  ).resolves.toMatchObject({ status: "success", remoteId: "xero-bill" });
  return sent.filter(({ tenant }) => tenant === f.companyId);
}

databaseTest(
  "a posted bill reaches Xero as its journal's accounts in the bill's currency, its recoverable tax on the line",
  async () => {
    const f = await billFixture();
    try {
      expect(await pushToXero(f, "Normal")).toMatchObject([
        { path: "/TaxRates" },
        { path: "/Accounts" },
        {
          path: "/Invoices",
          body: {
            Invoices: [
              {
                Type: "ACCPAY",
                InvoiceNumber: "AP-1",
                Contact: { ContactID: "xero-contact" },
                CurrencyCode: "EUR",
                CurrencyRate: 0.8,
                LineAmountTypes: "Exclusive",
                LineItems: [
                  {
                    Description: "Travel",
                    LineAmount: 800,
                    AccountCode: "490",
                    TaxType: "INPUT2",
                    TaxAmount: 160
                  }
                ]
              }
            ]
          }
        }
      ]);
    } finally {
      await f.cleanup();
    }
  }
);

// A company that maps the rate its untaxed lines go out at still sends a
// reverse-charge bill tax-neutral.
databaseTest(
  "a reverse-charge bill reaches Xero with every leg at NONE, without reading the tax rates",
  async () => {
    const f = await billFixture({
      tax: 0,
      untaxedLine: true,
      lines: [
        ["travel", 1000, "Travel"],
        ["control", 200, "Tax Paid"],
        ["writeoff", -200, "Reverse Charge Tax"],
        ["discount", 100, "Bank fee"],
        ["employee-payable", 1100, "Accounts Payable"]
      ]
    });
    try {
      const requests = await pushToXero(f, "Reverse Charge");
      expect(requests).toHaveLength(1);
      const [bill] = (requests[0]!.body as { Invoices: Record<string, unknown>[] })
        .Invoices;
      expect(bill).not.toHaveProperty("LineAmountTypes");
      expect(bill!.LineItems).toMatchObject([
        { AccountCode: "490", LineAmount: 800, TaxType: "NONE" },
        { AccountCode: "491", LineAmount: 160, TaxType: "NONE" },
        { AccountCode: "492", LineAmount: -160, TaxType: "NONE" },
        { AccountCode: "493", LineAmount: 80, TaxType: "NONE" }
      ]);
    } finally {
      await f.cleanup();
    }
  }
);
