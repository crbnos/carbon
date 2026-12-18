// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

// @vitest-environment-options {"CARBON_EDITION":"enterprise"}

// Machine time a sensor reported while no operation was loaded waits as a
// question: whose work was it? Assigning it makes it the operation's machine
// time, and its cost; dismissing it says it was nobody's.

import { registerPostings } from "@carbon/api/postings.server";
import type { Database } from "@carbon/database";
import {
  assignUnattributedMachineTime,
  dismissUnattributedMachineTime
} from "@carbon/ee/oee.server";
import {
  type Company,
  createJob,
  createWorkCenter,
  journalLinesOf,
  newJournals,
  USER,
  seedBatch
} from "@tests/helpers/company";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import { postings } from "~/modules/postings.server";

// Assigned time posts through `post-production-event`, which the app registers
// at start.
registerPostings(postings);

type Enums = Database["public"]["Enums"];

const START = "2026-10-13T08:00:00Z";
const END = "2026-10-13T10:00:00Z";

/** Two hours (open: no end yet) at a machine costing 30 an hour. */
async function unattributed(f: Company, { open = false } = {}) {
  const workCenterId = await createWorkCenter(f);
  await f.db
    .updateTable("workCenter")
    .set({ machineRate: 30 })
    .where("id", "=", workCenterId)
    .execute();
  const { id } = await f.db
    .insertInto("unattributedMachineTime")
    .values({
      workCenterId,
      startTime: START,
      endTime: open ? null : END,
      companyId: f.companyId,
      createdBy: USER
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  return { id, workCenterId };
}

/** An operation of a released job. */
async function operation(
  f: Company,
  {
    job: jobStatus = "Ready",
    operation: status = "Ready"
  }: { job?: Enums["jobStatus"]; operation?: Enums["jobOperationStatus"] } = {}
) {
  const { jobId, operationId } = await createJob(f);
  await seedBatch(f, async (trx) => {
    await trx
      .updateTable("job")
      .set({ status: jobStatus })
      .where("id", "=", jobId)
      .execute();
    await trx
      .updateTable("jobOperation")
      .set({ status })
      .where("id", "=", operationId)
      .execute();
  });
  return operationId;
}

const assign = (f: Company, id: string, jobOperationId: string) =>
  assignUnattributedMachineTime({} as never, f.db, {
    companyId: f.companyId,
    userId: USER,
    unattributedMachineTimeId: id,
    jobOperationId
  });

const dismiss = (f: Company, id: string) =>
  dismissUnattributedMachineTime({} as never, f.db, {
    companyId: f.companyId,
    unattributedMachineTimeId: id
  });

const utc = <Column extends "startTime" | "endTime">(column: Column) =>
  sql<string>`to_char(${sql.ref(column)} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')`.as(
    column
  );

/** What waits for an answer, and the machine time recorded. */
async function stateOf(f: Company) {
  const waiting = await f.db
    .selectFrom("unattributedMachineTime")
    .select("id")
    .where("companyId", "=", f.companyId)
    .execute();
  const events = await f.db
    .selectFrom("productionEvent")
    .select([
      "id",
      "type",
      "jobOperationId",
      "workCenterId",
      utc("startTime"),
      utc("endTime"),
      "employeeId",
      "postedToGL"
    ])
    .where("companyId", "=", f.companyId)
    .execute();
  return { waiting: waiting.map((row) => row.id), events };
}

test("assigning makes the time the operation's machine time, of no employee, and posts its cost", async ({
  company
}) => {
  const { id, workCenterId } = await unattributed(company);
  const jobOperationId = await operation(company);

  let productionEventId: string | undefined;
  const journals = await newJournals(company, async () => {
    const result = await assign(company, id, jobOperationId);
    expect(result.error).toBeNull();
    productionEventId = result.data?.productionEventId;
  });

  expect(await stateOf(company)).toEqual({
    waiting: [],
    events: [
      {
        id: productionEventId,
        type: "Machine",
        jobOperationId,
        workCenterId,
        startTime: START,
        endTime: END,
        employeeId: null,
        postedToGL: true
      }
    ]
  });
  // 2 hours × 30 = 60 of work in progress, absorbed by the machine. The
  // absorption account is not set and the company has no cutover yet, so that
  // side stands in on retained earnings.
  expect(
    (await journalLinesOf(company, journals)).map(({ accountId, amount }) => ({
      accountId,
      amount
    }))
  ).toEqual([
    { accountId: company.account("retained-earnings"), amount: -60 },
    { accountId: company.account("wip"), amount: 60 }
  ]);
});

test("time is assigned once", async ({ company }) => {
  const { id } = await unattributed(company);
  const jobOperationId = await operation(company);
  await assign(company, id, jobOperationId);

  // Assigned time is no longer waiting.
  expect((await assign(company, id, jobOperationId)).error).toBe(
    "Machine time not found"
  );
  expect((await stateOf(company)).events).toHaveLength(1);
});

test("a machine that is still running has no time to assign or dismiss yet", async ({
  company
}) => {
  const { id } = await unattributed(company, { open: true });
  const jobOperationId = await operation(company);

  expect((await assign(company, id, jobOperationId)).error).toBe(
    "The machine is still running"
  );
  expect((await dismiss(company, id)).error).toBe(
    "Machine time not found, or the machine is still running"
  );
  expect(await stateOf(company)).toEqual({ waiting: [id], events: [] });
});

test.for([
  { operation: "Done" },
  { operation: "Canceled" },
  { job: "Completed" },
  { job: "Closed" },
  { job: "Cancelled" }
] as const)(
  "time is not assigned to finished work: %o",
  async (status, { company }) => {
    const { id } = await unattributed(company);
    const jobOperationId = await operation(company, status);

    expect((await assign(company, id, jobOperationId)).error).toBe(
      "operation" in status
        ? `The operation is ${status.operation}`
        : "Cannot modify a locked job. Reopen it first."
    );
    expect(await stateOf(company)).toEqual({ waiting: [id], events: [] });
  }
);

test("a company assigns its own time to its own operations only", async ({
  company,
  otherCompany
}) => {
  const ours = await unattributed(company);
  const theirs = await unattributed(otherCompany);
  const ourOperation = await operation(company);
  const theirOperation = await operation(otherCompany);

  expect((await assign(company, ours.id, theirOperation)).error).toBe(
    "Operation not found"
  );
  expect((await assign(company, theirs.id, ourOperation)).error).toBe(
    "Machine time not found"
  );
  expect((await dismiss(company, theirs.id)).error).toBe(
    "Machine time not found, or the machine is still running"
  );

  expect(await stateOf(company)).toEqual({ waiting: [ours.id], events: [] });
  expect(await stateOf(otherCompany)).toEqual({
    waiting: [theirs.id],
    events: []
  });
});

test("dismissing removes the time and records none", async ({ company }) => {
  const { id } = await unattributed(company);

  expect(await dismiss(company, id)).toEqual({ data: null, error: null });
  expect(await stateOf(company)).toEqual({ waiting: [], events: [] });
});
