// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

//
import {
  expectPostedJournals,
  expectProvisionalJournals,
  type Company,
  createJob,
  journalLinesOf,
  newJournals,
  stampCutover,
  unwrap,
  USER,
  seedBatch
} from "@tests/helpers/company";
import { stockPart } from "@tests/helpers/documents";
import { handlesOf } from "@tests/helpers/handles";
import { createProjectCompany } from "@tests/helpers/project";
import { backendPid, waitUntilBlocked } from "@tests/helpers/row-lock-race";
import {
  getTestServiceRoleClient,
  operationContext
} from "@tests/helpers/supabase";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import { issueMaterial as issue } from "~/modules/inventory/inventory.service";
import { closeJob as closeJobOperation } from "~/modules/production/production.server";
import {
  closeJob,
  postProductionEvent
} from "~/modules/production/production.service";
import { invokePosting } from "~/modules/shared/shared.service";

/** Issues the job's two parts to its operation by hand. */
async function issueTwoParts(
  company: Company,
  job: Awaited<ReturnType<typeof createJob>>
) {
  unwrap(
    await invokePosting(
      handlesOf(company.ctx),
      "issue",
      {
        type: "partToOperation",
        id: job.operationId,
        itemId: company.partId,
        materialId: job.materialId,
        quantity: 2,
        adjustmentType: "Negative Adjmt."
      },
      issue
    )
  );
}

test("close-job writes a Provisional variance before the cutover and a Posted one after it", async ({
  company
}) => {
  await stockPart(company, 10);

  // Before the cutover: 20 of material in WIP, written off on close.
  const before = await createJob(company, "1");
  await issueTwoParts(company, before);
  const provisional = await newJournals(
    company,
    async () => await closeJob(company.service, { jobId: before.jobId })
  );
  await expectProvisionalJournals(company, provisional, "Job Close");
  expect(await journalLinesOf(company, provisional)).toEqual([
    {
      accountId: company.account("filler"),
      amount: 20,
      accountDefaultRole: null,
      documentType: "Job Close"
    },
    {
      accountId: company.account("wip"),
      amount: -20,
      accountDefaultRole: null,
      documentType: "Job Close"
    }
  ]);

  // After the cutover: the same close posts in the current period.
  const periodId = await stampCutover(company);
  const after = await createJob(company, "2");
  await issueTwoParts(company, after);
  const posted = await newJournals(
    company,
    async () => await closeJob(company.service, { jobId: after.jobId })
  );
  await expectPostedJournals(company, posted, "Job Close", periodId);
});

/** The WIP balance of a job: every WIP line documented against it. */
async function wipOf(
  f: Awaited<ReturnType<typeof createProjectCompany>>,
  jobId: string
) {
  const row = await f.db
    .selectFrom("journalLine")
    .select((eb) => eb.fn.sum<number>("amount").as("balance"))
    .where("companyId", "=", f.companyId)
    .where("accountId", "=", f.account("wip"))
    .where("documentId", "=", jobId)
    .executeTakeFirstOrThrow();
  return Number(row.balance ?? 0);
}

