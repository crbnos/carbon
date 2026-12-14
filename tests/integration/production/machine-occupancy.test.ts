// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "@carbon/database";
import { lockMachinePress } from "@carbon/database/machine-time";
import { datetime } from "@carbon/utils/datetime";
import { getWorkCentersByLocation } from "@mes/services/operations.service";
import {
  CONFLICT_CODE,
  JOB_PAUSED_CODE,
  startMachineProductionEvent
} from "@packages/lib/src/production/event-writes";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  type Company,
  createJob,
  createWorkCenter,
  seed,
  USER
} from "@tests/helpers/company";
import type { Db } from "@tests/helpers/database";
import { createActiveBatch } from "@tests/helpers/operation-batch";
import { backendPid, waitUntilBlocked } from "@tests/helpers/row-lock-race";
import { expect, test } from "@tests/helpers/test";
import {
  createProductionEvent,
  updateProductionEvent
} from "~/modules/production/production.server";

type Station = Awaited<ReturnType<typeof station>>;

/** A work center, two jobs to run on it and an operator who is not the sensor. */
async function station(
  company: Company,
  { oneJobAtATime = true }: { oneJobAtATime?: boolean } = {}
) {
  const workCenterId = await createWorkCenter(company);
  await company.db
    .updateTable("workCenter")
    .set({ oneJobAtATime })
    .where("id", "=", workCenterId)
    .where("companyId", "=", company.companyId)
    .execute();
  const first = await createJob(company, "1");
  const second = await createJob(company, "2");
  // Not USER: "system" is what the view reads as the machine sensor.
  const operator = `${company.prefix}-operator`;
  await company.db
    .insertInto("user")
    .values({
      id: operator,
      email: `${operator}@example.com`,
      firstName: "Test",
      lastName: "Person"
    })
    .execute();
  return {
    workCenterId,
    operator,
    first: first.operationId,
    second: second.operationId,
    openMachineEvents: () =>
      company.db
        .selectFrom("productionEvent")
        .select(["id", "jobOperationId"])
        .where("workCenterId", "=", workCenterId)
        .where("companyId", "=", company.companyId)
        .where("type", "=", "Machine")
        .where("endTime", "is", null)
        .execute()
  };
}

function machineStart(
  company: Company,
  client: SupabaseClient<Database>,
  db: Db,
  s: Station,
  jobOperationId: string
) {
  return startMachineProductionEvent(
    { client, serviceRole: client, db: () => db },
    {
      jobOperationId,
      type: "Machine",
      workCenterId: s.workCenterId,
      startTime: datetime.timestamp(),
      employeeId: s.operator,
      companyId: company.companyId,
      createdBy: s.operator
    },
    undefined
  );
}

test("a Machine start on a one-job work center another job holds is refused, and the holder's time keeps running", async ({
  company,
  client
}) => {
  const s = await station(company);
  const held = await machineStart(company, client, company.db, s, s.first);
  expect(held.error).toBeNull();

  const refused = await machineStart(company, client, company.db, s, s.second);

  expect(refused).toEqual({
    data: null,
    error: expect.objectContaining({ code: CONFLICT_CODE }),
    busy: "Machine busy with J-1 (Assemble), started by Test Person"
  });
  expect(await s.openMachineEvents()).toEqual([
    { id: held.data?.id, jobOperationId: s.first }
  ]);
});

test("sensor time open on a one-job work center refuses an operator's start", async ({
  company,
  client
}) => {
  const s = await station(company);
  await company.db
    .insertInto("productionEvent")
    .values({
      jobOperationId: s.first,
      workCenterId: s.workCenterId,
      type: "Machine",
      startTime: datetime.timestamp(),
      employeeId: null,
      companyId: company.companyId,
      createdBy: "system"
    })
    .execute();

  const refused = await machineStart(company, client, company.db, s, s.second);

  expect(refused.busy).toBe(
    "Machine busy with J-1 (Assemble), running from the machine sensor"
  );
});

test("with the switch off, a start ends the other job's machine time and names it", async ({
  company,
  client
}) => {
  const s = await station(company, { oneJobAtATime: false });
  const first = await machineStart(company, client, company.db, s, s.first);

  const second = await machineStart(company, client, company.db, s, s.second);

  expect(second.data?.endedMachineTime).toEqual([
    { jobReadableId: "J-1", employeeName: "Test Person", isSensor: false }
  ]);
  expect(await s.openMachineEvents()).toEqual([
    { id: second.data?.id, jobOperationId: s.second }
  ]);
  expect(first.data?.id).not.toBe(second.data?.id);
});

