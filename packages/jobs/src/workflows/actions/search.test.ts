// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  entityValue,
  listValue,
  nullValue,
  primitiveValue,
  type SearchCriterion
} from "@carbon/ee/workflows";
import { describe, expect, it } from "vitest";
import { planSearch } from "./search";

// What each operator finds, and whose rows, is in the database tests
// (tests/integration/workflows/search.test.ts).

const criterion = (overrides: Partial<SearchCriterion>): SearchCriterion => ({
  field: "supplierReference",
  operator: "eq",
  value: primitiveValue("string", "acme"),
  ...overrides
});

describe("planSearch", () => {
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
  ])("refuses %s without reading", (_, rule, error) => {
    expect(planSearch("purchaseOrder", "one", [rule])).toEqual({
      answer: { ok: false, error }
    });
  });

  it("refuses an entity the catalog does not describe, without reading", () => {
    expect(planSearch("unicorn", "one", [])).toEqual({
      answer: { ok: false, error: "We no longer know what a unicorn is." }
    });
  });

  it("finds nothing ordered against nothing, without reading, as compare does", () => {
    const rule = criterion({
      field: "orderDate",
      operator: "gt",
      value: nullValue()
    });
    expect(planSearch("purchaseOrder", "one", [rule])).toEqual({
      answer: { ok: true, value: nullValue(), matched: 0, dropped: 0 }
    });
  });
});
