// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { type Company, USER, seedBatch } from "@tests/helpers/company";
import { stockPart } from "@tests/helpers/documents";
import { handlesOf } from "@tests/helpers/handles";
import { holdUnits, raiseIssue, serialJob } from "@tests/helpers/job-unit-hold";
import {
  getTestServiceRoleClient,
  operationContext
} from "@tests/helpers/supabase";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import { vi } from "vitest";
import { issueMaterial } from "~/modules/inventory/inventory.service";
import { completeJob, reopenJob } from "~/modules/production/production.server";
import { getJobReceiptPreview } from "~/modules/production/production.service";
import {
  isSerialReceiptBlockedByHolds,
  getReceiptConfirmation,
  getTrackedReceiptQuantity
} from "~/modules/production/ui/Jobs/job-complete-logic";
import { invokePosting } from "~/modules/shared/shared.service";

async function dialogConfirmation(
  company: Company,
  jobId: string,
  requestedQuantity = 1
) {
  const preview = await getJobReceiptPreview(
    company.db,
    jobId,
    company.companyId
  );
  if (!preview) throw new Error("Missing job receipt preview");
  const completion = getTrackedReceiptQuantity(preview);
  if (!completion) throw new Error("Expected a tracked job");
  const { choice } = completion;
  const quantityComplete =
    choice.mode === "locked" ? completion.quantity : requestedQuantity;
  const newUnits = Math.max(
    quantityComplete - preview.quantityReceivedToInventory,
    0
  );
  return {
    quantityComplete,
    ...getReceiptConfirmation(
      preview,
      choice.mode === "serials" ? choice.serials.slice(0, newUnits) : undefined
    )
  };
}

function submit(
  company: Company,
  jobId: string,
  confirmation: Awaited<ReturnType<typeof dialogConfirmation>>
) {
  return completeJob(
    operationContext(company, getTestServiceRoleClient(), USER),
    {
      jobId,
      ...confirmation
    }
  );
}

async function receipts(company: Company, jobId: string) {
  return company.db
    .selectFrom("itemLedger")
    .select(["trackedEntityId", "quantity"])
    .where("companyId", "=", company.companyId)
    .where("documentId", "=", jobId)
    .where("documentType", "=", "Job Receipt")
    .execute();
}

async function receiptStatus(company: Company, jobId: string) {
  return company.db
    .selectFrom("job")
    .select(["status", "quantityReceivedToInventory"])
    .where("id", "=", jobId)
    .where("companyId", "=", company.companyId)
    .executeTakeFirstOrThrow();
}

test("the serial hold setting leaves an available ten-unit batch lot receivable", async ({
  client,
  company,
  db
}) => {
  await stockPart(company, 20);
  const { jobId, makeMethodId } = await serialJob(company, 1);
  const id = company.prefix + "-unit-1";
  await holdUnits(company, true);
  await raiseIssue(company, 1);
  const serial = await getJobReceiptPreview(db, jobId, company.companyId);
  expect(serial?.tracking.trackedEntities[0]?.held).toBe(true);
  expect((await dialogConfirmation(company, jobId)).quantityComplete).toBe(0);

  await seedBatch(company, async (trx) => {
    await trx
      .updateTable("item")
      .set({ itemTrackingType: "Batch" })
      .where("id", "=", company.assemblyId)
      .execute();
    await trx
      .updateTable("jobMakeMethod")
      .set({ requiresSerialTracking: false, requiresBatchTracking: true })
      .where("id", "=", makeMethodId)
      .execute();
    await trx
      .updateTable("job")
      .set({ quantity: 10 })
      .where("id", "=", jobId)
      .execute();
    await trx
      .updateTable("trackedEntity")
      .set({ quantity: 10 })
      .where("id", "=", id)
      .execute();
  });
  const lot = await getJobReceiptPreview(db, jobId, company.companyId);
  expect(lot?.tracking.trackedEntities[0]?.held).toBe(false);
  const payload = await dialogConfirmation(company, jobId);
  expect(payload).toEqual({ quantityComplete: 10 });
  expect(await submit(company, jobId, payload)).toBeOk();
  expect(await receipts(company, jobId)).toEqual([
    { trackedEntityId: id, quantity: 10 }
  ]);
});