// The write reads the job under its row lock, so a pause that committed after
// the Start's checks still refuses it, before the press ends anything.
test("a Machine start of a paused job's operation is refused and ends no other machine time", async ({
  company,
  client
}) => {
  const s = await station(company, { oneJobAtATime: false });
  const held = await machineStart(company, client, company.db, s, s.second);
  expect(held.error).toBeNull();
  await seed(company, (trx) =>
    trx
      .updateTable("job")
      .set({ status: "Paused" })
      .where("id", "=", (eb) =>
        eb.selectFrom("jobOperation").select("jobId").where("id", "=", s.first)
      )
      .execute()
  );

  const refused = await machineStart(company, client, company.db, s, s.first);

  expect(refused.data).toBeNull();
  expect(refused.error).toMatchObject({ code: JOB_PAUSED_CODE });
  expect(await s.openMachineEvents()).toEqual([
    { id: held.data?.id, jobOperationId: s.second }
  ]);
});

// A Start that read its operation before a batch took it in carries no batch:
// on a paused job only the batch's own timer runs on.
test("a Start without the batch its operation is now in is refused on a paused job", async ({
  company,
  client
}) => {
  const { first, workCenterId } = await createActiveBatch(company);
  await seed(company, (trx) =>
    trx
      .updateTable("job")
      .set({ status: "Paused" })
      .where("id", "=", first.jobId)
      .execute()
  );

  const refused = await startMachineProductionEvent(
    { client, serviceRole: client, db: () => company.db },
    {
      jobOperationId: first.operationId,
      type: "Machine",
      workCenterId,
      startTime: datetime.timestamp(),
      employeeId: USER,
      companyId: company.companyId,
      createdBy: USER
    },
    undefined
  );

  expect(refused.error).toMatchObject({ code: JOB_PAUSED_CODE });
  const timers = await company.db
    .selectFrom("productionEvent")
    .select("id")
    .where("jobOperationId", "=", first.operationId)
    .where("companyId", "=", company.companyId)
    .execute();
  expect(timers).toEqual([]);
});

test("two Machine starts at the same moment on a one-job work center: exactly one starts", async ({
  company,
  client,
  connect
}) => {
  const s = await station(company);
  const [holder, a, b] = await Promise.all([connect(), connect(), connect()]);
  const [aPid, bPid] = await Promise.all([backendPid(a), backendPid(b)]);
  const starts: ReturnType<typeof machineStart>[] = [];

  // Both wait on the press lock, so a check read before the lock lets both through.
  await holder.transaction().execute(async (trx) => {
    await lockMachinePress(trx, {
      workCenterId: s.workCenterId,
      companyId: company.companyId
    });
    const holderPid = await backendPid(trx);
    starts.push(
      machineStart(company, client, a, s, s.first),
      machineStart(company, client, b, s, s.second)
    );
    await waitUntilBlocked(company.db, holderPid, aPid);
    await waitUntilBlocked(company.db, holderPid, bPid);
  });
  const results = await Promise.all(starts);

  const started = results.filter((result) => result.data !== null);
  expect(started).toHaveLength(1);
  expect(results.filter((result) => result.busy)).toHaveLength(1);
  const open = await s.openMachineEvents();
  expect(open.map((event) => event.id)).toEqual([started[0]?.data?.id]);
});

test("a manual open Machine entry on a one-job work center another job holds is refused", async ({
  company,
  client,
  as
}) => {
  const s = await station(company);
  const held = await machineStart(company, client, company.db, s, s.first);
  expect(held.error).toBeNull();

  const refused = await createProductionEvent(as.system(), {
    jobOperationId: s.second,
    type: "Machine",
    workCenterId: s.workCenterId,
    startTime: datetime.timestamp()
  });

  expect(refused.error).toMatchObject({
    category: "conflict",
    message: "Machine busy with J-1 (Assemble), started by Test Person"
  });
  expect(await s.openMachineEvents()).toEqual([
    { id: held.data?.id, jobOperationId: s.first }
  ]);
});

