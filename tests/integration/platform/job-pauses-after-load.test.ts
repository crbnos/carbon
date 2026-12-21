// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A load runs with triggers off, so a job it brings in Paused opens no pause,
// and a backup taken before pauses were recorded carries none. The restore
// and the import open the missing ones, which the sensor sync reads.

import { openMissingJobPauses } from "@carbon/jobs/backups";
import { createJob } from "@tests/helpers/company";
import { withoutTriggers } from "@tests/helpers/database";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";

test("after a load, a Paused job without a pause opens one from its last change, and a recorded pause is kept", async ({
  company
}) => {
  const unrecorded = await createJob(company, "1");
  const recorded = await createJob(company, "2");
  const jobIds = [unrecorded.jobId, recorded.jobId];
  await withoutTriggers(company.db, async (trx) => {
    await trx
      .updateTable("job")
      .set({ status: "Paused", updatedAt: "2026-12-01T08:00:00.000Z" })
      .where("id", "in", jobIds)
      .where("companyId", "=", company.companyId)
      .execute();
    await trx
      .insertInto("jobPause")
      .values({
        companyId: company.companyId,
        jobId: recorded.jobId,
        pausedAt: "2026-11-30T08:00:00.000Z"
      })
      .execute();
  });

  // Twice: a retried load opens nothing more.
  await openMissingJobPauses(company.db, company.companyId);
  await openMissingJobPauses(company.db, company.companyId);

  const pauses = await company.db
    .selectFrom("jobPause")
    .select([
      "jobId",
      sql<string>`to_char("pausedAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')`.as(
        "pausedAt"
      ),
      "resumedAt"
    ])
    .where("jobId", "in", jobIds)
    .where("companyId", "=", company.companyId)
    .execute();
  const byJob = (a: { jobId: string }, b: { jobId: string }) =>
    a.jobId.localeCompare(b.jobId);
  expect(pauses.toSorted(byJob)).toEqual(
    [
      {
        jobId: unrecorded.jobId,
        pausedAt: "2026-12-01T08:00:00Z",
        resumedAt: null
      },
      {
        jobId: recorded.jobId,
        pausedAt: "2026-11-30T08:00:00Z",
        resumedAt: null
      }
    ].toSorted(byJob)
  );
});