test("the dialog allows an empty selection with mixed holds and refuses it when every remaining serial is held", async ({
  client,
  company,
  db
}) => {
  await stockPart(company, 20);
  const { jobId } = await serialJob(company, 3);
  await holdUnits(company, true);
  const first = await dialogConfirmation(company, jobId);
  expect(await submit(company, jobId, first)).toBeOk();
  const reopen = () =>
    reopenJob(operationContext(company, client, USER), { jobId });
  expect(await reopen()).toBeOk();

  const submitBlockedByHolds = async () => {
    const preview = await getJobReceiptPreview(db, jobId, company.companyId);
    if (!preview) throw new Error("Missing job receipt preview");
    return isSerialReceiptBlockedByHolds(preview.tracking);
  };
  await raiseIssue(company, 2);
  expect(await submitBlockedByHolds()).toBe(false);
  const fresh = await dialogConfirmation(company, jobId);
  expect(fresh.expectedUnitIds).toEqual([]);
  expect(await submit(company, jobId, fresh)).toBeOk();
  expect(await receiptStatus(company, jobId)).toEqual({
    status: "Completed",
    quantityReceivedToInventory: 1
  });
  expect(await reopen()).toBeOk();
  await raiseIssue(company, 3);
  expect(await submitBlockedByHolds()).toBe(true);
  const held = await dialogConfirmation(company, jobId);
  expect(await submit(company, jobId, held)).toBeRefused({
    message: expect.stringMatching(/blocked by a quality issue/)
  });
  expect(await receiptStatus(company, jobId)).toEqual({
    status: "In Progress",
    quantityReceivedToInventory: 1
  });
  expect(await receipts(company, jobId)).toEqual([
    { trackedEntityId: company.prefix + "-unit-1", quantity: 1 }
  ]);
});

test("overlapping final MES and manual completions post the selected serial once", async ({
  client,
  company,
  connect,
  db
}) => {
  const gate = await connect();
  let posting: ReturnType<typeof invokePosting> | undefined;
  let manual: ReturnType<typeof submit> | undefined;
  try {
    await stockPart(company, 20);
    const { jobId, operationId } = await serialJob(company, 1);
    const unitId = company.prefix + "-unit-1";
    await holdUnits(company, true);
    await seedBatch(company, (trx) =>
      trx
        .updateTable("jobOperation")
        .set({
          quantityComplete: 0,
          targetQuantity: 1,
          operationQuantity: 1,
          status: "In Progress"
        })
        .where("id", "=", operationId)
        .execute()
    );
    const preview = await dialogConfirmation(company, jobId);
    const {
      rows: [mes]
    } = await sql<{ pid: number }>`SELECT pg_backend_pid() AS pid`.execute(db);
    await gate.transaction().execute(async (trx) => {
      // Hold the operation long enough for both real submissions to be in flight.
      await trx
        .selectFrom("jobOperation")
        .select("id")
        .where("id", "=", operationId)
        .forUpdate()
        .executeTakeFirstOrThrow();
      posting = invokePosting(
        handlesOf(company.ctx),
        "issue",
        {
          type: "jobOperationSerialComplete",
          jobOperationId: operationId,
          trackedEntityId: unitId,
          quantity: 1
        },
        issueMaterial
      );
      await vi.waitUntil(
        async () =>
          (
            await sql<{
              waiting: boolean;
            }>`SELECT pg_backend_pid() = ANY(pg_blocking_pids(${mes!.pid})) AS waiting`.execute(
              trx
            )
          ).rows[0]?.waiting,
        { timeout: 10_000 }
      );
      manual = submit(company, jobId, preview);
      await vi.waitUntil(
        async () =>
          (
            await sql<{ waiting: boolean }>`
        SELECT EXISTS (SELECT 1 FROM pg_locks l WHERE NOT l.granted AND ${mes!.pid} = ANY(pg_blocking_pids(l.pid))) AS waiting
      `.execute(trx)
          ).rows[0]?.waiting,
        { timeout: 10_000 }
      );
    });
    expect((await posting)?.error).toBeNull();
    expect((await manual)!).toBeRefused({
      message: expect.stringMatching(/reopen/i)
    });
    expect(await receiptStatus(company, jobId)).toEqual({
      status: "Completed",
      quantityReceivedToInventory: 1
    });
    const job = await db
      .selectFrom("job")
      .select("quantityComplete")
      .where("id", "=", jobId)
      .executeTakeFirstOrThrow();
    expect(job.quantityComplete).toBe(1);
    expect(await receipts(company, jobId)).toEqual([
      { trackedEntityId: unitId, quantity: 1 }
    ]);
  } finally {
    await Promise.allSettled([posting, manual]);
  }
});

