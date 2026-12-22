// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

//
// Corrections to what a serial unit's history says went into it, after the
// unit is complete, received or on a closed job. One batch item is on two
// lines of the job, both of which need 0.

import type { Action } from "@carbon/database/access";
import { callersOf } from "@tests/helpers/callers";
import {
  type Company,
  createCompany,
  createJob,
  seedBatch,
  USER
} from "@tests/helpers/company";
import { handlesOf, systemServiceOf } from "@tests/helpers/handles";
import { seedLot } from "@tests/helpers/lot-stock";
import { race } from "@tests/helpers/race";
import { pausingAfterSelect } from "@tests/helpers/row-lock-race";
import { getTestServiceRoleClient } from "@tests/helpers/supabase";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import { describe } from "vitest";
import {
  getUnitTraceability,
  issueMaterial as issue,
  linkPartToUnit,
  reassignTrackedPart
} from "~/modules/inventory/inventory.service";
import * as production from "~/modules/production/production.server";
import { invokePosting } from "~/modules/shared/shared.service";

const REASON = "Scanned on the wrong pass";
type JobStatus = "In Progress" | "Completed" | "Closed" | "Cancelled";

describe("traceability correction", () => {
  let f: Company;

  test.beforeAll(async ({ db }) => {
    f = await createCompany(db);
  });

  /** An employee holding `level` on the page, and Full on Jobs. */
  const employee = (level: readonly Action[]) =>
    callersOf(f, getTestServiceRoleClient()).employee({
      "production.jobs": ["view", "create", "update", "delete"],
      "production.traceabilityCorrections": level
    });

  const service = (db = f.db) =>
    systemServiceOf({ ...f.ctx, db }, f.ctx.companyGroupId);

  /** A serial unit already received, its two lines, and lots (or serials) `a`
   *  and `b` in stock, each holding `held`. */
  async function scene(
    key: string,
    {
      held = 1,
      tracking = "Batch",
      secondMethod = "Pull from Inventory"
    }: {
      held?: number;
      tracking?: "Batch" | "Serial";
      secondMethod?: "Pull from Inventory" | "Make to Order";
    } = {}
  ) {
    const itemId = `${f.prefix}-item-${key}`;
    const unitId = `${f.prefix}-unit-${key}`;
    const [a, b] = [`${f.prefix}-a-${key}`, `${f.prefix}-b-${key}`];
    const [first, second] = [`${f.prefix}-1-${key}`, `${f.prefix}-2-${key}`];
    const job = await createJob(f, key);
    const { jobMakeMethodId } = await f.db
      .selectFrom("jobOperation")
      .select("jobMakeMethodId")
      .where("id", "=", job.operationId)
      .executeTakeFirstOrThrow();
    await seedBatch(f, async (trx) => {
      await trx
        .updateTable("jobMakeMethod")
        .set({ requiresSerialTracking: true })
        .where("id", "=", jobMakeMethodId!)
        .where("companyId", "=", f.companyId)
        .execute();
      await trx
        .insertInto("item")
        .values({
          id: itemId,
          readableId: itemId.toUpperCase(),
          name: key,
          type: "Part",
          itemTrackingType: tracking,
          unitOfMeasureCode: "EA",
          replenishmentSystem: "Buy",
          companyId: f.companyId,
          createdBy: USER
        })
        .execute();
      await trx
        .insertInto("jobMaterial")
        .values(
          [first, second].map((id) => ({
            id,
            jobId: job.jobId,
            jobMakeMethodId: jobMakeMethodId!,
            jobOperationId: job.operationId,
            itemId,
            itemType: "Part" as const,
            methodType: id === second ? secondMethod : "Pull from Inventory",
            description: key,
            quantity: 0,
            estimatedQuantity: 0,
            requiresBatchTracking: tracking === "Batch",
            requiresSerialTracking: tracking === "Serial",
            unitOfMeasureCode: "EA",
            companyId: f.companyId,
            createdBy: USER
          }))
        )
        .execute();
      await trx
        .insertInto("trackedEntity")
        .values({
          id: unitId,
          readableId: unitId,
          quantity: 1,
          status: "Available",
          sourceDocument: "Item",
          sourceDocumentId: f.assemblyId,
          itemId: f.assemblyId,
          attributes: {
            Job: job.jobId,
            "Job Make Method": jobMakeMethodId,
            [`Operation ${job.operationId}`]: 1
          },
          companyId: f.companyId,
          createdBy: USER
        })
        .execute();
    });
    for (const id of [a, b]) {
      await seedLot(f.db, {
        id,
        readableId: id.toUpperCase(),
        itemId,
        companyId: f.companyId,
        createdBy: USER,
        stock: [
          { locationId: f.locationId, storageUnitId: null, quantity: held }
        ]
      });
    }
    return { ...job, itemId, unitId, a, b, first, second };
  }
  type Scene = Awaited<ReturnType<typeof scene>>;

  const setStatus = (s: Scene, status: JobStatus) =>
    f.db
      .updateTable("job")
      .set({ status })
      .where("id", "=", s.jobId)
      .where("companyId", "=", f.companyId)
      .execute();

  const post = async (
    type: "trackedEntitiesToOperation" | "unconsumeTrackedEntities",
    s: Scene,
    materialId: string,
    lot: string,
    quantity = 1
  ) => {
    const posted = await invokePosting(
      handlesOf(f.ctx),
      "issue",
      {
        type,
        materialId,
        parentTrackedEntityId: s.unitId,
        children: [{ trackedEntityId: lot, quantity }],
        ...(type === "trackedEntitiesToOperation"
          ? { allowOverIssue: true }
          : {})
      },
      issue
    );
    expect(posted.error).toBeNull();
  };

  /** Scraps `quantity` of a part out of the unit, as Scrap parts does in the MES. */
  const scrap = async (
    s: Scene,
    materialId: string,
    trackedEntityId: string,
    quantity: number
  ) => {
    const reason = await f.db
      .insertInto("scrapReason")
      .values({
        name: `Damaged ${trackedEntityId}`,
        companyId: f.companyId,
        createdBy: USER
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    const posted = await invokePosting(
      handlesOf(f.ctx),
      "issue",
      {
        type: "scrapJobPart",
        jobOperationId: s.operationId,
        scrapReasonId: reason.id,
        idempotencyKey: trackedEntityId,
        replacement: "Water Spider",
        lines: [{ materialId, trackedEntityId, quantity }]
      },
      issue
    );
    expect(posted.error).toBeNull();
  };

  const link = (
    s: Scene,
    values: Partial<Parameters<typeof linkPartToUnit>[1]>
  ) =>
    linkPartToUnit(service(), {
      trackedEntityId: s.unitId,
      materialId: s.first,
      part: s.a,
      quantity: 1,
      reason: REASON,
      ...values
    });

  const move = async (s: Scene, lot: string, materialId: string) =>
    reassignTrackedPart(service(), {
      trackedActivityId: await recordOf(s, lot),
      trackedEntityId: lot,
      materialId,
      reason: REASON
    });

  /** `quantityIssued` of each line, and what its lineage adds up to. */
  const issued = async (s: Scene) => {
    const lines = await f.db
      .selectFrom("jobMaterial")
      .select(["id", "quantityIssued"])
      .where("id", "in", [s.first, s.second])
      .execute();
    const { events } = await getUnitTraceability(service(), {
      trackedEntityId: s.unitId
    });
    // Every record, the reversals and what they correct included.
    const net = (line: string) =>
      events
        .filter((event) => event.materialId === line)
        .reduce(
          (sum, event) =>
            sum + (event.type === "Consume" ? event.quantity : -event.quantity),
          0
        );
    const count = (line: string) =>
      Number(lines.find((row) => row.id === line)?.quantityIssued);
    return {
      counted: [count(s.first), count(s.second)],
      lineage: [net(s.first), net(s.second)]
    };
  };

  /** The newest correctable record of a lot. */
  const recordOf = async (s: Scene, lot: string) => {
    const { events } = await getUnitTraceability(service(), {
      trackedEntityId: s.unitId
    });
    const event = events.find(
      (row) => row.trackedEntityId === lot && row.correctable
    );
    if (!event) throw new Error(`No record of ${lot}`);
    return event.trackedActivityId;
  };

  const stockOf = async (lot: string) => {
    const rows = await f.db
      .selectFrom("itemLedger")
      .select("quantity")
      .where("trackedEntityId", "=", lot)
      .where("companyId", "=", f.companyId)
      .execute();
    return rows.reduce((sum, row) => sum + Number(row.quantity), 0);
  };

  // --- Linking ---------------------------------------------------------------

  test("a part links into a received unit from stock, and the line's count agrees with the lineage", async () => {
    const s = await scene("link");
    await setStatus(s, "Completed");
    await linkPartToUnit(service(), {
      trackedEntityId: s.unitId,
      materialId: s.second,
      // The number on the part, as a person types it.
      part: s.a.toUpperCase(),
      quantity: 1,
      reason: REASON
    });
    expect(await issued(s)).toEqual({ counted: [0, 1], lineage: [0, 1] });
    expect(await stockOf(s.a)).toBe(0);
    const { events } = await getUnitTraceability(service(), {
      trackedEntityId: s.unitId
    });
    expect(events).toMatchObject([
      { type: "Consume", trackedEntityId: s.a, reason: REASON, createdBy: USER }
    ]);
  });

  test("a part linked on a closed job costs production variance, never WIP, and so does its return", async () => {
    const s = await scene("closed");
    await seedBatch(f, async (trx) => {
      await trx
        .updateTable("itemCost")
        .set({ costingMethod: "Standard", standardCost: 40, unitCost: 40 })
        .where("itemId", "=", s.itemId)
        .where("companyId", "=", f.companyId)
        .execute();
    });
    await setStatus(s, "Closed");
    await linkPartToUnit(service(), {
      trackedEntityId: s.unitId,
      materialId: s.first,
      part: s.a,
      quantity: 1,
      reason: REASON
    });
    const accounts = await f.db
      .selectFrom("accountDefault")
      .select(["materialVarianceAccount", "workInProgressAccount"])
      .where("companyId", "=", f.companyId)
      .executeTakeFirstOrThrow();
    const booked = async () => {
      const lines = await f.db
        .selectFrom("journalLine")
        .select(["accountId", "amount"])
        .where("documentId", "=", s.jobId)
        .where("companyId", "=", f.companyId)
        .execute();
      const on = (account: string | null) =>
        lines
          .filter((line) => line.accountId === account)
          .reduce((sum, line) => sum + Number(line.amount), 0);
      return {
        variance: on(accounts.materialVarianceAccount),
        wip: on(accounts.workInProgressAccount)
      };
    };
    expect(await booked()).toEqual({ variance: 40, wip: 0 });
    await post("unconsumeTrackedEntities", s, s.first, s.a);
    expect(await booked()).toEqual({ variance: 0, wip: 0 });
  });

  test("part of a lot links as its own record, which can then be moved", async () => {
    const s = await scene("partial", { held: 10 });
    const { trackedEntityId } = await link(s, { quantity: 3 });
    expect(trackedEntityId).not.toBe(s.a);
    expect(await stockOf(s.a)).toBe(7);
    await reassignTrackedPart(service(), {
      trackedActivityId: await recordOf(s, trackedEntityId),
      trackedEntityId,
      materialId: s.second,
      reason: REASON
    });
    expect(await issued(s)).toEqual({ counted: [0, 3], lineage: [0, 3] });
  });

  test("a link sent again with its key takes the stock once", async () => {
    const s = await scene("retry", { held: 10 });
    const sent = { quantity: 3, idempotencyKey: "retry" };
    const first = await link(s, sent);
    expect(await link(s, sent)).toMatchObject({
      trackedEntityId: first.trackedEntityId
    });
    expect(await stockOf(s.a)).toBe(7);
    // The key answers for one link, not for another sent under it.
    for (const other of [
      { quantity: 4 },
      { part: s.b },
      { materialId: s.second }
    ]) {
      await expect(link(s, { ...sent, ...other })).rejects.toMatchObject({
        category: "conflict"
      });
    }
    expect(await issued(s)).toEqual({ counted: [3, 0], lineage: [3, 0] });
  });

  test.for([
    ["more than a lot holds", { tracking: "Batch", quantity: 5 }],
    ["half of a serial", { tracking: "Serial", quantity: 0.5 }],
    ["a quantity that rounds to 0", { tracking: "Batch", quantity: 1e-9 }]
  ] as const)(
    "linking %s is refused with what it holds",
    async ([name, { tracking, quantity }]) => {
      const s = await scene(name.replaceAll(" ", "-"), { tracking });
      await expect(link(s, { quantity })).rejects.toMatchObject({
        category: "validation",
        message: `${s.a.toUpperCase()} holds 1`
      });
      expect(await issued(s)).toEqual({ counted: [0, 0], lineage: [0, 0] });
      expect(await stockOf(s.a)).toBe(1);
    }
  );

  test("a unit scrapped while the link is sent takes no part", async ({
    connect
  }) => {
    const s = await scene("scrapped-meanwhile");
    const quality = await connect();
    const db = pausingAfterSelect(f.db, "trackedEntity", async () => {
      await quality
        .updateTable("trackedEntity")
        .set({ status: "Scrapped" })
        .where("id", "=", s.unitId)
        .execute();
    });
    await expect(
      linkPartToUnit(service(db), {
        trackedEntityId: s.unitId,
        materialId: s.first,
        part: s.a,
        quantity: 1,
        reason: REASON
      })
    ).rejects.toMatchObject({ category: "rule" });
    expect(await stockOf(s.a)).toBe(1);
  });

  test.for([
    [
      "a line of another job",
      (_: Scene, other: Scene) => ({ materialId: other.first })
    ],
    ["a part of another item", (_: Scene, other: Scene) => ({ part: other.a })],
    ["an unknown part number", () => ({ part: "no-such-lot" })]
  ] as const)("a unit refuses %s", async ([name, change]) => {
    const key = name.replaceAll(" ", "-");
    const s = await scene(key);
    const other = await scene(`${key}-other`);
    await expect(
      linkPartToUnit(service(), {
        trackedEntityId: s.unitId,
        materialId: s.first,
        part: s.a,
        quantity: 1,
        reason: REASON,
        ...change(s, other)
      })
    ).rejects.toMatchObject({ category: "validation" });
    expect((await issued(s)).counted).toEqual([0, 0]);
  });

  // --- Re-assigning ----------------------------------------------------------

  // Two lots, one per line, both given back; the second give-back was booked
  // against the first line (what the MES did before it checked the line).
  test("a give-back booked against the wrong line moves to the right one, and both lines end at 0", async () => {
    const s = await scene("giveback");
    await post("trackedEntitiesToOperation", s, s.first, s.a);
    await post("trackedEntitiesToOperation", s, s.second, s.b);
    await post("unconsumeTrackedEntities", s, s.first, s.a);
    await post("unconsumeTrackedEntities", s, s.second, s.b);
    const record = await recordOf(s, s.b);
    await seedBatch(f, async (trx) => {
      await trx
        .updateTable("trackedActivity")
        .set((eb) => ({
          sourceDocumentId: s.first,
          attributes: eb.fn("jsonb_set", [
            "attributes",
            eb.val("{Job Material}"),
            eb.val(JSON.stringify(s.first))
          ]) as never
        }))
        .where("id", "=", record)
        .execute();
      for (const [id, quantityIssued] of [
        [s.first, -1],
        [s.second, 1]
      ] as const) {
        await trx
          .updateTable("jobMaterial")
          .set({ quantityIssued })
          .where("id", "=", id)
          .execute();
      }
    });
    await setStatus(s, "Completed");
    await reassignTrackedPart(service(), {
      trackedActivityId: record,
      trackedEntityId: s.b,
      materialId: s.second,
      reason: REASON
    });
    expect(await issued(s)).toEqual({ counted: [0, 0], lineage: [0, 0] });
    // The stock was right all along: the part stays where it is.
    expect(await stockOf(s.b)).toBe(1);
  });

  test("a part consumed on the wrong line moves, and can then be given back from the right one", async () => {
    const s = await scene("consume");
    await post("trackedEntitiesToOperation", s, s.first, s.a);
    await reassignTrackedPart(service(), {
      trackedActivityId: await recordOf(s, s.a),
      trackedEntityId: s.a,
      materialId: s.second,
      reason: REASON
    });
    expect(await issued(s)).toEqual({ counted: [0, 1], lineage: [0, 1] });
    expect(await stockOf(s.a)).toBe(0);
    const { events } = await getUnitTraceability(service(), {
      trackedEntityId: s.unitId
    });
    const [rebooked, reversed, original] = events.map((event) =>
      Date.parse(event.recordedAt)
    );
    expect(rebooked).toBe(reversed);
    expect(rebooked).toBeGreaterThan(original!);
    await post("unconsumeTrackedEntities", s, s.second, s.a);
    expect(await issued(s)).toEqual({ counted: [0, 0], lineage: [0, 0] });
  });

  // The correction takes its place at the record it corrects, not at the end:
  // the lot has since gone into another unit, which must keep it.
  test("a correction leaves a lot in the unit it went into since", async () => {
    const s = await scene("since");
    const next = await scene("since-next");
    await post("trackedEntitiesToOperation", s, s.first, s.a);
    const consumed = await recordOf(s, s.a);
    await post("unconsumeTrackedEntities", s, s.first, s.a);
    // As the first test's data: the give-back is right, the consume is not.
    await f.db
      .updateTable("jobMaterial")
      .set({ quantityIssued: 1 })
      .where("id", "=", s.first)
      .execute();
    const into = { ...s, unitId: next.unitId };
    await post("trackedEntitiesToOperation", into, s.second, s.a);
    await reassignTrackedPart(service(), {
      trackedActivityId: consumed,
      trackedEntityId: s.a,
      materialId: s.second,
      reason: REASON
    });
    await post("unconsumeTrackedEntities", into, s.second, s.a);
  });

  test("a move that would take a line below 0 is refused", async () => {
    const s = await scene("below");
    await post("trackedEntitiesToOperation", s, s.first, s.a);
    const consumed = await recordOf(s, s.a);
    await post("unconsumeTrackedEntities", s, s.first, s.a);
    await expect(
      reassignTrackedPart(service(), {
        trackedActivityId: consumed,
        trackedEntityId: s.a,
        materialId: s.second,
        reason: REASON
      })
    ).rejects.toMatchObject({ category: "validation" });
    expect(await issued(s)).toEqual({ counted: [0, 0], lineage: [0, 0] });
  });

  // The scrap took the quantity off the line, so a move would take it again
  // from the other lot.
  test.for([
    ["all", 3, 0],
    ["some", 1, 2]
  ] as const)(
    "a lot of which %s was scrapped stays on its line",
    async ([name, quantity, left]) => {
      const s = await scene(`scrapped-${name}`, { held: 3 });
      await post("trackedEntitiesToOperation", s, s.first, s.a, 3);
      await post("trackedEntitiesToOperation", s, s.first, s.b, 3);
      const record = await recordOf(s, s.a);
      const refused = async () => {
        await expect(recordOf(s, s.a)).rejects.toThrow("No record");
        await expect(
          reassignTrackedPart(service(), {
            trackedActivityId: record,
            trackedEntityId: s.a,
            materialId: s.second,
            reason: REASON
          })
        ).rejects.toMatchObject({ category: "validation" });
      };
      await scrap(s, s.first, s.a, quantity);
      await refused();
      expect((await issued(s)).counted).toEqual([3 + left, 0]);
      if (left === 0) return;
      // Nor once the rest is back in stock.
      await post("unconsumeTrackedEntities", s, s.first, s.a, left);
      await expect(
        reassignTrackedPart(service(), {
          trackedActivityId: record,
          trackedEntityId: s.a,
          materialId: s.second,
          reason: REASON
        })
      ).rejects.toMatchObject({ category: "validation" });
    }
  );

  // One draws no stock and books no cost, so its part has nothing to return.
  test.for(["first", "second"] as const)(
    "a part on the %s of a stocked and a made line does not move to the other",
    async (from) => {
      const s = await scene(`made-${from}`, { secondMethod: "Make to Order" });
      await post("trackedEntitiesToOperation", s, s[from], s.a);
      const before = await issued(s);
      await expect(
        move(s, s.a, from === "first" ? s.second : s.first)
      ).rejects.toMatchObject({ category: "validation" });
      expect(await issued(s)).toEqual(before);
    }
  );

  test.for(["Pull from Inventory", "Make to Order"] as const)(
    "a part whose stocked line is deleted moves to a %s line only if that is stocked",
    async (secondMethod) => {
      const stocked = secondMethod === "Pull from Inventory";
      const s = await scene(`deleted-${stocked}`, { secondMethod });
      await post("trackedEntitiesToOperation", s, s.first, s.a);
      await f.db
        .deleteFrom("jobMaterial")
        .where("id", "=", s.first)
        .where("companyId", "=", f.companyId)
        .execute();
      if (!stocked) {
        await expect(move(s, s.a, s.second)).rejects.toMatchObject({
          category: "validation"
        });
        return;
      }
      await move(s, s.a, s.second);
      expect((await issued(s)).counted[1]).toBe(1);
      await post("unconsumeTrackedEntities", s, s.second, s.a);
      expect((await issued(s)).counted[1]).toBe(0);
      expect(await stockOf(s.a)).toBe(1);
    }
  );

  test("two corrections of one record at once move it once", async () => {
    let round = 0;
    const move = (
      db: typeof f.db,
      { s, record }: { s: Scene; record: string }
    ) =>
      reassignTrackedPart(service(db), {
        trackedActivityId: record,
        trackedEntityId: s.a,
        materialId: s.second,
        reason: REASON
      });
    const tally = await race({
      rounds: 5,
      setup: async () => {
        const s = await scene(`race-${++round}`);
        await post("trackedEntitiesToOperation", s, s.first, s.a);
        await post("trackedEntitiesToOperation", s, s.first, s.b);
        return { s, record: await recordOf(s, s.a) };
      },
      operations: { one: move, two: move },
      invariant: async ({ s }) => {
        expect(await issued(s)).toEqual({ counted: [1, 1], lineage: [1, 1] });
      }
    });
    expect(tally.one.ok + tally.two.ok).toBe(5);
  });

  // --- Who, and the record of it -----------------------------------------------

  test("Full on Jobs does not correct a unit, nor does View on the page", async () => {
    const s = await scene("denied");
    for (const level of [[], ["view"]] as const) {
      expect(
        await production.linkPartToUnit(employee(level), {
          trackedEntityId: s.unitId,
          materialId: s.first,
          part: s.a,
          quantity: 1,
          reason: REASON
        })
      ).toBeRefused({ category: "forbidden" });
    }
    expect((await issued(s)).counted).toEqual([0, 0]);
    // Nor does View on the module's other pages read the unit's history.
    const read = (level: readonly Action[]) =>
      production.getUnitTraceability(employee(level), {
        trackedEntityId: s.unitId
      });
    expect(await read([])).toBeRefused({ category: "forbidden" });
    expect(await read(["view"])).toBeOk(
      expect.objectContaining({ events: [] })
    );
  });

  test("both corrections need a reason, and the job's audit log names it and who", async () => {
    await f.db
      .updateTable("company")
      .set({ auditLogEnabled: true })
      .where("id", "=", f.companyId)
      .execute();
    const s = await scene("audit");
    const editor = employee(["view", "update"]);
    const link = {
      trackedEntityId: s.unitId,
      materialId: s.first,
      part: s.a,
      quantity: 1,
      idempotencyKey: "audit"
    };
    expect(
      await production.linkPartToUnit(editor, { ...link, reason: "  " })
    ).toBeRefused({ category: "validation" });
    expect(
      await production.linkPartToUnit(editor, { ...link, reason: REASON })
    ).toBeOk({ jobId: s.jobId, trackedEntityId: s.a });
    // Sent again, it is answered as before and logged once.
    expect(
      await production.linkPartToUnit(editor, { ...link, reason: REASON })
    ).toBeOk({ jobId: s.jobId, trackedEntityId: s.a });
    const moved = await production.reassignTrackedPart(editor, {
      trackedActivityId: await recordOf(s, s.a),
      trackedEntityId: s.a,
      materialId: s.second,
      reason: "Wrong pass"
    });
    expect(moved).toBeOk(
      expect.objectContaining({ jobId: s.jobId, unitId: s.unitId })
    );
    const { rows } = await sql<{
      recordId: string;
      actorId: string;
      diff: Record<string, { old: unknown; new: unknown }>;
    }>`SELECT "recordId", "actorId", "diff" FROM ${sql.id(`auditLog_${f.companyId}`)}
       WHERE "entityType" = 'productionJob' AND "entityId" = ${s.jobId}
         AND "diff" ? 'reason' ORDER BY "createdAt"`.execute(f.db);
    expect(rows).toMatchObject([
      {
        recordId: s.first,
        actorId: USER,
        diff: { linkedPart: { new: s.a }, reason: { new: REASON } }
      },
      {
        recordId: s.second,
        actorId: USER,
        diff: {
          jobMaterialId: { old: s.first, new: s.second },
          reason: { new: "Wrong pass" }
        }
      }
    ]);
  });
});
