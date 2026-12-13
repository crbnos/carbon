// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

//
// Cancelling a job sets it Cancelled, then returns the material picked to its
// lineside bin and closes its picking list. The status goes first, guarded on
// the statuses a job can be cancelled from, so a refused cancel returns
// nothing. The status write goes through the local stack's PostgREST, so these
// tests also skip without one.

import { createServiceContext } from "@carbon/api/service-fn.server";
import { SUPABASE_SERVICE_ROLE_KEY } from "@carbon/env";
import { createClient } from "@supabase/supabase-js";
import {
  type Company,
  createJob,
  createWorkCenter,
  journalLinesOf,
  newJournals,
  seed,
  stampCutover,
  USER,
  unwrap
} from "@tests/helpers/company";
import { stockPart } from "@tests/helpers/documents";
import { handlesOf } from "@tests/helpers/handles";
import { getTestServiceRoleClient } from "@tests/helpers/supabase";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import { postPicking } from "~/modules/inventory/inventory.service";
import { cancelJob } from "~/modules/production/production.server";
import { invokePosting } from "~/modules/shared/shared.service";

const caller = getTestServiceRoleClient();

/** A Ready job with one of its two parts picked from stock to a lineside bin,
 *  so its picking list is still open. */
async function pickedJob(company: Company) {
  const job = await createJob(company);
  const linesideId = `${company.prefix}-lineside`;
  const pickingListId = `${company.prefix}-pick`;
  const lineId = `${company.prefix}-pick-line`;
  await seed(company, async (trx) => {
    await trx
      .updateTable("job")
      .set({ status: "Ready" })
      .where("id", "=", job.jobId)
      .where("companyId", "=", company.companyId)
      .execute();
    await trx
      .insertInto("storageUnit")
      .values({
        id: linesideId,
        name: "Lineside",
        locationId: company.locationId,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("pickingList")
      .values({
        id: pickingListId,
        pickingListId: "PL-1",
        status: "In Progress",
        locationId: company.locationId,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("pickingListLine")
      .values({
        id: lineId,
        pickingListId,
        jobId: job.jobId,
        jobMaterialId: job.materialId,
        jobOperationId: job.operationId,
        itemId: company.partId,
        quantityToPick: 2,
        toStorageUnitId: linesideId,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
  });
  unwrap(
    await invokePosting(
      handlesOf(company.ctx),
      "post-picking",
      {
        type: "inventory",
        pickingListId,
        pickingListLineId: lineId,
        quantity: 1,
        locationId: company.locationId
      },
      postPicking
    )
  );
  return { ...job, linesideId, pickingListId, lineId };
}

/** The part's on-hand in one bin; `null` is the location's unassigned stock. */
async function onHand(company: Company, storageUnitId: string | null) {
  let query = company.db
    .selectFrom("itemLedger")
    .select((eb) => eb.fn.sum<number>("quantity").as("quantity"))
    .where("companyId", "=", company.companyId)
    .where("itemId", "=", company.partId);
  query =
    storageUnitId === null
      ? query.where("storageUnitId", "is", null)
      : query.where("storageUnitId", "=", storageUnitId);
  return Number((await query.executeTakeFirst())?.quantity ?? 0);
}

async function pick(
  company: Company,
  job: Awaited<ReturnType<typeof pickedJob>>
) {
  const [line, list] = await Promise.all([
    company.db
      .selectFrom("pickingListLine")
      .select(["status", "quantityReturned"])
      .where("id", "=", job.lineId)
      .executeTakeFirstOrThrow(),
    company.db
      .selectFrom("pickingList")
      .select("status")
      .where("id", "=", job.pickingListId)
      .executeTakeFirstOrThrow()
  ]);
  return {
    line: line.status,
    returned: Number(line.quantityReturned),
    list: list.status
  };
}

async function job(company: Company, jobId: string) {
  return company.db
    .selectFrom("job")
    .select(["status", "assignee"])
    .where("id", "=", jobId)
    .executeTakeFirstOrThrow();
}

/**
 * The cancel's context for company `f`. The service-role client is only ever
 * handed to the picking posting, which tells the system by its key; its
 * requests fail, so it must not need one.
 */
function cancelContext(
  company: Company,
  systemKey = SUPABASE_SERVICE_ROLE_KEY ?? "test-service-role-key"
) {
  const system = createClient("http://localhost:54321", systemKey, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      fetch: (async () => {
        throw new Error("The cancel sends no service-role request");
      }) as typeof fetch
    }
  });
  return createServiceContext({
    actor: { type: "system", onBehalfOf: USER },
    company: { id: company.companyId, groupId: company.groupId },
    caller: caller as never,
    system: () => system as never,
    pg: () => company.db,
    kv: () => {
      throw new Error("The cancel uses no kv");
    }
  });
}

test("a cancel sets Cancelled, returns the picked material, then closes the picking list", async ({
  client,
  company
}) => {
  await stockPart(company, 10);
  const picked = await pickedJob(company);
  expect(await onHand(company, picked.linesideId)).toBe(1);
  expect(await onHand(company, null)).toBe(9);

  const result = await cancelJob(cancelContext(company), {
    jobId: picked.jobId
  });

  expect(result).toEqual({
    data: { jobId: picked.jobId, warning: null },
    error: null
  });
  expect(await job(company, picked.jobId)).toEqual({
    status: "Cancelled",
    assignee: null
  });
  expect(await onHand(company, picked.linesideId)).toBe(0);
  expect(await onHand(company, null)).toBe(10);
  expect(await pick(company, picked)).toEqual({
    line: "Cancelled",
    returned: 1,
    list: "Cancelled"
  });
});

test("a cancel whose material cannot be returned stays Cancelled and says so", async ({
  client,
  company
}) => {
  await stockPart(company, 10);
  const picked = await pickedJob(company);

  // Not the service-role key: the picking posting refuses the caller, so
  // the return fails after the status changed.
  const result = await cancelJob(
    cancelContext(company, "not-the-service-role-key"),
    { jobId: picked.jobId }
  );

  expect(result.error).toBeNull();
  expect(result.data?.warning).toEqual(expect.any(String));
  expect((await job(company, picked.jobId)).status).toBe("Cancelled");
  expect(await onHand(company, picked.linesideId)).toBe(1);
  expect(await pick(company, picked)).toEqual({
    line: "Picked",
    returned: 0,
    list: "In Progress"
  });
});

test("a job that has left fromStatuses is refused, and none of its material is returned", async ({
  client,
  company
}) => {
  await stockPart(company, 10);
  const picked = await pickedJob(company);

  const { error } = await cancelJob(cancelContext(company), {
    jobId: picked.jobId,
    fromStatuses: ["Draft", "Planned"]
  });

  expect(error?.category).toBe("conflict");
  expect((await job(company, picked.jobId)).status).toBe("Ready");
  expect(await onHand(company, picked.linesideId)).toBe(1);
  expect(await pick(company, picked)).toEqual({
    line: "Picked",
    returned: 0,
    list: "In Progress"
  });
});

test("a Completed job is not cancelled, and its picks stay where they are", async ({
  client,
  company
}) => {
  await stockPart(company, 10);
  const picked = await pickedJob(company);
  await seed(company, (trx) =>
    trx
      .updateTable("job")
      .set({ status: "Completed" })
      .where("id", "=", picked.jobId)
      .where("companyId", "=", company.companyId)
      .execute()
  );

  const { error } = await cancelJob(cancelContext(company), {
    jobId: picked.jobId
  });

  expect(error?.category).toBe("conflict");
  expect((await job(company, picked.jobId)).status).toBe("Completed");
  expect(await onHand(company, picked.linesideId)).toBe(1);
});

test("another company's job is not found, and nothing of it changes", async ({
  client,
  company,
  otherCompany
}) => {
  await stockPart(otherCompany, 10);
  const picked = await pickedJob(otherCompany);

  const { error } = await cancelJob(cancelContext(company), {
    jobId: picked.jobId
  });

  expect(error?.category).toBe("notFound");
  expect((await job(otherCompany, picked.jobId)).status).toBe("Ready");
  expect(await onHand(otherCompany, picked.linesideId)).toBe(1);
  expect(await pick(otherCompany, picked)).toEqual({
    line: "Picked",
    returned: 0,
    list: "In Progress"
  });
});

// The job sweep runs only for a Completed or Cancelled job: an open job still
// needs what is staged for it.
test("a job sweep leaves an open job's picks at lineside", async ({
  company
}) => {
  await stockPart(company, 10);
  const job = await pickedJob(company);

  unwrap(
    await invokePosting(
      handlesOf(company.ctx),
      "post-picking",
      {
        type: "returnJobRemainders",
        jobId: job.jobId
      },
      postPicking
    )
  );

  expect(await onHand(company, job.linesideId)).toBe(1);
  expect((await pick(company, job)).returned).toBe(0);
});

test("a cancel stops the job's running Machine timer, so its work center is free", async ({
  company
}) => {
  await stockPart(company, 10);
  const picked = await pickedJob(company);
  const workCenterId = await createWorkCenter(company);
  await company.db
    .insertInto("productionEvent")
    .values({
      jobOperationId: picked.operationId,
      type: "Machine",
      workCenterId,
      startTime: "2026-12-09T08:00:00.000Z",
      companyId: company.companyId,
      createdBy: USER
    })
    .execute();

  const result = await cancelJob(cancelContext(company), {
    jobId: picked.jobId
  });

  expect(result.data).toEqual({ jobId: picked.jobId, warning: null });
  expect(
    await company.db
      .selectFrom("workCenterOccupancy")
      .select("productionEventId")
      .where("workCenterId", "=", workCenterId)
      .execute()
  ).toEqual([]);
});

test("a cancel posts the cost of the timers it stops", async ({ company }) => {
  await stockPart(company, 10);
  const picked = await pickedJob(company);
  const workCenterId = await createWorkCenter(company);
  await company.db
    .insertInto("productionEvent")
    .values({
      jobOperationId: picked.operationId,
      type: "Labor",
      workCenterId,
      employeeId: USER,
      startTime: sql<string>`now() - interval '1 hour'`,
      companyId: company.companyId,
      createdBy: USER
    })
    .execute();

  let result: Awaited<ReturnType<typeof cancelJob>> | undefined;
  const journals = await newJournals(company, async () => {
    result = await cancelJob(cancelContext(company), { jobId: picked.jobId });
  });

  expect(result?.data).toEqual({ jobId: picked.jobId, warning: null });
  expect(
    (await journalLinesOf(company, journals))
      .filter((line) => line.documentType === "Production Event")
      .map((line) => ({
        accountId: line.accountId,
        debit: line.amount > 0
      }))
      .filter((line) => line.accountId === company.account("wip"))
  ).toEqual([{ accountId: company.account("wip"), debit: true }]);
});

test("a cancel that fails to post its timers and to return material says both", async ({
  company
}) => {
  await stockPart(company, 10);
  const picked = await pickedJob(company);
  const workCenterId = await createWorkCenter(company);
  // After the cutover, the fixture's empty labor absorption default refuses the posting.
  await stampCutover(company);
  await company.db
    .insertInto("productionEvent")
    .values({
      jobOperationId: picked.operationId,
      type: "Labor",
      workCenterId,
      employeeId: USER,
      startTime: sql<string>`now() - interval '1 hour'`,
      companyId: company.companyId,
      createdBy: USER
    })
    .execute();

  const result = await cancelJob(
    cancelContext(company, "not-the-service-role-key"),
    { jobId: picked.jobId }
  );

  expect(result.data?.warning).toBe(
    "The job is cancelled, but the cost of its stopped timers was not posted and its picked material was not returned to stock."
  );
});
