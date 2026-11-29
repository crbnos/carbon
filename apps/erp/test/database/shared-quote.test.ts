// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Runs against the local stack (SUPABASE_DB_URL and the PostgREST `crbn up`
// started); skipped without one. The share link is the only credential, so
// what getSharedQuote returns is what anyone holding the link gets.

import { getSharedQuote } from "~/modules/sales/sales.service";
import { createCompany, type Company, seed, USER } from "./fixtures/company";
import { hasLocalDatabase } from "./fixtures/database";
import { expect, test } from "./test";

let f: Company;
let quoteId: string;
let linkId: string;

test.beforeAll(async ({ fileDb }) => {
  if (!hasLocalDatabase) return;
  f = await createCompany(fileDb);
  quoteId = crypto.randomUUID();
  linkId = crypto.randomUUID();

  await seed(f, async (trx) => {
    await trx
      .insertInto("quote")
      .values({
        id: quoteId,
        quoteId: "Q-1",
        customerId: f.customerId,
        status: "Sent",
        currencyCode: "USD",
        exchangeRate: 1,
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("externalLink")
      .values({
        id: linkId,
        documentType: "Quote",
        documentId: quoteId,
        customerId: f.customerId,
        companyId: f.companyId
      })
      .execute();
    await trx
      .updateTable("quote")
      .set({ externalLinkId: linkId })
      .where("id", "=", quoteId)
      .where("companyId", "=", f.companyId)
      .execute();
  });
});

async function setDigitalQuotes(enabled: boolean) {
  await f.db
    .updateTable("companySettings")
    .set({ digitalQuoteEnabled: enabled })
    .where("id", "=", f.companyId)
    .execute();
}

test("opens the quote while Digital Quotes is on", async ({ client }) => {
  await setDigitalQuotes(true);
  expect((await getSharedQuote(client, linkId))?.id).toBe(quoteId);
});

test("opens nothing while Digital Quotes is off", async ({ client }) => {
  await setDigitalQuotes(false);
  expect(await getSharedQuote(client, linkId)).toBeNull();
});

test("opens nothing for a link that names no quote", async ({ client }) => {
  await setDigitalQuotes(true);
  expect(await getSharedQuote(client, crypto.randomUUID())).toBeNull();
});
