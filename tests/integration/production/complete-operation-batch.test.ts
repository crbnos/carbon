// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Completing a batch: the time its shared timer recorded is split between its
// operations by the quantity each was to make, and each job pays for its part.

import {
  type Company,
  createJob,
  createWorkCenter,
  journalLinesOf,
  newJournals,
  stampCutover,
  USER,
  seedBatch
} from "@tests/helpers/company";
import { handlesOf } from "@tests/helpers/handles";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import { batchOperation } from "~/modules/production/production.service";
import { invokePosting } from "~/modules/shared/shared.service";

/**
 * A released batch of three operations, to make 5, 20 and 10, whose shared
 * timer ran from 8:00 to 9:10 (4200 s), or to `endTime`, at a bench of 60 an
 * hour. Each job has one more operation, which waits for the batched one.
 */
async function startedBatch(
  company: Company,
  {
    atBench = true,
    endTime = "2026-11-02T09:10:00Z"
  }: { atBench?: boolean; endTime?: string } = {}
) {
  const { companyId, prefix } = company;
  const batchId = `${prefix}-batch`;
  const processId = `${prefix}-process-1`;
  await stampCutover(company);
  const workCenterId = await createWorkCenter(company);
  const jobs: Awaited<ReturnType<typeof createJob>>[] = [];
  for (const key of ["1", "2", "3"]) jobs.push(await createJob(company, key));
  const operationIds = jobs.map((job) => job.operationId);

  const nextIds = await seedBatch(company, async (trx) => {
    await trx
      .updateTable("accountDefault")
      .set({ laborAbsorptionAccount: company.account("labor-absorption") })
      .where("companyId", "=", companyId)
      .execute();
    await trx
      .insertInto("jobOperationBatch")
      .values({
        id: batchId,
        readableId: "BAT-1",
        processId,
        locationId: company.locationId,
        workCenterId,
        status: "Active",
        companyId,
        createdBy: USER
      })
      .execute();
    const next: string[] = [];
    for (const [index, job] of jobs.entries()) {
      const quantity = [5, 20, 10][index]!;
      await trx
        .updateTable("job")
        .set({ status: "In Progress", quantity })
        .where("id", "=", job.jobId)
        .execute();
      await trx
        .deleteFrom("jobMaterial")
        .where("jobId", "=", job.jobId)
        .execute();
      const { jobMakeMethodId } = await trx
        .updateTable("jobOperation")
        .set({
          processId,
          workCenterId,
          status: "In Progress",
          operationQuantity: quantity,
          targetQuantity: quantity,
          jobOperationBatchId: batchId
        })
        .where("id", "=", job.operationId)
        .returning("jobMakeMethodId")
        .executeTakeFirstOrThrow();
      const { id } = await trx
        .insertInto("jobOperation")
        .values({
          jobId: job.jobId,
          jobMakeMethodId,
          processId,
          description: "Pack",
          status: "Waiting",
          order: 2,
          companyId,
          createdBy: USER
        })
        .returning("id")
        .executeTakeFirstOrThrow();
      await trx
        .insertInto("jobOperationDependency")
        .values({
          jobId: job.jobId,
          operationId: id,
          dependsOnId: job.operationId,
          companyId
        })
        .execute();
      next.push(id);
    }
    await trx
      .insertInto("productionEvent")
      .values({
        jobOperationId: operationIds[0],
        jobOperationBatchId: batchId,
        type: "Labor",
        startTime: "2026-11-02T08:00:00Z",
        endTime,
        workCenterId: atBench ? workCenterId : null,
        employeeId: USER,
        companyId,
        createdBy: USER
      })
      .execute();
    return next;
  });

  return {
    batchId,
    workCenterId,
    operationIds,
    nextIds,
    complete: (
      members: {
        quantity: number;
        scrapQuantity?: number;
        excluded?: boolean;
      }[]
    ) =>
      invokePosting(
        handlesOf(company.ctx),
        "batch-operations",
        {
          type: "complete",
          batchId,
          members: members.map((member, index) => ({
            jobOperationId: operationIds[index]!,
            ...member
          }))
        },
        batchOperation
      )
  };
}

type Batch = Awaited<ReturnType<typeof startedBatch>>;

const ALL_MADE = [{ quantity: 5 }, { quantity: 20 }, { quantity: 10 }];

