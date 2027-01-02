// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The ERP's read-only list of a job's partial ID tags (`getJobPartialIdTags`):
// the MES makes and voids them, the job page only lists them.

import type { KyselyDatabase } from "@carbon/database/client";
import {
  type Company,
  createEmployee,
  createJob,
  USER,
  unwrap
} from "@tests/helpers/company";
import { expect, test } from "@tests/helpers/test";
import type { Insertable } from "kysely";
import { getJobPartialIdTags } from "~/modules/production/production.server";
import { PARTIAL_ID_TAGS_PAGING } from "~/modules/production/production.service";
import { type Cursor, decodeCursor, toPage } from "~/utils/cursor";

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
    .returning(["id", "partialIdTagId"])
    .executeTakeFirstOrThrow();
  return tag;
}

/** One print of a tag's label, by `createdBy` at `createdAt`. */
async function insertPrint(
  f: Company,
  partialIdTagId: string,
  createdBy: string,
  createdAt: string
) {
  await f.db
    .insertInto("partialIdTagPrint")
    .values({
      partialIdTagId,
      output: "PDF",
      companyId: f.companyId,
      createdBy,
      createdAt
    })
    .execute();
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
    ids: [newerFirst.id, newerSecond.id, older.id],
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

// The list shows how often a label was printed and who printed it last, so
// a reprint by someone else changes Last Printed By.
test("gives each tag its print count and its newest print", async ({
  company,
  as
}) => {
  const { jobId } = await createJob(company, "tags", 1500);
  const save = { createdAt: "2026-12-18T09:00:00Z", containerCount: 2 };
  const reprinted = await insertTag(company, jobId, {
    ...save,
    containerNumber: 1
  });
  const never = await insertTag(company, jobId, {
    ...save,
    containerNumber: 2
  });
  const reprinter = await createEmployee(company);
  await insertPrint(company, reprinted.id, USER, "2026-12-18T10:00:00Z");
  await insertPrint(company, reprinted.id, reprinter, "2026-12-18T12:00:00Z");
  await insertPrint(company, reprinted.id, USER, "2026-12-18T11:00:00Z");

  const page = unwrap(
    await getJobPartialIdTags(as.employee(VIEW_JOBS), { jobId })
  );

  expect(
    page.rows.map((tag) => ({
      id: tag.id,
      printCount: tag.printCount,
      lastPrint: tag.lastPrint
    }))
  ).toEqual([
    {
      id: reprinted.id,
      printCount: [{ count: 3 }],
      lastPrint: [
        { createdBy: reprinter, createdAt: "2026-12-18T12:00:00+00:00" }
      ]
    },
    { id: never.id, printCount: [{ count: 0 }], lastPrint: [] }
  ]);
});

// One save makes all its containers at one instant: the page boundary must
// fall between them without losing or repeating one.
test("pages one save's tags in container order, each once", async ({
  company,
  as
}) => {
  const { jobId } = await createJob(company, "tags", 1500);
  const save = { createdAt: "2026-12-18T10:00:00Z", containerCount: 3 };
  const third = await insertTag(company, jobId, {
    ...save,
    containerNumber: 3
  });
  const first = await insertTag(company, jobId, {
    ...save,
    containerNumber: 1
  });
  const second = await insertTag(company, jobId, {
    ...save,
    containerNumber: 2
  });
  const caller = as.employee(VIEW_JOBS);

  // As the job's loader reads it: one row a page, the next from the cursor.
  const seen: string[] = [];
  let cursor: Cursor | null = null;
  for (let pages = 0; pages < 4; pages++) {
    const read = unwrap(
      await getJobPartialIdTags(caller, { jobId, limit: 1, cursor })
    );
    const page = toPage(read.rows, { limit: 1 }, PARTIAL_ID_TAGS_PAGING);
    seen.push(...page.rows.map((tag) => tag.id));
    if (!page.nextCursor) break;
    cursor = decodeCursor(page.nextCursor);
  }

  expect(seen).toEqual([first.id, second.id, third.id]);
});

// Operators quote a tag by the PT number on its label, or by what they wrote
// on it.
test("search finds a tag by its PT number and by its remarks", async ({
  company,
  as
}) => {
  const { jobId } = await createJob(company, "tags", 1500);
  const numbered = await insertTag(company, jobId, {
    containerNumber: 1,
    containerCount: 2
  });
  const remarked = await insertTag(company, jobId, {
    containerNumber: 2,
    containerCount: 2,
    remarks: "Left on the quarantine rack"
  });
  const caller = as.employee(VIEW_JOBS);
  const idsFor = async (search: string) =>
    unwrap(await getJobPartialIdTags(caller, { jobId, search })).rows.map(
      (tag) => tag.id
    );

  expect({
    byNumber: await idsFor(numbered.partialIdTagId ?? ""),
    byRemarks: await idsFor("quarantine")
  }).toEqual({ byNumber: [numbered.id], byRemarks: [remarked.id] });
});

// The Operation column's filter narrows the list to one operation's tags.
test("the operation filter keeps only that operation's tags", async ({
  company,
  as
}) => {
  const { jobId, operationId } = await createJob(company, "tags", 1500);
  const { jobMakeMethodId, processId } = await company.db
    .selectFrom("jobOperation")
    .select(["jobMakeMethodId", "processId"])
    .where("id", "=", operationId)
    .where("companyId", "=", company.companyId)
    .executeTakeFirstOrThrow();
  const inspect = await company.db
    .insertInto("jobOperation")
    .values({
      jobId,
      jobMakeMethodId,
      processId,
      description: "Inspect",
      companyId: company.companyId,
      createdBy: USER
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  const assembled = await insertTag(company, jobId, {
    jobOperationId: operationId,
    containerCount: 2
  });
  await insertTag(company, jobId, {
    jobOperationId: inspect.id,
    containerNumber: 2,
    containerCount: 2
  });

  const page = unwrap(
    await getJobPartialIdTags(as.employee(VIEW_JOBS), {
      jobId,
      filters: [
        { column: "jobOperationId", operator: "in", value: operationId }
      ]
    })
  );

  expect({ ids: page.rows.map((tag) => tag.id), count: page.count }).toEqual({
    ids: [assembled.id],
    count: 1
  });
});
