// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A batch planned as one lot has its output lots merged by the MES once it is
// completed. The MES reads which lots from the batch, never from the form: the
// merge runs as the system. What reaches the ERP is asserted, not posted.

import { action } from "@mes/routes/x+/batch.$batchId.complete";
import { type Company, unwrap, USER, seedBatch } from "@tests/helpers/company";
import { interceptErpPostings } from "@tests/helpers/erp-postings";
import { seedLot } from "@tests/helpers/lot-stock";
import {
  type ActiveBatch,
  completeActiveBatch,
  createActiveBatch
} from "@tests/helpers/operation-batch";
import { employeeSession } from "@tests/helpers/session";
import { expect, test } from "@tests/helpers/test";
import { afterAll, beforeAll, vi } from "vitest";

let erp: ReturnType<typeof interceptErpPostings>;
beforeAll(() => {
  erp = interceptErpPostings();
});
afterAll(() => {
  vi.unstubAllGlobals();
});

/** A completed batch, as a second press of Complete finds it. */
async function completedBatch(
  company: Company,
  planned: { mergeOutput: boolean; outputLotNumber: string | null } = {
    mergeOutput: true,
    outputLotNumber: "LOT-M"
  }
) {
  const batch = await createActiveBatch(company);
  await seedBatch(company, (trx) =>
    trx
      .updateTable("jobOperationBatch")
      .set(planned)
      .where("id", "=", batch.batchId)
      .execute()
  );
  unwrap(await completeActiveBatch(company, batch));
  return batch;
}

/** Submits the completion form with the given lots for the batch's two jobs,
 *  and says what the ERP was asked to post. */
async function submit(
  company: Company,
  { batchId, first, second }: ActiveBatch,
  lots = [first.outputLot, second.outputLot]
) {
  const session = await employeeSession(company, [
    { module: "Production", page: "production.batches", level: "Edit" }
  ]);
  const body = new FormData();
  body.set("batchId", batchId);
  for (const [index, job] of [first, second].entries()) {
    body.set(`members[${index}].jobOperationId`, job.operationId);
    body.set(`members[${index}].quantity`, String(job.quantity));
    body.set(`members[${index}].trackedEntityId`, lots[index]!);
  }
  const url = new URL(`/x/batch/${batchId}/complete`, "http://mes.test");
  const before = erp.sentFor(company.companyId).length;
  await action({
    params: { batchId },
    url,
    pattern: "/x/batch/:batchId/complete",
    context: {},
    request: new Request(url, {
      method: "POST",
      headers: session.headers,
      body
    })
  } as never);
  return erp.sentFor(company.companyId).slice(before);
}

const merges = (postings: Awaited<ReturnType<typeof submit>>) =>
  postings
    .filter(({ input }) => input.type === "mergeTrackedEntities")
    .map(({ input }) => ({
      lots: [...(input.trackedEntityIds as string[])].sort(),
      number: input.readableId
    }));

test("a batch planned as one lot merges its own output lots, whichever lots the form names", async ({
  company
}) => {
  const batch = await completedBatch(company);
  const unrelated = [`${company.prefix}-a`, `${company.prefix}-b`];
  for (const id of unrelated) {
    await seedLot(company.db, {
      id,
      readableId: id,
      itemId: company.assemblyId,
      companyId: company.companyId,
      createdBy: USER,
      stock: [
        {
          locationId: company.locationId,
          storageUnitId: batch.shelf,
          quantity: 5
        }
      ]
    });
  }

  expect(merges(await submit(company, batch, unrelated))).toEqual([
    { lots: [batch.first.outputLot, batch.second.outputLot], number: "LOT-M" }
  ]);
});

test("a batch planned as separate lots merges nothing", async ({ company }) => {
  const batch = await completedBatch(company, {
    mergeOutput: false,
    outputLotNumber: null
  });

  expect(merges(await submit(company, batch))).toEqual([]);
});

test("a batch whose lots are already merged does not merge again", async ({
  company
}) => {
  const batch = await completedBatch(company);
  await seedBatch(company, (trx) =>
    trx
      .updateTable("trackedEntity")
      .set({ status: "Consumed" })
      .where("id", "in", [batch.first.outputLot, batch.second.outputLot])
      .execute()
  );

  expect(merges(await submit(company, batch))).toEqual([]);
});

test("an operation of another batch is refused, and nothing is posted", async ({
  company
}) => {
  const batch = await completedBatch(company);
  await seedBatch(company, (trx) =>
    trx
      .updateTable("jobOperation")
      .set({ jobOperationBatchId: null })
      .where("id", "=", batch.second.operationId)
      .execute()
  );

  expect(await submit(company, batch)).toEqual([]);
});
