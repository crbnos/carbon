// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Two Reviews of one Completed job on two connections. The first holds its
// transaction open until the second is blocked, so the second always reads
// after the first commits: it must join the Reviewed version, not make another.

import type { KyselyDatabase } from "@carbon/database/client";
import {
  type Company,
  createJob,
  USER,
  unwrap,
  seedBatch
} from "@tests/helpers/company";
import type { Db } from "@tests/helpers/database";
import { systemServiceOf } from "@tests/helpers/handles";
import { expect, test } from "@tests/helpers/test";
import { sql, type Transaction } from "kysely";
import { reviewProductionRecordVersion } from "~/modules/production/production.service";

/** The system caller on its own connection, as the service function runs it. */
const contextOn = (f: Company, db: Db) =>
  systemServiceOf({ db, companyId: f.companyId, userId: USER }, f.groupId);

/** Waits until a backend is blocked behind this transaction's locks. */
async function waitForBlockedWriter(trx: Transaction<KyselyDatabase>) {
  await expect
    .poll(
      async () => {
        const { rows } = await sql<{ pid: number }>`
          SELECT pid FROM pg_locks
          WHERE NOT granted AND pg_backend_pid() = ANY(pg_blocking_pids(pid))
        `.execute(trx);
        return rows[0]?.pid;
      },
      { timeout: 10_000 }
    )
    .toBeTypeOf("number");
}

test("two concurrent Reviews of a Completed job leave one Reviewed version", async ({
  company: f,
  connect
}) => {
  const second = await connect();
  const { jobId } = await createJob(f);
  await seedBatch(f, (trx) =>
    trx
      .updateTable("job")
      .set({ status: "Completed" })
      .where("id", "=", jobId)
      .where("companyId", "=", f.companyId)
      .execute()
  );
  const args = {
    jobId,
    correctionReason: null,
    timeZone: "UTC",
    now: "2026-11-02T08:00:00.000Z"
  };

  const startSecondReview = () =>
    contextOn(f, second).transaction((other) =>
      reviewProductionRecordVersion(other, args)
    );
  let secondReview: ReturnType<typeof startSecondReview> | undefined;
  const first = await contextOn(f, f.db).transaction(async (tx) => {
    const review = await reviewProductionRecordVersion(tx, args);
    secondReview = startSecondReview();
    await waitForBlockedWriter(tx.asSystem.pg as Transaction<KyselyDatabase>);
    return review;
  });
  const joined = await secondReview!;

  expect(first).toBeOk();
  expect(joined).toBeOk();
  expect(unwrap(joined)).toEqual(unwrap(first));
  const records = await f.db
    .selectFrom("productionRecord")
    .select(["id", "version", "status"])
    .where("jobId", "=", jobId)
    .where("companyId", "=", f.companyId)
    .execute();
  expect(records).toEqual([
    { id: unwrap(first).recordId, version: 1, status: "Reviewed" }
  ]);
});
