// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

//
// Creating a batch and changing its members, through the service functions the
// batch builder and drawer call. The `batch-operations` server function does
// the work over Kysely; it is handed the caller's client and tells the system
// by its key, so the caller is a service-role supabase-js client that sends no
// request.

import { createServiceContext } from "@carbon/api/service-fn.server";
import type { Database } from "@carbon/database";
import { SUPABASE_SERVICE_ROLE_KEY } from "@carbon/env";
import { expectOk, expectRefusal, valueIn } from "@carbon/testing/result";
import { createClient } from "@supabase/supabase-js";
import {
  type Company,
  createJob,
  createWorkCenter,
  seed,
  unwrap,
  USER
} from "@tests/helpers/company";
import { expect, test } from "@tests/helpers/test";
import {
  createBatch,
  dissolveBatches,
  unreleaseBatch,
  updateBatch
} from "~/modules/production/production.server";

function batchContext(company: Company) {
  const client = createClient(
    "http://localhost:54321",
    SUPABASE_SERVICE_ROLE_KEY ?? "test-service-role-key",
    {
      auth: { persistSession: false, autoRefreshToken: false },
      global: {
        fetch: (async () => {
          throw new Error("A batch change sends no PostgREST request");
        }) as typeof fetch
      }
    }
  );
  return createServiceContext({
    actor: { type: "system", onBehalfOf: USER },
    company: { id: company.companyId, groupId: company.groupId },
    caller: client as never,
    system: () => client as never,
    pg: () => company.db,
    kv: () => {
      throw new Error("A batch change uses no kv");
    }
  });
}

/** Three jobs whose operations run on one batchable process. */
async function batchableOperations(company: Company) {
  const jobs = await Promise.all(
    ["1", "2", "3"].map((key) => createJob(company, key))
  );
  const processId = `${company.prefix}-process-1`;
  await seed(company, async (trx) => {
    await trx
      .updateTable("process")
      .set({ batchable: true })
      .where("id", "=", processId)
      .execute();
    await trx
      .updateTable("jobOperation")
      .set({ processId })
      .where(
        "id",
        "in",
        jobs.map((job) => job.operationId)
      )
      .execute();
    await trx
      .insertInto("sequence")
      .values({
        table: "jobOperationBatch",
        name: "Batch",
        prefix: "BAT-",
        companyId: company.companyId
      })
      .execute();
  });
  return jobs.map((job) => job.operationId);
}

async function batchOf(company: Company, operationIds: string[]) {
  const rows = await company.db
    .selectFrom("jobOperation")
    .select(["id", "jobOperationBatchId"])
    .where("id", "in", operationIds)
    .execute();
  return Object.fromEntries(
    rows.map((row) => [row.id, row.jobOperationBatchId])
  );
}

test("a batch is created from operations of one batchable process, and takes more", async ({
  company,
  db
}) => {
  const [first, second, third] = await batchableOperations(company);
  const ctx = batchContext(company);

  const created = await createBatch(ctx, {
    locationId: company.locationId,
    jobOperationIds: [first, second]
  });
  expectOk(created);
  const batchId = valueIn(created)?.batchId;
  expect(valueIn(created)?.readableId).toMatch(/^BAT-/);
  const batch = await db
    .selectFrom("jobOperationBatch")
    .select("status")
    .where("id", "=", batchId!)
    .executeTakeFirstOrThrow();
  expect(batch.status).toBe("Planned");

  const added = await updateBatch(ctx, {
    batchId: batchId!,
    type: "add",
    jobOperationIds: [third]
  });
  expect(expectOk(added)).toEqual({ batchId });
  expect(await batchOf(company, [first, second, third])).toEqual({
    [first]: batchId,
    [second]: batchId,
    [third]: batchId
  });
});

test("a batch refuses an operation it cannot run, and changes nothing", async ({
  company
}) => {
  const [first, second, third] = await batchableOperations(company);
  const ctx = batchContext(company);
  await seed(company, async (trx) => {
    await trx
      .updateTable("process")
      .set({ batchable: false })
      .where("id", "=", `${company.prefix}-process-1`)
      .execute();
  });

  const refused = await createBatch(ctx, {
    locationId: company.locationId,
    jobOperationIds: [first, second]
  });
  expect(expectRefusal(refused).category).toBe("rule");
  expect(expectRefusal(refused).message).toMatch(/not batchable/);
  expect(await batchOf(company, [first, second])).toEqual({
    [first]: null,
    [second]: null
  });

  // On a batchable process again: a started operation cannot join.
  await seed(company, async (trx) => {
    await trx
      .updateTable("process")
      .set({ batchable: true })
      .where("id", "=", `${company.prefix}-process-1`)
      .execute();
    await trx
      .updateTable("jobOperation")
      .set({ status: "In Progress" })
      .where("id", "=", third)
      .execute();
  });
  const created = await createBatch(ctx, {
    locationId: company.locationId,
    jobOperationIds: [first, second]
  });
  const batchId = valueIn(created)?.batchId;
  const add = await updateBatch(ctx, {
    batchId: batchId!,
    type: "add",
    jobOperationIds: [third]
  });
  expect(expectRefusal(add).category).toBe("rule");
  expect(expectRefusal(add).message).toContain(third);
  expect((await batchOf(company, [third]))[third]).toBeNull();
});

