// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { transactionResultUsed } from "./transaction-result-used";

describe("transactionResultUsed", () => {
  const scan = (src: string) =>
    transactionResultUsed.scan("apps/erp/app/modules/x/x.server.ts", src);

  it("transaction-result-used flags a transaction awaited as a statement", () => {
    expect(scan(`  await ctx.transaction(async (tx) => {\n  });`)).toHaveLength(
      1
    );
    expect(
      scan(`    await ctx\n      .transaction(async (tx) => {});`)
    ).toHaveLength(1);
  });

  it("transaction-result-used flags a voided transaction and one on any context", () => {
    expect(scan(`  void ctx.transaction(async (tx) => {});`)).toHaveLength(1);
    expect(scan(`  await system.transaction(async (tx) => {});`)).toHaveLength(
      1
    );
    expect(scan(`  await this.ctx.transaction((tx) => run(tx));`)).toHaveLength(
      1
    );
  });

  it("accepts a transaction whose Result is read", () => {
    expect(
      scan(`  const saved = await ctx.transaction(async (tx) => {});`)
    ).toHaveLength(0);
    expect(scan(`  return ctx.transaction(async (tx) => {});`)).toHaveLength(0);
    expect(
      scan(`  return await ctx.transaction((tx) => run(tx));`)
    ).toHaveLength(0);
  });

  it("leaves a Kysely transaction alone", () => {
    expect(
      scan(`  await db.transaction().execute(async (trx) => {});`)
    ).toHaveLength(0);
  });
});
