// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, expectTypeOf, it } from "vitest";
import { LEVELS, levelReaches } from "./levels";
import { Permissions } from "./permissions";
import { PAGES } from "./registry";

/** The gates the tree holds, as `[page, level]`, read back off its leaves. */
function leaves(node: unknown): [string, string][] {
  const entries = Object.entries(node as Record<string, unknown>);
  return entries.flatMap(([key, value]) =>
    typeof value === "string" ? [[key, value]] : leaves(value)
  );
}

describe("Permissions", () => {
  it("names each page's gates up to its maxLevel and no others", () => {
    const expected = PAGES.flatMap((page) =>
      LEVELS.filter(
        (level) => level !== "None" && levelReaches(page.maxLevel, level)
      ).map((level) => [page.id, level])
    );
    expect(leaves(Permissions).sort()).toEqual(expected.sort());
  });

  it("is a page gate at Module.Page.Level, or Module.Level for a one-page module", () => {
    expect(Permissions.Sales.Quotes.Edit).toEqual({ "sales.quotes": "Edit" });
    expect(Permissions.Documents.View).toEqual({ documents: "View" });
    expectTypeOf(Permissions.Sales.Quotes.Edit).toEqualTypeOf<{
      readonly "sales.quotes": "Edit";
    }>();
    // Sync Tie-Out only offers View.
    expectTypeOf(Permissions.Accounting.SyncTieOut).toEqualTypeOf<{
      readonly View: { readonly "accounting.syncTieOut": "View" };
    }>();
  });
});
