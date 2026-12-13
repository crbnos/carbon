// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { getNextSequence, getNextSequences } from "@carbon/database/sequence";
import { type Db, testId, withoutTriggers } from "@tests/helpers/database";
import { expect, test } from "@tests/helpers/test";
import { describe } from "vitest";

const table = "sequenceTest";

/** A sequence at 5 that steps by 2, in a company of its own. The company is
 *  inserted with foreign keys and triggers off, so it needs no group. */
async function sequenceIn(db: Db) {
  const companyId = `${testId()}-company`;
  await withoutTriggers(db, async (trx) => {
    await trx
      .insertInto("company")
      .values({
        id: companyId,
        name: companyId,
        companyGroupId: companyId,
        baseCurrencyCode: "USD",
        timezone: "America/New_York"
      })
      .execute();
    await trx
      .insertInto("sequence")
      .values({
        table,
        name: "Sequence test",
        prefix: "SQ-",
        suffix: "-X",
        next: 5,
        size: 4,
        step: 2,
        companyId
      })
      .execute();
  });
  return {
    companyId,
    async storedNext() {
      const row = await db
        .selectFrom("sequence")
        .select("next")
        .where("table", "=", table)
        .where("companyId", "=", companyId)
        .executeTakeFirstOrThrow();
      return Number(row.next);
    }
  };
}

describe("getNextSequences against a migrated database", () => {
  test("allocates count numbers in order, one step apart, in one increment", async ({
    db
  }) => {
    const { companyId, storedNext } = await sequenceIn(db);
    const numbers = await db
      .transaction()
      .execute((trx) => getNextSequences(trx, table, companyId, 3));
    expect(numbers).toEqual(["SQ-0007-X", "SQ-0009-X", "SQ-0011-X"]);
    expect(await storedNext()).toBe(11);
  });

  test("continues where getNextSequences stopped, one number at a time", async ({
    db
  }) => {
    const { companyId, storedNext } = await sequenceIn(db);
    const [batch, single] = await db
      .transaction()
      .execute(async (trx) => [
        await getNextSequences(trx, table, companyId, 2),
        await getNextSequence(trx, table, companyId)
      ]);
    expect(batch).toEqual(["SQ-0007-X", "SQ-0009-X"]);
    expect(single).toBe("SQ-0011-X");
    expect(await storedNext()).toBe(11);
  });

  test("allocates nothing for a count of zero", async ({ db }) => {
    const { companyId, storedNext } = await sequenceIn(db);
    const numbers = await db
      .transaction()
      .execute((trx) => getNextSequences(trx, table, companyId, 0));
    expect(numbers).toEqual([]);
    expect(await storedNext()).toBe(5);
  });
});
