// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

// What a batch of voided invoices does in QuickBooks when one void cannot
// reach it. QuickBooks' HTTP API is the faked boundary.

import { SyncFactory } from "@carbon/ee/accounting";
import {
  jsonResponse,
  qboProvider
} from "@packages/ee/src/accounting/providers/provider-test-fixture";
import { seedBatch } from "@tests/helpers/company";
import { createInvoicedCompany } from "@tests/helpers/payment";
import { expect, test } from "@tests/helpers/test";
import { afterAll, vi } from "vitest";

/** The invoice whose reads QuickBooks answers with a server error. */
const UNREACHABLE = "201";
const REACHABLE = "202";
const voidsSent: string[] = [];
const realFetch = globalThis.fetch;
vi.stubGlobal(
  "fetch",
  async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (!url.host.endsWith("quickbooks.api.intuit.com"))
      return realFetch(input, init);
    if (url.pathname.endsWith(`/invoice/${UNREACHABLE}`)) {
      return jsonResponse({ Fault: { Error: [{ Message: "Down" }] } }, 503);
    }
    if (url.pathname.endsWith(`/invoice/${REACHABLE}`)) {
      return jsonResponse({ Invoice: { Id: REACHABLE, SyncToken: "3" } });
    }
    if (url.searchParams.get("operation") === "void") {
      voidsSent.push(JSON.parse(String(init.body)).Id);
      return jsonResponse({ Invoice: { Id: REACHABLE, SyncToken: "4" } });
    }
    throw new Error(`The fake QuickBooks has no ${url.pathname}`);
  }
);
afterAll(() => vi.unstubAllGlobals());

// One server error threw the whole batch, so a void QuickBooks could take
// waited on one it could not.
test("a void QuickBooks cannot answer fails alone, and the batch's other voids go", async ({
  db
}) => {
  const f = await createInvoicedCompany(db);
  const second = `${f.invoiceId}-2`;
  await seedBatch({ db }, async (trx) => {
    await trx
      .updateTable("salesInvoice")
      .set({ status: "Voided" })
      .where("id", "=", f.invoiceId)
      .execute();
    await trx
      .insertInto("salesInvoice")
      .values({
        id: second,
        invoiceId: "TEST-INVOICE-2",
        customerId: f.customerId,
        currencyCode: "EUR",
        exchangeRate: 1.1,
        status: "Voided",
        companyId: f.companyId,
        createdBy: "system"
      })
      .execute();
    await trx
      .insertInto("externalIntegrationMapping")
      .values(
        [
          [f.invoiceId, UNREACHABLE],
          [second, REACHABLE]
        ].map(([entityId, externalId]) => ({
          entityType: "invoice",
          entityId: entityId!,
          integration: "quickbooks",
          externalId: externalId!,
          companyId: f.companyId
        }))
      )
      .execute();
  });
  const syncer = SyncFactory.getSyncer({
    database: db,
    companyId: f.companyId,
    provider: qboProvider({ companyId: f.companyId }),
    config: { enabled: true, direction: "two-way", owner: "carbon" },
    entityType: "invoice",
    attempted: { entityType: "invoice", ids: new Map() }
  });

  const batch = await syncer.pushBatchToAccounting([f.invoiceId, second]);

  expect(batch).toEqual({
    results: [
      {
        status: "error",
        action: "none",
        localId: f.invoiceId,
        remoteId: UNREACHABLE,
        error: expect.any(String)
      },
      {
        status: "success",
        action: "deleted",
        localId: second,
        remoteId: REACHABLE
      }
    ],
    successCount: 1,
    errorCount: 1,
    skippedCount: 0
  });
  expect(voidsSent).toEqual([REACHABLE]);
  const voided = await db
    .selectFrom("externalIntegrationMapping")
    .select(["entityId", "metadata"])
    .where("companyId", "=", f.companyId)
    .where("entityType", "=", "invoice")
    .orderBy("entityId")
    .execute();
  expect(voided).toEqual([
    {
      entityId: f.invoiceId,
      metadata: expect.not.objectContaining({ voided: true })
    },
    { entityId: second, metadata: expect.objectContaining({ voided: true }) }
  ]);
});