test("closing a consume-to-project job on a Contract project leaves the project's cost on Project WIP", async ({
  db
}) => {
  const f = await createProjectCompany(db, { costTreatment: "Contract" });
  // The backfilled default: Project WIP is the WIP account.
  await f.db
    .updateTable("accountDefault")
    .set({ projectWorkInProgressAccount: f.account("wip") })
    .where("companyId", "=", f.companyId)
    .execute();
  const { itemId, locationId } = await f.addStockedItem("bolt", {
    quantity: 10,
    unitCost: 10
  });
  const job = await f.addConsumeToProjectJob("a", {
    locationId,
    materialItemId: itemId,
    quantityPerParent: 3,
    jobQuantity: 1
  });

  // 30 of material to the project.
  unwrap(
    await invokePosting(
      handlesOf(f.ctx),
      "issue",
      { type: "jobOperation", id: job.operationId, quantity: 1 },
      issue
    )
  );
  // 100 of labor to the project (2 h at 50).
  const event = await f.db
    .insertInto("productionEvent")
    .values({
      jobOperationId: job.operationId,
      type: "Labor",
      startTime: "2026-10-05T08:00:00Z",
      endTime: "2026-10-05T10:00:00Z",
      employeeId: "system",
      workCenterId: job.workCenterId,
      companyId: f.companyId,
      createdBy: "system"
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  const posted = unwrap(
    await invokePosting(
      handlesOf(f.ctx),
      "post-production-event",
      { productionEventId: event.id },
      postProductionEvent
    )
  );
  expect(posted.success).toBe(true);

  // Another 100 of labor, never posted on its own: completion posts it
  // in SQL (complete_job_to_inventory), with its projectLedger row.
  await f.db
    .insertInto("productionEvent")
    .values({
      jobOperationId: job.operationId,
      type: "Labor",
      startTime: "2026-10-06T08:00:00Z",
      endTime: "2026-10-06T10:00:00Z",
      employeeId: "system",
      workCenterId: job.workCenterId,
      companyId: f.companyId,
      createdBy: "system"
    })
    .execute();
  await sql`
        SELECT complete_job_to_inventory(
          ${job.jobId}, 1, NULL, ${locationId}, ${f.companyId}, 'system'
        )
      `.execute(f.db);

  expect(await wipOf(f, job.jobId)).toEqual(230);

  await closeJob(f.service, { jobId: job.jobId });

  const variance = await f.db
    .selectFrom("journalLine")
    .select(["accountId", "amount"])
    .where("companyId", "=", f.companyId)
    .where("documentType", "=", "Job Close")
    .where("documentId", "=", job.jobId)
    .execute();
  expect(variance).toEqual([]);

  // The project's cost is still on Project WIP, equal to its ledger.
  const ledger = await f.db
    .selectFrom("projectLedger")
    .select((eb) => eb.fn.sum<number>("amount").as("amount"))
    .where("companyId", "=", f.companyId)
    .where("jobId", "=", job.jobId)
    .executeTakeFirstOrThrow();
  expect(Number(ledger.amount)).toEqual(230);
  expect(await wipOf(f, job.jobId)).toEqual(230);
});

test("closing a capital job still clears its WIP, project rows and all", async ({
  db
}) => {
  const f = await createProjectCompany(db, { costTreatment: "Expense" });
  const { fixedAssetId } = await f.addCapitalAsset({
    status: "Under Construction",
    finalAssetElement: true
  });
  const { itemId, locationId } = await f.addStockedItem("bracket", {
    quantity: 10,
    unitCost: 10
  });
  const job = await f.addConsumeToProjectJob("cap", {
    locationId,
    materialItemId: itemId,
    quantityPerParent: 3,
    jobQuantity: 1,
    consumeToProject: false
  });
  await f.db
    .updateTable("job")
    .set({
      projectId: f.projectId,
      projectElementId: f.elementId,
      fixedAssetId
    })
    .where("id", "=", job.jobId)
    .where("companyId", "=", f.companyId)
    .execute();
  unwrap(
    await invokePosting(
      handlesOf(f.ctx),
      "issue",
      { type: "jobOperation", id: job.operationId, quantity: 1 },
      issue
    )
  );
  // The capital job's material sits on WIP with a projectLedger row.
  const rows = await f.db
    .selectFrom("projectLedger")
    .select("journalLineId")
    .where("companyId", "=", f.companyId)
    .where("jobId", "=", job.jobId)
    .execute();
  expect(rows).toHaveLength(1);
  expect(await wipOf(f, job.jobId)).toEqual(30);

  await closeJob(f.service, { jobId: job.jobId });

  const variance = await f.db
    .selectFrom("journalLine")
    .select(["accountId", "amount"])
    .where("companyId", "=", f.companyId)
    .where("documentType", "=", "Job Close")
    .where("documentId", "=", job.jobId)
    .orderBy("amount", "desc")
    .execute();
  expect(variance.map((line) => [line.accountId, Number(line.amount)])).toEqual(
    [
      [f.account("misc"), 30],
      [f.account("wip"), -30]
    ]
  );
  expect(await wipOf(f, job.jobId)).toEqual(0);
});

for (const status of ["Closed", "Cancelled"] as const) {
  test(`completing a ${status} job is refused and receives nothing`, async ({
    company
  }) => {
    await stockPart(company, 10);
    const job = await createJob(company, "1");
    await issueTwoParts(company, job);
    await sql`SELECT complete_job_to_inventory(${job.jobId}, ${1}::numeric, ${null}, ${company.locationId}, ${company.companyId}, ${"system"})`.execute(
      company.db
    );
    await company.db
      .updateTable("job")
      .set({ status })
      .where("id", "=", job.jobId)
      .where("companyId", "=", company.companyId)
      .execute();
    // Closing writes off the WIP: a later receipt would bring units in at
    // about zero cost and send the job back to Completed.
    if (status === "Closed") {
      await closeJob(company.service, { jobId: job.jobId });
    }

    await expect(
      sql`SELECT complete_job_to_inventory(${job.jobId}, ${2}::numeric, ${null}, ${company.locationId}, ${company.companyId}, ${"system"})`.execute(
        company.db
      )
    ).rejects.toThrow(/cannot be completed/);

    expect(
      await company.db
        .selectFrom("job")
        .select(["status", "quantityReceivedToInventory"])
        .where("id", "=", job.jobId)
        .where("companyId", "=", company.companyId)
        .executeTakeFirstOrThrow()
    ).toEqual({ status, quantityReceivedToInventory: 1 });
    const received = await company.db
      .selectFrom("itemLedger")
      .select((eb) => eb.fn.sum<number>("quantity").as("quantity"))
      .where("companyId", "=", company.companyId)
      .where("itemId", "=", company.assemblyId)
      .executeTakeFirstOrThrow();
    expect(Number(received.quantity)).toEqual(1);
  });
}

/** A Ready job whose one operation, its last, is Ready to be marked Done. */
async function readyJob(company: Company) {
  const job = await createJob(company, "1");
  await seedBatch(company, async (trx) => {
    await trx
      .updateTable("job")
      .set({ status: "Ready" })
      .where("id", "=", job.jobId)
      .where("companyId", "=", company.companyId)
      .execute();
    await trx
      .updateTable("jobOperation")
      .set({ status: "Ready" })
      .where("id", "=", job.operationId)
      .where("companyId", "=", company.companyId)
      .execute();
  });
  return job;
}

/** The operation's status, the job's status and receipt, and the job's
 *  receipt ledger rows. */
async function finishState(
  company: Company,
  job: Awaited<ReturnType<typeof readyJob>>
) {
  const operation = await company.db
    .selectFrom("jobOperation")
    .select("status")
    .where("id", "=", job.operationId)
    .where("companyId", "=", company.companyId)
    .executeTakeFirstOrThrow();
  const row = await company.db
    .selectFrom("job")
    .select(["status", "quantityReceivedToInventory"])
    .where("id", "=", job.jobId)
    .where("companyId", "=", company.companyId)
    .executeTakeFirstOrThrow();
  const receipts = await company.db
    .selectFrom("itemLedger")
    .select("id")
    .where("companyId", "=", company.companyId)
    .where("documentId", "=", job.jobId)
    .execute();
  return {
    operation: operation.status,
    job: row.status,
    quantityReceivedToInventory: Number(row.quantityReceivedToInventory),
    receipts: receipts.length
  };
}

// Planned: a status the trigger's first, unlocked gate refuses (no batch), so
// the gate under the lock must refuse it too.
for (const status of ["Closed", "Cancelled", "Planned"] as const) {
  test(`marking the last operation Done while the job moves to ${status} keeps the job ${status} and the Done`, async ({
    company,
    connect
  }) => {
    const closer = await connect();
    const operator = await connect();
    let release!: () => void;
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    let holding: Promise<void> | undefined;
    let finishing: Promise<unknown> | undefined;
    try {
      const job = await readyJob(company);
      const closerPid = await backendPid(closer);
      const operatorPid = await backendPid(operator);

      // The close holds the job lock and has set the status, uncommitted.
      let held!: () => void;
      const isHeld = new Promise<void>((resolve) => {
        held = resolve;
      });
      holding = closer.transaction().execute(async (trx) => {
        await trx
          .selectFrom("job")
          .select("id")
          .where("id", "=", job.jobId)
          .where("companyId", "=", company.companyId)
          .forUpdate()
          .executeTakeFirstOrThrow();
        await trx
          .updateTable("job")
          .set({ status })
          .where("id", "=", job.jobId)
          .where("companyId", "=", company.companyId)
          .execute();
        held();
        await released;
      });
      void holding.catch(() => undefined);
      await Promise.race([isHeld, holding]);

      // The Done trigger reads Ready without a lock, then waits on the job
      // lock the close holds.
      finishing = operator
        .updateTable("jobOperation")
        .set({ status: "Done" })
        .where("id", "=", job.operationId)
        .where("companyId", "=", company.companyId)
        .execute();
      void finishing.catch(() => undefined);
      await waitUntilBlocked(company.db, closerPid, operatorPid, () => false);
      release();
      await holding;

      await expect(finishing).resolves.toMatchObject([{ numUpdatedRows: 1n }]);
      expect(await finishState(company, job)).toEqual({
        operation: "Done",
        job: status,
        quantityReceivedToInventory: 0,
        receipts: 0
      });
    } finally {
      release();
      await holding?.catch(() => undefined);
      await finishing?.catch(() => undefined);
    }
  });
}

test("marking the last operation of a Closed job Done keeps the job Closed and receives nothing", async ({
  company
}) => {
  const job = await readyJob(company);
  await company.db
    .updateTable("job")
    .set({ status: "Closed" })
    .where("id", "=", job.jobId)
    .where("companyId", "=", company.companyId)
    .execute();

  await company.db
    .updateTable("jobOperation")
    .set({ status: "Done" })
    .where("id", "=", job.operationId)
    .where("companyId", "=", company.companyId)
    .execute();

  expect(await finishState(company, job)).toEqual({
    operation: "Done",
    job: "Closed",
    quantityReceivedToInventory: 0,
    receipts: 0
  });
});

test("closeJob rolls back job status and writes no journal when variance posting fails", async ({
  company,
  db
}) => {
  await stampCutover(company);
  await stockPart(company, 10);
  const job = await createJob(company, "atomic-rollback");
  await issueTwoParts(company, job);
  await db
    .updateTable("job")
    .set({ status: "Completed" })
    .where("id", "=", job.jobId)
    .where("companyId", "=", company.companyId)
    .execute();

  // Remove the journalEntry sequence so variance journal creation fails inside
  // the close transaction.
  await db
    .deleteFrom("sequence")
    .where("table", "=", "journalEntry")
    .where("companyId", "=", company.companyId)
    .execute();

  const ctx = operationContext(company, getTestServiceRoleClient(), USER);
  const result = await closeJobOperation(ctx, { jobId: job.jobId });
  expect(result.isErr()).toBe(true);

  const row = await db
    .selectFrom("job")
    .select("status")
    .where("id", "=", job.jobId)
    .where("companyId", "=", company.companyId)
    .executeTakeFirstOrThrow();
  expect(row.status).toBe("Completed");

  const closeJournals = await db
    .selectFrom("journal")
    .select("id")
    .where("companyId", "=", company.companyId)
    .where("sourceType", "=", "Job Close")
    .execute();
  expect(closeJournals).toEqual([]);
});

test("closeJob refuses a failed WIP balance read instead of treating it as zero", async ({
  company,
  connect,
  db
}) => {
  await stampCutover(company);
  await stockPart(company, 10);
  const job = await createJob(company, "wip-read-failure");
  await issueTwoParts(company, job);
  await db
    .updateTable("job")
    .set({ status: "Completed" })
    .where("id", "=", job.jobId)
    .where("companyId", "=", company.companyId)
    .execute();

  // Wrap a Kysely connection so `job_wip_balance` throws inside the transaction.
  const basePg = await connect();
  const failingPg = new Proxy(basePg, {
    get(target, prop, receiver) {
      if (prop === "transaction") {
        return () => {
          const builder = target.transaction();
          return {
            ...builder,
            execute: (fn: (trx: typeof basePg) => Promise<unknown>) =>
              builder.execute((trx) => {
                const wrappedTrx = new Proxy(trx, {
                  get(t, p, r) {
                    if (p === "executeQuery") {
                      return (compiled: { sql: string }) => {
                        if (compiled.sql.includes("job_wip_balance")) {
                          return Promise.reject(
                            new Error("Simulated job_wip_balance failure")
                          );
                        }
                        return t.executeQuery(compiled as never);
                      };
                    }
                    return Reflect.get(t, p, r);
                  }
                });
                return fn(wrappedTrx as never);
              })
          };
        };
      }
      return Reflect.get(target, prop, receiver);
    }
  });

  const ctx = operationContext(
    company,
    getTestServiceRoleClient(),
    USER,
    failingPg as never
  );
  const result = await closeJobOperation(ctx, { jobId: job.jobId });
  expect(result.isErr()).toBe(true);

  // Job remains Completed and WIP remains untouched (never treated as 0).
  const row = await db
    .selectFrom("job")
    .select("status")
    .where("id", "=", job.jobId)
    .where("companyId", "=", company.companyId)
    .executeTakeFirstOrThrow();
  expect(row.status).toBe("Completed");
  const closeJournals = await db
    .selectFrom("journal")
    .select("id")
    .where("companyId", "=", company.companyId)
    .where("sourceType", "=", "Job Close")
    .execute();
  expect(closeJournals).toEqual([]);
});

test("concurrent closeJob calls serialize under the job lock and post variance exactly once", async ({
  company,
  connect,
  db
}) => {
  await stampCutover(company);
  await stockPart(company, 10);
  const job = await createJob(company, "concurrent-close");
  await issueTwoParts(company, job);
  await db
    .updateTable("job")
    .set({ status: "Completed" })
    .where("id", "=", job.jobId)
    .where("companyId", "=", company.companyId)
    .execute();

  const pgA = await connect();
  const pgB = await connect();
  const client = getTestServiceRoleClient();
  const [first, second] = await Promise.all([
    closeJobOperation(operationContext(company, client, USER, pgA), {
      jobId: job.jobId
    }),
    closeJobOperation(operationContext(company, client, USER, pgB), {
      jobId: job.jobId
    })
  ]);

  const outcomes = [first, second];
  expect(outcomes.filter((r) => r.isOk())).toHaveLength(1);
  expect(outcomes.filter((r) => r.isErr())).toHaveLength(1);

  const closeJournals = await db
    .selectFrom("journal")
    .select("id")
    .where("companyId", "=", company.companyId)
    .where("sourceType", "=", "Job Close")
    .execute();
  expect(closeJournals).toHaveLength(1);

  const wip = await db
    .selectFrom("journalLine")
    .select((eb) => eb.fn.sum<number>("amount").as("balance"))
    .where("companyId", "=", company.companyId)
    .where("accountId", "=", company.account("wip"))
    .executeTakeFirstOrThrow();
  expect(Number(wip.balance ?? 0)).toBe(0);
});
