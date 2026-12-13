// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "@carbon/database";
import {
  entityValue,
  listValue,
  nullValue,
  primitiveValue,
  type SearchCriterion
} from "@carbon/ee/workflows";
import { createClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import { runSearch } from "./search";

// What each operator finds, and whose rows, is in the ERP's database tests
// (workflows/search.test.ts).

/** Runs a search, and counts the requests that reached PostgREST. */
async function search(
  criteria: SearchCriterion[],
  { entity = "purchaseOrder", returns = "one" as "one" | "list" } = {},
  respond = () => Response.json([])
) {
  let requests = 0;
  const client = createClient<Database>("http://supabase.test", "key", {
    global: {
      fetch: async () => {
        requests++;
        return respond();
      }
    }
  });
  const outcome = await runSearch({
    client,
    companyId: "co1",
    entity,
    returns,
    criteria
  });
  return { outcome, requests };
}

const criterion = (overrides: Partial<SearchCriterion>): SearchCriterion => ({
  field: "supplierReference",
  operator: "eq",
  value: primitiveValue("string", "acme"),
  ...overrides
});

describe("runSearch", () => {
  it.each<[string, SearchCriterion, string]>([
    [
      "an operator it cannot express",
      criterion({ operator: "isSet" }),
      'We cannot search by "isSet".'
    ],
    [
      // The field goes straight into a PostgREST filter, and a definition
      // saved before a catalog change is never validated again.
      "a field the catalog does not declare",
      criterion({ field: "password" }),
      'We cannot search a purchaseOrder by "password".'
    ],
    [
      "a list, which has no one value to compare",
      criterion({
        value: listValue({ kind: "entity", of: "supplier" }, [
          entityValue("supplier", "s1")
        ]).value
      }),
      'We cannot search "supplierReference" for that kind of value.'
    ]
  ])("refuses %s without reading", async (_, rule, error) => {
    expect(await search([rule])).toEqual({
      outcome: { ok: false, error },
      requests: 0
    });
  });

  it("refuses an entity the catalog does not describe, without reading", async () => {
    expect(await search([], { entity: "unicorn" })).toEqual({
      outcome: { ok: false, error: "We no longer know what a unicorn is." },
      requests: 0
    });
  });

  it("finds nothing ordered against nothing, without reading, as compare does", async () => {
    const rule = criterion({
      field: "orderDate",
      operator: "gt",
      value: nullValue()
    });
    expect(await search([rule])).toEqual({
      outcome: { ok: true, value: nullValue(), matched: 0, dropped: 0 },
      requests: 0
    });
  });

  it("answers a failed read as a failure", async () => {
    const { outcome } = await search([], {}, () =>
      Response.json({ message: "permission denied" }, { status: 403 })
    );
    expect(outcome).toEqual({ ok: false, error: "permission denied" });
  });
});
