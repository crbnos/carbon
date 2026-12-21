// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

//
// A scrap that names no unit takes the item's update lock up front. Taken
// after the share lock every other adjustment takes, two such scraps that
// both held the share lock deadlocked asking for the update lock.

import {
  createCompany,
  type Company,
  seedBatch,
  USER
} from "@tests/helpers/company";
import { backendPid } from "@tests/helpers/row-lock-race";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import { describe, vi } from "vitest";
import { postInventoryAdjustment as postInventoryAdjustmentBody } from "~/modules/inventory/inventory.service";
import { invokePosting } from "~/modules/shared/shared.service";

describe("scraps of stock with no batch number", () => {
  let f: Company;
  let itemId: string;
  let scrapReasonId: string;

  test.beforeAll(async ({ db }) => {
    f = await createCompany(db);
    itemId = `${f.prefix}-batch`;
    await seedBatch(f, async (trx) => {
      await trx
        .insertInto("item")
        .values({
          id: itemId,
          readableId: itemId,
          name: "Batch part",
          type: "Part",
          itemTrackingType: "Batch",
          replenishmentSystem: "Buy",
          companyId: f.companyId,
          createdBy: USER
        })
        .execute();
      await trx
        .updateTable("itemCost")
        .set({ costingMethod: "FIFO", unitCost: 10 })
        .where("itemId", "=", itemId)
        .where("companyId", "=", f.companyId)
        .execute();
      // Stock from before the item was batch tracked: no batch, no bin.
      await trx
        .insertInto("itemLedger")
        .values({
          itemId,
          quantity: 10,
          locationId: f.locationId,
          entryType: "Positive Adjmt.",
          companyId: f.companyId,
          createdBy: USER
        })
        .execute();
    });
    const scrapReason = await f.db
      .insertInto("scrapReason")
      .values({ name: "Damaged", companyId: f.companyId, createdBy: USER })
      .returning("id")
      .executeTakeFirstOrThrow();
    scrapReasonId = scrapReason.id;
  });

  const scrapOne = (db: Company["db"]) =>
    invokePosting(
      { db, companyId: f.companyId, userId: USER },
      "post-inventory-adjustment",
      {
        adjustmentType: "Scrap",
        itemId,
        locationId: f.locationId,
        quantity: 1,
        scrapReasonId
      },
      postInventoryAdjustmentBody
    );

  test("two scraps of one item at once both post", async ({ connect }) => {
    const holder = await connect();
    const left = await connect();
    const right = await connect();
    const pids = [await backendPid(left), await backendPid(right)];
    let release!: () => void;
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    let locked!: () => void;
    const locking = new Promise<void>((resolve) => {
      locked = resolve;
    });
    let holding: Promise<void> | undefined;
    let scraps: Promise<unknown> | undefined;
    try {
      // Another adjustment of the item holds its share lock, so both scraps
      // reach the item lock before either can take it.
      holding = holder.transaction().execute(async (trx) => {
        await trx
          .selectFrom("item")
          .select("id")
          .where("id", "=", itemId)
          .where("companyId", "=", f.companyId)
          .forShare()
          .execute();
        locked();
        await released;
      });
      void holding.catch(() => {});
      await Promise.race([locking, holding]);

      const posting = Promise.all([scrapOne(left), scrapOne(right)]);
      scraps = posting;
      await vi.waitUntil(
        async () => {
          const { rows } = await sql<{ waiting: number }>`
            SELECT count(*)::int AS waiting FROM pg_stat_activity
            WHERE pid = ANY(${pids}) AND wait_event_type = 'Lock'`.execute(
            f.db
          );
          return rows[0]!.waiting === pids.length;
        },
        { timeout: 15_000, interval: 20 }
      );
      release();
      await holding;

      const results = await posting;
      expect(results.map((result) => result.error)).toEqual([null, null]);
    } finally {
      release();
      await holding?.catch(() => {});
      await scraps?.catch(() => {});
    }

    const rows = await f.db
      .selectFrom("itemLedger")
      .select(["trackedEntityId", "quantity"])
      .where("itemId", "=", itemId)
      .where("companyId", "=", f.companyId)
      .orderBy("quantity", "desc")
      .execute();
    expect(
      rows.map((row) => [row.trackedEntityId, Number(row.quantity)])
    ).toEqual([
      [null, 10],
      [null, -1],
      [null, -1]
    ]);
  });
});
