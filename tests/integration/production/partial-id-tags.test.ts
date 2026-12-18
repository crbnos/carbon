// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The ERP's read-only list of a job's partial ID tags (`getJobPartialIdTags`):
// the MES makes and voids them, the job page only lists them.

import type { KyselyDatabase } from "@carbon/database/client";
import { type Company, createJob, USER, unwrap } from "@tests/helpers/company";
import { expect, test } from "@tests/helpers/test";
import type { Insertable } from "kysely";
import { getJobPartialIdTags } from "~/modules/production/production.server";

const VIEW_JOBS = { "production.jobs": ["view"] } as const;

/** A tag of the job's assembly; the insert trigger numbers it. */
async function insertTag(
  f: Company,
  jobId: string,
  over: Partial<Insertable<KyselyDatabase["partialIdTag"]>> = {}
) {
  const tag = await f.db
    .insertInto("partialIdTag")
    .values({
      jobId,
      itemId: f.assemblyId,
      quantity: 400,
      unitOfMeasureCode: "EA",
      containerNumber: 1,
      containerCount: 1,
      companyId: f.companyId,
      createdBy: USER,
      ...over
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  return tag.id;
}

// The newest log's tags are the ones an operator looks for; a log's
// containers read 1 of N to N of N.
test("lists a job's tags newest first for a caller with View on Jobs", async ({
  company,
  as
}) => {
  const { jobId } = await createJob(company, "tags", 1500);
  const older = await insertTag(company, jobId, {
    createdAt: "2026-12-17T10:00:00Z"
  });
  const newer = { createdAt: "2026-12-18T10:00:00Z", containerCount: 2 };
  const newerSecond = await insertTag(company, jobId, {
    ...newer,
    containerNumber: 2
  });
  const newerFirst = await insertTag(company, jobId, {
    ...newer,
    containerNumber: 1
  });

  const page = unwrap(
    await getJobPartialIdTags(as.employee(VIEW_JOBS), { jobId })
  );

  expect({ ids: page.rows.map((tag) => tag.id), count: page.count }).toEqual({
    ids: [newerFirst, newerSecond, older],
    count: 3
  });
});

test("refuses a caller without the Jobs page", async ({ company, as }) => {
  const { jobId } = await createJob(company, "tags", 1500);
  await insertTag(company, jobId);

  const result = await getJobPartialIdTags(as.employee({}), { jobId });

  expect(result).toBeRefused({ category: "forbidden" });
});

test("lists no tag of another company's job", async ({
  company,
  otherCompany,
  as
}) => {
  const { jobId } = await createJob(otherCompany, "tags", 1500);
  await insertTag(otherCompany, jobId);

  const page = unwrap(
    await getJobPartialIdTags(as.employee(VIEW_JOBS), { jobId })
  );

  expect(page).toEqual({ rows: [], count: 0 });
});
