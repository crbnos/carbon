// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A key
// scans a kanban card with the pages of what the card makes: a Make card
// creates its job as the system, and a Buy card writes a purchase order.

import { expectOk, expectRefusal } from "@carbon/testing/result";
import { type TwoCompanies } from "@tests/helpers/callers";
import { type Company, createJob, seed, USER } from "@tests/helpers/company";
import { expect, test } from "@tests/helpers/test";
import { describe } from "vitest";
import {
  postInventoryCount,
  scanKanban
} from "~/modules/inventory/inventory.server";

type Held = Parameters<TwoCompanies["as"]["apiKey"]>[0];

const KANBANS: Held = { "inventory.kanbans": ["update"] };

async function kanban(company: Company, row: object) {
  const id = `${company.prefix}-kanban`;
  await seed(company, (trx) =>
    trx
      .insertInto("kanban")
      .values({
        id,
        itemId: company.assemblyId,
        replenishmentSystem: "Make",
        quantity: 4,
        locationId: company.locationId,
        companyId: company.companyId,
        createdBy: USER,
        ...row
      })
      .execute()
  );
  return id;
}

/** A Make card whose job is still open: the scan only answers "collision". */
const openCard = async (company: Company, row: object = {}) =>
  kanban(company, { ...row, jobId: (await createJob(company)).jobId });

const madeBy = async (company: Company) => ({
  jobs: await company.db
    .selectFrom("job")
    .select("id")
    .where("companyId", "=", company.companyId)
    .execute(),
  lines: await company.db
    .selectFrom("purchaseOrderLine")
    .select(["purchaseOrderId", "itemId", "purchaseQuantity"])
    .where("companyId", "=", company.companyId)
    .execute()
});

const COLLISION = { type: "collision" };

describe("a key's scan of a Make card", () => {
  test("needs Edit on Kanbans and Create on Jobs", async ({ as, company }) => {
    const kanbanId = await kanban(company, {});
    const refused: Held[] = [
      { "inventory.kanbans": ["view"], "production.jobs": ["create"] },
      KANBANS
    ];

    for (const held of refused) {
      const result = await scanKanban(as.apiKey(held), { kanbanId });
      expect(expectRefusal(result).category).toBe("forbidden");
    }
    expect(await madeBy(company)).toEqual({ jobs: [], lines: [] });
  });

  test("is let in by both", async ({ as, company }) => {
    const kanbanId = await openCard(company);

    expect(
      expectOk(
        await scanKanban(
          as.apiKey({ ...KANBANS, "production.jobs": ["create"] }),
          { kanbanId }
        )
      )
    ).toEqual(COLLISION);
  });

  // The release runs as the system and moves the job to Ready, which the
  // app's release needs Edit for.
  test("that releases its job needs Edit on Jobs too", async ({
    as,
    company
  }) => {
    const kanbanId = await openCard(company, { autoRelease: true });
    const scan = (jobs: ("create" | "update")[]) =>
      scanKanban(as.apiKey({ ...KANBANS, "production.jobs": jobs }), {
        kanbanId
      });

    expect(expectRefusal(await scan(["create"])).category).toBe("forbidden");
    expect(expectOk(await scan(["create", "update"]))).toEqual(COLLISION);
  });

  test("finds no card of another company", async ({ as, otherCompany }) => {
    const kanbanId = await openCard(otherCompany);

    const result = await scanKanban(as.system(), { kanbanId });

    expect(expectRefusal(result).category).toBe("notFound");
  });
});

describe("a key's scan of a Buy card", () => {
  test("needs Create on Purchase Orders, and adds a line to the supplier's Draft order", async ({
    as,
    company
  }) => {
    const purchaseOrderId = `${company.prefix}-po`;
    await seed(company, async (trx) => {
      const interaction = await trx
        .insertInto("supplierInteraction")
        .values({
          supplierId: company.supplierId,
          companyId: company.companyId
        })
        .returning("id")
        .executeTakeFirstOrThrow();
      await trx
        .insertInto("purchaseOrder")
        .values({
          id: purchaseOrderId,
          purchaseOrderId: "PO-1",
          supplierId: company.supplierId,
          supplierInteractionId: interaction.id,
          currencyCode: "USD",
          exchangeRate: 1,
          companyId: company.companyId,
          createdBy: USER
        })
        .execute();
    });
    const kanbanId = await kanban(company, {
      itemId: company.partId,
      replenishmentSystem: "Buy",
      supplierId: company.supplierId,
      purchaseUnitOfMeasureCode: "EA",
      conversionFactor: 1
    });
    const scan = (actions: ("view" | "create")[]) =>
      scanKanban(
        as.apiKey({ ...KANBANS, "purchasing.purchaseOrders": actions }),
        { kanbanId }
      );

    expect(expectRefusal(await scan(["view"])).category).toBe("forbidden");
    expect((await madeBy(company)).lines).toEqual([]);

    expect(expectOk(await scan(["view", "create"]))).toEqual({
      type: "purchaseOrder",
      purchaseOrderId
    });
    expect((await madeBy(company)).lines).toEqual([
      { purchaseOrderId, itemId: company.partId, purchaseQuantity: 4 }
    ]);
  });
});

describe("posting an inventory count", () => {
  test("is for a confirmed count of the company", async ({
    as,
    company: ours,
    otherCompany
  }) => {
    const count = async (company: Company, status: "Draft" | "Pending") => {
      const id = `${company.prefix}-count`;
      await seed(company, (trx) =>
        trx
          .insertInto("inventoryCount")
          .values({
            id,
            inventoryCountId: "IC-1",
            status,
            locationId: company.locationId,
            companyId: company.companyId,
            createdBy: USER
          } as never)
          .execute()
      );
      return id;
    };
    const statusOf = async (company: Company) =>
      (
        await company.db
          .selectFrom("inventoryCount")
          .select("status")
          .where("companyId", "=", company.companyId)
          .executeTakeFirstOrThrow()
      ).status;

    for (const inventoryCountId of [
      await count(ours, "Draft"),
      await count(otherCompany, "Pending")
    ]) {
      const result = await postInventoryCount(
        as.employee({ "inventory.inventoryCount": "all" }),
        { inventoryCountId }
      );
      expect(expectRefusal(result).category).toBe("rule");
    }
    expect(await statusOf(ours)).toBe("Draft");
    expect(await statusOf(otherCompany)).toBe("Pending");
  });
});
