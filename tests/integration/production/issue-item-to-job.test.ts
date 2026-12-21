// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

//
// A workflow issues an item to a job through `issueItemToJob`: it finds the
// job's line for the item, checks stock, takes batches in pick order, and
// says what it issued. A refusal changes nothing.

import { untrackedDrawLockKey } from "@carbon/database/picked-consumption";
import { parseDate } from "@internationalized/date";
import { callersOf } from "@tests/helpers/callers";
import {
  type Company,
  createCompany,
  createJob,
  createWorkCenter,
  USER,
  seedBatch
} from "@tests/helpers/company";
import { seedLot } from "@tests/helpers/lot-stock";
import {
  backendPid,
  pausingAfterSelect,
  raceBehindRowLock
} from "@tests/helpers/row-lock-race";
import { getTestServiceRoleClient } from "@tests/helpers/supabase";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import { describe, vi } from "vitest";
import { issueItemToJob } from "~/modules/production/production.server";

type Tracking = "Inventory" | "Batch" | "Serial";
type JobStatus = "Ready" | "Completed";

describe("issue material to a job", () => {
  let f: Company;
  let as: ReturnType<typeof callersOf>;
  let shelfId: string;
  let soon: string;
  let later: string;

  test.beforeAll(async ({ db }) => {
    f = await createCompany(db);
    as = callersOf(f, getTestServiceRoleClient());
    shelfId = `${f.prefix}-shelf`;
    // Relative to today, so the lots never expire under the test.
    const today = parseDate(f.today);
    soon = today.add({ days: 30 }).toString();
    later = today.add({ days: 90 }).toString();
    await seedBatch(f, (trx) =>
      trx
        .insertInto("storageUnit")
        .values({
          id: shelfId,
          name: "Raw material shelf",
          locationId: f.locationId,
          companyId: f.companyId,
          createdBy: USER
        })
        .execute()
    );
  });

  const planner = () => as.employee({ "production.jobs": "all" });

  /**
   * A job `J-<key>` that needs five of `RM-100-<key>` at its operation. An
   * untracked item has `onHand` on the shelf; a batch item has no stock until
   * `addLot`.
   */
  async function scenario(
    key: string,
    {
      tracking = "Inventory",
      status = "Ready",
      onHand = 10
    }: { tracking?: Tracking; status?: JobStatus; onHand?: number } = {}
  ) {
    const itemId = `${f.prefix}-rm-${key}`;
    await seedBatch(f, async (trx) => {
      await trx
        .insertInto("item")
        .values({
          id: itemId,
          readableId: `RM-100-${key}`,
          name: "Resin",
          type: "Part",
          itemTrackingType: tracking,
          replenishmentSystem: "Buy",
          unitOfMeasureCode: "EA",
          companyId: f.companyId,
          createdBy: USER
        })
        .execute();
      if (tracking === "Batch") {
        await trx
          .insertInto("pickMethod")
          .values({
            itemId,
            locationId: f.locationId,
            sortMethod: "FEFO",
            companyId: f.companyId,
            createdBy: USER
          })
          .execute();
      }
      if (tracking === "Inventory" && onHand > 0) {
        await trx
          .insertInto("itemLedger")
          .values({
            entryType: "Positive Adjmt.",
            documentType: "Inventory Receipt",
            itemId,
            locationId: f.locationId,
            storageUnitId: shelfId,
            quantity: onHand,
            companyId: f.companyId,
            createdBy: USER
          })
          .execute();
      }
    });

    const job = await createJob(f, key);
    await f.db
      .updateTable("job")
      .set({ status })
      .where("id", "=", job.jobId)
      .where("companyId", "=", f.companyId)
      .execute();
    const makeMethod = await f.db
      .selectFrom("jobMakeMethod")
      .select("id")
      .where("jobId", "=", job.jobId)
      .where("companyId", "=", f.companyId)
      .executeTakeFirstOrThrow();

    /** A line of five of the item at `operationId`. */
    const addLine = (operationId: string) =>
      f.db
        .insertInto("jobMaterial")
        .values({
          jobId: job.jobId,
          jobMakeMethodId: makeMethod.id,
          jobOperationId: operationId,
          itemId,
          itemType: "Part",
          methodType: "Pull from Inventory",
          description: "Resin",
          quantity: 5,
          estimatedQuantity: 5,
          requiresBatchTracking: tracking === "Batch",
          requiresSerialTracking: tracking === "Serial",
          unitOfMeasureCode: "EA",
          companyId: f.companyId,
          createdBy: USER
        })
        .returning("id")
        .executeTakeFirstOrThrow();
    const line = await addLine(job.operationId);

    /** A lot of the item on the shelf. */
    const addLot = async (
      name: string,
      quantity: number,
      expirationDate: string
    ) => {
      const id = `${f.prefix}-${key}-${name}`;
      await seedLot(f.db, {
        id,
        readableId: name,
        itemId,
        companyId: f.companyId,
        createdBy: USER,
        stock: [{ locationId: f.locationId, storageUnitId: shelfId, quantity }]
      });
      await f.db
        .updateTable("trackedEntity")
        .set({ expirationDate })
        .where("id", "=", id)
        .where("companyId", "=", f.companyId)
        .execute();
    };

    /** What the job consumed of the item, by batch number (`-` untracked). */
    const consumed = async () => {
      const rows = await f.db
        .selectFrom("itemLedger as il")
        .leftJoin("trackedEntity as te", "te.id", "il.trackedEntityId")
        .select(["te.readableId"])
        .select((eb) => eb.fn.sum<string>("il.quantity").as("quantity"))
        .where("il.companyId", "=", f.companyId)
        .where("il.itemId", "=", itemId)
        .where("il.entryType", "=", "Consumption")
        .groupBy("te.readableId")
        .orderBy("te.readableId")
        .execute();
      return Object.fromEntries(
        rows.map((row) => [row.readableId ?? "-", Number(row.quantity)])
      );
    };

    const quantityIssued = async () =>
      Number(
        (
          await f.db
            .selectFrom("jobMaterial")
            .select("quantityIssued")
            .where("jobId", "=", job.jobId)
            .where("itemId", "=", itemId)
            .where("companyId", "=", f.companyId)
            .execute()
        ).reduce((sum, row) => sum + Number(row.quantityIssued ?? 0), 0)
      );

    return {
      itemId,
      jobId: job.jobId,
      job,
      line,
      makeMethodId: makeMethod.id,
      addLine,
      addLot,
      consumed,
      quantityIssued
    };
  }

  test("issues 5 of an untracked item to a Ready job and returns id and summary", async () => {
    const s = await scenario("untracked");

    const result = await issueItemToJob(planner(), {
      jobId: s.jobId,
      itemId: s.itemId,
      quantity: 5
    });

    expect(result).toBeOk({
      id: s.jobId,
      summary: "Issued 5 EA of RM-100-untracked to J-untracked."
    });
    expect(await s.consumed()).toEqual({ "-": -5 });
    expect(await s.quantityIssued()).toBe(5);
  });

  test("uses stock at the operation before checking the shelf for the balance", async () => {
    const s = await scenario("lineside", { onHand: 2 });
    const workCenterId = await createWorkCenter(f);
    const binId = `${f.prefix}-bench`;
    await f.db
      .updateTable("jobOperation")
      .set({ workCenterId })
      .where("id", "=", s.job.operationId)
      .where("companyId", "=", f.companyId)
      .execute();
    await seedBatch(f, async (trx) => {
      await trx
        .insertInto("storageUnit")
        .values({
          id: binId,
          name: "Bench",
          locationId: f.locationId,
          workCenterId,
          isWorkCenterDefault: true,
          companyId: f.companyId,
          createdBy: USER
        })
        .execute();
      await trx
        .insertInto("itemLedger")
        .values({
          entryType: "Positive Adjmt.",
          documentType: "Inventory Receipt",
          itemId: s.itemId,
          locationId: f.locationId,
          storageUnitId: binId,
          quantity: 3,
          companyId: f.companyId,
          createdBy: USER
        })
        .execute();
    });
    const result = await issueItemToJob(planner(), {
      jobId: s.jobId,
      itemId: s.itemId,
      quantity: 5
    });
    expect(result).toBeOk({
      id: s.jobId,
      summary: "Issued 5 EA of RM-100-lineside to J-lineside."
    });
    const rows = await f.db
      .selectFrom("itemLedger")
      .select(["storageUnitId", "quantity"])
      .where("companyId", "=", f.companyId)
      .where("itemId", "=", s.itemId)
      .where("entryType", "=", "Consumption")
      .execute();
    expect(
      Object.fromEntries(
        rows.map((row) => [row.storageUnitId, Number(row.quantity)])
      )
    ).toEqual({
      [binId]: -3,
      [shelfId]: -2
    });
  });

  test("refuses a workflow issue if the material was replaced after the job was read", async ({
    connect
  }) => {
    const s = await scenario("replaced");
    const pg = pausingAfterSelect(await connect(), "jobMaterial", async () => {
      await f.db
        .updateTable("jobMaterial")
        .set({ itemId: f.partId })
        .where("companyId", "=", f.companyId)
        .where("id", "=", s.line.id)
        .execute();
    });
    const result = await issueItemToJob(
      as.employee({ "production.jobs": "all" }, { pg }),
      {
        jobId: s.jobId,
        itemId: s.itemId,
        quantity: 1
      }
    );
    expect(result).toBeRefused({
      category: "validation",
      message: expect.stringContaining("changed")
    });
    expect(await s.consumed()).toEqual({});
  });

  test("consumes LOT-A before LOT-B for a Batch item", async () => {
    const s = await scenario("batch", { tracking: "Batch" });
    // LOT-B is received first; LOT-A expires first, so FEFO ranks it first.
    await s.addLot("LOT-B", 10, later);
    await s.addLot("LOT-A", 3, soon);

    const result = await issueItemToJob(planner(), {
      jobId: s.jobId,
      itemId: s.itemId,
      quantity: 5
    });

    expect(result).toBeOk({
      id: s.jobId,
      summary: "Issued 5 EA of RM-100-batch (LOT-A, LOT-B) to J-batch."
    });
    expect(await s.consumed()).toEqual({ "LOT-A": -3, "LOT-B": -2 });
    expect(await s.quantityIssued()).toBe(5);
  });

  test("refuses when the pool holds less than the quantity, and changes nothing", async () => {
    const s = await scenario("short", { tracking: "Batch" });
    await s.addLot("LOT-A", 3, soon);
    await s.addLot("LOT-B", 1, later);

    const result = await issueItemToJob(planner(), {
      jobId: s.jobId,
      itemId: s.itemId,
      quantity: 5
    });

    expect(result).toBeRefused({
      category: "rule",
      message: "Only 4 EA of RM-100-short is in batches J-short can take."
    });
    expect(await s.consumed()).toEqual({});
    expect(await s.quantityIssued()).toBe(0);
  });

  test("refuses a job with two lines of the item when no operation is given", async () => {
    const s = await scenario("two-lines");
    const second = await f.db
      .insertInto("jobOperation")
      .values({
        jobId: s.jobId,
        jobMakeMethodId: s.makeMethodId,
        processId: `${f.prefix}-process-two-lines`,
        description: "Pack",
        companyId: f.companyId,
        createdBy: USER
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    await s.addLine(second.id);

    const refused = await issueItemToJob(planner(), {
      jobId: s.jobId,
      itemId: s.itemId,
      quantity: 5
    });

    expect(refused).toBeRefused({
      category: "rule",
      message:
        "J-two-lines has more than one line for RM-100-two-lines. Name the operation."
    });
    expect(await s.consumed()).toEqual({});

    const named = await issueItemToJob(planner(), {
      jobId: s.jobId,
      itemId: s.itemId,
      quantity: 5,
      jobOperationId: second.id
    });

    expect(named).toBeOk();
    expect(await s.consumed()).toEqual({ "-": -5 });
  });

  test("refuses a Serial item", async () => {
    const s = await scenario("serial", { tracking: "Serial" });

    const result = await issueItemToJob(planner(), {
      jobId: s.jobId,
      itemId: s.itemId,
      quantity: 1
    });

    expect(result).toBeRefused({
      category: "rule",
      message: "RM-100-serial is serial tracked. Scan its units at the station."
    });
  });

  test("refuses a Completed job", async () => {
    const s = await scenario("completed", { status: "Completed" });

    const result = await issueItemToJob(planner(), {
      jobId: s.jobId,
      itemId: s.itemId,
      quantity: 5
    });

    expect(result).toBeRefused({
      category: "rule",
      message:
        "J-completed is Completed. Only Planned, Ready, In Progress or Paused jobs take material."
    });
    expect(await s.consumed()).toEqual({});
  });

  test("refuses an over-issue", async () => {
    const s = await scenario("over");

    const result = await issueItemToJob(planner(), {
      jobId: s.jobId,
      itemId: s.itemId,
      quantity: 6
    });

    expect(result).toBeRefused({
      category: "rule",
      message: "J-over needs only 5 more RM-100-over."
    });
    expect(await s.consumed()).toEqual({});
    expect(await s.quantityIssued()).toBe(0);
  });

  // A batched workflow runs its items at once: both read the same need
  // before either posts, and the posting re-checks it under the line's lock.
  test("two batch issues at once never take more than the job needs", async ({
    connect
  }) => {
    const s = await scenario("race", { tracking: "Batch" });
    await s.addLot("LOT-A", 10, soon);

    const results = await raceBehindRowLock(
      connect,
      { table: "jobMaterial", id: s.line.id },
      [0, 1].map(
        () => (db: Company["db"]) =>
          issueItemToJob(
            as.employee({ "production.jobs": "all" }, { pg: db }),
            { jobId: s.jobId, itemId: s.itemId, quantity: 3 }
          )
      )
    );

    expect(
      results.map((result) => (result.isErr() ? "refused" : "issued")).sort()
    ).toEqual(["issued", "refused"]);
    expect(results.find((result) => result.isErr())).toBeRefused({
      category: "validation",
      message: "This job needs only 2 more Resin"
    });
    expect(await s.consumed()).toEqual({ "LOT-A": -3 });
    expect(await s.quantityIssued()).toBe(3);
  });

  // A batched workflow issues to several jobs at once. Each reads the stock
  // before the other posts; only the check under the draw lock sees the first
  // issue's draw.
  test("two untracked issues at once never take more than the location holds", async ({
    connect
  }) => {
    const s = await scenario("race-stock", { onHand: 6 });
    const other = await createJob(f, "race-stock-2");
    const otherMakeMethod = await f.db
      .selectFrom("jobMakeMethod")
      .select("id")
      .where("jobId", "=", other.jobId)
      .where("companyId", "=", f.companyId)
      .executeTakeFirstOrThrow();
    await f.db
      .insertInto("jobMaterial")
      .values({
        jobId: other.jobId,
        jobMakeMethodId: otherMakeMethod.id,
        jobOperationId: other.operationId,
        itemId: s.itemId,
        itemType: "Part",
        methodType: "Pull from Inventory",
        description: "Resin",
        quantity: 5,
        estimatedQuantity: 5,
        unitOfMeasureCode: "EA",
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
    await f.db
      .updateTable("job")
      .set({ status: "Ready" })
      .where("id", "=", other.jobId)
      .where("companyId", "=", f.companyId)
      .execute();

    // Hold the draw lock until both issues wait on it: both have then read
    // the stock, and neither has drawn.
    const holder = await connect();
    const connections = [await connect(), await connect()];
    const pids = await Promise.all(connections.map(backendPid));
    const started: ReturnType<typeof issueItemToJob>[] = [];
    await holder.transaction().execute(async (trx) => {
      await sql`SELECT pg_advisory_xact_lock(hashtextextended(${untrackedDrawLockKey(f.companyId, f.locationId, s.itemId)}, 0))`.execute(
        trx
      );
      started.push(
        ...[s.jobId, other.jobId].map((jobId, i) =>
          issueItemToJob(
            as.employee({ "production.jobs": "all" }, { pg: connections[i]! }),
            { jobId, itemId: s.itemId, quantity: 4 }
          )
        )
      );
      await vi.waitUntil(
        async () => {
          const waiting = await sql<{ count: number }>`
            SELECT count(*)::int AS count FROM pg_stat_activity
            WHERE pid = ANY(${pids}) AND wait_event_type = 'Lock'`.execute(trx);
          return waiting.rows[0]!.count === 2;
        },
        { timeout: 15_000, interval: 25 }
      );
    });
    const results = await Promise.all(started);

    expect(
      results.map((result) => (result.isErr() ? "refused" : "issued")).sort()
    ).toEqual(["issued", "refused"]);
    expect(results.find((result) => result.isErr())).toBeRefused({
      category: "validation",
      message: expect.stringMatching(
        /^Only 2 EA of RM-100-race-stock is on hand for /
      )
    });
    expect(await s.consumed()).toEqual({ "-": -4 });
  });

  test("refuses an untracked item the location holds less of", async () => {
    const s = await scenario("no-stock", { onHand: 2 });

    const result = await issueItemToJob(planner(), {
      jobId: s.jobId,
      itemId: s.itemId,
      quantity: 5
    });

    expect(result).toBeRefused({
      category: "validation",
      message: "Only 2 EA of RM-100-no-stock is on hand for J-no-stock."
    });
    expect(await s.consumed()).toEqual({});
  });

  test("refuses a caller without production.jobs Edit", async () => {
    const s = await scenario("viewer");

    const result = await issueItemToJob(
      as.employee({ "production.jobs": ["view"] }),
      { jobId: s.jobId, itemId: s.itemId, quantity: 5 }
    );

    expect(result).toBeRefused({ category: "forbidden" });
    expect(await s.consumed()).toEqual({});
    expect(await s.quantityIssued()).toBe(0);
  });
});
