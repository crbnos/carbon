// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A Batch job whose item has no serial sequence was completed with a blank lot
// number: it now takes the company's Batch Number sequence at job creation.

import {
  createCompany,
  type Company,
  createJob,
  USER,
  seedBatch
} from "@tests/helpers/company";
import { getTestServiceRoleClient } from "@tests/helpers/supabase";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import { describe } from "vitest";
import { assignJobSerialNumbers } from "~/modules/production/production.service";

const client = getTestServiceRoleClient();

/** The assembly is batch tracked. */
async function batchItem(f: Company) {
  await seedBatch(f, (trx) =>
    trx
      .updateTable("item")
      .set({ itemTrackingType: "Batch" })
      .where("id", "=", f.assemblyId)
      .execute()
  );
}

/** The company's Batch Number sequence (LOT000001, LOT000002, ...). Test
 *  companies get only the sequences they are given. */
async function companySequence(f: Company) {
  await seedBatch(f, (trx) =>
    trx
      .insertInto("sequence")
      .values({
        table: "batchNumber",
        name: "Batch Number",
        prefix: "LOT",
        suffix: null,
        next: 0,
        size: 6,
        step: 1,
        companyId: f.companyId,
        updatedBy: USER
      })
      .execute()
  );
}

/** The company sequence's next value: how many lot numbers were drawn. */
async function companyNext(f: Company) {
  const row = await f.db
    .selectFrom("sequence")
    .select("next")
    .where("table", "=", "batchNumber")
    .where("companyId", "=", f.companyId)
    .executeTakeFirstOrThrow();
  return Number(row.next);
}

/** A batch job of 3 holding ONE unnumbered seed for its root make method. */
async function batchJob(f: Company, key: string) {
  const job = await createJob(f, key, 3);
  const makeMethod = await f.db
    .selectFrom("jobMakeMethod")
    .select("id")
    .where("jobId", "=", job.jobId)
    .where("parentMaterialId", "is", null)
    .executeTakeFirstOrThrow();
  await seedBatch(f, async (trx) => {
    await trx
      .updateTable("jobMakeMethod")
      .set({ requiresBatchTracking: true })
      .where("id", "=", makeMethod.id)
      .execute();
    await trx
      .deleteFrom("trackedEntity")
      .where("companyId", "=", f.companyId)
      .where(sql<boolean>`attributes->>'Job Make Method' = ${makeMethod.id}`)
      .execute();
    await trx
      .insertInto("trackedEntity")
      .values({
        quantity: 3,
        status: "Reserved",
        sourceDocument: "Job",
        sourceDocumentId: job.jobId,
        sourceDocumentReadableId: `J-${key}`,
        itemId: f.assemblyId,
        attributes: { Job: job.jobId, "Job Make Method": makeMethod.id },
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
  });
  return { ...job, makeMethodId: makeMethod.id };
}

async function lot(f: Company, makeMethodId: string) {
  const rows = await f.db
    .selectFrom("trackedEntity")
    .select(["readableId", "quantity"])
    .where("companyId", "=", f.companyId)
    .where(sql<boolean>`attributes->>'Job Make Method' = ${makeMethodId}`)
    .execute();
  return rows.map((row) => ({ ...row, quantity: Number(row.quantity) }));
}

function number(f: Company, jobId: string) {
  return assignJobSerialNumbers(client, f.db, {
    jobId,
    itemId: f.assemblyId,
    companyId: f.companyId,
    userId: USER
  });
}

describe("the company Batch Number sequence", () => {
  test("numbers a Batch lot from the company's Batch Number sequence when the item has none", async ({
    db
  }) => {
    const f = await createCompany(db);
    await batchItem(f);
    await companySequence(f);
    const first = await batchJob(f, "1");
    const second = await batchJob(f, "2");

    await number(f, first.jobId);
    await number(f, second.jobId);

    expect(await lot(f, first.makeMethodId)).toEqual([
      { readableId: "LOT000001", quantity: 3 }
    ]);
    expect(await lot(f, second.makeMethodId)).toEqual([
      { readableId: "LOT000002", quantity: 3 }
    ]);
  });

  test("keeps an item's own serial sequence for its Batch lots", async ({
    db
  }) => {
    const f = await createCompany(db);
    await batchItem(f);
    await companySequence(f);
    await seedBatch(f, (trx) =>
      trx
        .insertInto("itemSerialSequence")
        .values({
          itemId: f.assemblyId,
          prefix: "SN-",
          suffix: "",
          next: 0,
          size: 3,
          step: 1,
          companyId: f.companyId,
          createdBy: USER
        })
        .execute()
    );
    const job = await batchJob(f, "1");

    await number(f, job.jobId);

    expect(await lot(f, job.makeMethodId)).toEqual([
      { readableId: "SN-001", quantity: 3 }
    ]);
    expect(await companyNext(f)).toBe(0);
  });

  test("numbers a lot once, however often the job is numbered", async ({
    db
  }) => {
    const f = await createCompany(db);
    await batchItem(f);
    await companySequence(f);
    const job = await batchJob(f, "1");

    await number(f, job.jobId);
    await number(f, job.jobId);

    expect(await lot(f, job.makeMethodId)).toEqual([
      { readableId: "LOT000001", quantity: 3 }
    ]);
    expect(await companyNext(f)).toBe(1);
  });

  test("leaves a Serial item with no serial sequence unnumbered", async ({
    db
  }) => {
    const f = await createCompany(db);
    await seedBatch(f, (trx) =>
      trx
        .updateTable("item")
        .set({ itemTrackingType: "Serial" })
        .where("id", "=", f.assemblyId)
        .execute()
    );
    await companySequence(f);
    const job = await batchJob(f, "1");

    await number(f, job.jobId);

    expect((await lot(f, job.makeMethodId))[0]?.readableId).toBeNull();
    expect(await companyNext(f)).toBe(0);
  });

  test("leaves a Batch lot unnumbered when the company has no Batch Number sequence", async ({
    db
  }) => {
    const f = await createCompany(db);
    await batchItem(f);
    const job = await batchJob(f, "1");

    expect(await number(f, job.jobId)).toBe(true);

    expect(await lot(f, job.makeMethodId)).toEqual([
      { readableId: null, quantity: 3 }
    ]);
  });
});
