// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Which operations the floor sees. An operation in a batch is on the floor
// while its batch is released; one in no batch, while its job is.

import type { Database } from "@carbon/database";
import { loader as guidedPage } from "@mes/routes/x+/guided.$operationId";
import { loader as operationPage } from "@mes/routes/x+/operation.$operationId";
import { getActiveJobOperationsByLocation } from "@mes/services/operations.service";
import { type Company, createJob, seed, USER } from "@tests/helpers/company";
import { employeeSession } from "@tests/helpers/session";
import { expect, test } from "@tests/helpers/test";

type JobStatus = Database["public"]["Enums"]["jobStatus"];
type BatchStatus = Database["public"]["Enums"]["jobOperationBatchStatus"];
type Client = Parameters<typeof getActiveJobOperationsByLocation>[0];

/** A job of one operation, in a batch of the given status unless it is null. */
async function jobOperation(
  company: Company,
  { job: status, batch }: { job: JobStatus; batch: BatchStatus | null }
) {
  const job = await createJob(company);
  const batchId = `${company.prefix}-batch`;
  await seed(company, async (trx) => {
    await trx
      .updateTable("job")
      .set({ status })
      .where("id", "=", job.jobId)
      .execute();
    if (!batch) return;
    await trx
      .insertInto("jobOperationBatch")
      .values({
        id: batchId,
        readableId: "BAT-1",
        processId: `${company.prefix}-process-1`,
        locationId: company.locationId,
        status: batch,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .updateTable("jobOperation")
      .set({ jobOperationBatchId: batchId })
      .where("id", "=", job.operationId)
      .execute();
  });
  return job;
}

async function operationsOnTheBoard(company: Company, client: Client) {
  const { data, error } = await getActiveJobOperationsByLocation(
    client,
    company.locationId
  );
  expect(error).toBeNull();
  return data!.map((operation) => operation.id);
}

type Page = (args: Parameters<typeof operationPage>[0]) => Promise<unknown>;
const pages: Record<string, Page> = {
  operation: operationPage,
  guided: guidedPage
};

/**
 * Where opening the operation at `/x/<from>/` leaves the operator. It follows
 * the pages' redirects (a page also sends the operator on to itself, with the
 * first unit picked) and fails on a redirect loop.
 */
async function open(
  company: Company,
  operationId: string,
  from: "operation" | "guided" = "operation"
) {
  const { headers } = await employeeSession(company, [
    { module: "Production", page: "production.jobs", level: "Edit" }
  ]);
  let url = new URL(`http://mes.test/x/${from}/${operationId}`);
  for (let hop = 0; hop < 4; hop++) {
    const page = pages[url.pathname.split("/")[2] ?? ""];
    // A page off the operation screens (the board) ends the visit.
    if (!page) return url.pathname;
    const sentTo: URL | null = await page({
      request: new Request(url, { headers }),
      params: { operationId },
      context: {}
    } as unknown as Parameters<typeof operationPage>[0]).then(
      () => null,
      (thrown) => {
        if (!(thrown instanceof Response)) throw thrown;
        return new URL(thrown.headers.get("Location")!, url);
      }
    );
    if (!sentTo) return url.pathname;
    url = sentTo;
  }
  throw new Error(`Opening ${operationId} at /x/${from} loops`);
}

test.for([
  { job: "Ready", batch: null, onTheFloor: true },
  { job: "Draft", batch: null, onTheFloor: false },
  { job: "Ready", batch: "Planned", onTheFloor: false },
  { job: "Draft", batch: "Planned", onTheFloor: false },
  { job: "Draft", batch: "Active", onTheFloor: true },
  { job: "Ready", batch: "Active", onTheFloor: true },
  { job: "Draft", batch: "Completing", onTheFloor: true }
] as const)(
  "an operation of a $job job, batch $batch: on the floor $onTheFloor",
  async ({ onTheFloor, ...statuses }, { company, client }) => {
    const { operationId } = await jobOperation(company, statuses);

    expect(await operationsOnTheBoard(company, client)).toEqual(
      onTheFloor ? [operationId] : []
    );
    expect(await open(company, operationId)).toBe(
      onTheFloor ? `/x/operation/${operationId}` : "/x/operations"
    );
  }
);

test("a released batch brings to the floor only its own operations of an unreleased job", async ({
  company,
  client,
  db
}) => {
  const { jobId, operationId } = await jobOperation(company, {
    job: "Draft",
    batch: "Active"
  });
  const { jobMakeMethodId, processId } = await db
    .selectFrom("jobOperation")
    .select(["jobMakeMethodId", "processId"])
    .where("id", "=", operationId)
    .executeTakeFirstOrThrow();
  const { id: otherId } = await db
    .insertInto("jobOperation")
    .values({
      jobId,
      jobMakeMethodId,
      processId,
      description: "Paint",
      companyId: company.companyId,
      createdBy: USER
    })
    .returning("id")
    .executeTakeFirstOrThrow();

  expect(await operationsOnTheBoard(company, client)).toEqual([operationId]);
  expect(await open(company, otherId)).toBe("/x/operations");
});

// A Process operation with steps runs one step at a time on the guided screen.
// Batch mode lives on the operation screen, so a batch on the floor keeps it there.
// Each screen sends an operation it does not serve to the other, never in a loop.
test.for([
  { batch: null, from: "operation", opensOn: "guided" },
  { batch: null, from: "guided", opensOn: "guided" },
  { batch: "Active", from: "operation", opensOn: "operation" },
  { batch: "Active", from: "guided", opensOn: "operation" }
] as const)(
  "a Process operation with steps in batch $batch, opened at /x/$from, lands on the $opensOn screen",
  async ({ batch, from, opensOn }, { company, db }) => {
    const { operationId } = await jobOperation(company, {
      job: "Ready",
      batch
    });
    await db
      .insertInto("jobOperationStep")
      .values({
        operationId,
        name: "Check the bore",
        type: "Task",
        sortOrder: 1,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();

    expect(await open(company, operationId, from)).toBe(
      `/x/${opensOn}/${operationId}`
    );
  }
);

test("a Process operation with no steps, opened at /x/guided, lands on the operation screen", async ({
  company
}) => {
  const { operationId } = await jobOperation(company, {
    job: "Ready",
    batch: null
  });

  expect(await open(company, operationId, "guided")).toBe(
    `/x/operation/${operationId}`
  );
});

test("another company's operation cannot be opened", async ({
  company,
  otherCompany
}) => {
  const { operationId } = await jobOperation(otherCompany, {
    job: "Ready",
    batch: null
  });

  expect(await open(company, operationId)).toBe("/x/operations");
});
