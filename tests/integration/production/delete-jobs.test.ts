// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A job's production record keeps the job, so Delete skips it rather than
// failing every job deleted in the same statement.

import { type Company, createJob, seed, USER } from "@tests/helpers/company";
import { systemServiceOf } from "@tests/helpers/handles";
import { expect, test } from "@tests/helpers/test";
import { deleteJobs } from "~/modules/production/production.server";
import { reviewProductionRecordVersion } from "~/modules/production/production.service";

const PRODUCTION = { production: "all" } as const;

const setStatus = (f: Company, jobId: string, status: "Draft" | "Ready") =>
  seed(f, (trx) =>
    trx
      .updateTable("job")
      .set({ status })
      .where("id", "=", jobId)
      .where("companyId", "=", f.companyId)
      .execute()
  );

/** A Draft job with a Reviewed production record: completed, reviewed, then reopened back to Draft. */
async function draftJobWithRecord(f: Company, key: string) {
  const { jobId } = await createJob(f, key);
  await seed(f, (trx) =>
    trx
      .updateTable("job")
      .set({ status: "Completed" })
      .where("id", "=", jobId)
      .where("companyId", "=", f.companyId)
      .execute()
  );
  const ctx = systemServiceOf(
    { db: f.db, companyId: f.companyId, userId: USER },
    f.groupId
  );
  const { error } = await ctx.transaction((tx) =>
    reviewProductionRecordVersion(tx, {
      jobId,
      correctionReason: null,
      timeZone: "UTC",
      now: "2026-11-02T08:00:00.000Z"
    })
  );
  expect(error).toBeNull();
  await setStatus(f, jobId, "Draft");
  return jobId;
}

const jobsLeft = async (f: Company, ids: string[]) =>
  (
    await f.db
      .selectFrom("job")
      .select("id")
      .where("companyId", "=", f.companyId)
      .where("id", "in", ids)
      .orderBy("id")
      .execute()
  ).map((job) => job.id);

test("deletes the Draft jobs and skips one with a production record and one released", async ({
  company: f,
  as
}) => {
  const recorded = await draftJobWithRecord(f, "recorded");
  const { jobId: draft } = await createJob(f, "draft");
  const { jobId: released } = await createJob(f, "released");
  await setStatus(f, released, "Ready");

  const result = await deleteJobs(as.employee(PRODUCTION), {
    ids: [recorded, draft, released]
  });

  expect(result).toEqual({ data: { ids: [draft], skipped: 2 }, error: null });
  expect(await jobsLeft(f, [recorded, draft, released])).toEqual(
    [recorded, released].sort()
  );
});

test("refuses when every job has a production record", async ({
  company: f,
  as
}) => {
  const recorded = await draftJobWithRecord(f, "only");

  const result = await deleteJobs(as.employee(PRODUCTION), {
    ids: [recorded]
  });

  expect(result.data).toBeNull();
  expect(result.error?.message).toBe(
    "A job with a production record cannot be deleted"
  );
  expect(await jobsLeft(f, [recorded])).toEqual([recorded]);
});