type BatchStatus = Database["public"]["Enums"]["jobOperationBatchStatus"];

/** A batch of the operations, made as the batch builder makes one, then in
 *  `status`. */
async function batchOfOperations(
  company: Company,
  jobOperationIds: string[],
  status: BatchStatus = "Planned"
) {
  const { batchId, readableId } = unwrap(
    await createBatch(batchContext(company), {
      locationId: company.locationId,
      jobOperationIds
    })
  );
  await seed(company, (trx) =>
    trx
      .updateTable("jobOperationBatch")
      .set({ status })
      .where("id", "=", batchId!)
      .execute()
  );
  return { batchId: batchId!, readableId: readableId! };
}

/** An operator starts the batch's shared timer, on one of its operations. */
async function startTimer(
  company: Company,
  { batchId, operationId }: { batchId: string; operationId: string }
) {
  await company.db
    .insertInto("productionEvent")
    .values({
      jobOperationId: operationId,
      jobOperationBatchId: batchId,
      type: "Labor",
      startTime: "2026-11-02T08:00:00Z",
      companyId: company.companyId,
      createdBy: USER
    })
    .execute();
}

/** A batch with its operations, each with its work center; null once it is
 *  dissolved. */
async function readBatch(company: Company, batchId: string) {
  const batch = await company.db
    .selectFrom("jobOperationBatch")
    .select(["status", "workCenterId"])
    .where("id", "=", batchId)
    .executeTakeFirst();
  if (!batch) return null;
  const members = await company.db
    .selectFrom("jobOperation")
    .select(["id", "workCenterId"])
    .where("jobOperationBatchId", "=", batchId)
    .execute();
  return {
    ...batch,
    members: Object.fromEntries(
      members.map((member) => [member.id, member.workCenterId])
    )
  };
}

test("an operation taken out of a batch leaves the others in it, and the last one out dissolves it", async ({
  company
}) => {
  const [first, second] = await batchableOperations(company);
  const ctx = batchContext(company);
  const { batchId } = await batchOfOperations(company, [first, second]);

  const removed = await updateBatch(ctx, {
    batchId,
    type: "remove",
    jobOperationIds: [first]
  });
  expectOk(removed);
  expect(await readBatch(company, batchId)).toEqual({
    status: "Planned",
    workCenterId: null,
    members: { [second]: null }
  });

  const last = await updateBatch(ctx, {
    batchId,
    type: "remove",
    jobOperationIds: [second]
  });
  expectOk(last);
  expect(await readBatch(company, batchId)).toBeNull();
  expect(await batchOf(company, [first, second])).toEqual({
    [first]: null,
    [second]: null
  });
});

test("a batch's work center is its operations', and clearing it clears theirs", async ({
  company
}) => {
  const [first, second] = await batchableOperations(company);
  const workCenterId = await createWorkCenter(company);
  const ctx = batchContext(company);
  const { batchId } = await batchOfOperations(company, [first, second]);

  const assigned = await updateBatch(ctx, {
    batchId,
    type: "update",
    workCenterId
  });
  expectOk(assigned);
  expect(await readBatch(company, batchId)).toEqual({
    status: "Planned",
    workCenterId,
    members: { [first]: workCenterId, [second]: workCenterId }
  });

  const cleared = await updateBatch(ctx, { batchId, type: "update" });
  expectOk(cleared);
  expect(await readBatch(company, batchId)).toEqual({
    status: "Planned",
    workCenterId: null,
    members: { [first]: null, [second]: null }
  });
});

test("a released batch goes back to Planned, and a Planned one has nothing to go back from", async ({
  as,
  company
}) => {
  const [first] = await batchableOperations(company);
  const { batchId } = await batchOfOperations(company, [first], "Active");

  const unreleased = await unreleaseBatch(as.system(), { batchId });
  expect(expectOk(unreleased)).toEqual({ batchId });
  expect((await readBatch(company, batchId))?.status).toBe("Planned");

  const again = await unreleaseBatch(as.system(), { batchId });
  expect(expectRefusal(again).category).toBe("rule");
  expect((await readBatch(company, batchId))?.status).toBe("Planned");
});

