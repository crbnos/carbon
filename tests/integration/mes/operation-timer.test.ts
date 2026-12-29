// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The shared timer Start and End (`@carbon/lib/production/timer`), called as
// the MES buttons and the ERP's API call them: what each refuses before it
// writes, and the writes the service role makes, so a caller whose own grants
// would update nothing still clocks and stops their own time. The step order
// and pause reason gates on the MES route are in shop-floor-gates.test.ts.

import type { Database } from "@carbon/database";
import {
  autoStartOperationTimer,
  endOperationTimer,
  type StartTimerInput,
  startOperationTimer,
  type TimerDeps
} from "@packages/lib/src/production/timer";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  type Company,
  createJob,
  createWorkCenter,
  seedBatch,
  USER
} from "@tests/helpers/company";
import { mesFloor } from "@tests/helpers/mes-floor";
import { getTestAnonClient } from "@tests/helpers/supabase";
import { expect, test } from "@tests/helpers/test";
import * as production from "~/modules/production/production.server";

type Client = SupabaseClient<Database>;

/** Job `key`'s operation, Ready on `workCenterId` at `priority`. */
async function readyOperation(
  company: Company,
  key: string,
  workCenterId: string,
  priority = 1
) {
  const job = await createJob(company, key);
  await seedBatch(company, async (trx) => {
    await trx
      .updateTable("job")
      .set({ status: "Ready" })
      .where("id", "=", job.jobId)
      .execute();
    await trx
      .updateTable("jobOperation")
      .set({ workCenterId, status: "Ready", priority })
      .where("id", "=", job.operationId)
      .execute();
  });
  return { ...job, processId: `${company.prefix}-process-${key}` };
}

/**
 * The timer's clients: the service role is `client`; the caller is `caller`
 * (the service role unless a test proves a write goes without the caller).
 * `posted` is every set of events a Start or End handed on to post.
 */
function timerOf(company: Company, client: Client) {
  const posted: string[][] = [];
  const deps = ({
    caller = client,
    permitted = true
  }: { caller?: Client; permitted?: boolean } = {}): TimerDeps => ({
    client: caller,
    serviceRole: client,
    db: () => company.db,
    permitted: () => permitted,
    numberUnit: async () => undefined,
    postEnded: async (ids) => {
      posted.push(ids);
    }
  });
  const start = (
    input: Partial<StartTimerInput> & { jobOperationId: string },
    options?: Parameters<typeof deps>[0]
  ) =>
    startOperationTimer(deps(options), {
      companyId: company.companyId,
      employeeId: USER,
      type: "Labor",
      ...input
    });
  const end = (
    input: { eventId: string; pauseReasonId?: string },
    options?: Parameters<typeof deps>[0]
  ) =>
    endOperationTimer(deps(options), {
      companyId: company.companyId,
      userId: USER,
      ...input
    });
  const timers = () =>
    company.db
      .selectFrom("productionEvent")
      .select(["id", "jobOperationId", "type", "workCenterId", "employeeId"])
      .select((eb) => eb("endTime", "is", null).as("running"))
      .where("companyId", "=", company.companyId)
      .orderBy("id")
      .execute();
  return { deps, posted, start, end, timers };
}

/** Time clocked on an operation, open unless `endTime` is given. */
const clockedOn = (
  company: Company,
  event: {
    jobOperationId: string;
    type: "Setup" | "Labor" | "Machine";
    employeeId?: string;
    workCenterId?: string;
    jobOperationBatchId?: string;
    endTime?: string;
  }
) =>
  seedBatch(company, (trx) =>
    trx
      .insertInto("productionEvent")
      .values({
        startTime: "2026-12-08T08:00:00Z",
        employeeId: USER,
        companyId: company.companyId,
        createdBy: USER,
        ...event
      })
      .returning("id")
      .executeTakeFirstOrThrow()
  ).then((row) => row.id);

/** Another work center at the company's location. */
const otherWorkCenter = (company: Company, name: string) =>
  company.db
    .insertInto("workCenter")
    .values({
      name: `${company.prefix} ${name}`,
      laborRate: 60,
      locationId: company.locationId,
      companyId: company.companyId,
      createdBy: USER
    })
    .returning("id")
    .executeTakeFirstOrThrow()
    .then((row) => row.id);

