// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

// A deleted QuickBooks payment arrives as a bare id. The payments it names are
// voided, so a row too many reverses someone else's money.

import { findPaymentCompositesByRemoteId } from "@carbon/ee/accounting";
import {
  type InvoicedCompany,
  createInvoicedCompany
} from "../../../helpers/payment";
import { expect, test } from "../../../helpers/test";

async function map(
  f: InvoicedCompany,
  externalId: string | null,
  row: { integration?: string; entityType?: string } = {}
) {
  await f.db
    .insertInto("externalIntegrationMapping")
    .values({
      entityType: row.entityType ?? "payment",
      entityId: crypto.randomUUID(),
      integration: row.integration ?? "quickbooks",
      externalId,
      companyId: f.companyId
    })
    .execute();
}

test("a deleted provider payment resolves to its own company's and provider's recorded payments only", async ({
  client,
  db
}) => {
  const otherCompany = await createInvoicedCompany(db);
  const company = await createInvoicedCompany(db);
  await map(company, "bill:bill-9:bp_1");
  await map(company, "inv-7:bp_1");
  await map(company, "bill:bill-8:bp_1", { integration: "xero" });
  await map(company, "bill:bill-7:bp_1", { entityType: "bill" });
  // `_` matches any character in LIKE, and `xbp_1` only ends alike.
  await map(company, "bill:bill-6:bpX1");
  await map(company, "bill:bill-5:xbp_1");
  await map(company, null);
  await map(otherCompany, "bill:bill-9:bp_1");
  await map(otherCompany, "bill:bill-4:bp_1");

  const composites = await findPaymentCompositesByRemoteId(client, {
    companyId: company.companyId,
    integration: "quickbooks",
    paymentRemoteId: "bp_1"
  });
  expect(composites.sort()).toEqual(["bill:bill-9:bp_1", "inv-7:bp_1"]);

  await expect(
    findPaymentCompositesByRemoteId(client, {
      companyId: company.companyId,
      integration: "quickbooks",
      paymentRemoteId: "never-synced"
    })
  ).resolves.toEqual([]);
});
