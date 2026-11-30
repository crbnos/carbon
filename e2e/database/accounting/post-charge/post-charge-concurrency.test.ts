// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { sql } from "kysely";
import { postChargeTransaction } from "~/modules/accounting/accounting.service";
import { createCharge } from "../../../helpers/charge";
import { expect, test } from "../../../helpers/test";

test("an edit started after posting's parent lock waits and then refuses", async ({
  connect,
  db
}) => {
  const charge = await createCharge(db);
  const poster = await connect();
  const writer = await connect();
  const posterPid = (
    await sql<{ pid: number }>`SELECT pg_backend_pid() AS pid`.execute(poster)
  ).rows[0]!.pid;
  const writerPid = (
    await sql<{ pid: number }>`SELECT pg_backend_pid() AS pid`.execute(writer)
  ).rows[0]!.pid;
  const headerLocked = Promise.withResolvers<void>();
  const resumePosting = Promise.withResolvers<void>();
  let paused = false;
  const postingDb = poster.withPlugin({
    transformQuery: ({ node }) => node,
    async transformResult({ result }) {
      if (
        !paused &&
        result.rows.some(
          (row) => row.id === charge.chargeId && row.status === "Draft"
        )
      ) {
        paused = true;
        headerLocked.resolve();
        await resumePosting.promise;
      }
      return result;
    }
  });
  let posting:
    | Promise<PromiseSettledResult<{ journalId: string | null }>>
    | undefined;
  let edit: Promise<PromiseSettledResult<unknown>> | undefined;
  try {
    await sql`SET statement_timeout = '5s'`.execute(poster);
    await sql`SET statement_timeout = '5s'`.execute(writer);
    posting = postChargeTransaction(postingDb, charge.args).then(
      (value) => ({ status: "fulfilled" as const, value }),
      (reason) => ({ status: "rejected" as const, reason })
    );
    await Promise.race([
      headerLocked.promise,
      posting.then((result) => {
        if (result.status === "rejected") throw result.reason;
        throw new Error("Posting completed without acquiring the header lock");
      })
    ]);
    edit = writer
      .updateTable("chargeLine")
      .set({
        description: "Too late"
      })
      .where("id", "=", charge.lineId)
      .where("companyId", "=", charge.companyId)
      .execute()
      .then(
        (value) => ({ status: "fulfilled" as const, value }),
        (reason) => ({ status: "rejected" as const, reason })
      );
    // Observe the actual lock wait before allowing posting to read its lines.
    let blocked = false;
    for (let attempt = 0; attempt < 100; attempt++) {
      const observed = await sql<{
        blocked: boolean;
      }>`SELECT ${posterPid} = ANY(pg_blocking_pids(${writerPid})) AS blocked`.execute(
        db
      );
      if (observed.rows[0]?.blocked) {
        blocked = true;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(blocked).toBeTruthy();
    resumePosting.resolve();
    const result = await posting;
    expect(result.status).toEqual("fulfilled");
    const mutation = await edit;
    expect(mutation.status).toEqual("rejected");
    if (mutation.status === "rejected") {
      expect(String(mutation.reason).includes("immutable")).toBeTruthy();
    }
  } finally {
    resumePosting.resolve();
    await posting;
    await edit;
  }
});

test("concurrent posting retries create one journal", async ({
  connect,
  db
}) => {
  const charge = await createCharge(db);
  const left = await connect();
  const right = await connect();
  const results = await Promise.all([
    postChargeTransaction(left, charge.args),
    postChargeTransaction(right, charge.args)
  ]);
  expect(results[0]).toEqual(results[1]);
  expect(
    (
      await db
        .selectFrom("journal")
        .select("id")
        .where("companyId", "=", charge.companyId)
        .where("sourceType", "=", "Charge")
        .execute()
    ).length
  ).toEqual(1);
});

test("concurrent void retries create one reversal journal", async ({
  connect,
  db
}) => {
  const charge = await createCharge(db);
  const left = await connect();
  const right = await connect();
  const posted = await postChargeTransaction(db, charge.args);
  const args = { ...charge.args, type: "void" as const };
  const results = await Promise.all([
    postChargeTransaction(left, args),
    postChargeTransaction(right, args)
  ]);
  expect(results).toEqual([posted, posted]);
  expect(
    (
      await db
        .selectFrom("journal")
        .select("id")
        .where("companyId", "=", charge.companyId)
        .where("sourceType", "=", "Charge")
        .execute()
    ).length
  ).toEqual(2);
  expect(
    (
      await db
        .selectFrom("charge")
        .select("status")
        .where("id", "=", charge.chargeId)
        .where("companyId", "=", charge.companyId)
        .executeTakeFirstOrThrow()
    ).status
  ).toEqual("Voided");
});

test("a line mutation holds the parent lock until commit", async ({
  connect,
  db
}) => {
  const charge = await createCharge(db);
  const writer = await connect();
  const poster = await connect();
  let releaseWriter!: () => void;
  let reportWriterReady!: () => void;
  const writerReady = new Promise<void>((resolve) => {
    reportWriterReady = resolve;
  });
  const writerRelease = new Promise<void>((resolve) => {
    releaseWriter = resolve;
  });
  let heldMutation: Promise<void> | undefined;
  try {
    heldMutation = writer.transaction().execute(async (trx) => {
      await trx
        .updateTable("chargeLine")
        .set({
          description: "Committed before posting"
        })
        .where("id", "=", charge.lineId)
        .where("companyId", "=", charge.companyId)
        .execute();
      reportWriterReady();
      await writerRelease;
    });
    await writerReady;
    await sql`SET lock_timeout = '250ms'`.execute(poster);
    await expect(postChargeTransaction(poster, charge.args)).rejects.toThrow(
      "lock timeout"
    );
    releaseWriter();
    await heldMutation;
    await sql`SET lock_timeout = '0'`.execute(poster);
    const result = await postChargeTransaction(poster, charge.args);
    const descriptions = await db
      .selectFrom("journalLine")
      .select("description")
      .where("journalId", "=", result.journalId!)
      .execute();
    expect(
      descriptions.some(
        (line) => line.description === "Committed before posting"
      )
    ).toEqual(true);
  } finally {
    releaseWriter?.();
    await heldMutation?.catch(() => undefined);
  }
});
