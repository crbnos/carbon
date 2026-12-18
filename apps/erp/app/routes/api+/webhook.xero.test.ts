// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { expect, it } from "vitest";
import { action } from "./webhook.xero";

// The tests set no XERO_WEBHOOK_SECRET. Signed deliveries: `tests/integration/integrations/webhooks.test.ts`.
it("refuses every delivery while no webhook secret is configured", async () => {
  for (const body of ["", "{}", '{"events":[]}']) {
    const result = await action({
      request: new Request("http://localhost/api/webhook/xero", {
        method: "POST",
        body
      })
    } as never);
    expect(result).toMatchObject({ init: { status: 401 } });
  }
});
