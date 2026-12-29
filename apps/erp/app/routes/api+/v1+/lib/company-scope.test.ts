// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { expect, it } from "vitest";
import raw from "~/routes/api+/mcp+/lib/tool-metadata.json";

// What the scope keeps out is in
// `tests/integration/platform/api-company-scope.test.ts`.

it("knows the tables the API scopes to a company from the generated database types", () => {
  const companyTables = (raw as { companyTables: string[] }).companyTables;
  expect(companyTables).toEqual(
    expect.arrayContaining(["customer", "job", "salesOrder", "purchaseInvoice"])
  );
  // Not tenant rows: the company itself, and the user it is not scoped to.
  expect(companyTables).not.toContain("company");
  expect(companyTables).not.toContain("user");
});
