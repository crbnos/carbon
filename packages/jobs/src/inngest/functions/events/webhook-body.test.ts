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

  it("INSERT sends the new row as `record`, with no `old` key", () => {
    const body = toWebhookBody(
      { table: "customer", operation: "INSERT", new: row, old: null },
      "co1",
      "42"
    );
    expect(body).toEqual({
      type: "INSERT",
      record: row,
      companyId: "co1",
      table: "customer",
      eventId: "42"
    });
    expect(body).not.toHaveProperty("old");
  });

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

  it("never emits an `old` key for UPDATE when old is missing", () => {
    const body = toWebhookBody(
      { table: "customer", operation: "UPDATE", new: row, old: null },
      "co1",
      "42"
    );
    expect(body).toEqual({
      type: "UPDATE",
      record: row,
      companyId: "co1",
      table: "customer",
      eventId: "42"
    });
    expect(body).not.toHaveProperty("old");
  });

  it("normalises a missing row to null rather than undefined", () => {
    // undefined would drop `record` from the JSON body entirely.
    const body = toWebhookBody(
      { table: "customer", operation: "INSERT" },
      "co1",
      "42"
    );
    expect(body.record).toBeNull();
    expect(Object.keys(body)).toContain("record");
  });

  it("carries the event's table, not the subscription's", () => {
    expect(
      toWebhookBody(
        { table: "salesOrder", operation: "INSERT", new: row },
        "co2",
        "42"
      )
    ).toMatchObject({ table: "salesOrder", companyId: "co2" });
  });
});

describe("signWebhookBody", () => {
  const secret = "whsec_test";
  const body = JSON.stringify({ type: "INSERT", record: { id: "c1" } });

  it("pins a known answer", () => {
    // Computed outside Node (Python's hmac), so a consumer in any language agrees.
    expect(signWebhookBody("whsec_abc", "{}", 1)).toBe(
      "t=1,v1=07301c55760783275ad3b893a15abe1d07b70c8e96b12a204061b23840f0b05b"
    );
  });

  it("changes with the body, the timestamp and the secret", () => {
    const base = signWebhookBody(secret, body, 1);
    expect(signWebhookBody(secret, `${body} `, 1)).not.toBe(base);
    expect(signWebhookBody(secret, body, 2)).not.toBe(base);
    expect(signWebhookBody("whsec_other", body, 1)).not.toBe(base);
  });
});
