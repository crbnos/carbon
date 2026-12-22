// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

//
// One batch item on two lines of a job, one per operation. A part goes back
// under the line it was consumed on: booked against the other line, one ends
// below zero and the other keeps a part it does not hold.

import { getTrackedInputs } from "@mes/services/operations.service";
import {
  type Company,
  createCompany,
  createJob,
  seedBatch,
  USER
} from "@tests/helpers/company";
import { handlesOf } from "@tests/helpers/handles";
import { race } from "@tests/helpers/race";
import { expect, test } from "@tests/helpers/test";
import { describe } from "vitest";
import { issueMaterial as issue } from "~/modules/inventory/inventory.service";
import { invokePosting } from "~/modules/shared/shared.service";

describe("unconsume by job material", () => {
  let f: Company;

  test.beforeAll(async ({ db }) => {
    f = await createCompany(db);
  });

  /** A serial unit, lots `a` and `b` in stock, and two lines that need 0 of them. */
  async function twoLines(key: string) {
    const itemId = `${f.prefix}-item-${key}`;
    const unitId = `${f.prefix}-unit-${key}`;
    const [a, b] = [`${f.prefix}-a-${key}`, `${f.prefix}-b-${key}`];
    const job = await createJob(f, key);
    const operation = await f.db
      .selectFrom("jobOperation")
      .select(["jobMakeMethodId", "processId"])
      .where("id", "=", job.operationId)
      .executeTakeFirstOrThrow();
    const secondOperation = await f.db
      .insertInto("jobOperation")
      .values({
        jobId: job.jobId,
        jobMakeMethodId: operation.jobMakeMethodId,
        processId: operation.processId,
        description: "Second pass",
        order: 2,
        companyId: f.companyId,
        createdBy: USER
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    const [first, second] = [`${f.prefix}-1-${key}`, `${f.prefix}-2-${key}`];
    await seedBatch(f, async (trx) => {
      await trx
        .insertInto("item")
        .values({
          id: itemId,
          readableId: itemId.toUpperCase(),
          name: key,
          type: "Part",
          itemTrackingType: "Batch",
          unitOfMeasureCode: "EA",
          replenishmentSystem: "Buy",
          companyId: f.companyId,
          createdBy: USER
        })
        .execute();
      await trx
        .insertInto("jobMaterial")
        .values(
          (
            [
              [first, job.operationId],
              [second, secondOperation.id]
            ] as const
          ).map(([id, jobOperationId]) => ({
            id,
            jobId: job.jobId,
            jobMakeMethodId: operation.jobMakeMethodId!,
            jobOperationId,
            itemId,
            itemType: "Part" as const,
            methodType: "Pull from Inventory" as const,
            description: key,
            quantity: 0,
            estimatedQuantity: 0,
            requiresBatchTracking: true,
            unitOfMeasureCode: "EA",
            companyId: f.companyId,
            createdBy: USER
          }))
        )
        .execute();
      await trx
        .insertInto("trackedEntity")
        .values([
          {
            id: unitId,
            quantity: 1,
            status: "Reserved" as const,
            sourceDocument: "Item",
            sourceDocumentId: f.assemblyId,
            itemId: f.assemblyId,
            companyId: f.companyId,
            createdBy: USER
          },
          ...[a, b].map((id) => ({
            id,
            readableId: id,
            quantity: 1,
            status: "Available" as const,
            sourceDocument: "Item",
            sourceDocumentId: itemId,
            itemId,
            companyId: f.companyId,
            createdBy: USER
          }))
        ])
        .execute();
      await trx
        .insertInto("itemLedger")
        .values(
          [a, b].map((trackedEntityId) => ({
            itemId,
            trackedEntityId,
            quantity: 1,
            locationId: f.locationId,
            entryType: "Positive Adjmt." as const,
            companyId: f.companyId,
            createdBy: USER
          }))
        )
        .execute();
    });
    return { unitId, a, b, first, second };
  }
  type Lines = Awaited<ReturnType<typeof twoLines>>;

  const post = (
    type: "trackedEntitiesToOperation" | "unconsumeTrackedEntities",
    s: Lines,
    materialId: string,
    lot: string,
    db = f.db
  ) =>
    invokePosting(
      handlesOf({ ...f.ctx, db }),
      "issue",
      {
        type,
        materialId,
        parentTrackedEntityId: s.unitId,
        children: [{ trackedEntityId: lot, quantity: 1 }],
        ...(type === "trackedEntitiesToOperation"
          ? { allowOverIssue: true }
          : {})
      },
      issue
    );
  const consume = async (s: Lines, line: string, lot: string) =>
    expect(
      (await post("trackedEntitiesToOperation", s, line, lot)).error
    ).toBeNull();
  const unconsume = (s: Lines, line: string, lot: string, db = f.db) =>
    post("unconsumeTrackedEntities", s, line, lot, db);

  /** Issued on the first and the second line, and what each lot's status is. */
  const state = async (s: Lines) => {
    const lines = await f.db
      .selectFrom("jobMaterial")
      .select(["id", "quantityIssued"])
      .where("id", "in", [s.first, s.second])
      .execute();
    const lots = await f.db
      .selectFrom("trackedEntity")
      .select(["id", "status"])
      .where("id", "in", [s.a, s.b])
      .execute();
    const issued = (id: string) =>
      Number(lines.find((line) => line.id === id)?.quantityIssued);
    const status = (id: string) => lots.find((lot) => lot.id === id)?.status;
    return {
      issued: [issued(s.first), issued(s.second)],
      lots: [status(s.a), status(s.b)]
    };
  };

  test("a lot consumed on each line and given back leaves each line at 0", async () => {
    const s = await twoLines("both");
    await consume(s, s.first, s.a);
    await consume(s, s.second, s.b);
    expect((await unconsume(s, s.first, s.a)).error).toBeNull();
    expect((await unconsume(s, s.second, s.b)).error).toBeNull();
    expect(await state(s)).toEqual({
      issued: [0, 0],
      lots: ["Available", "Available"]
    });
  });

  test("a lot is not given back under a line it was not consumed on", async () => {
    const s = await twoLines("wrong");
    await consume(s, s.first, s.a);
    await consume(s, s.second, s.b);
    const refused = await unconsume(s, s.first, s.b);
    expect(refused.error).toMatchObject({ category: "validation" });
    expect(await state(s)).toEqual({
      issued: [1, 1],
      lots: ["Consumed", "Consumed"]
    });
  });

  test("a lot is not given back from a unit it was not consumed into", async () => {
    const s = await twoLines("unit");
    const other = await twoLines("other-unit");
    await consume(s, s.first, s.a);
    const refused = await unconsume(
      { ...s, unitId: other.unitId },
      s.first,
      s.a
    );
    expect(refused.error).toMatchObject({ category: "validation" });
    expect((await state(s)).issued).toEqual([1, 0]);
  });

  // The MES reads the line of a part from these inputs, so an older consume
  // would list it under a line that then refuses it.
  test("a lot consumed again on the other line belongs to that line", async ({
    client
  }) => {
    const s = await twoLines("again");
    await consume(s, s.first, s.a);
    expect((await unconsume(s, s.first, s.a)).error).toBeNull();
    await consume(s, s.second, s.a);
    const inputs = await getTrackedInputs(client, s.unitId);
    expect(
      inputs.data?.map((input) => [
        input.id,
        (input.activityAttributes as Record<string, unknown>)["Job Material"]
      ])
    ).toEqual([[s.a, s.second]]);
    expect((await unconsume(s, s.second, s.a)).error).toBeNull();
    expect((await state(s)).issued).toEqual([0, 0]);
  });

  test("a give-back never takes a line below 0", async () => {
    const s = await twoLines("floor");
    await consume(s, s.first, s.a);
    // A line an earlier wrong-line give-back already took from.
    await f.db
      .updateTable("jobMaterial")
      .set({ quantityIssued: 0 })
      .where("id", "=", s.first)
      .execute();
    expect((await unconsume(s, s.first, s.a)).error).toBeNull();
    expect((await state(s)).issued).toEqual([0, 0]);
  });

  test("two give-backs of one lot at once return it once", async () => {
    let round = 0;
    const tally = await race({
      rounds: 5,
      setup: async () => {
        const s = await twoLines(`race-${++round}`);
        await consume(s, s.first, s.a);
        await consume(s, s.first, s.b);
        return s;
      },
      operations: {
        one: (db, s: Lines) => unconsume(s, s.first, s.a, db),
        two: (db, s: Lines) => unconsume(s, s.first, s.a, db)
      },
      invariant: async (s) => {
        expect((await state(s)).issued).toEqual([1, 0]);
      }
    });
    expect(tally.one.ok + tally.two.ok).toBe(5);
  });
});
