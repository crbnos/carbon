// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, expectTypeOf, it } from "vitest";
import { LEVELS, levelReaches } from "./levels";
import { Permissions } from "./permissions";
import { PAGES } from "./registry";
import type { PageGate } from "./resolve";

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

describe("Permissions.all", () => {
  it("needs every page, each at its level", () => {
    const gate = Permissions.all(
      Permissions.Sales.Returns.Edit,
      Permissions.Quality.Issues.Create
    );
    expect(gate).toEqual({
      "sales.returns": "Edit",
      "quality.issues": "Create"
    });
    expectTypeOf(gate).toEqualTypeOf<{
      readonly "sales.returns": "Edit";
      readonly "quality.issues": "Create";
    }>();
  });

  it("refuses a page named twice, whose level the gate could not say", () => {
    Permissions.all(
      // @ts-expect-error each argument reads "sales.quotes is named twice"
      Permissions.Sales.Quotes.View,
      Permissions.Sales.Quotes.Edit
    );
  });

  it("keeps the higher level of a page two gates typed wide both name", () => {
    const wide = (gate: PageGate): PageGate => gate;
    expect(
      Permissions.all(
        wide(Permissions.Sales.Quotes.Edit),
        wide(Permissions.Sales.Quotes.View)
      )
    ).toEqual({ "sales.quotes": "Edit" });
  });
});

describe("Permissions.some", () => {
  it("refuses a some inside a some or an all", () => {
    const either = Permissions.some(
      Permissions.Sales.Quotes.View,
      Permissions.Sales.Returns.View
    );
    // @ts-expect-error a list is no page gate
    Permissions.some(either, Permissions.Quality.Issues.View);
    // @ts-expect-error a list is no page gate
    Permissions.all(either, Permissions.Quality.Issues.View);
  });
});
