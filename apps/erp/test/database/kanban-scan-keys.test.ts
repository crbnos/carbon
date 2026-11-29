// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Runs against the local database and PostgREST; skipped without them. A key
// scans a kanban card with the pages of what the card makes: a Make card
// creates its job as the system, and a Buy card writes a purchase order.

import { describe, expect } from "vitest";
import {
  postInventoryCount,
  scanKanban
} from "~/modules/inventory/inventory.server";
import { type Fixture, jobFixture, seed, USER } from "./fixtures/always-post";
import { type TwoCompanies, twoCompanyTest } from "./two-companies";

type Held = Parameters<TwoCompanies["as"]["apiKey"]>[0];

const KANBANS: Held = { "inventory.kanbans": ["update"] };

async function kanban(f: Fixture, row: object) {
  const id = `${f.prefix}-kanban`;
  await seed(f, (trx) =>
    trx
      .insertInto("kanban")
      .values({
        id,
        itemId: f.assemblyId,
        replenishmentSystem: "Make",
        quantity: 4,
        locationId: f.locationId,
        companyId: f.companyId,
        createdBy: USER,
        ...row
      })
      .execute()
  );
  return id;
}

/** A Make card whose job is still open: the scan only answers "collision". */
const openCard = async (f: Fixture, row: object = {}) =>
  kanban(f, { ...row, jobId: (await jobFixture(f)).jobId });

const madeBy = async (f: Fixture) => ({
  jobs: await f.db
    .selectFrom("job")
    .select("id")
    .where("companyId", "=", f.companyId)
    .execute(),
  lines: await f.db
    .selectFrom("purchaseOrderLine")
    .select(["purchaseOrderId", "itemId", "purchaseQuantity"])
    .where("companyId", "=", f.companyId)
    .execute()
});

const COLLISION = { data: { type: "collision" }, error: null };

describe("a key's scan of a Make card", () => {
  twoCompanyTest("needs Edit on Kanbans and Create on Jobs", async ({ ours, as }) => {
    const kanbanId = await kanban(ours, {});
    const refused: Held[] = [
      { "inventory.kanbans": ["view"], "production.jobs": ["create"] },
      KANBANS
    ];

    for (const held of refused) {
      const result = await scanKanban(as.apiKey(held), { kanbanId });
      expect(result.error?.category).toBe("forbidden");
    }
    expect(await madeBy(ours)).toEqual({ jobs: [], lines: [] });
  });

  twoCompanyTest("is let in by both", async ({ ours, as }) => {
    const kanbanId = await openCard(ours);

    expect(
      await scanKanban(
        as.apiKey({ ...KANBANS, "production.jobs": ["create"] }),
        { kanbanId }
      )
    ).toEqual(COLLISION);
  });

  // The release runs as the system and moves the job to Ready, which the
  // app's release needs Edit for.
  twoCompanyTest("that releases its job needs Edit on Jobs too", async ({ ours, as }) => {
    const kanbanId = await openCard(ours, { autoRelease: true });
    const scan = (jobs: ("create" | "update")[]) =>
      scanKanban(as.apiKey({ ...KANBANS, "production.jobs": jobs }), {
        kanbanId
      });

    expect((await scan(["create"])).error?.category).toBe("forbidden");
    expect(await scan(["create", "update"])).toEqual(COLLISION);
  });

  twoCompanyTest("finds no card of another company", async ({ theirs, as }) => {
    const kanbanId = await openCard(theirs);

    const result = await scanKanban(as.system(), { kanbanId });

    expect(result.error?.category).toBe("notFound");
  });
});

describe("a key's scan of a Buy card", () => {
  twoCompanyTest("needs Create on Purchase Orders, and adds a line to the supplier's Draft order", async ({ ours, as }) => {
    const purchaseOrderId = `${ours.prefix}-po`;
    await seed(ours, async (trx) => {
      const interaction = await trx
        .insertInto("supplierInteraction")
        .values({ supplierId: ours.supplierId, companyId: ours.companyId })
        .returning("id")
        .executeTakeFirstOrThrow();
      await trx
        .insertInto("purchaseOrder")
        .values({
          id: purchaseOrderId,
          purchaseOrderId: "PO-1",
          supplierId: ours.supplierId,
          supplierInteractionId: interaction.id,
          currencyCode: "USD",
          exchangeRate: 1,
          companyId: ours.companyId,
          createdBy: USER
        })
        .execute();
    });
    const kanbanId = await kanban(ours, {
      itemId: ours.partId,
      replenishmentSystem: "Buy",
      supplierId: ours.supplierId,
      purchaseUnitOfMeasureCode: "EA",
      conversionFactor: 1
    });
    const scan = (actions: ("view" | "create")[]) =>
      scanKanban(
        as.apiKey({ ...KANBANS, "purchasing.purchaseOrders": actions }),
        { kanbanId }
      );

    expect((await scan(["view"])).error?.category).toBe("forbidden");
    expect((await madeBy(ours)).lines).toEqual([]);

    expect(await scan(["view", "create"])).toEqual({
      data: { type: "purchaseOrder", purchaseOrderId },
      error: null
    });
    expect((await madeBy(ours)).lines).toEqual([
      { purchaseOrderId, itemId: ours.partId, purchaseQuantity: 4 }
    ]);
  });
});

describe("posting an inventory count", () => {
  twoCompanyTest("is for a confirmed count of the company", async ({ ours, theirs, as }) => {
    const count = async (f: Fixture, status: "Draft" | "Pending") => {
      const id = `${f.prefix}-count`;
      await seed(f, (trx) =>
        trx
          .insertInto("inventoryCount")
          .values({
            id,
            inventoryCountId: "IC-1",
            status,
            locationId: f.locationId,
            companyId: f.companyId,
            createdBy: USER
          } as never)
          .execute()
      );
      return id;
    };
    const statusOf = async (f: Fixture) =>
      (
        await f.db
          .selectFrom("inventoryCount")
          .select("status")
          .where("companyId", "=", f.companyId)
          .executeTakeFirstOrThrow()
      ).status;

    for (const inventoryCountId of [
      await count(ours, "Draft"),
      await count(theirs, "Pending")
    ]) {
      const result = await postInventoryCount(
        as.employee({ "inventory.inventoryCount": "all" }),
        { inventoryCountId }
      );
      expect(result.error?.category).toBe("rule");
    }
    expect(await statusOf(ours)).toBe("Draft");
    expect(await statusOf(theirs)).toBe("Pending");
  });
});
