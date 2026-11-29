// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

// A deleted QuickBooks payment arrives as a bare id. The payments it names are
// voided, so a row too many reverses someone else's money.

import { findPaymentCompositesByRemoteId } from "@carbon/ee/accounting";
import { expect } from "vitest";
import { postgrestTest } from "../../fixtures/local-supabase";
import { paymentFixture } from "../../fixtures/payment";

type Fixture = Awaited<ReturnType<typeof paymentFixture>>;

async function map(
  f: Fixture,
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

postgrestTest(
  "a deleted provider payment resolves to its own company's and provider's recorded payments only",
  async (client) => {
    const f = await paymentFixture();
    const other = await paymentFixture();
    try {
      await map(f, "bill:bill-9:bp_1");
      await map(f, "inv-7:bp_1");
      await map(f, "bill:bill-8:bp_1", { integration: "xero" });
      await map(f, "bill:bill-7:bp_1", { entityType: "bill" });
      // `_` matches any character in LIKE, and `xbp_1` only ends alike.
      await map(f, "bill:bill-6:bpX1");
      await map(f, "bill:bill-5:xbp_1");
      await map(f, null);
      await map(other, "bill:bill-9:bp_1");
      await map(other, "bill:bill-4:bp_1");

      const composites = await findPaymentCompositesByRemoteId(client, {
        companyId: f.companyId,
        integration: "quickbooks",
        paymentRemoteId: "bp_1"
      });
      expect(composites.sort()).toEqual(["bill:bill-9:bp_1", "inv-7:bp_1"]);

      await expect(
        findPaymentCompositesByRemoteId(client, {
          companyId: f.companyId,
          integration: "quickbooks",
          paymentRemoteId: "never-synced"
        })
      ).resolves.toEqual([]);
    } finally {
      await f.cleanup();
      await other.cleanup();
    }
  }
);
