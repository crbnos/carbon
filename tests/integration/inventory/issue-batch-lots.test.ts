// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

//
// Issuing batches to a job: the MES lists and suggests them in the item's pick
// order, and an expired batch issued with a reason saves the reason on the
// Consume activity.

import { parseDate } from "@internationalized/date";
import { getIssueLotsForItem } from "@mes/services/inventory.service";
import { suggestLotsAtLocation } from "@packages/lib/src/production/issue-lots.server";
import { withSplitParents } from "@packages/lib/src/production/material-issue";
import {
  type Company,
  createCompany,
  createJob,
  USER,
  seedBatch
} from "@tests/helpers/company";
import { seedLot } from "@tests/helpers/lot-stock";
import { employeeSession } from "@tests/helpers/session";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import { describe } from "vitest";
import { issueMaterial as issue } from "~/modules/inventory/inventory.service";
import { invokePosting } from "~/modules/shared/shared.service";

describe("issue batch lots", () => {
  let f: Company;
  let shelfId: string;
  let soon: string;
  let later: string;
  let past: string;

  test.beforeAll(async ({ db }) => {
    f = await createCompany(db);
    shelfId = `${f.prefix}-shelf`;
    // Relative to today, so the lots never expire under the test.
    const today = parseDate(f.today);
    soon = today.add({ days: 30 }).toString();
    later = today.add({ days: 90 }).toString();
    past = today.subtract({ days: 30 }).toString();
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

  const setExpiredPolicy = async (
    expiredEntityPolicy: "Block" | "BlockWithOverride"
  ) => {
    await f.db
      .updateTable("companySettings")
      .set({
        inventoryShelfLife: sql`COALESCE("inventoryShelfLife", '{}'::jsonb) || ${JSON.stringify({ expiredEntityPolicy })}::jsonb`
      })
      .where("id", "=", f.companyId)
      .execute();
  };

  type Lot = {
    name: string;
    expirationDate: string;
    createdAt?: string;
    projectId?: string;
    /** Stock in several stripes; left out, `quantity` in `projectId`'s. */
    stock?: { quantity: number; projectId: string | null }[];
  };

  /** A batch item of the company, picked FEFO at the location. */
  async function batchItem(itemId: string, readableId: string) {
    await seedBatch(f, async (trx) => {
      await trx
        .insertInto("item")
        .values({
          id: itemId,
          readableId,
          name: "Resin",
          type: "Part",
          itemTrackingType: "Batch",
          replenishmentSystem: "Buy",
          companyId: f.companyId,
          createdBy: USER
        })
        .execute();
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
    });
  }

  /** A lot of `itemId` on the shelf, with its id. */
  async function addLot(
    itemId: string,
    key: string,
    lot: Lot,
    quantity = 10
  ): Promise<string> {
    const id = `${f.prefix}-${key}-${lot.name}`;
    await seedLot(f.db, {
      id,
      readableId: lot.name,
      itemId,
      companyId: f.companyId,
      createdBy: USER,
      stock: (
        lot.stock ?? [{ quantity, projectId: lot.projectId ?? null }]
      ).map((held) => ({
        locationId: f.locationId,
        storageUnitId: shelfId,
        ...held
      }))
    });
    await f.db
      .updateTable("trackedEntity")
      .set({
        expirationDate: lot.expirationDate,
        ...(lot.createdAt ? { createdAt: lot.createdAt } : {})
      })
      .where("id", "=", id)
      .where("companyId", "=", f.companyId)
      .execute();
    return id;
  }

  /** A Released project that holds its own stock. */
  async function projectWithStock(key: string, identifier: string) {
    const projectId = `${f.prefix}-${key}`;
    await f.db
      .insertInto("project")
      .values({
        id: projectId,
        name: `Project ${identifier}`,
        identifier,
        status: "Released",
        costTreatment: "Expense",
        projectStock: true,
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
    return projectId;
  }

  /**
   * A job that needs five of `RM-100-<key>`, the unit it builds, and lots on
   * the shelf.
   */
  async function scenario(
    key: string,
    { projectId, lots }: { projectId?: string; lots: Lot[] }
  ) {
    const itemId = `${f.prefix}-rm-${key}`;
    await batchItem(itemId, `RM-100-${key}`);

    const job = await createJob(f, key);
    if (projectId) {
      await f.db
        .updateTable("job")
        .set({ projectId })
        .where("id", "=", job.jobId)
        .where("companyId", "=", f.companyId)
        .execute();
    }
    const makeMethod = await f.db
      .selectFrom("jobMakeMethod")
      .select("id")
      .where("jobId", "=", job.jobId)
      .where("companyId", "=", f.companyId)
      .executeTakeFirstOrThrow();
    const material = await f.db
      .insertInto("jobMaterial")
      .values({
        jobId: job.jobId,
        jobMakeMethodId: makeMethod.id,
        jobOperationId: job.operationId,
        itemId,
        itemType: "Part",
        methodType: "Pull from Inventory",
        description: "Resin",
        quantity: 5,
        estimatedQuantity: 5,
        requiresBatchTracking: true,
        unitOfMeasureCode: "EA",
        companyId: f.companyId,
        createdBy: USER
      })
      .returning("id")
      .executeTakeFirstOrThrow();

    const unitId = `${f.prefix}-unit-${key}`;
    await seedBatch(f, (trx) =>
      trx
        .insertInto("trackedEntity")
        .values({
          id: unitId,
          quantity: 1,
          status: "Reserved",
          sourceDocument: "Item",
          sourceDocumentId: f.assemblyId,
          itemId: f.assemblyId,
          companyId: f.companyId,
          createdBy: USER
        })
        .execute()
    );

    const lotIds: Record<string, string> = {};
    for (const lot of lots) lotIds[lot.name] = await addLot(itemId, key, lot);

    /** Issues one of the named lot. */
    const issueLot = (
      name: string,
      input: { overrideExpired?: boolean; overrideReason?: string } = {}
    ) =>
      invokePosting(
        f.service,
        "issue",
        {
          type: "trackedEntitiesToOperation",
          materialId: material.id,
          parentTrackedEntityId: unitId,
          children: [{ trackedEntityId: lotIds[name]!, quantity: 1 }],
          ...input
        },
        issue
      );

    /** The attributes on the unit's Consume activity. */
    const consumeAttributes = async () => {
      const activity = await f.db
        .selectFrom("trackedActivity")
        .innerJoin(
          "trackedActivityOutput",
          "trackedActivityOutput.trackedActivityId",
          "trackedActivity.id"
        )
        .select("trackedActivity.attributes")
        .where("trackedActivity.type", "=", "Consume")
        .where("trackedActivity.companyId", "=", f.companyId)
        .where("trackedActivityOutput.trackedEntityId", "=", unitId)
        .executeTakeFirstOrThrow();
      return (activity.attributes ?? {}) as Record<string, unknown>;
    };

    return {
      itemId,
      operationId: job.operationId,
      issueLot,
      consumeAttributes
    };
  }

  test("FIFO follows the split parent but does not group a different receipt with the same number", async ({
    client
  }) => {
    const s = await scenario("split-age", { lots: [] });
    await f.db
      .updateTable("pickMethod")
      .set({ sortMethod: "FIFO" })
      .where("companyId", "=", f.companyId)
      .where("itemId", "=", s.itemId)
      .execute();
    const lot = (key: string, name: string, day: string) =>
      addLot(s.itemId, key, {
        name,
        expirationDate: later,
        createdAt: `2026-01-${day}T00:00:00Z`
      });
    const original = await lot("original", "LOT-A", "01");
    const other = await lot("other", "LOT-B", "02");
    const receipt = await lot("receipt", "LOT-A", "03");
    const child = await lot("child", "LOT-A", "04");
    await f.db
      .updateTable("trackedEntity")
      .set({ attributes: { "Split From Entity ID": original } })
      .where("companyId", "=", f.companyId)
      .where("id", "=", child)
      .execute();
    const args = { companyId: f.companyId, itemId: s.itemId };
    const expected = [original, child, other, receipt];
    const suggested = await suggestLotsAtLocation(f.db, {
      ...args,
      locationId: f.locationId,
      quantity: 40
    });
    expect(suggested.map((row) => row.trackedEntityId)).toEqual(expected);
    const list = await getIssueLotsForItem(client, client, {
      ...args,
      jobOperationId: s.operationId
    });
    expect(list.data?.map((row) => row.id)).toEqual(expected);
    const choices = await withSplitParents(client, f.companyId, suggested);
    expect(
      choices.find((row) => row.trackedEntityId === child)?.splitFromEntityId
    ).toBe(original);
    expect(
      choices.find((row) => row.trackedEntityId === receipt)?.splitFromEntityId
    ).toBeNull();
  });

  test("the suggestion fills from the batch that expires first", async () => {
    const s = await scenario("suggest", {
      lots: [
        { name: "LOT-B", expirationDate: later },
        { name: "LOT-A", expirationDate: soon }
      ]
    });

    const lots = await suggestLotsAtLocation(f.db, {
      itemId: s.itemId,
      companyId: f.companyId,
      locationId: f.locationId,
      quantity: 15
    });
    expect(lots.map((lot) => [lot.readableId, lot.quantity])).toEqual([
      ["LOT-A", 10],
      ["LOT-B", 5]
    ]);
  });

  test("the MES issue list shows a project job's batch before an earlier common batch", async ({
    client
  }) => {
    const projectId = await projectWithStock("project-stock", "PS1");
    const s = await scenario("project", {
      projectId,
      lots: [
        { name: "LOT-COMMON", expirationDate: soon },
        { name: "LOT-PROJECT", expirationDate: later, projectId }
      ]
    });

    const list = await getIssueLotsForItem(client, client, {
      itemId: s.itemId,
      companyId: f.companyId,
      jobOperationId: s.operationId
    });
    expect(list.data?.map((lot) => lot.readableId)).toEqual([
      "LOT-PROJECT",
      "LOT-COMMON"
    ]);
  });

  // A batch split across stripes ranks in the job's first stripe that holds
  // it, not in the stripe holding the most.
  test("the MES issue list ranks a batch held mostly in common stock in the job's project", async ({
    client
  }) => {
    const projectId = await projectWithStock("project-split", "PS2");
    const s = await scenario("split", {
      projectId,
      lots: [
        {
          name: "LOT-X",
          expirationDate: soon,
          stock: [
            { quantity: 1, projectId },
            { quantity: 9, projectId: null }
          ]
        },
        { name: "LOT-Y", expirationDate: later, projectId }
      ]
    });

    const list = await getIssueLotsForItem(client, client, {
      itemId: s.itemId,
      companyId: f.companyId,
      jobOperationId: s.operationId
    });
    expect(list.data?.map((lot) => lot.readableId)).toEqual(["LOT-X", "LOT-Y"]);
  });

  // The pick method is visible only to Parts viewers, yet the suggestion ranks
  // by it for every operator: the list must rank the same way.
  test("the MES issue list ranks by the pick method for an operator without Parts view", async ({
    client
  }) => {
    const s = await scenario("lifo", {
      lots: [
        {
          name: "LOT-OLD",
          expirationDate: soon,
          createdAt: "2026-01-01T00:00:00Z"
        },
        {
          name: "LOT-NEW",
          expirationDate: later,
          createdAt: "2026-02-01T00:00:00Z"
        }
      ]
    });
    await f.db
      .updateTable("pickMethod")
      .set({ sortMethod: "LIFO" })
      .where("itemId", "=", s.itemId)
      .where("companyId", "=", f.companyId)
      .execute();
    const operator = await employeeSession(f, [
      { module: "Production", level: "View" },
      { module: "Inventory", level: "View" }
    ]);

    const list = await getIssueLotsForItem(operator.client, client, {
      itemId: s.itemId,
      companyId: f.companyId,
      jobOperationId: s.operationId
    });
    expect(list.data?.map((lot) => lot.readableId)).toEqual([
      "LOT-NEW",
      "LOT-OLD"
    ]);
  });

  test("an expired batch under BlockWithOverride saves Expired Override Reason", async () => {
    await setExpiredPolicy("BlockWithOverride");
    const s = await scenario("expired", {
      lots: [{ name: "LOT-X", expirationDate: past }]
    });

    const issued = await s.issueLot("LOT-X", {
      overrideExpired: true,
      overrideReason: "Retested and in spec"
    });

    expect(issued.error).toBeNull();
    expect((await s.consumeAttributes())["Expired Override Reason"]).toBe(
      "Retested and in spec"
    );
  });
});