/** The time recorded for the batch, in the order it ran. */
const timeOf = (company: Company, { batchId }: Batch) =>
  company.db
    .selectFrom("productionEvent")
    .select([
      "jobOperationId",
      sql<string>`to_char("startTime" AT TIME ZONE 'UTC', 'HH24:MI:SS')`.as(
        "from"
      ),
      sql<string>`to_char("endTime" AT TIME ZONE 'UTC', 'HH24:MI:SS')`.as("to"),
      "duration",
      "type",
      "employeeId",
      "postedToGL"
    ])
    .where("jobOperationBatchId", "=", batchId)
    .orderBy("startTime")
    .execute();

const quantitiesOf = (company: Company) =>
  company.db
    .selectFrom("productionQuantity")
    .select(["jobOperationId", "type", "quantity"])
    .where("companyId", "=", company.companyId)
    .orderBy("quantity")
    .execute();

const statusOf = async (company: Company, { batchId }: Batch) =>
  (
    await company.db
      .selectFrom("jobOperationBatch")
      .select("status")
      .where("id", "=", batchId)
      .executeTakeFirstOrThrow()
  ).status;

/** Each operation's status and batch, in the order given. */
async function operations(company: Company, ids: string[]) {
  const rows = await company.db
    .selectFrom("jobOperation")
    .select(["id", "status", "jobOperationBatchId"])
    .where("id", "in", ids)
    .execute();
  return ids.map((id) => {
    const { status, jobOperationBatchId } = rows.find((row) => row.id === id)!;
    return { status, jobOperationBatchId };
  });
}

const labor = { type: "Labor", employeeId: USER, postedToGL: true };

/** One journal's lines: labor of `amount` into a job's work in progress. */
const laborLines = (company: Company, amount: number) => [
  { accountId: company.account("labor-absorption"), amount: -amount },
  { accountId: company.account("wip"), amount }
];

test("the batch's time is split by quantity, and each job's part is posted once", async ({
  company
}) => {
  const batch = await startedBatch(company);
  const [first, second, third] = batch.operationIds;

  const journals = await newJournals(company, async () => {
    const result = await batch.complete(ALL_MADE);
    expect(result.error).toBeNull();
  });

  // 4200 s over 35 to make is 120 s each: 5, 20 and 10 of them.
  expect(await timeOf(company, batch)).toEqual([
    {
      ...labor,
      jobOperationId: first,
      from: "08:00:00",
      to: "08:10:00",
      duration: 600
    },
    {
      ...labor,
      jobOperationId: second,
      from: "08:10:00",
      to: "08:50:00",
      duration: 2400
    },
    {
      ...labor,
      jobOperationId: third,
      from: "08:50:00",
      to: "09:10:00",
      duration: 1200
    }
  ]);
  // 1/6, 2/3 and 1/3 of an hour, at 60 an hour.
  expect(journals).toHaveLength(3);
  expect(
    await Promise.all(
      journals.map(async (journal) =>
        (await journalLinesOf(company, [journal])).map(
          ({ accountId, amount }) => ({ accountId, amount })
        )
      )
    )
  ).toEqual([10, 40, 20].map((amount) => laborLines(company, amount)));
});

test("completing a batch records what each operation made, finishes them and lets the next ones start", async ({
  company
}) => {
  const batch = await startedBatch(company);
  const [first, second, third] = batch.operationIds;

  const result = await batch.complete([
    { quantity: 5 },
    { quantity: 18, scrapQuantity: 2 },
    { quantity: 10 }
  ]);

  expect(result.error).toBeNull();
  expect(await quantitiesOf(company)).toEqual([
    { jobOperationId: second, type: "Scrap", quantity: 2 },
    { jobOperationId: first, type: "Production", quantity: 5 },
    { jobOperationId: third, type: "Production", quantity: 10 },
    { jobOperationId: second, type: "Production", quantity: 18 }
  ]);
  expect(await statusOf(company, batch)).toBe("Completed");
  expect(await operations(company, batch.operationIds)).toEqual(
    Array(3).fill({ status: "Done", jobOperationBatchId: batch.batchId })
  );
  expect(await operations(company, batch.nextIds)).toEqual(
    Array(3).fill({ status: "Ready", jobOperationBatchId: null })
  );
});

