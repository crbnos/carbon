// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

//
// Batch and serial stock belongs to a numbered unit. An adjustment never
// leaves a unit it adds stock to, or restores, without its number, and never
// clears a unit's number. The number it decides on is read under the unit's
// row lock: the quantities were read before the transaction opened.

import {
  createCompany,
  type Company,
  seed,
  USER
} from "@tests/helpers/company";
import { type Connect } from "@tests/helpers/database";
import { backendPid, waitUntilBlocked } from "@tests/helpers/row-lock-race";
import { expect, test } from "@tests/helpers/test";
import { describe } from "vitest";
import { postInventoryAdjustment as postInventoryAdjustmentBody } from "~/modules/inventory/inventory.service";
import { invokePosting } from "~/modules/shared/shared.service";

type Input = Parameters<typeof postInventoryAdjustmentBody>[1];

describe("a batch or serial unit's number", () => {
  let f: Company;
  let scrapReasonId: string;

  test.beforeAll(async ({ db }) => {
    f = await createCompany(db);
    const scrapReason = await f.db
      .insertInto("scrapReason")
      .values({ name: "Damaged", companyId: f.companyId, createdBy: USER })
      .returning("id")
      .executeTakeFirstOrThrow();
    scrapReasonId = scrapReason.id;
  });

  const adjust = (input: Input, db: Company["db"] = f.db) =>
    invokePosting(
      { db, companyId: f.companyId, userId: USER },
      "post-inventory-adjustment",
      input,
      postInventoryAdjustmentBody
    );

  async function batchItem(key: string) {
    const itemId = `${f.prefix}-${key}`;
    await seed(f, async (trx) => {
      await trx
        .insertInto("item")
        .values({
          id: itemId,
          readableId: itemId,
          name: key,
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
    });
    return itemId;
  }

  /** A batch item with one unit, LOT-1, of 5, made by an adjustment. */
  async function batchUnit(key: string) {
    const itemId = await batchItem(key);
    const unitId = `${itemId}-lot`;
    const adjustUnit = (
      input: Omit<Input, "itemId" | "locationId" | "trackedEntityId">,
      db?: Company["db"]
    ) =>
      adjust(
        {
          itemId,
          locationId: f.locationId,
          trackedEntityId: unitId,
          ...input
        },
        db
      );
    const created = await adjustUnit({
      adjustmentType: "Positive Adjmt.",
      quantity: 5,
      readableId: "LOT-1"
    });
    expect(created.error).toBeNull();
    const unit = async () => {
      const row = await f.db
        .selectFrom("trackedEntity")
        .select(["readableId", "quantity", "status"])
        .where("id", "=", unitId)
        .where("companyId", "=", f.companyId)
        .executeTakeFirstOrThrow();
      return { ...row, quantity: Number(row.quantity) };
    };
    return { itemId, unitId, adjustUnit, unit };
  }

  /** Runs `adjustment` on its own connection while another transaction has
   *  cleared the unit's number and not committed, so the adjustment reads its
   *  quantities while the unit still has a number. Commits once the
   *  adjustment waits on the unit's lock. */
  async function whileNumberIsCleared<R>(
    connect: Connect,
    unitId: string,
    adjustment: (db: Company["db"]) => Promise<R>
  ): Promise<R> {
    const holder = await connect();
    const adjuster = await connect();
    const monitor = await connect();
    let release!: () => void;
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    let cleared!: () => void;
    const clearing = new Promise<void>((resolve) => {
      cleared = resolve;
    });
    let holding: Promise<void> | undefined;
    let adjusting: Promise<R> | undefined;
    try {
      const holderPid = await backendPid(holder);
      const adjusterPid = await backendPid(adjuster);
      holding = holder.transaction().execute(async (trx) => {
        await trx
          .updateTable("trackedEntity")
          .set({ readableId: null })
          .where("id", "=", unitId)
          .where("companyId", "=", f.companyId)
          .execute();
        cleared();
        await released;
      });
      void holding.catch(() => {});
      await Promise.race([clearing, holding]);

      const pending = adjustment(adjuster);
      adjusting = pending;
      let finished = false;
      void pending.then(
        () => {
          finished = true;
        },
        () => {
          finished = true;
        }
      );
      await waitUntilBlocked(monitor, holderPid, adjusterPid, () => finished);
      release();
      await holding;
      return await pending;
    } finally {
      release();
      await holding?.catch(() => {});
      await adjusting?.catch(() => {});
    }
  }

  test("a stocked unit keeps its number on every adjustment", async () => {
    const { adjustUnit, unit } = await batchUnit("blank");

    for (const blank of [
      { adjustmentType: "Set Quantity", quantity: 5, readableId: "" },
      { adjustmentType: "Negative Adjmt.", quantity: 1, readableId: "  " },
      { adjustmentType: "Positive Adjmt.", quantity: 1, readableId: "" }
    ] as const) {
      expect((await adjustUnit(blank)).error?.message).toBe(
        "Batch number is required"
      );
    }
    expect(await unit()).toEqual({
      readableId: "LOT-1",
      quantity: 5,
      status: "Available"
    });

    // A Set Quantity that leaves the quantity as it is still renames the unit.
    const renamed = await adjustUnit({
      adjustmentType: "Set Quantity",
      quantity: 5,
      readableId: "LOT-2"
    });
    expect(renamed.error).toBeNull();
    expect(await unit()).toEqual({
      readableId: "LOT-2",
      quantity: 5,
      status: "Available"
    });
  });

  test("an increase that sends no number keeps the unit's", async () => {
    const { adjustUnit, unit } = await batchUnit("keep");

    const increase = await adjustUnit({
      adjustmentType: "Positive Adjmt.",
      quantity: 2
    });

    expect(increase.error).toBeNull();
    expect(await unit()).toEqual({
      readableId: "LOT-1",
      quantity: 7,
      status: "Available"
    });
  });

  test("an increase reads the unit's number under its lock, not from the quantities read before it", async ({
    connect
  }) => {
    const { unitId, adjustUnit, unit } = await batchUnit("increase-race");

    const increase = await whileNumberIsCleared(connect, unitId, (db) =>
      adjustUnit({ adjustmentType: "Positive Adjmt.", quantity: 2 }, db)
    );

    expect(increase.error?.message).toBe("Batch number is required");
    expect(await unit()).toEqual({
      readableId: null,
      quantity: 5,
      status: "Available"
    });
  });

  test("an unscrap of a unit with no number takes the number it sends", async () => {
    const { adjustUnit, unit, unitId } = await batchUnit("unscrap-number");
    expect(
      (
        await adjustUnit({
          adjustmentType: "Scrap",
          quantity: 5,
          scrapReasonId
        })
      ).error
    ).toBeNull();
    await f.db
      .updateTable("trackedEntity")
      .set({ readableId: null })
      .where("id", "=", unitId)
      .where("companyId", "=", f.companyId)
      .execute();

    const refused = await adjustUnit({
      adjustmentType: "Unscrap",
      quantity: 5
    });
    expect(refused.error?.message).toBe("Batch number is required");
    expect(await unit()).toEqual({
      readableId: null,
      quantity: 5,
      status: "Scrapped"
    });

    const restored = await adjustUnit({
      adjustmentType: "Unscrap",
      quantity: 5,
      readableId: "LOT-9"
    });
    expect(restored.error).toBeNull();
    expect(await unit()).toEqual({
      readableId: "LOT-9",
      quantity: 5,
      status: "Available"
    });
  });

  test("an unscrap reads the unit's number under its lock", async ({
    connect
  }) => {
    const { unitId, adjustUnit, unit } = await batchUnit("unscrap-race");
    expect(
      (
        await adjustUnit({
          adjustmentType: "Scrap",
          quantity: 5,
          scrapReasonId
        })
      ).error
    ).toBeNull();

    const unscrap = await whileNumberIsCleared(connect, unitId, (db) =>
      adjustUnit({ adjustmentType: "Unscrap", quantity: 5 }, db)
    );

    expect(unscrap.error?.message).toBe("Batch number is required");
    expect(await unit()).toEqual({
      readableId: null,
      quantity: 5,
      status: "Scrapped"
    });
  });

  test("an unscrap that names no unit adds no stock with no number", async () => {
    const itemId = await batchItem("unscrap-untracked");

    const result = await adjust({
      adjustmentType: "Unscrap",
      itemId,
      locationId: f.locationId,
      quantity: 3
    });

    expect(result.error?.message).toBe(
      `${itemId} is batch-tracked: unscrap the scrapped batch, or add the stock to a batch with a positive adjustment`
    );
    const rows = await f.db
      .selectFrom("itemLedger")
      .select("id")
      .where("itemId", "=", itemId)
      .where("companyId", "=", f.companyId)
      .execute();
    expect(rows).toEqual([]);
  });
});
