// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Kysely, KyselyDatabase, KyselyTx } from "@carbon/database/client";
import { getNextSequence } from "@carbon/database/sequence";
import { createInvoicedCompany } from "@tests/helpers/payment";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import { resolveAccountingPeriod } from "~/modules/shared/shared.service";

const postingDate = "2026-09-15";

/** In a transaction that fails, not waits, at a lock another one holds.
 *  The timeout counts only time spent waiting on a lock, so it can be short. */
function withoutWaiting<Result>(
  db: Kysely<KyselyDatabase>,
  run: (trx: KyselyTx) => Promise<Result>
) {
  return db.transaction().execute(async (trx) => {
    await sql`SET LOCAL lock_timeout = '200ms'`.execute(trx);
    return run(trx);
  });
}

test("two postings in one period do not wait for each other's period", async ({
  connect,
  db
}) => {
  const { companyId } = await createInvoicedCompany(db);
  const other = await connect();

  // A posting that resolves its period in its transaction, as an inspection's
  // rejection does, and takes its journal number after.
  await db.transaction().execute(async (first) => {
    const period = await resolveAccountingPeriod(
      first,
      companyId,
      postingDate,
      "historical"
    );

    // One that has its period already, as an invoice's posting does, numbers
    // and writes its journal meanwhile. If it waited here, the first would
    // wait for its number in turn: a deadlock.
    await withoutWaiting(other, async (second) => {
      await second
        .insertInto("journal")
        .values({
          companyId,
          accountingPeriodId: period.id,
          journalEntryId: await getNextSequence(
            second,
            "journalEntry",
            companyId
          ),
          sourceType: "Manual",
          status: "Draft",
          postingDate,
          createdBy: "system"
        })
        .execute();
    });

    await getNextSequence(first, "journalEntry", companyId);
  });
});

test("a period cannot close under a posting that resolved it", async ({
  connect,
  db
}) => {
  const { companyId } = await createInvoicedCompany(db);
  const other = await connect();

  await db.transaction().execute(async (posting) => {
    const period = await resolveAccountingPeriod(
      posting,
      companyId,
      postingDate,
      "historical"
    );

    await expect(
      withoutWaiting(other, (closing) =>
        closing
          .updateTable("accountingPeriod")
          .set({ closeStatus: "Closed" })
          .where("id", "=", period.id)
          .where("companyId", "=", companyId)
          .execute()
      )
    ).rejects.toMatchObject({ code: "55P03" }); // lock_not_available
  });
});