test("a final MES completion queued behind ERP leaves the receipt and operation quantity intact", async ({
  client,
  company,
  connect,
  db
}) => {
  const gate = await connect();
  let posting: ReturnType<typeof invokePosting> | undefined;
  let manual: ReturnType<typeof submit> | undefined;
  try {
    await stockPart(company, 20);
    const { jobId, operationId } = await serialJob(company, 1);
    const unitId = company.prefix + "-unit-1";
    await holdUnits(company, true);
    await seedBatch(company, (trx) =>
      trx
        .updateTable("jobOperation")
        .set({
          quantityComplete: 0,
          targetQuantity: 1,
          operationQuantity: 1,
          status: "In Progress"
        })
        .where("id", "=", operationId)
        .execute()
    );
    const confirmation = await dialogConfirmation(company, jobId);
    const completeSerial = () =>
      invokePosting(
        handlesOf(company.ctx),
        "issue",
        {
          type: "jobOperationSerialComplete",
          jobOperationId: operationId,
          trackedEntityId: unitId,
          quantity: 1
        },
        issueMaterial
      );
    const {
      rows: [mes]
    } = await sql<{ pid: number }>`SELECT pg_backend_pid() AS pid`.execute(db);
    await gate.transaction().execute(async (trx) => {
      // The manual receipt locks the job, then waits here for its unit.
      await trx
        .selectFrom("trackedEntity")
        .select("id")
        .where("id", "=", unitId)
        .forUpdate()
        .executeTakeFirstOrThrow();
      manual = submit(company, jobId, confirmation);
      const manualPid = async () =>
        (
          await sql<{ pid: number }>`
          SELECT pid FROM pg_locks WHERE NOT granted AND pg_backend_pid() = ANY(pg_blocking_pids(pid))
        `.execute(trx)
        ).rows[0]?.pid;
      const erpPid = await vi.waitUntil(manualPid, { timeout: 10_000 });
      posting = completeSerial();
      await vi.waitUntil(
        async () =>
          (
            await sql<{ waiting: boolean }>`
          SELECT ${erpPid}::int = ANY(pg_blocking_pids(${mes!.pid})) AS waiting
        `.execute(trx)
          ).rows[0]?.waiting,
        { timeout: 10_000 }
      );
    });
    expect((await manual)!).toBeOk();
    expect((await posting)?.error?.message).toMatch(
      /job is already completed/i
    );
    const operation = () =>
      db
        .selectFrom("jobOperation")
        .select(["status", "quantityComplete"])
        .where("id", "=", operationId)
        .executeTakeFirstOrThrow();
    expect(await operation()).toEqual({
      status: "Done",
      quantityComplete: 1
    });
    expect(await receiptStatus(company, jobId)).toEqual({
      status: "Completed",
      quantityReceivedToInventory: 1
    });
    expect(
      await reopenJob(operationContext(company, client, USER), { jobId })
    ).toBeOk();
    expect((await completeSerial()).error?.message).toMatch(
      /already been received/i
    );
    expect(
      await db
        .selectFrom("productionQuantity")
        .select("id")
        .where("jobOperationId", "=", operationId)
        .execute()
    ).toEqual([]);
    expect(await receipts(company, jobId)).toEqual([
      { trackedEntityId: unitId, quantity: 1 }
    ]);
    expect(
      (
        await db
          .selectFrom("job")
          .select("quantityComplete")
          .where("id", "=", jobId)
          .executeTakeFirstOrThrow()
      ).quantityComplete
    ).toBe(1);
  } finally {
    await Promise.allSettled([posting, manual]);
  }
});

