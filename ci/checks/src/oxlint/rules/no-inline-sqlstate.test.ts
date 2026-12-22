// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { findings, snippets } from "../findings";
import { noInlineSqlstate } from "./no-inline-sqlstate";

describe("no-inline-sqlstate", () => {
  it("flags a SQLSTATE or PostgREST code, compared or in a list", () => {
    expect(
      findings(
        noInlineSqlstate,
        `if (result.error?.code === "23505") {
  fail();
}
if (error.code === "PGRST116") {}
const RETRY = new Set(["40001", '55P03', \`08006\`]);`
      ).map(({ line, snippet }) => [line, snippet])
    ).toEqual([
      [1, '"23505"'],
      [4, '"PGRST116"'],
      [5, '"40001"'],
      [5, "'55P03'"],
      [5, "`08006`"]
    ]);
  });

  it("accepts a kind read through classify, and numbers that are not codes", () => {
    expect(
      snippets(
        noInlineSqlstate,
        `if (classify(result.error)?.kind === "duplicate") fail();
const zip = "10001";
const n = "99999";`
      )
    ).toEqual([]);
  });
});
