// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

// A QuickBooks Online bill pulled onto the Carbon purchase invoice it is
// mapped to, over the real syncer and mappings. QuickBooks' HTTP API is the
// one faked boundary.

import {
  getProviderIntegration,
  ProviderID,
  QboBillSyncer,
  type QboProvider,
  upsertAccountMappings
} from "@carbon/ee/accounting";
import { type Company, seedBatch, USER } from "@tests/helpers/company";
import { expect, test } from "@tests/helpers/test";
import { afterAll, vi } from "vitest";

/** QuickBooks quotes the rate as home units per one EUR: 1.25 USD. */
const remoteBill = {
  Id: "qb-1",
  SyncToken: "0",
  VendorRef: { value: "vendor-99" },
  CurrencyRef: { value: "EUR" },
  ExchangeRate: 1.25,
  TotalAmt: 80,
  Balance: 80,
  TxnDate: "2026-09-07",
  Line: [
    {
      Amount: 80,
      DetailType: "AccountBasedExpenseLineDetail",
      AccountBasedExpenseLineDetail: { AccountRef: { value: "2125" } }
    }
  ]
};

const realFetch = globalThis.fetch;
vi.stubGlobal(
  "fetch",
  async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (
      url.hostname !== "quickbooks.api.intuit.com" &&
      url.hostname !== "sandbox-quickbooks.api.intuit.com"
    )
      return realFetch(input, init);
    const path = url.pathname.replace(/^\/v3\/company\/[^/]+/, "");
    if ((init.method ?? "GET") === "GET" && path === "/bill/qb-1")
      return Response.json({ Bill: remoteBill });
    throw new Error(`fake QuickBooks: ${init.method} ${path}`);
  }
);
afterAll(() => vi.unstubAllGlobals());

const metadata = {
  credentials: {
    type: "oauth2",
    accessToken: "fake-access",
    refreshToken: "fake-refresh",
    providerMetadata: { realmId: "fake-realm" }
  }
};

/** A Draft USD purchase invoice mapped to QuickBooks bill `qb-1`, its
 *  supplier mapped to vendor `vendor-99` and its supplies account to `2125`. */
async function mappedBill(company: Company) {
  const billId = `${company.prefix}-bill`;
  await seedBatch(company, async (trx) => {
    const interaction = await trx
      .insertInto("supplierInteraction")
      .values({ supplierId: company.supplierId, companyId: company.companyId })
      .returning("id")
      .executeTakeFirstOrThrow();
    await trx
      .insertInto("purchaseInvoice")
      .values({
        id: billId,
        invoiceId: billId,
        supplierId: company.supplierId,
        supplierInteractionId: interaction.id,
        currencyCode: "USD",
        exchangeRate: 1,
        status: "Draft",
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("companyIntegration")
      .values({
        id: "quickbooks",
        companyId: company.companyId,
        active: true,
        metadata: JSON.stringify(metadata)
      })
      .execute();
    await trx
      .insertInto("externalIntegrationMapping")
      .values(
        [
          { entityType: "bill", entityId: billId, externalId: "qb-1" },
          {
            entityType: "vendor",
            entityId: company.supplierId,
            externalId: "vendor-99"
          }
        ].map((row) => ({
          ...row,
          integration: "quickbooks",
          companyId: company.companyId
        }))
      )
      .execute();
  });
  await upsertAccountMappings(company.db, {
    companyId: company.companyId,
    integration: "quickbooks",
    userId: USER,
    mappings: [
      {
        accountId: company.account("supplies"),
        externalId: "2125",
        externalCode: "2125",
        externalName: "Supplies"
      }
    ]
  });
  return billId;
}

const billOf = (company: Company, id: string) =>
  company.db
    .selectFrom("purchaseInvoice")
    .select(["supplierId", "currencyCode", "exchangeRate", "totalAmount"])
    .where("id", "=", id)
    .where("companyId", "=", company.companyId)
    .executeTakeFirstOrThrow();

test("a pulled foreign bill stores Carbon's rate and its document amounts on its own company's invoice only", async ({
  client,
  company,
  otherCompany,
  connect
}) => {
  const billId = await mappedBill(company);
  const otherBillId = await mappedBill(otherCompany);
  const otherBefore = await billOf(otherCompany, otherBillId);

  const syncer = new QboBillSyncer({
    // A pool of its own: the pull's transaction holds one connection while
    // the syncer reads its mappings on another.
    database: await connect({ maxConnections: 2 }),
    companyId: company.companyId,
    provider: getProviderIntegration(
      client,
      company.companyId,
      ProviderID.QUICKBOOKS,
      metadata as never
    ) as QboProvider,
    config: { enabled: true, direction: "two-way", owner: "accounting" },
    entityType: "bill"
  });

  await expect(syncer.pullFromAccounting("qb-1")).resolves.toMatchObject({
    status: "success",
    localId: billId
  });

  // Carbon's rate is the reciprocal: 0.8 EUR per USD, so 80 EUR is 100 USD.
  expect(await billOf(company, billId)).toMatchObject({
    supplierId: company.supplierId,
    currencyCode: "EUR",
    exchangeRate: 0.8,
    totalAmount: 100
  });
  expect(
    await company.db
      .selectFrom("purchaseInvoiceLine")
      .select([
        "accountId",
        "supplierUnitPrice",
        "supplierTaxAmount",
        "exchangeRate"
      ])
      .where("invoiceId", "=", billId)
      .where("companyId", "=", company.companyId)
      .execute()
  ).toEqual([
    {
      accountId: company.account("supplies"),
      supplierUnitPrice: 80,
      supplierTaxAmount: 0,
      exchangeRate: 0.8
    }
  ]);
  expect(await billOf(otherCompany, otherBillId)).toEqual(otherBefore);
});