/** An Active batch of the operations, on `workCenterId`. */
async function activeBatch(
  company: Company,
  args: { processId: string; workCenterId: string; operationIds: string[] }
) {
  const batchId = `${company.prefix}-batch`;
  await seedBatch(company, async (trx) => {
    await trx
      .insertInto("jobOperationBatch")
      .values({
        id: batchId,
        readableId: "BAT-1",
        processId: args.processId,
        workCenterId: args.workCenterId,
        locationId: company.locationId,
        status: "Active",
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .updateTable("jobOperation")
      .set({ jobOperationBatchId: batchId, processId: args.processId })
      .where("id", "in", args.operationIds)
      .execute();
  });
  return batchId;
}

const setCompany = (
  company: Company,
  settings: {
    stepOrderPolicy?: "Off" | "Warn" | "Block";
    requireNextJob?: boolean;
    autoStartOperationTimer?: boolean;
  }
) =>
  seedBatch(company, (trx) =>
    trx
      .updateTable("companySettings")
      .set(settings)
      .where("id", "=", company.companyId)
      .execute()
  );

// The page is the caller's gate (`timerStartPermission`), not the timer's.
test("a Machine Start without production.jobs Create is refused at its gate, and writes no timer", async ({
  company,
  client,
  as
}) => {
  const workCenterId = await createWorkCenter(company);
  const { operationId } = await readyOperation(company, "1", workCenterId);
  const timer = timerOf(company, client);

  expect(
    await production.startOperationTimer(
      as.employee({ "production.jobs": ["view", "update"] }),
      { jobOperationId: operationId, type: "Machine", workCenterId }
    )
  ).toBeRefused({ category: "forbidden" });
  expect(await timer.timers()).toEqual([]);
});

test("a Start on an Outside Processing operation is refused and writes no timer", async ({
  company,
  client
}) => {
  const workCenterId = await createWorkCenter(company);
  const { operationId } = await readyOperation(company, "1", workCenterId);
  await seedBatch(company, (trx) =>
    trx
      .updateTable("jobOperation")
      .set({ operationType: "Outside Processing" })
      .where("id", "=", operationId)
      .execute()
  );
  const timer = timerOf(company, client);

  expect(await timer.start({ jobOperationId: operationId })).toMatchObject({
    ok: false,
    category: "rule"
  });
  expect(await timer.timers()).toEqual([]);
});

test("a Start on another company's operation is not found, and writes no timer", async ({
  company,
  otherCompany,
  client
}) => {
  const theirs = await readyOperation(
    otherCompany,
    "1",
    await createWorkCenter(otherCompany)
  );
  const timer = timerOf(company, client);

  expect(
    await timer.start({ jobOperationId: theirs.operationId })
  ).toMatchObject({ ok: false, category: "notFound" });
  expect(
    await otherCompany.db
      .selectFrom("productionEvent")
      .select("id")
      .where("companyId", "=", otherCompany.companyId)
      .execute()
  ).toEqual([]);
});

test("a Start runs on another work center only when it runs the operation's process", async ({
  company,
  client
}) => {
  const planned = await createWorkCenter(company);
  const { operationId, processId } = await readyOperation(
    company,
    "1",
    planned
  );
  const runsIt = await otherWorkCenter(company, "runs it");
  const doesNot = await otherWorkCenter(company, "does not");
  await seedBatch(company, (trx) =>
    trx
      .insertInto("workCenterProcess")
      .values({
        workCenterId: runsIt,
        processId,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute()
  );
  const timer = timerOf(company, client);

  expect(
    await timer.start({ jobOperationId: operationId, workCenterId: doesNot })
  ).toMatchObject({
    ok: false,
    category: "rule",
    message: "This work center does not run this operation's process"
  });
  expect(
    await timer.start({ jobOperationId: operationId, workCenterId: runsIt })
  ).toMatchObject({ ok: true });
  expect(await timer.timers()).toMatchObject([
    { jobOperationId: operationId, workCenterId: runsIt, running: true }
  ]);
});

// The one-job rule applies where the machine runs, not where it was planned.
test("a Machine Start is refused on the work center it runs on while another job's machine time holds it", async ({
  company,
  client
}) => {
  const planned = await createWorkCenter(company);
  const mine = await readyOperation(company, "1", planned);
  const press = await otherWorkCenter(company, "press");
  const holder = await readyOperation(company, "2", press);
  await seedBatch(company, async (trx) => {
    await trx
      .updateTable("workCenter")
      .set({ oneJobAtATime: true })
      .where("id", "=", press)
      .execute();
    await trx
      .insertInto("workCenterProcess")
      .values({
        workCenterId: press,
        processId: mine.processId,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
  });
  const held = await clockedOn(company, {
    jobOperationId: holder.operationId,
    type: "Machine",
    workCenterId: press
  });
  const timer = timerOf(company, client);

  expect(
    await timer.start({
      jobOperationId: mine.operationId,
      type: "Machine",
      workCenterId: press
    })
  ).toMatchObject({
    ok: false,
    category: "conflict",
    message: expect.stringMatching(/^Machine busy with J-2/)
  });
  expect(await timer.timers()).toMatchObject([{ id: held, running: true }]);
});

// A caller with Create but not Edit would update no job row through RLS.
test("a Labor Start needs none of the caller's grants: the service role clocks it and marks a batch member's Planned job In Progress", async ({
  company,
  client
}) => {
  const workCenterId = await createWorkCenter(company);
  const member = await readyOperation(company, "1", workCenterId);
  await seedBatch(company, (trx) =>
    trx
      .updateTable("job")
      .set({ status: "Planned" })
      .where("id", "=", member.jobId)
      .execute()
  );
  const batchId = await activeBatch(company, {
    processId: member.processId,
    workCenterId,
    operationIds: [member.operationId]
  });
  const timer = timerOf(company, client);

  expect(
    await timer.start(
      { jobOperationId: member.operationId },
      { caller: getTestAnonClient(), permitted: false }
    )
  ).toMatchObject({ ok: true });
  expect(await timer.timers()).toMatchObject([
    { jobOperationId: member.operationId, type: "Labor", running: true }
  ]);
  const job = await company.db
    .selectFrom("job")
    .select("status")
    .where("id", "=", member.jobId)
    .executeTakeFirstOrThrow();
  expect(job.status).toBe("In Progress");
  expect(
    await company.db
      .selectFrom("productionEvent")
      .select("jobOperationBatchId")
      .where("companyId", "=", company.companyId)
      .execute()
  ).toEqual([{ jobOperationBatchId: batchId }]);
});

test("an exclusive Start ends the operator's other open types, posts them, and leaves a colleague's running", async ({
  company,
  client
}) => {
  const workCenterId = await createWorkCenter(company);
  const { operationId } = await readyOperation(company, "1", workCenterId);
  const colleague = `${company.prefix}-colleague`;
  await company.db
    .insertInto("user")
    .values({
      id: colleague,
      email: `${colleague}@example.com`,
      firstName: "Sam",
      lastName: "Colleague"
    })
    .execute();
  const ownSetup = await clockedOn(company, {
    jobOperationId: operationId,
    type: "Setup"
  });
  const theirSetup = await clockedOn(company, {
    jobOperationId: operationId,
    type: "Setup",
    employeeId: colleague
  });
  const timer = timerOf(company, client);

  expect(
    await timer.start(
      { jobOperationId: operationId, exclusive: true },
      { caller: getTestAnonClient(), permitted: false }
    )
  ).toMatchObject({ ok: true });
  expect(timer.posted).toEqual([[ownSetup]]);
  const running = (await timer.timers()).filter((row) => row.running);
  expect(running.map((row) => [row.type, row.employeeId]).sort()).toEqual([
    ["Labor", USER],
    ["Setup", colleague]
  ]);
  expect(running.map((row) => row.id)).toContain(theirSetup);
});

// The last check before the write, so confirming it leads to no other refusal.
test("under Warn, a Start names a unit the job does not hold before asking to confirm", async ({
  company,
  client
}) => {
  const floor = await mesFloor(company, { later: true });
  await setCompany(company, { stepOrderPolicy: "Warn" });
  const timer = timerOf(company, client);

  const refused = await timer.start({
    jobOperationId: floor.operationId,
    trackedEntityId: "another-jobs-unit"
  });
  expect(refused).toMatchObject({
    ok: false,
    category: "rule",
    message: expect.stringMatching(/not part of this job/)
  });
  expect(refused).not.toHaveProperty("outOfOrder");
  expect(await timer.timers()).toEqual([]);
});

test("a batch member is not held to the next job once its batch has time on it", async ({
  company,
  client
}) => {
  const workCenterId = await createWorkCenter(company);
  await readyOperation(company, "1", workCenterId, 1);
  const member = await readyOperation(company, "2", workCenterId, 2);
  const started = await readyOperation(company, "3", workCenterId, 3);
  const batchId = await activeBatch(company, {
    processId: member.processId,
    workCenterId,
    operationIds: [member.operationId, started.operationId]
  });
  await clockedOn(company, {
    jobOperationId: started.operationId,
    type: "Labor",
    jobOperationBatchId: batchId,
    endTime: "2026-12-08T09:00:00Z"
  });
  await setCompany(company, { requireNextJob: true });
  const timer = timerOf(company, client);

  expect(
    await timer.start(
      { jobOperationId: member.operationId },
      { permitted: false }
    )
  ).toMatchObject({ ok: true });
});

// The page is the caller's gate (`timerEndPermission`), not the timer's.
test("a Machine End without production.jobs Edit is refused at its gate, and ends nothing", async ({
  company,
  client,
  as
}) => {
  const workCenterId = await createWorkCenter(company);
  const { operationId } = await readyOperation(company, "1", workCenterId);
  const eventId = await clockedOn(company, {
    jobOperationId: operationId,
    type: "Machine",
    workCenterId
  });
  const timer = timerOf(company, client);

  expect(
    await production.endOperationTimer(
      as.employee({ "production.jobs": ["view", "create"] }),
      { productionEventId: eventId }
    )
  ).toBeRefused({ category: "forbidden" });
  expect(await timer.timers()).toMatchObject([{ id: eventId, running: true }]);
  expect(timer.posted).toEqual([]);
});

test("an End naming another company's pause reason is refused, and ends nothing", async ({
  company,
  otherCompany,
  client
}) => {
  const workCenterId = await createWorkCenter(company);
  const { operationId } = await readyOperation(company, "1", workCenterId);
  const eventId = await clockedOn(company, {
    jobOperationId: operationId,
    type: "Labor"
  });
  const theirReason = await seedBatch(otherCompany, (trx) =>
    trx
      .insertInto("pauseReason")
      .values({
        name: "Break",
        companyId: otherCompany.companyId,
        createdBy: USER
      })
      .returning("id")
      .executeTakeFirstOrThrow()
  );
  const timer = timerOf(company, client);

  expect(
    await timer.end({ eventId, pauseReasonId: theirReason.id })
  ).toMatchObject({ ok: false, category: "notFound" });
  expect(await timer.timers()).toMatchObject([{ id: eventId, running: true }]);
});

test("the operator's own Labor timer ends as the service role, whatever the caller's grants, and is posted", async ({
  company,
  client
}) => {
  const workCenterId = await createWorkCenter(company);
  const { operationId } = await readyOperation(company, "1", workCenterId);
  const eventId = await clockedOn(company, {
    jobOperationId: operationId,
    type: "Labor"
  });
  const timer = timerOf(company, client);

  expect(
    await timer.end(
      { eventId },
      { caller: getTestAnonClient(), permitted: false }
    )
  ).toMatchObject({ ok: true, endedEventIds: [eventId] });
  expect(await timer.timers()).toMatchObject([{ id: eventId, running: false }]);
  expect(timer.posted).toEqual([[eventId]]);
});

test("an auto-start starts nothing on an operation out of step order under Warn", async ({
  company,
  client
}) => {
  const floor = await mesFloor(company, { later: true });
  await setCompany(company, {
    stepOrderPolicy: "Warn",
    autoStartOperationTimer: true
  });
  const timer = timerOf(company, client);

  expect(
    await autoStartOperationTimer(timer.deps(), {
      companyId: company.companyId,
      employeeId: USER,
      jobOperationId: floor.operationId
    })
  ).toMatchObject({ ok: false, outOfOrder: ["Prepare"] });
  expect(await timer.timers()).toEqual([]);
});
