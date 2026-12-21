// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Review and Confirm as a caller runs them: the gates, the refusals and what
// each leaves stored. Two writers at once: the *-concurrency files.

import type { callersOf } from "@tests/helpers/callers";
import {
  type Company,
  createJob,
  USER,
  unwrap,
  seedBatch
} from "@tests/helpers/company";
import { systemServiceOf } from "@tests/helpers/handles";
import { expect, test } from "@tests/helpers/test";
import {
  confirmProductionRecord,
  getProductionRecord,
  reviewProductionRecord
} from "~/modules/production/production.server";
import { reviewProductionRecordVersion } from "~/modules/production/production.service";

type Callers = ReturnType<typeof callersOf>;

const VIEW = { production: ["view"] } as const;
const EDIT = { production: ["view", "create", "update"] } as const;
const FULL = { production: "all" } as const;

type JobStatus = "Completed" | "Closed" | "In Progress";

const setJob = (
  f: Company,
  jobId: string,
  values: { status?: JobStatus; quantity?: number }
) =>
  seedBatch(f, (trx) =>
    trx
      .updateTable("job")
      .set(values)
      .where("id", "=", jobId)
      .where("companyId", "=", f.companyId)
      .execute()
  );

async function jobIn(f: Company, key: string, status: JobStatus = "Completed") {
  const { jobId } = await createJob(f, key);
  await setJob(f, jobId, { status });
  return jobId;
}

const versionsOf = (f: Company, jobId: string) =>
  f.db
    .selectFrom("productionRecord")
    .select(["id", "version", "status", "snapshotHash"])
    .where("jobId", "=", jobId)
    .where("companyId", "=", f.companyId)
    .orderBy("version")
    .execute();

const statuses = async (f: Company, jobId: string) =>
  (await versionsOf(f, jobId)).map(({ version, status }) => ({
    version,
    status
  }));

const review = (as: Callers, jobId: string, correctionReason?: string) =>
  reviewProductionRecord(as.employee(EDIT), { jobId, correctionReason });

async function latest(f: Company, jobId: string) {
  const versions = await versionsOf(f, jobId);
  return versions.at(-1)!;
}

const confirm = (
  as: Callers,
  jobId: string,
  record: { id: string; snapshotHash: string }
) =>
  confirmProductionRecord(as.employee(FULL), {
    jobId,
    recordId: record.id,
    snapshotHash: record.snapshotHash
  });

async function confirmed(f: Company, as: Callers, jobId: string) {
  expect(await review(as, jobId)).toBeOk();
  expect(await confirm(as, jobId, await latest(f, jobId))).toBeOk();
}

test("Review refuses a job that is not completed", async ({
  company: f,
  as
}) => {
  const jobId = await jobIn(f, "running", "In Progress");

  const settled = await review(as, jobId);

  expect(settled).toBeRefused({
    message: "Review opens when the Job is completed."
  });
  expect(await statuses(f, jobId)).toEqual([]);
});

test("Review of a Closed job saves version 1 as Reviewed", async ({
  company: f,
  as
}) => {
  const jobId = await jobIn(f, "closed", "Closed");

  const settled = await review(as, jobId);

  expect(settled).toBeOk();
  expect(unwrap(settled).version).toBe(1);
  expect(await statuses(f, jobId)).toEqual([
    { version: 1, status: "Reviewed" }
  ]);
});

test("a correction of a Confirmed version needs a reason", async ({
  company: f,
  as
}) => {
  const jobId = await jobIn(f, "correct");
  await confirmed(f, as, jobId);

  const refused = await review(as, jobId);
  const corrected = await review(as, jobId, "Wrong lot recorded");

  expect(refused).toBeRefused({ message: "A correction needs a reason." });
  expect(corrected).toBeOk();
  expect(await statuses(f, jobId)).toEqual([
    { version: 1, status: "Confirmed" },
    { version: 2, status: "Reviewed" }
  ]);
});

test("Confirm refuses a job reopened since the review", async ({
  company: f,
  as
}) => {
  const jobId = await jobIn(f, "reopened");
  await review(as, jobId);
  await setJob(f, jobId, { status: "In Progress" });

  const settled = await confirm(as, jobId, await latest(f, jobId));

  expect(settled).toBeRefused({
    message: "Confirm opens when the Job is completed."
  });
  expect(await statuses(f, jobId)).toEqual([
    { version: 1, status: "Reviewed" }
  ]);
});

test("Confirm refuses when the job changed since the review", async ({
  company: f,
  as
}) => {
  const jobId = await jobIn(f, "changed");
  await review(as, jobId);
  await setJob(f, jobId, { quantity: 7 });

  const settled = await confirm(as, jobId, await latest(f, jobId));

  expect(settled).toBeRefused({
    message: "The Job changed since the review. Review it again."
  });
  expect(await statuses(f, jobId)).toEqual([
    { version: 1, status: "Reviewed" }
  ]);
});

