// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { searchScope } from "./search.server";

const viewOf = (...pages: string[]) =>
  Object.fromEntries(
    pages.map((page) => [
      page,
      { view: ["company-1"], create: [], update: [], delete: [] }
    ])
  );

const typesOf = (
  permissions: ReturnType<typeof viewOf> | null,
  filter?: string
) => searchScope(permissions, "company-1", filter).entityTypes;

describe("searchScope", () => {
  it("searches employees on Employees View, not on a Users page", () => {
    expect(searchScope(viewOf("people.employees"), "company-1")).toEqual({
      entityTypes: ["employee"],
      linkPatterns: ["/x/person/%"]
    });
    expect(typesOf(viewOf("users.accounts"))).toEqual([]);
  });

  it("gives a Sales Quotes viewer quotes only, not the records quotes read", () => {
    expect(typesOf(viewOf("sales.quotes"))).toEqual(["quote"]);
  });

  it("gives a Price Lists viewer no customers", () => {
    expect(typesOf(viewOf("sales.priceLists"))).toEqual([]);
    expect(typesOf(viewOf("sales.customers"))).toEqual(["customer"]);
  });

  it("searches purchase orders, sales orders and suppliers on their own pages only", () => {
    expect(typesOf(viewOf("purchasing.purchaseOrders"))).toEqual([
      "purchaseOrder"
    ]);
    expect(typesOf(viewOf("sales.salesOrders"))).toEqual(["salesOrder"]);
    expect(typesOf(viewOf("purchasing.suppliers"))).toEqual(["supplier"]);
  });

  it("searches nothing without a record page", () => {
    expect(searchScope({}, "company-1")).toEqual({
      entityTypes: [],
      linkPatterns: []
    });
    expect(typesOf(null)).toEqual([]);
  });

  it("searches only the item links of the item pages a person can view", () => {
    // The pattern goes to the query, so parts cannot crowd out materials.
    expect(searchScope(viewOf("parts.materials"), "company-1")).toEqual({
      entityTypes: ["item"],
      linkPatterns: ["/x/material/%"]
    });
    expect(
      searchScope(viewOf("parts.parts", "parts.tools"), "company-1")
        .linkPatterns
    ).toEqual(["/x/part/%", "/x/tool/%"]);
  });

  it("reads the page in the caller's company only", () => {
    expect(
      searchScope(viewOf("sales.quotes"), "company-2").entityTypes
    ).toEqual([]);
  });

  it("narrows to the type filter only when that type is allowed", () => {
    const quotes = viewOf("sales.quotes", "sales.customers");
    expect(typesOf(quotes, "quote")).toEqual(["quote"]);
    expect(typesOf(quotes, "purchaseOrder")).toEqual([]);
    expect(searchScope(quotes, "company-1", "all")).toEqual({
      entityTypes: ["customer", "quote"],
      linkPatterns: ["/x/customer/%", "/x/quote/%"]
    });
  });
});
