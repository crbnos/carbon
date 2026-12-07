// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Confirm and Review of one job's Production Record on two connections. The
// first holds its transaction open until the second waits on its locks, so the
// second always reads after the first commits.

import type { ServiceContext, Settled } from "@carbon/api/service-fn.server";
import { type Company, createJob, seed, USER } from "@tests/helpers/company";
import type { Db } from "@tests/helpers/database";
import { systemServiceOf } from "@tests/helpers/handles";
import { backendPid, waitUntilBlocked } from "@tests/helpers/row-lock-race";
import { expect, test } from "@tests/helpers/test";
import {
  confirmProductionRecordVersion,
  reviewProductionRecordVersion
} from "~/modules/production/production.service";

const NOW = "2026-11-02T08:00:00.000Z";

/** The system caller on its own connection, as the service function runs it. */
const contextOn = (f: Company, db: Db) =>
  systemServiceOf({ db, companyId: f.companyId, userId: USER }, f.groupId);

async function completedJob(f: Company, key: string) {
  const { jobId } = await createJob(f, key);
  await seed(f, (trx) =>
    trx
      .updateTable("job")
      .set({ status: "Completed" })
      .where("id", "=", jobId)
      .where("companyId", "=", f.companyId)
      .execute()
  );
  return jobId;
}

const reviewOn = (
  ctx: ServiceContext,
  jobId: string,
  correctionReason: string | null = null
) =>
  ctx.transaction((tx) =>
    reviewProductionRecordVersion(tx, {
      jobId,
      correctionReason,
      timeZone: "UTC",
      now: NOW
    })
  );

const confirmArgs = (
  jobId: string,
  record: { id: string; snapshotHash: string }
) => ({
  jobId,
  recordId: record.id,
  expectedHash: record.snapshotHash,
  timeZone: "UTC",
  now: NOW
});

async function versionsOf(db: Db, f: Company, jobId: string) {
  return db
    .selectFrom("productionRecord")
    .select([
      "id",
      "version",
      "status",
      "correctionReason",
      "previousRecordId",
      "snapshotHash"
    ])
    .where("jobId", "=", jobId)
    .where("companyId", "=", f.companyId)
    .orderBy("version")
    .execute();
}

const statuses = async (db: Db, f: Company, jobId: string) =>
  (await versionsOf(db, f, jobId)).map(({ version, status }) => ({
    version,
    status
  }));

/** Reviews the job and returns its version 1. */
async function reviewed(f: Company, jobId: string) {
  const { error } = await reviewOn(contextOn(f, f.db), jobId);
  expect(error).toBeNull();
  const [v1] = await versionsOf(f.db, f, jobId);
  return v1!;
}

/**
 * Runs `first` on the worker's connection and, while its transaction is still
 * open, starts `second` on another connection; commits only once `second`
 * waits on one of its locks.
 */
async function raceBehind<A, B>(
  f: Company,
  other: Db,
  first: (ctx: ServiceContext) => Promise<A>,
  second: (ctx: ServiceContext) => Promise<B>
) {
  const waiter = await backendPid(other);
  let started: Promise<Settled<B>> | undefined;
  const firstResult = await contextOn(f, f.db).transaction(async (tx) => {
    const result = await first(tx);
    started = contextOn(f, other).transaction((ctx) => second(ctx));
    const pg = tx.asSystem.pg as unknown as Db;
    await waitUntilBlocked(pg, await backendPid(pg), waiter);
    return result;
  });
  return { first: firstResult, second: await started! };
}

test("a Review that waits behind the Confirm of its Reviewed version makes version 2 with the reason given", async ({
  company: f,
  connect
}) => {
  const jobId = await completedJob(f, "review-after-confirm");
  const v1 = await reviewed(f, jobId);

  const { first, second } = await raceBehind(
    f,
    await connect(),
    (tx) => confirmProductionRecordVersion(tx, confirmArgs(jobId, v1)),
    (tx) =>
      reviewProductionRecordVersion(tx, {
        jobId,
        correctionReason: "Wrong lot recorded",
        timeZone: "UTC",
        now: NOW
      })
  );

  expect(first).toEqual({
    data: { recordId: v1.id, version: 1 },
    error: null
  });
  expect(second.error).toBeNull();
  expect(second.data?.version).toBe(2);
  const versions = await versionsOf(f.db, f, jobId);
  expect(
    versions.map(({ version, status, correctionReason, previousRecordId }) => ({
      version,
      status,
      correctionReason,
      previousRecordId
    }))
  ).toEqual([
    {
      version: 1,
      status: "Confirmed",
      correctionReason: null,
      previousRecordId: null
    },
    {
      version: 2,
      status: "Reviewed",
      correctionReason: "Wrong lot recorded",
      previousRecordId: v1.id
    }
  ]);
  expect(versions[1]!.id).toBe(second.data!.recordId);
});

