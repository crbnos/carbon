// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

// What a Xero document push reads from the database: the company's tax
// mappings, a supplier memo's tax ledger, and the credit note an earlier
// attempt created. Xero's HTTP API is the one faked boundary. What the lines
// become is tested by value beside the code
// (packages/ee/src/accounting/providers/xero/).

import {
  DEFAULT_SYNC_CONFIG,
  loadMemoRecoverableShare,
  NO_TAX_CODE_MAPPING_ID,
  TAX_CODE_MAPPING_ENTITY_TYPE,
  VendorCreditSyncer,
  type XeroCreditNoteWrite,
  XeroProvider
} from "@carbon/ee/accounting";
import {
  resolveXeroTaxType,
  XERO_NO_TAX,
  XeroTaxContextLoader
} from "@packages/ee/src/accounting/providers/xero/tax";
import { seedBatch } from "@tests/helpers/company";
import type { Db } from "@tests/helpers/database";
import {
  createInvoicedCompany,
  type InvoicedCompany
} from "@tests/helpers/payment";
import { expect, test } from "@tests/helpers/test";
import { afterAll, beforeEach, vi } from "vitest";

type Json = Record<string, unknown>;

/** Xero at the HTTP boundary: its tax rates, an empty chart, and the credit
 *  notes it holds, found again by their number. */
const xero = {
  creditNotes: [] as Json[],
  handle(url: URL, init: RequestInit): Response {
    const method = init.method ?? "GET";
    const path = url.pathname.replace("/api.xro/2.0", "");
    if (method === "GET" && path === "/TaxRates") {
      return Response.json({
        TaxRates: [
          {
            TaxType: "ZERORATEDOUTPUT",
            Name: "Zero Rated Income",
            Status: "ACTIVE",
            EffectiveRate: 0,
            CanApplyToRevenue: true
          }
        ]
      });
    }
    if (method === "GET" && path === "/Accounts") {
      return Response.json({ Accounts: [] });
    }
    if (method === "GET" && path === "/CreditNotes") {
      const where = url.searchParams.get("where");
      return Response.json({
        CreditNotes: this.creditNotes.filter(
          (note) =>
            where ===
            `CreditNoteNumber==${JSON.stringify(note.CreditNoteNumber)}`
        )
      });
    }
    if (method === "POST" && path === "/CreditNotes") {
      const [note] = (JSON.parse(String(init.body)) as { CreditNotes: Json[] })
        .CreditNotes;
      const stored = {
        ...note,
        CreditNoteID: `xero-credit-note-${this.creditNotes.length + 1}`
      };
      this.creditNotes.push(stored);
      return Response.json({ CreditNotes: [stored] });
    }
    throw new Error(`fake Xero: ${method} ${path}`);
  }
};

const realFetch = globalThis.fetch;
vi.stubGlobal(
  "fetch",
  async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    return url.host === "api.xero.com"
      ? xero.handle(url, init)
      : realFetch(input, init);
  }
);
afterAll(() => vi.unstubAllGlobals());
beforeEach(() => {
  xero.creditNotes = [];
});

function xeroProvider(companyId: string) {
  return new XeroProvider({
    companyId,
    clientId: "client-id",
    clientSecret: "client-secret",
    accessToken: "token",
    refreshToken: "refresh",
    tenantId: companyId,
    syncConfig: DEFAULT_SYNC_CONFIG
  });
}

/** The rate a company maps its untaxed lines of `direction` to. */
async function mapFallback(
  db: Db,
  row: { companyId: string; integration: string }
) {
  await db
    .insertInto("externalIntegrationMapping")
    .values({
      ...row,
      entityType: TAX_CODE_MAPPING_ENTITY_TYPE,
      entityId: `${NO_TAX_CODE_MAPPING_ID}:sales`,
      externalId: "ZERORATEDOUTPUT",
      metadata: { externalName: "Zero Rated Income", externalRate: 0 } as never
    })
    .execute();
}

/** A company whose customer is taxed at a code of its own, so it uses tax
 *  codes for sales. */
async function createTaxedCompany(db: Db) {
  const f = await createInvoicedCompany(db);
  await seedBatch(f, async (trx) => {
    await trx
      .insertInto("taxCode")
      .values({
        id: `${f.companyId}-vat`,
        name: "VAT 20%",
        calculationType: "Normal",
        companyId: f.companyId,
        createdBy: "system"
      })
      .execute();
    // The customer's insert made its tax row.
    await trx
      .updateTable("customerTax")
      .set({ taxCodeId: `${f.companyId}-vat` })
      .where("customerId", "=", f.customerId)
      .where("companyId", "=", f.companyId)
      .execute();
  });
  return f;
}

/** The rate an untaxed sales line goes out at, and whether the company's
 *  Xero tax rates were read for it. */