test.for(["add", "remove", "update", "dissolve", "unrelease"] as const)(
  "a batch that has started refuses to %s, and stays as it was",
  async (change, { as, company }) => {
    const [first, second, third] = await batchableOperations(company);
    const workCenterId = await createWorkCenter(company);
    const { batchId } = await batchOfOperations(
      company,
      [first, second],
      "Active"
    );
    await startTimer(company, { batchId, operationId: first });

    const result =
      change === "unrelease"
        ? await unreleaseBatch(as.system(), { batchId })
        : await updateBatch(batchContext(company), {
            batchId,
            type: change,
            jobOperationIds: [change === "add" ? third : second],
            workCenterId
          });

    expect(expectRefusal(result).category).toBe("rule");
    expect(await readBatch(company, batchId)).toEqual({
      status: "Active",
      workCenterId: null,
      members: { [first]: null, [second]: null }
    });
  }
);

test("dissolving several batches names the one that has started, and skips the one that is done", async ({
  as,
  company
}) => {
  const [first, second, third] = await batchableOperations(company);
  const planned = await batchOfOperations(company, [first]);
  const started = await batchOfOperations(company, [second], "Active");
  await startTimer(company, {
    batchId: started.batchId,
    operationId: second
  });
  const done = await batchOfOperations(company, [third], "Completed");

  const settled = await dissolveBatches(as.system(), {
    batchIds: [planned.batchId, started.batchId, done.batchId]
  });
  const data = valueIn(settled);

  expect(data).toEqual({
    dissolved: 1,
    failed: [{ readableId: started.readableId, message: expect.any(String) }],
    skipped: 1
  });
  expect(await batchOf(company, [first, second, third])).toEqual({
    [first]: null,
    [second]: started.batchId,
    [third]: done.batchId
  });
});

// It may have run without a timer: its operations are Done all the same.
test("a completed batch is not dissolved", async ({ company }) => {
  const [first] = await batchableOperations(company);
  const { batchId } = await batchOfOperations(company, [first], "Completed");

  const result = await updateBatch(batchContext(company), {
    batchId,
    type: "dissolve"
  });

  expect(expectRefusal(result).category).toBe("rule");
  expect(await readBatch(company, batchId)).toEqual({
    status: "Completed",
    workCenterId: null,
    members: { [first]: null }
  });
});

test("an operation already in a batch joins no other", async ({ company }) => {
  const [first, second] = await batchableOperations(company);
  const ctx = batchContext(company);
  const one = await batchOfOperations(company, [first]);
  const other = await batchOfOperations(company, [second]);

  const added = await updateBatch(ctx, {
    batchId: other.batchId,
    type: "add",
    jobOperationIds: [first]
  });
  expect(expectRefusal(added).category).toBe("rule");

  const created = await createBatch(ctx, {
    locationId: company.locationId,
    jobOperationIds: [first]
  });
  expect(expectRefusal(created).category).toBe("rule");
  expect(await batchOf(company, [first, second])).toEqual({
    [first]: one.batchId,
    [second]: other.batchId
  });
});

test.for(["add", "remove", "update", "dissolve"] as const)(
  "another company's batch is left as it is by %s",
  async (change, { company, otherCompany }) => {
    const [own] = await batchableOperations(company);
    const [theirs] = await batchableOperations(otherCompany);
    const { batchId } = await batchOfOperations(otherCompany, [theirs]);

    await updateBatch(batchContext(company), {
      batchId,
      type: change,
      jobOperationIds: [change === "add" ? own : theirs]
    });

    expect(await readBatch(otherCompany, batchId)).toEqual({
      status: "Planned",
      workCenterId: null,
      members: { [theirs]: null }
    });
    expect(await batchOf(company, [own])).toEqual({ [own]: null });
  }
);

test("another company's batch is not taken off the floor", async ({
  as,
  otherCompany
}) => {
  const [theirs] = await batchableOperations(otherCompany);
  const { batchId } = await batchOfOperations(otherCompany, [theirs], "Active");

  const result = await unreleaseBatch(as.system(), { batchId });

  expect(expectRefusal(result)).toMatchObject({
    category: "rule",
    message: "Batch not found"
  });
  expect((await readBatch(otherCompany, batchId))?.status).toBe("Active");
});