test("a Review with no reason that waits behind the Confirm of its Reviewed version is refused and writes nothing", async ({
  company: f,
  connect
}) => {
  const jobId = await completedJob(f, "review-no-reason");
  const v1 = await reviewed(f, jobId);

  const { first, second } = await raceBehind(
    f,
    await connect(),
    (tx) => confirmProductionRecordVersion(tx, confirmArgs(jobId, v1)),
    (tx) =>
      reviewProductionRecordVersion(tx, {
        jobId,
        correctionReason: null,
        timeZone: "UTC",
        now: NOW
      })
  );

  expect(first.error).toBeNull();
  expect(second.data).toBeNull();
  expect(second.error?.category).toBe("validation");
  expect(await statuses(f.db, f, jobId)).toEqual([
    { version: 1, status: "Confirmed" }
  ]);
});

test("two Confirms of one Reviewed version at once confirm it once and refuse the other", async ({
  company: f,
  connect
}) => {
  const jobId = await completedJob(f, "double-confirm");
  const v1 = await reviewed(f, jobId);
  const confirm = (tx: ServiceContext) =>
    confirmProductionRecordVersion(tx, confirmArgs(jobId, v1));

  const { first, second } = await raceBehind(
    f,
    await connect(),
    confirm,
    confirm
  );

  expect(first).toEqual({
    data: { recordId: v1.id, version: 1 },
    error: null
  });
  expect(second.data).toBeNull();
  expect(second.error?.category).toBe("conflict");
  expect(await statuses(f.db, f, jobId)).toEqual([
    { version: 1, status: "Confirmed" }
  ]);
});

test("a Confirm after the Job's completed quantity changed since the review is refused", async ({
  company: f
}) => {
  const jobId = await completedJob(f, "changed-fact");
  const v1 = await reviewed(f, jobId);
  await seed(f, (trx) =>
    trx
      .updateTable("job")
      .set({ quantityComplete: 1 })
      .where("id", "=", jobId)
      .where("companyId", "=", f.companyId)
      .execute()
  );

  const { data, error } = await contextOn(f, f.db).transaction((tx) =>
    confirmProductionRecordVersion(tx, confirmArgs(jobId, v1))
  );

  expect(data).toBeNull();
  expect(error?.category).toBe("conflict");
  expect(error?.message).toContain("The Job changed since the review");
  expect(await statuses(f.db, f, jobId)).toEqual([
    { version: 1, status: "Reviewed" }
  ]);
});

test("confirming version 2 supersedes the Confirmed version 1 in the same commit", async ({
  company: f,
  connect
}) => {
  const observer = await connect();
  const jobId = await completedJob(f, "supersede");
  const v1 = await reviewed(f, jobId);
  const confirmed = await contextOn(f, f.db).transaction((tx) =>
    confirmProductionRecordVersion(tx, confirmArgs(jobId, v1))
  );
  expect(confirmed.error).toBeNull();
  const correction = await reviewOn(
    contextOn(f, f.db),
    jobId,
    "Operator name corrected"
  );
  expect(correction.error).toBeNull();
  const v2 = (await versionsOf(f.db, f, jobId))[1]!;

  let seenBeforeCommit: Awaited<ReturnType<typeof statuses>> = [];
  const result = await contextOn(f, f.db).transaction(async (tx) => {
    const confirm = await confirmProductionRecordVersion(
      tx,
      confirmArgs(jobId, v2)
    );
    seenBeforeCommit = await statuses(observer, f, jobId);
    return confirm;
  });

  expect(result).toEqual({
    data: { recordId: v2.id, version: 2 },
    error: null
  });
  expect(seenBeforeCommit).toEqual([
    { version: 1, status: "Confirmed" },
    { version: 2, status: "Reviewed" }
  ]);
  expect(await statuses(f.db, f, jobId)).toEqual([
    { version: 1, status: "Superseded" },
    { version: 2, status: "Confirmed" }
  ]);
});
