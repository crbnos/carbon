// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { snippets } from "../findings";
import { noRawOrSearch } from "./no-raw-or-search";

describe("no-raw-or-search", () => {
  it("flags search text interpolated into an .or() ilike", () => {
    expect(
      snippets(
        noRawOrSearch,
        "query.or(\n  `name.ilike.%${args.search}%,id.ilike.%${args.search}%`\n);\nquery.or(`id.ilike.${pattern}`);"
      )
    ).toEqual([
      "`name.ilike.%${args.search}%,id.ilike.%${args.search}%`",
      "`id.ilike.${pattern}`"
    ]);
  });

  it("accepts searchFilter and .or() filters on ids the code built", () => {
    expect(
      snippets(
        noRawOrSearch,
        'query.or(searchFilter(["name"], args.search));\nquery.or(`companyId.eq.${companyId},companyId.is.null`);'
      )
    ).toEqual([]);
  });
});
