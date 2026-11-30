// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { KyselyDatabase } from "@carbon/database/client";
import { getNextSequence, getNextSequences } from "@carbon/database/sequence";
import { type Kysely, sql } from "kysely";
import { describe } from "vitest";
import { testId } from "../../helpers/database";
import { expect, test } from "../../helpers/test";

const table = "sequenceTest";

/** A sequence at 5 that steps by 2, in a company of its own. The company is
 *  inserted with foreign keys and triggers off, so it needs no group. */
async function sequenceIn(db: Kysely<KyselyDatabase>) {
  const companyId = `${testId()}-company`;
  await sql`SET LOCAL session_replication_role = replica`.execute(db);
  await db
    .insertInto("company")
    .values({
      id: companyId,
      name: companyId,
      companyGroupId: companyId,
      baseCurrencyCode: "USD",
      timezone: "America/New_York"
    })
    .execute();
  await db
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
  await sql`SET LOCAL session_replication_role = origin`.execute(db);
  return {
    db,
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
    transaction
  }) => {
    const { db, companyId, storedNext } = await sequenceIn(transaction.db);
    const numbers = await db
      .transaction()
      .execute((trx) => getNextSequences(trx, table, companyId, 3));
    expect(numbers).toEqual(["SQ-0007-X", "SQ-0009-X", "SQ-0011-X"]);
    expect(await storedNext()).toBe(11);
  });

  test("continues where getNextSequences stopped, one number at a time", async ({
    transaction
  }) => {
    const { db, companyId, storedNext } = await sequenceIn(transaction.db);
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

  test("allocates nothing for a count of zero", async ({ transaction }) => {
    const { db, companyId, storedNext } = await sequenceIn(transaction.db);
    const numbers = await db
      .transaction()
      .execute((trx) => getNextSequences(trx, table, companyId, 0));
    expect(numbers).toEqual([]);
    expect(await storedNext()).toBe(5);
  });
});