test("holds off: stale named preview cannot replace a rejected serial with its peer", async ({
  client,
  company
}) => {
  await stockPart(company, 20);
  const { jobId } = await serialJob(company, 2);
  await holdUnits(company, false);
  const originalJob = await receiptStatus(company, jobId);
  const before = await dialogConfirmation(company, jobId);
  expect(before.expectedUnitIds).toEqual([`${company.prefix}-unit-1`]);
  await seedBatch(company, async (trx) => {
    await trx
      .updateTable("trackedEntity")
      .set({ status: "Rejected" })
      .where("id", "=", `${company.prefix}-unit-1`)
      .execute();
  });
  const stale = await submit(company, jobId, before);
  expect(await receipts(company, jobId)).toEqual([]);
  expect(stale).toBeRefused({ message: expect.stringMatching(/reopen/i) });
  expect(await receiptStatus(company, jobId)).toEqual(originalJob);
  const fresh = await dialogConfirmation(company, jobId);
  expect(await submit(company, jobId, fresh)).toBeOk();
  expect(await receipts(company, jobId)).toEqual([
    { trackedEntityId: `${company.prefix}-unit-2`, quantity: 1 }
  ]);
});

test("deferred preview binds excluded serials, the seed identity and its quantity", async ({
  client,
  company,
  db
}) => {
  await stockPart(company, 20);
  const { jobId } = await serialJob(company, 2);
  const seedId = `${company.prefix}-unit-2`;
  await seedBatch(company, async (trx) => {
    await trx
      .updateTable("job")
      .set({ quantity: 3 })
      .where("id", "=", jobId)
      .execute();
    await trx
      .updateTable("trackedEntity")
      .set({ status: "Reserved", readableId: null, quantity: 2 })
      .where("id", "=", seedId)
      .execute();
    await trx
      .insertInto("itemSerialSequence")
      .values({
        itemId: company.assemblyId,
        prefix: "DEFER-",
        suffix: "",
        size: 3,
        next: 0,
        step: 1,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
  });
  await holdUnits(company, true);
  const issue = await raiseIssue(company, 1);
  const originalJob = await receiptStatus(company, jobId);
  const before = await dialogConfirmation(company, jobId);
  expect(before.expectedUnitIds).toBeUndefined();
  expect(before.expectedReceiptPreview).toMatch(/^[a-f0-9]{32}$/);
  await seedBatch(company, async (trx) => {
    await trx
      .updateTable("nonConformance")
      .set({ status: "Closed" })
      .where("id", "=", issue)
      .execute();
  });
  const stale = await submit(company, jobId, before);
  expect(await receipts(company, jobId)).toEqual([]);
  expect(stale).toBeRefused({ message: expect.stringMatching(/reopen/i) });
  expect(await receiptStatus(company, jobId)).toEqual(originalJob);

  // Each open reads the new state. A quantity edit and exchanging the seed
  // for an otherwise identical row must both invalidate that confirmation.
  const afterRelease = await dialogConfirmation(company, jobId);
  await seedBatch(company, async (trx) => {
    await trx
      .updateTable("trackedEntity")
      .set({ quantity: 3 })
      .where("id", "=", seedId)
      .execute();
  });
  expect(await submit(company, jobId, afterRelease)).toBeRefused({
    message: expect.stringMatching(/reopen/i)
  });
  const afterResize = await dialogConfirmation(company, jobId);
  await seedBatch(company, async (trx) => {
    await trx
      .updateTable("trackedEntity")
      .set({ id: `${seedId}-replacement` })
      .where("id", "=", seedId)
      .execute();
  });
  expect(await submit(company, jobId, afterResize)).toBeRefused({
    message: expect.stringMatching(/reopen/i)
  });
  expect(await receipts(company, jobId)).toEqual([]);
  const sequence = await db
    .selectFrom("itemSerialSequence")
    .select("next")
    .where("itemId", "=", company.assemblyId)
    .executeTakeFirstOrThrow();
  expect(Number(sequence.next)).toBe(0);
  const fresh = await dialogConfirmation(company, jobId);
  expect(await submit(company, jobId, fresh)).toBeOk();
  expect(await receipts(company, jobId)).toEqual([
    { trackedEntityId: `${company.prefix}-unit-1`, quantity: 1 }
  ]);
});

for (const mode of ["consumed to project", "Non-Inventory"] as const) {
  test(`a serial preview ${mode} cannot silently receive stock after a destination change`, async ({
    client,
    company
  }) => {
    await stockPart(company, 20);
    const { jobId } = await serialJob(company, 2);
    async function switchDestination(receives: boolean) {
      await seedBatch(company, async (trx) => {
        if (mode === "consumed to project") {
          const projectId = `${company.prefix}-project`;
          if (!receives) {
            await trx
              .insertInto("project")
              .values({
                id: projectId,
                name: "Project output",
                identifier: "PO",
                companyId: company.companyId,
                createdBy: USER
              })
              .execute();
          }
          await trx
            .updateTable("job")
            .set({
              consumeToProject: !receives,
              projectId: receives ? null : projectId
            })
            .where("id", "=", jobId)
            .execute();
        } else {
          await trx
            .updateTable("item")
            .set({
              itemTrackingType: receives ? "Serial" : "Non-Inventory"
            })
            .where("id", "=", company.assemblyId)
            .execute();
        }
      });
    }
    await switchDestination(false);
    const original = await receiptStatus(company, jobId);
    const before = await dialogConfirmation(company, jobId);
    await switchDestination(true);
    const stale = await submit(company, jobId, before);
    expect(await receipts(company, jobId)).toEqual([]);
    expect(await receiptStatus(company, jobId)).toEqual(original);
    expect(stale).toBeRefused({ message: expect.stringMatching(/reopen/i) });
    expect(before.expectedUnitIds).toBeUndefined();
    expect(before.expectedReceiptPreview).toMatch(/^[0-9a-f]{32}$/);
    const fresh = await dialogConfirmation(company, jobId);
    expect(fresh.expectedUnitIds).toEqual([`${company.prefix}-unit-1`]);
    expect(await submit(company, jobId, fresh)).toBeOk();
  });
}

test("partial preview completion keeps a serial job open and allocates WIP across partial then final receipts", async ({
  company,
  db
}) => {
  await stockPart(company, 20);
  const { jobId } = await serialJob(company, 3);
  await holdUnits(company, true);

  // Receive 1 of 3 with explicit partial completionMode through the previewed RPC.
  const firstPreview = await dialogConfirmation(company, jobId, 1);
  const partialResult = await completeJob(
    operationContext(company, getTestServiceRoleClient(), USER),
    {
      jobId,
      ...firstPreview,
      completionMode: "partial"
    }
  );
  expect(partialResult).toBeOk();
  expect(await receiptStatus(company, jobId)).toEqual({
    status: "In Progress",
    quantityReceivedToInventory: 1
  });
  expect(await receipts(company, jobId)).toEqual([
    { trackedEntityId: `${company.prefix}-unit-1`, quantity: 1 }
  ]);

  // Complete the remaining 2 units with explicit final completionMode.
  const finalPreview = await dialogConfirmation(company, jobId, 3);
  const finalResult = await completeJob(
    operationContext(company, getTestServiceRoleClient(), USER),
    {
      jobId,
      ...finalPreview,
      completionMode: "final"
    }
  );
  expect(finalResult).toBeOk();
  expect(await receiptStatus(company, jobId)).toEqual({
    status: "Completed",
    quantityReceivedToInventory: 3
  });
  const layers = await db
    .selectFrom("costLedger")
    .select(["quantity", "cost"])
    .where("companyId", "=", company.companyId)
    .where("documentType", "=", "Job Receipt")
    .where("documentId", "=", jobId)
    .where("itemLedgerType", "=", "Output")
    .execute();
  expect(layers.reduce((sum, l) => sum + Number(l.quantity), 0)).toBe(3);
  const wip = await db
    .selectFrom("journalLine")
    .select((eb) => eb.fn.sum<number>("amount").as("balance"))
    .where("companyId", "=", company.companyId)
    .where("accountId", "=", company.account("wip"))
    .executeTakeFirstOrThrow();
  expect(Number(wip.balance ?? 0)).toBe(0);
});
