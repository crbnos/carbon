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

  /** A serial unit already received, its two lines, and lots `a` and `b` in stock. */
  async function scene(key: string) {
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
          [first, second].map((id) => ({
            id,
            jobId: job.jobId,
            jobMakeMethodId: jobMakeMethodId!,
            jobOperationId: job.operationId,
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
        stock: [{ locationId: f.locationId, storageUnitId: null, quantity: 1 }]
      });
    }
    return { jobId: job.jobId, itemId, unitId, a, b, first, second };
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
    lot: string
  ) => {
    const posted = await invokePosting(
      handlesOf(f.ctx),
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
    expect(posted.error).toBeNull();
  };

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

  test("a part linked on a closed job costs production variance, never WIP", async () => {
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
    const lines = await f.db
      .selectFrom("journalLine")
      .select(["accountId", "amount"])
      .where("documentId", "=", s.jobId)
      .where("companyId", "=", f.companyId)
      .execute();
    const booked = (account: string | null) =>
      lines
        .filter((line) => line.accountId === account)
        .reduce((sum, line) => sum + Number(line.amount), 0);
    expect(booked(accounts.materialVarianceAccount)).toBe(40);
    expect(booked(accounts.workInProgressAccount)).toBe(0);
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
      quantity: 1
    };
    expect(
      await production.linkPartToUnit(editor, { ...link, reason: "  " })
    ).toBeRefused({ category: "validation" });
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
