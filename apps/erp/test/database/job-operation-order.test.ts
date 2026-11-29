// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Runs against the local database (SUPABASE_DB_URL); skipped without one.

// Reordering a job's operations is one statement scoped to the job. It used to
// be one UPDATE per operation, so a reorder that failed halfway left the job
// with half of its new order.

import { updateJobOperationOrder } from "~/modules/production/production.service";
import { type Company, createJob, USER } from "./fixtures/company";
import { expect, test } from "./test";

async function orders(company: Company, jobId: string) {
  const rows = await company.db
    .selectFrom("jobOperation")
    .select(["id", "order"])
    .where("jobId", "=", jobId)
    .where("companyId", "=", company.companyId)
    .execute();
  return Object.fromEntries(rows.map((row) => [row.id, Number(row.order)]));
}

test("a job's operations are reordered together, or not at all", async ({
  company,
  db
}) => {
  const job = await createJob(company, "1");
  const otherJob = await createJob(company, "2");
  const first = await db
    .selectFrom("jobOperation")
    .select(["jobMakeMethodId", "processId"])
    .where("id", "=", job.operationId)
    .executeTakeFirstOrThrow();
  const [second, third] = await db
    .insertInto("jobOperation")
    .values(
      ["Inspect", "Pack"].map((description, i) => ({
        jobId: job.jobId,
        jobMakeMethodId: first.jobMakeMethodId,
        processId: first.processId,
        description,
        order: i + 2,
        companyId: company.companyId,
        createdBy: USER
      }))
    )
    .returning("id")
    .execute();

  await updateJobOperationOrder(db, company.companyId, USER, job.jobId, [
    { id: job.operationId, sortOrder: 3 },
    { id: second.id, sortOrder: 1 },
    { id: third.id, sortOrder: 2 }
  ]);
  const reordered = {
    [job.operationId]: 3,
    [second.id]: 1,
    [third.id]: 2
  };
  expect(await orders(company, job.jobId)).toEqual(reordered);

  // Another job's operation in the list refuses the whole reorder.
  await expect(
    updateJobOperationOrder(db, company.companyId, USER, job.jobId, [
      { id: second.id, sortOrder: 10 },
      { id: otherJob.operationId, sortOrder: 11 }
    ])
  ).rejects.toThrow("1 of 2 rows are not on this document");
  expect(await orders(company, job.jobId)).toEqual(reordered);
  expect(await orders(company, otherJob.jobId)).toEqual({
    [otherJob.operationId]: 1
  });
});
