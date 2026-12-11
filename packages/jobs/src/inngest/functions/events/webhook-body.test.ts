// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { signWebhookBody, toWebhookBody } from "./webhook-body.ts";

// PUBLIC contract — these cases mirror the deleted `webhook` edge function
// (git history: packages/database/supabase/functions/webhook/index.ts), which
// is what customer endpoints actually received.
describe("toWebhookBody", () => {
  const row = { id: "c1", name: "Acme", companyId: "co1" };
  const prev = { id: "c1", name: "Acme Inc", companyId: "co1" };

  it("UPDATE sends both `record` (new) and `old`", () => {
    expect(
      toWebhookBody(
        { table: "customer", operation: "UPDATE", new: row, old: prev },
        "co1",
        "42"
      )
    ).toEqual({
      type: "UPDATE",
      record: row,
      old: prev,
      companyId: "co1",
      table: "customer",
      eventId: "42"
    });
  });

  it("DELETE takes `record` from OLD and omits `old`", () => {
    // Getting this wrong hands consumers `record: null` on every delete.
    const body = toWebhookBody(
      { table: "customer", operation: "DELETE", new: null, old: row },
      "co1",
      "42"
    );
    expect(body).toEqual({
      type: "DELETE",
      record: row,
      companyId: "co1",
      table: "customer",
      eventId: "42"
    });
    expect(body).not.toHaveProperty("old");
  });

  it("TRUNCATE behaves like DELETE", () => {
    expect(
      toWebhookBody(
        { table: "customer", operation: "TRUNCATE", new: null, old: row },
        "co1",
        "42"
      )
    ).toEqual({
      type: "TRUNCATE",
      record: row,
      companyId: "co1",
      table: "customer",
      eventId: "42"
    });
  });
});

describe("signWebhookBody", () => {
  it("pins a known answer", () => {
    // Computed outside Node (Python's hmac), so a consumer in any language agrees.
    expect(signWebhookBody("whsec_abc", "{}", 1)).toBe(
      "t=1,v1=07301c55760783275ad3b893a15abe1d07b70c8e96b12a204061b23840f0b05b"
    );
  });
});
