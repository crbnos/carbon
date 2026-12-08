// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import type { Database } from "@carbon/database";
import { createClient } from "@supabase/supabase-js";
import { expect, it } from "vitest";
import { findPaymentCompositesByRemoteId } from "./payment-tombstone";

// Which rows match is covered against Postgres by
// tests/integration/integrations/accounting-sync/payment-tombstone.ee.test.ts.
it("resolves nothing when the lookup fails, rather than fabricating a void", async () => {
  const client = createClient<Database>("http://localhost", "key", {
    global: {
      fetch: async () => Response.json({ message: "boom" }, { status: 500 })
    }
  });

  expect(
    await findPaymentCompositesByRemoteId(client, {
      companyId: "company-1",
      integration: "quickbooks",
      paymentRemoteId: "bp-1"
    })
  ).toEqual([]);
});