test("Confirm accepts a version when only the item's name changed since the review", async ({
  company: f,
  as
}) => {
  const jobId = await jobIn(f, "renamed");
  await review(as, jobId);
  await seedBatch(f, (trx) =>
    trx
      .updateTable("item")
      .set({ name: "Renamed assembly" })
      .where("id", "=", f.assemblyId)
      .where("companyId", "=", f.companyId)
      .execute()
  );

  const settled = await confirm(as, jobId, await latest(f, jobId));

  expect(settled).toBeOk();
  expect(await statuses(f, jobId)).toEqual([
    { version: 1, status: "Confirmed" }
  ]);
});

test("Confirm refuses a version reviewed again since the page loaded", async ({
  company: f,
  as
}) => {
  const jobId = await jobIn(f, "rereviewed");
  await review(as, jobId);
  const onScreen = await latest(f, jobId);
  await setJob(f, jobId, { quantity: 7 });
  await review(as, jobId);

  const settled = await confirm(as, jobId, onScreen);

  expect(settled).toBeRefused({
    message:
      "The production record changed since you opened it. Reload the page."
  });
  expect(await statuses(f, jobId)).toEqual([
    { version: 1, status: "Reviewed" }
  ]);
});

test("Confirm refuses a record of another job", async ({ company: f, as }) => {
  const jobId = await jobIn(f, "mine");
  const otherJobId = await jobIn(f, "theirs");
  await review(as, jobId);
  await review(as, otherJobId);

  const settled = await confirm(as, jobId, await latest(f, otherJobId));

  expect(settled).toBeRefused({
    message: "The production record could not be found."
  });
  expect(await statuses(f, otherJobId)).toEqual([
    { version: 1, status: "Reviewed" }
  ]);
});

test("confirming a correction supersedes only that job's Confirmed version", async ({
  company: f,
  as
}) => {
  const jobId = await jobIn(f, "corrected");
  const otherJobId = await jobIn(f, "untouched");
  await confirmed(f, as, jobId);
  await confirmed(f, as, otherJobId);
  await review(as, jobId, "Wrong lot recorded");

  const settled = await confirm(as, jobId, await latest(f, jobId));

  expect(settled).toBeOk();
  expect(await statuses(f, jobId)).toEqual([
    { version: 1, status: "Superseded" },
    { version: 2, status: "Confirmed" }
  ]);
  expect(await statuses(f, otherJobId)).toEqual([
    { version: 1, status: "Confirmed" }
  ]);
});

test("another company's job is not found by get, Review or Confirm", async ({
  company: f,
  otherCompany: other,
  as
}) => {
  const otherJobId = await jobIn(other, "foreign");
  const otherCtx = systemServiceOf(
    { db: other.db, companyId: other.companyId, userId: USER },
    other.groupId
  );
  const reviewed = await otherCtx.transaction((tx) =>
    reviewProductionRecordVersion(tx, {
      jobId: otherJobId,
      correctionReason: null,
      timeZone: "UTC",
      now: "2026-11-02T08:00:00.000Z"
    })
  );
  expect(reviewed).toBeOk();
  const record = await latest(other, otherJobId);

  const got = await getProductionRecord(as.employee(VIEW), {
    jobId: otherJobId
  });
  const reviewedAgain = await review(as, otherJobId);
  const confirmedThere = await confirm(as, otherJobId, record);

  expect(
    [got, reviewedAgain, confirmedThere].map((r) =>
      r.isErr() ? r.error.message : null
    )
  ).toEqual([
    "The job could not be found.",
    "The job could not be found.",
    "The job could not be found."
  ]);
  expect(await versionsOf(other, otherJobId)).toEqual([record]);
});

test("a caller with View on Jobs cannot review, and with Edit cannot confirm", async ({
  company: f,
  as
}) => {
  const jobId = await jobIn(f, "gated");

  const viewer = await reviewProductionRecord(as.employee(VIEW), { jobId });
  expect(viewer).toBeRefused({ category: "forbidden" });
  expect(await statuses(f, jobId)).toEqual([]);

  await review(as, jobId);
  const record = await latest(f, jobId);
  const editor = await confirmProductionRecord(as.employee(EDIT), {
    jobId,
    recordId: record.id,
    snapshotHash: record.snapshotHash
  });

  expect(editor).toBeRefused({ category: "forbidden" });
  expect(await statuses(f, jobId)).toEqual([
    { version: 1, status: "Reviewed" }
  ]);
});
