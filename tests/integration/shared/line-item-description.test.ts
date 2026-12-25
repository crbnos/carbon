// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A document line added through an operation (the API, MCP, planning) names
// its part like one added in the form. The rule is tested in
// shared.item-description.test.ts; here, that each kind of insert applies it.

import { type Company, seedBatch, USER } from "@tests/helpers/company";
import { expect, test } from "@tests/helpers/test";
import { describe } from "vitest";
import * as invoicing from "~/modules/invoicing/invoicing.server";
import * as purchasing from "~/modules/purchasing/purchasing.server";

const DATE = "2026-10-01";
const PART_NAME = "Bracket";

async function supplierInteraction(company: Company) {
  const id = `${company.prefix}-interaction`;
  await seedBatch(company, (trx) =>
    trx
      .insertInto("supplierInteraction")
      .values({
        id,
        supplierId: company.supplierId,
        companyId: company.companyId
      })
      .execute()
  );
  return id;
}

describe("a purchase order line", () => {
  async function order(company: Company) {
    const id = `${company.prefix}-po`;
    const supplierInteractionId = await supplierInteraction(company);
    await seedBatch(company, async (trx) => {
      await trx
        .insertInto("purchaseOrder")
        .values({
          id,
          purchaseOrderId: "PO-1",
          supplierId: company.supplierId,
          supplierInteractionId,
          orderDate: DATE,
          currencyCode: "USD",
          exchangeRate: 1,
          companyId: company.companyId,
          createdBy: USER
        })
        .execute();
      await trx
        .insertInto("purchaseOrderDelivery")
        .values({ id, companyId: company.companyId })
        .onConflict((oc) => oc.doNothing())
        .execute();
    });
    return id;
  }

  test("added with no description takes its part's name, and keeps one it was sent", async ({
    as,
    company
  }) => {
    const purchaseOrderId = await order(company);
    const create = (description?: string) =>
      purchasing.createPurchaseOrderLine(as.employee({ purchasing: "all" }), {
        purchaseOrderId,
        purchaseOrderLineType: "Part",
        itemId: company.partId,
        purchaseQuantity: 2,
        supplierUnitPrice: 100,
        locationId: company.locationId,
        description
      });

    expect(await create()).toBeOk();
    expect(await create("Cut to 40 mm")).toBeOk();

    expect(
      await company.db
        .selectFrom("purchaseOrderLine")
        .select("description")
        .where("companyId", "=", company.companyId)
        .orderBy("sortOrder")
        .execute()
    ).toEqual([{ description: PART_NAME }, { description: "Cut to 40 mm" }]);
  });
});

describe("a purchase invoice line", () => {
  async function invoice(company: Company) {
    const id = `${company.prefix}-pi`;
    const supplierInteractionId = await supplierInteraction(company);
    await seedBatch(company, (trx) =>
      trx
        .insertInto("purchaseInvoice")
        .values({
          id,
          invoiceId: "PI-1",
          supplierId: company.supplierId,
          supplierInteractionId,
          dateIssued: DATE,
          currencyCode: "USD",
          exchangeRate: 1,
          companyId: company.companyId,
          createdBy: USER
        })
        .execute()
    );
    return id;
  }

  test("added with a blank description takes its part's name", async ({
    as,
    company
  }) => {
    const invoiceId = await invoice(company);

    const result = await invoicing.createPurchaseInvoiceLine(
      as.employee({ invoicing: "all" }),
      {
        invoiceId,
        invoiceLineType: "Part",
        itemId: company.partId,
        quantity: 2,
        supplierUnitPrice: 100,
        locationId: company.locationId,
        description: " "
      }
    );

    expect(result).toBeOk();
    expect(
      await company.db
        .selectFrom("purchaseInvoiceLine")
        .select("description")
        .where("companyId", "=", company.companyId)
        .execute()
    ).toEqual([{ description: PART_NAME }]);
  });
});