// The batch's run already records its members' machine time: an office entry
// beside it would be costed twice.
test("a manual open Machine entry for a batch member is refused while its batch runs on the work center", async ({
  company,
  client,
  as
}) => {
  const s = await station(company);
  const batchId = `${company.prefix}-batch`;
  await company.db
    .insertInto("jobOperationBatch")
    .values({
      id: batchId,
      readableId: "BAT-1",
      processId: `${company.prefix}-process-1`,
      workCenterId: s.workCenterId,
      locationId: company.locationId,
      status: "Active",
      companyId: company.companyId,
      createdBy: USER
    })
    .execute();
  await company.db
    .updateTable("jobOperation")
    .set({ jobOperationBatchId: batchId })
    .where("id", "in", [s.first, s.second])
    .where("companyId", "=", company.companyId)
    .execute();
  // The batch's run: one Machine event that names the batch.
  const held = await startMachineProductionEvent(
    { client, serviceRole: client, db: () => company.db },
    {
      jobOperationId: s.first,
      jobOperationBatchId: batchId,
      type: "Machine",
      workCenterId: s.workCenterId,
      startTime: datetime.timestamp(),
      employeeId: s.operator,
      companyId: company.companyId,
      createdBy: s.operator
    },
    undefined
  );
  expect(held.error).toBeNull();

  const refused = await createProductionEvent(as.system(), {
    jobOperationId: s.second,
    type: "Machine",
    workCenterId: s.workCenterId,
    startTime: datetime.timestamp()
  });

  expect(refused.error).toMatchObject({ category: "conflict" });
  expect(await s.openMachineEvents()).toEqual([
    { id: held.data?.id, jobOperationId: s.first }
  ]);
});

test("a closed historical Machine entry on a held one-job work center is allowed", async ({
  company,
  client,
  as
}) => {
  const s = await station(company);
  const held = await machineStart(company, client, company.db, s, s.first);
  expect(held.error).toBeNull();

  const written = await createProductionEvent(as.system(), {
    jobOperationId: s.second,
    type: "Machine",
    workCenterId: s.workCenterId,
    startTime: "2026-01-05T08:00:00.000Z",
    endTime: "2026-01-05T09:00:00.000Z"
  });

  expect(written.error).toBeNull();
  const row = await company.db
    .selectFrom("productionEvent")
    .select("endTime")
    .where("id", "=", written.data!.id)
    .where("companyId", "=", company.companyId)
    .executeTakeFirst();
  // Kysely returns the timestamp as a JS Date; compare the instant, not the text.
  expect(Date.parse(String(row?.endTime))).toEqual(
    Date.parse("2026-01-05T09:00:00.000Z")
  );
});

test("editing an open Machine entry through the API keeps the fields it leaves out", async ({
  company,
  client,
  as
}) => {
  const s = await station(company);
  const held = await machineStart(company, client, company.db, s, s.first);
  expect(held.error).toBeNull();
  await company.db
    .updateTable("productionEvent")
    .set({ notes: "Warm-up" })
    .where("id", "=", held.data!.id)
    .where("companyId", "=", company.companyId)
    .execute();

  const updated = await updateProductionEvent(as.system(), {
    id: held.data!.id,
    jobOperationId: s.first,
    type: "Machine",
    workCenterId: s.workCenterId,
    startTime: datetime.timestamp()
  });

  expect(updated.error).toBeNull();
  expect(
    await company.db
      .selectFrom("productionEvent")
      .select(["employeeId", "notes"])
      .where("id", "=", held.data!.id)
      .where("companyId", "=", company.companyId)
      .executeTakeFirst()
  ).toEqual({ employeeId: s.operator, notes: "Warm-up" });
});

test("the shop-floor board shows a work center free when only another company's machine time names it", async ({
  company,
  otherCompany,
  client
}) => {
  const s = await station(company);
  const stray = await createJob(otherCompany, "9");
  await otherCompany.db
    .insertInto("productionEvent")
    .values({
      jobOperationId: stray.operationId,
      type: "Machine",
      workCenterId: s.workCenterId,
      startTime: datetime.timestamp(),
      companyId: otherCompany.companyId,
      createdBy: USER
    })
    .execute();

  const board = await getWorkCentersByLocation(
    client,
    company.locationId,
    company.companyId
  );

  expect(board.error).toBeNull();
  expect(board.data?.find((wc) => wc.id === s.workCenterId)?.occupants).toEqual(
    []
  );
});