async function untaxedSalesLine(f: InvoicedCompany) {
  const loader = new XeroTaxContextLoader(
    f.db,
    { companyId: f.companyId, integration: "xero" },
    xeroProvider(f.companyId)
  );
  const untaxed = { taxCodeId: null, taxPercent: 0, taxAmount: 0 };
  const context = await loader.forLines("sales", [untaxed]);
  return {
    catalogLoaded: context.catalogLoaded,
    taxType: resolveXeroTaxType({
      ...untaxed,
      context,
      documentId: "doc-1",
      direction: "sales",
      netAmount: 100,
      decimalPlaces: 2,
      accountCode: null
    })
  };
}

test("an untaxed sales line goes out at the rate its company maps for Xero", async ({
  db
}) => {
  const f = await createTaxedCompany(db);
  await mapFallback(db, { companyId: f.companyId, integration: "xero" });
  expect(await untaxedSalesLine(f)).toEqual({
    catalogLoaded: true,
    taxType: "ZERORATEDOUTPUT"
  });
});

test("a fallback rate mapped only by another company or provider leaves untaxed lines at NONE, unread", async ({
  db
}) => {
  const f = await createTaxedCompany(db);
  const other = await createInvoicedCompany(db);
  await mapFallback(db, { companyId: other.companyId, integration: "xero" });
  await mapFallback(db, { companyId: f.companyId, integration: "quickbooks" });
  expect(await untaxedSalesLine(f)).toEqual({
    catalogLoaded: false,
    taxType: XERO_NO_TAX
  });
});

// ---------------------------------------------------------------------------
// A supplier memo's recoverable tax
// ---------------------------------------------------------------------------

async function memoTax(
  f: InvoicedCompany,
  row: {
    documentId: string;
    recoverableAmount: number;
    documentType?: string;
    source?: "Sales" | "Purchase";
  }
) {
  const journal = await f.db
    .selectFrom("journal")
    .select("id")
    .where("companyId", "=", f.companyId)
    .executeTakeFirstOrThrow();
  await f.db
    .insertInto("taxLedger")
    .values({
      companyId: f.companyId,
      source: row.source ?? "Purchase",
      documentType: row.documentType ?? "Memo",
      documentId: row.documentId,
      journalId: journal.id,
      postingDate: "2026-09-07",
      taxPercent: 0.2,
      taxableAmount: 1000,
      taxAmount: 200,
      recoverableAmount: row.recoverableAmount,
      createdBy: "system"
    })
    .execute();
}

test("a supplier memo's recoverable share is read from its own Purchase memo tax rows only", async ({
  db
}) => {
  const f = await createInvoicedCompany(db);
  const other = await createInvoicedCompany(db);
  const memoId = `${f.companyId}-memo`;
  const decoys = async (documentId: string) => {
    await memoTax(other, { documentId, recoverableAmount: 7 });
    await memoTax(f, { documentId: `${documentId}-2`, recoverableAmount: 7 });
    await memoTax(f, {
      documentId,
      recoverableAmount: 7,
      documentType: "Purchase Invoice"
    });
    await memoTax(f, { documentId, recoverableAmount: 7, source: "Sales" });
  };
  const share = (id: string) =>
    loadMemoRecoverableShare(f.db, {
      companyId: f.companyId,
      memo: { id, memoId: "CM-1", taxCodeId: "vat", taxAmount: 200 }
    });

  await decoys(memoId);
  await memoTax(f, { documentId: memoId, recoverableAmount: 100 });
  expect(await share(memoId)).toBe(0.5);

  // Posted before the tax ledger: the share is unknown, and it waits.
  const unposted = `${f.companyId}-unposted-memo`;
  await decoys(unposted);
  await expect(share(unposted)).rejects.toMatchObject({
    failure: { errorCode: "UNMAPPED_TAX_CODES", warning: true }
  });
});

// ---------------------------------------------------------------------------
// A credit note an earlier attempt created
// ---------------------------------------------------------------------------

// Xero forgets an Idempotency-Key after six minutes, so a retry whose mapping
// write failed finds the credit note by its number.
test("a supplier credit note a failed attempt created is found by its number, never created twice", async ({
  db
}) => {
  const f = await createInvoicedCompany(db);
  const syncer = new VendorCreditSyncer({
    database: f.db,
    companyId: f.companyId,
    provider: xeroProvider(f.companyId),
    config: { enabled: true, direction: "two-way", owner: "carbon" },
    entityType: "supplierCredit"
  }) as unknown as {
    upsertRemote(data: XeroCreditNoteWrite, localId: string): Promise<string>;
  };
  const payload: XeroCreditNoteWrite = {
    Type: "ACCPAYCREDIT",
    CreditNoteNumber: "CM000001",
    Contact: { ContactID: "contact-1" },
    Date: "2026-09-21",
    Status: "AUTHORISED",
    CurrencyCode: "USD",
    LineItems: [
      {
        Description: "Returned goods",
        Quantity: 1,
        UnitAmount: 250,
        AccountCode: "4400",
        TaxType: "NONE"
      }
    ]
  };
  // An unknown memo: no applications to allocate after the create.
  const memoId = `${f.companyId}-memo`;

  const created = await syncer.upsertRemote(payload, memoId);
  expect(await syncer.upsertRemote(payload, memoId)).toBe(created);
  expect(xero.creditNotes).toHaveLength(1);
});
