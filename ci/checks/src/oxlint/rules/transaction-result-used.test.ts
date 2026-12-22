// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { snippets } from "../findings";
import { transactionResultUsed } from "./transaction-result-used";

describe("transaction-result-used", () => {
  it.each([
    "await ctx.transaction(async (tx) => {})",
    "await ctx\n  .transaction(async (tx) => {})",
    "void ctx.transaction(async (tx) => {})",
    "await system.transaction(async (tx) => {})",
    "await this.ctx.transaction((tx) => run(tx))"
  ])("flags a transaction nobody reads: %s", (statement) => {
    expect(snippets(transactionResultUsed, `${statement};`)).toEqual([
      statement
    ]);
  });

  it("accepts a transaction whose Result is read or returned", () => {
    expect(
      snippets(
        transactionResultUsed,
        `const saved = await ctx.transaction(async (tx) => {});
const save = () => ctx.transaction(async (tx) => {});
async function run() {
  return await ctx.transaction((tx) => write(tx));
}`
      )
    ).toEqual([]);
  });

  it("leaves a Kysely transaction alone", () => {
    expect(
      snippets(
        transactionResultUsed,
        "await db.transaction().execute(async (trx) => {});"
      )
    ).toEqual([]);
  });
});
