// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { gateViaPermissions } from "./gate-via-permissions";

const lines = (
  contents: string,
  file = "apps/erp/app/modules/sales/sales.server.ts"
) => gateViaPermissions.scan(file, contents).map(({ line }) => line);

describe("gate-via-permissions", () => {
  it("gate-via-permissions flags a gate written as a literal, in a permission, an authorize and a has", () => {
    expect(
      lines(`export const updateQuote = defineServiceFn({
  permission: { "sales.quotes": "Edit" },
});
await authorize(request, { documents: "View" });
permissions.has({ ...Permissions.Sales.Quotes.View, "quality.issues": "Create" });`)
    ).toEqual([2, 4, 5]);
  });

  it("passes a Permissions entry, a spread of them and a page-keyed object that is not a gate", () => {
    expect(
      lines(`const a = Permissions.Sales.Quotes.Edit;
const b = { ...Permissions.Sales.Returns.Edit, ...Permissions.Quality.Issues.Create };
const levels = { "sales.quotes": "None" };
const label = { status: "View" };`)
    ).toEqual([]);
  });

  it.each([
    [
      "the access registry, which builds the namespace",
      "packages/database/src/access/resolve.ts"
    ],
    [
      "a generated file, which serializes its gates as JSON",
      "packages/ee/src/workflows/catalog/actions.generated.ts"
    ]
  ])("leaves %s", (_name, file) => {
    expect(lines(`const gate = { "sales.quotes": "Edit" };`, file)).toEqual([]);
  });
});
