// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { expect, it } from "vitest";
import { searchableTypes } from "./search.server";

const viewOf = (...pages: string[]) =>
  Object.fromEntries(
    pages.map((page) => [
      page,
      { view: ["company-1"], create: [], update: [], delete: [] }
    ])
  );

it("narrows to the type filter only when that type is allowed", () => {
  const quotes = viewOf("sales.quotes");
  expect(searchableTypes(quotes, "company-1", "quote")).toEqual(["quote"]);
  expect(searchableTypes(quotes, "company-1", "purchaseOrder")).toEqual([]);
  expect(searchableTypes(quotes, "company-1", "all")).toEqual([
    "customer",
    "quote",
    "salesRfq",
    "salesOrder"
  ]);
});
