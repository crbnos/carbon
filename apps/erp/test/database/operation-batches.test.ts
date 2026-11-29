// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Runs against the local database (SUPABASE_DB_URL); skipped without one.

// Creating a batch and changing its members, through the service functions the
// batch builder and drawer call. The `batch-operations` server function does
// the work over Kysely; it is handed the caller's client and tells the system
// by its key, so the caller is a service-role supabase-js client that sends no
// request.

import { createServiceContext } from "@carbon/api/service-fn.server";
import { SUPABASE_SERVICE_ROLE_KEY } from "@carbon/env";
import { createClient } from "@supabase/supabase-js";
import {
  createBatch,
  updateBatch
} from "~/modules/production/production.server";
import { type Company, createJob, seed, USER } from "./fixtures/company";
import { expect, test } from "./test";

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
  expect(created.error).toBeNull();
  const batchId = created.data?.batchId;
  expect(created.data?.readableId).toMatch(/^BAT-/);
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
  expect(added).toEqual({ data: { batchId }, error: null });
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
  expect(refused.error?.category).toBe("rule");
  expect(refused.error?.message).toMatch(/not batchable/);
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
  const batchId = created.data?.batchId;
  const add = await updateBatch(ctx, {
    batchId: batchId!,
    type: "add",
    jobOperationIds: [third]
  });
  expect(add.error?.category).toBe("rule");
  expect(add.error?.message).toContain(third);
  expect((await batchOf(company, [third]))[third]).toBeNull();
});
