// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Fixtures are inserted with `session_replication_role = replica` and mirror the
// rows scrapJobPart writes: its Scrap activity names its jobMaterialScrap row
// ("Job Material Scrap"), pinned by scrap-job-part-tracked.test.ts.

import { loadProductionRecord } from "@carbon/database/production-record-reads";
import { insertCompany, newCompany } from "@tests/helpers/company";
import type { Db } from "@tests/helpers/database";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import { describe } from "vitest";

type Trx = Db;
type Row = Record<string, unknown>;

describe("production record material scrap in Postgres", () => {
  const company = newCompany();
  const { companyId } = company;
  const id = (name: string) => `${company.prefix}-${name}`;
  const jobId = id("job");
  const materialId = id("material");
  const operationId = id("op");
  const reasonId = id("reason");
  const lot = id("m-lot");
  const scrapped = id("m-child");

  const firstDraw = "2026-11-02T08:00:00.000Z";
  const secondDraw = "2026-11-02T09:00:00.000Z";
  const lastDraw = "2026-11-02T10:00:00.000Z";
  const scrapAt = "2026-11-02T11:00:00.000Z";
  const unscrapAt = "2026-11-02T12:00:00.000Z";

  async function insert(trx: Trx, table: string, given: Row) {
    const row: Row = { companyId, createdBy: "system", ...given };
    const columns = Object.keys(row).map((column) => sql.id(column));
    await sql`INSERT INTO ${sql.id(table)} (${sql.join(columns)})
       VALUES (${sql.join(Object.values(row))})`.execute(trx);
  }

  async function activity(
    trx: Trx,
    activityId: string,
    type: string,
    createdAt: string,
    links: {
      inputs?: [string, number][];
      outputs?: [string, number][];
      scrapRowKey?: string;
    }
  ) {
    const jobAttributes =
      type === "Unscrap"
        ? {}
        : {
            Job: jobId,
            "Job Material": materialId,
            ...(type === "Scrap"
              ? {
                  "Scrap Reason": reasonId,
                  "Job Material Scrap": id(`jms-${links.scrapRowKey}`)
                }
              : {})
          };
    await insert(trx, "trackedActivity", {
      id: activityId,
      type,
      sourceDocument: type === "Unscrap" ? "Item" : "Job Material",
      sourceDocumentId: type === "Unscrap" ? id("rm") : materialId,
      attributes: jobAttributes,
      createdAt
    });
    for (const [entityId, quantity] of links.inputs ?? []) {
      await insert(trx, "trackedActivityInput", {
        trackedActivityId: activityId,
        trackedEntityId: entityId,
        quantity,
        createdAt
      });
    }
    for (const [entityId, quantity] of links.outputs ?? []) {
      await insert(trx, "trackedActivityOutput", {
        trackedActivityId: activityId,
        trackedEntityId: entityId,
        quantity,
        createdAt
      });
    }
  }

  async function entity(
    trx: Trx,
    entityId: string,
    quantity: number,
    status: string,
    createdAt: string,
    splitFrom?: string
  ) {
    await insert(trx, "trackedEntity", {
      id: entityId,
      readableId: "LOT-7",
      quantity,
      status,
      sourceDocument: "Item",
      sourceDocumentId: id("rm"),
      itemId: id("rm"),
      attributes: splitFrom ? { "Split From Entity ID": splitFrom } : {},
      createdAt
    });
  }

  async function scrapRow(
    trx: Trx,
    entityId: string,
    quantity: number,
    key: string
  ) {
    await insert(trx, "jobMaterialScrap", {
      id: id(`jms-${key}`),
      jobMaterialId: materialId,
      jobOperationId: operationId,
      itemId: id("rm"),
      trackedEntityId: entityId,
      quantity,
      scrapReasonId: reasonId,
      replacement: "Shelf",
      idempotencyKey: id("scrap"),
      createdAt: scrapAt
    });
  }

  /** A job with one batch material whose lot L was drawn three times. */
  async function seedJob(trx: Trx, sibling: string) {
    await sql`SET LOCAL session_replication_role = replica`.execute(trx);
    await insertCompany(trx, company);
    for (const [itemId, readableId, type, tracking] of [
      [id("fg"), "FG-100", "Part", "Inventory"],
      [id("rm"), "RM-LOT", "Material", "Batch"]
    ] as const) {
      await insert(trx, "item", {
        id: itemId,
        readableId,
        name: readableId,
        type,
        itemTrackingType: tracking,
        unitOfMeasureCode: "EA"
      });
    }
    await insert(trx, "scrapReason", { id: reasonId, name: "Damaged" });
    await insert(trx, "job", {
      id: jobId,
      jobId: "J-1",
      itemId: id("fg"),
      unitOfMeasureCode: "EA",
      locationId: id("loc")
    });
    await insert(trx, "jobMakeMethod", {
      id: id("method"),
      jobId,
      itemId: id("fg")
    });
    await insert(trx, "jobOperation", {
      id: operationId,
      jobId,
      jobMakeMethodId: id("method"),
      processId: id("process"),
      description: "Weld"
    });
    await insert(trx, "jobMaterial", {
      id: materialId,
      jobId,
      jobMakeMethodId: id("method"),
      jobOperationId: operationId,
      itemId: id("rm"),
      description: "Lot material"
    });
    // Two partial draws split children off L; the last draw consumed L whole.
    await entity(trx, sibling, 4, "Consumed", firstDraw, lot);
    await entity(trx, id("a-k2"), 2, "Consumed", secondDraw, lot);
    await entity(trx, lot, 8, "Consumed", firstDraw);
    await activity(trx, id("consume-1"), "Consume", firstDraw, {
      inputs: [[sibling, 4]]
    });
    await activity(trx, id("consume-2"), "Consume", secondDraw, {
      inputs: [[id("a-k2"), 2]]
    });
    await activity(trx, id("consume-3"), "Consume", lastDraw, {
      inputs: [[lot, 8]]
    });
  }

  /**
   * One MES scrap of both listed lots, in one transaction: 5 of L (a partial
   * scrap, so its child C goes) and all 4 of the sibling K1.
   */
  async function scrapLotAndSibling(trx: Trx, sibling: string) {
    await sql`UPDATE "trackedEntity" SET quantity = 3 WHERE id = ${lot}`.execute(
      trx
    );
    await entity(trx, scrapped, 5, "Scrapped", scrapAt, lot);
    await activity(trx, id("split"), "Split", scrapAt, {
      inputs: [[lot, 5]],
      outputs: [[scrapped, 5]]
    });
    await scrapRow(trx, lot, 5, "lot");
    await activity(trx, id("scrap-lot"), "Scrap", scrapAt, {
      inputs: [[scrapped, 5]],
      scrapRowKey: "lot"
    });
    await sql`UPDATE "trackedEntity" SET status = 'Scrapped' WHERE id = ${sibling}`.execute(
      trx
    );
    await scrapRow(trx, sibling, 4, "sibling");
    await activity(trx, id("scrap-sibling"), "Scrap", scrapAt, {
      inputs: [[sibling, 4]],
      scrapRowKey: "sibling"
    });
  }

  async function unscrap(trx: Trx, entityId: string, quantity: number) {
    await activity(trx, id(`unscrap-${entityId}`), "Unscrap", unscrapAt, {
      outputs: [[entityId, quantity]]
    });
  }

  async function scrapSection(trx: Trx) {
    const live = await loadProductionRecord(trx, companyId, jobId, {
      timeZone: "UTC"
    });
    return live!.record.scrap
      .map((row) => ({
        item: row.item,
        batch: row.batch,
        quantity: row.quantity,
        reason: row.reason
      }))
      .sort((a, b) => a.quantity - b.quantity);
  }

  const lotRow = (quantity: number) => ({
    item: "RM-LOT",
    batch: "LOT-7",
    quantity,
    reason: "Damaged"
  });

  // The sibling K1 sorts before the scrapped child C, then after it.
  const orders = [
    ["before", id("a-k1")],
    ["after", id("z-k1")]
  ] as const;

  describe.each(orders)(
    "with the sibling's id sorting %s C's",
    (_, sibling) => {
      test("1. lists the partial scrap of L once when the sibling's scrap is reversed", async ({
        transaction: { db: trx }
      }) => {
        await seedJob(trx, sibling);
        await scrapLotAndSibling(trx, sibling);
        expect(await scrapSection(trx)).toEqual([lotRow(4), lotRow(5)]);

        await unscrap(trx, sibling, 4);
        expect(await scrapSection(trx)).toEqual([lotRow(5)]);
      });

      test("2. drops the partial scrap of L when its child C is unscrapped", async ({
        transaction: { db: trx }
      }) => {
        await seedJob(trx, sibling);
        await scrapLotAndSibling(trx, sibling);
        await unscrap(trx, scrapped, 5);
        expect(await scrapSection(trx)).toEqual([lotRow(4)]);
      });

      test("3. lists a full scrap, whose input is the lot itself, until it is unscrapped", async ({
        transaction: { db: trx }
      }) => {
        await seedJob(trx, sibling);
        await sql`UPDATE "trackedEntity" SET status = 'Scrapped' WHERE id = ${lot}`.execute(
          trx
        );
        await scrapRow(trx, lot, 8, "lot");
        await activity(trx, id("scrap-lot"), "Scrap", scrapAt, {
          inputs: [[lot, 8]],
          scrapRowKey: "lot"
        });
        expect(await scrapSection(trx)).toEqual([lotRow(8)]);

        await unscrap(trx, lot, 8);
        expect(await scrapSection(trx)).toEqual([]);
      });
    }
  );
});