test("a completed batch is not completed again", async ({ company }) => {
  const batch = await startedBatch(company);
  await batch.complete(ALL_MADE);
  const time = await timeOf(company, batch);
  const quantities = await quantitiesOf(company);

  const journals = await newJournals(company, async () => {
    const again = await batch.complete(ALL_MADE);
    expect(again.error).toMatchObject({
      status: 409,
      alreadyCompleted: true
    });
  });

  expect(journals).toEqual([]);
  expect(await timeOf(company, batch)).toEqual(time);
  expect(await quantitiesOf(company)).toEqual(quantities);
});

test("an operation left out of the run takes no time, makes nothing and leaves the batch as it was", async ({
  company
}) => {
  const batch = await startedBatch(company);
  const [first, second, third] = batch.operationIds;

  const result = await batch.complete([
    { quantity: 5 },
    { quantity: 0, excluded: true },
    { quantity: 10 }
  ]);

  expect(result.error).toBeNull();
  expect(
    (await timeOf(company, batch)).map(({ jobOperationId, duration }) => ({
      jobOperationId,
      duration
    }))
  ).toEqual([
    { jobOperationId: first, duration: 1400 },
    { jobOperationId: third, duration: 2800 }
  ]);
  expect(await quantitiesOf(company)).toEqual([
    { jobOperationId: first, type: "Production", quantity: 5 },
    { jobOperationId: third, type: "Production", quantity: 10 }
  ]);
  expect(await operations(company, [second!])).toEqual([
    { status: "In Progress", jobOperationBatchId: null }
  ]);
});

test("a batch whose cost could not be posted is completed later, with the quantities first recorded and no time twice", async ({
  company,
  db
}) => {
  // Time with no work center has no rate to post at.
  const batch = await startedBatch(company, { atBench: false });

  const failed = await batch.complete(ALL_MADE);
  // A plain Error the posting threw: its message, as a validation refusal.
  expect(failed.error).toMatchObject({
    category: "validation",
    message: expect.stringMatching(
      /was not posted to GL: event has no work center$/
    )
  });
  expect(await statusOf(company, batch)).toBe("Completing");

  await db
    .updateTable("productionEvent")
    .set({ workCenterId: batch.workCenterId })
    .where("jobOperationBatchId", "=", batch.batchId)
    .execute();
  const changed = await batch.complete([
    { quantity: 4 },
    { quantity: 20 },
    { quantity: 10 }
  ]);
  expect(changed.error).toMatchObject({
    category: "validation",
    message: expect.stringMatching(
      /^Quantities were already recorded for this batch .*: 5 produced \/ 0 scrap\)\. Retry with the recorded values/
    )
  });
  expect(await statusOf(company, batch)).toBe("Completing");

  const retried = await batch.complete(ALL_MADE);
  expect(retried.error).toBeNull();
  expect(await statusOf(company, batch)).toBe("Completed");
  expect(
    (await timeOf(company, batch)).map(({ duration, postedToGL }) => ({
      duration,
      postedToGL
    }))
  ).toEqual([
    { duration: 600, postedToGL: true },
    { duration: 2400, postedToGL: true },
    { duration: 1200, postedToGL: true }
  ]);
  expect((await quantitiesOf(company)).map((row) => row.quantity)).toEqual([
    5, 10, 20
  ]);
});

test("a batch completed a second after its timer started is completed, and a share of no time posts nothing", async ({
  company
}) => {
  // 1.2 s is one whole second: it goes to the operation making 20 of the 35;
  // the others' shares come to no time, which costs nothing to post.
  const batch = await startedBatch(company, {
    endTime: "2026-11-02T08:00:01.200Z"
  });
  const [first, second, third] = batch.operationIds;

  const result = await batch.complete(ALL_MADE);

  expect(result.error).toBeNull();
  expect(await statusOf(company, batch)).toBe("Completed");
  // The first two start at the same moment: compared by operation.
  const time = await timeOf(company, batch);
  expect(
    Object.fromEntries(
      time.map(({ jobOperationId, duration, postedToGL }) => [
        jobOperationId,
        { duration, postedToGL }
      ])
    )
  ).toEqual({
    [first!]: { duration: 0, postedToGL: false },
    [second!]: { duration: 1, postedToGL: true },
    [third!]: { duration: 0, postedToGL: false }
  });
});
