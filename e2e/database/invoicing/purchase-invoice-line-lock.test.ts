// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A posted purchase invoice's lines are what its journal booked. The line
// operations refuse to change them, whoever calls: the API and MCP call the
// operation, not the route that also checks.

import { type Company, seed, USER } from "@e2e/helpers/company";
import { expect, test } from "@e2e/helpers/test";
import * as invoicing from "~/modules/invoicing/invoicing.server";

const INVOICING = { invoicing: "all" } as const;

/** A Draft invoice and a posted (Open) one, each with a Part line of 2 at 100
 *  and the posted one with a Comment line as extraction leaves it. */
async function invoices(company: Company) {
  const id = (key: string) => `${company.prefix}-${key}`;
  await seed(company, async (trx) => {
    await trx
      .insertInto("supplierInteraction")
      .values({
        id: id("interaction"),
        supplierId: company.supplierId,
        companyId: company.companyId
      })
      .execute();
    await trx
      .insertInto("purchaseInvoice")
      .values(
        (["draft", "posted"] as const).map((key) => ({
          id: id(key),
          invoiceId: key.toUpperCase(),
          supplierId: company.supplierId,
          supplierInteractionId: id("interaction"),
          dateIssued: "2026-10-01",
          currencyCode: "USD",
          exchangeRate: 1,
          ...(key === "posted"
            ? { status: "Open" as const, postingDate: "2026-10-01" }
            : {}),
          companyId: company.companyId,
          createdBy: USER
        }))
      )
      .execute();
    await trx
      .insertInto("purchaseInvoiceLine")
      .values([
        ...(["draft", "posted"] as const).map((key) => ({
          id: id(`${key}-line`),
          invoiceId: id(key),
          invoiceLineType: "Part" as const,
          itemId: company.partId,
          quantity: 2,
          supplierUnitPrice: 100,
          locationId: company.locationId,
          companyId: company.companyId,
          createdBy: USER
        })),
        {
          id: id("posted-comment"),
          invoiceId: id("posted"),
          invoiceLineType: "Comment" as const,
          description: "Bracket",
          companyId: company.companyId,
          createdBy: USER
        }
      ])
      .execute();
  });
  return id;
}

const linesOf = (company: Company) =>
  company.db
    .selectFrom("purchaseInvoiceLine")
    .select([
      "id",
      "invoiceLineType",
      "itemId",
      "quantity",
      "supplierUnitPrice"
    ])
    .where("companyId", "=", company.companyId)
    .orderBy("id")
    .execute();

test("refuses adding, repricing or mapping a posted invoice's lines, and writes nothing", async ({
  as,
  company
}) => {
  const id = await invoices(company);
  const before = await linesOf(company);
  const caller = as.employee(INVOICING);
  const part = {
    invoiceId: id("posted"),
    invoiceLineType: "Part" as const,
    itemId: company.partId,
    quantity: 2,
    supplierUnitPrice: 300,
    locationId: company.locationId
  };

  const results = [
    await invoicing.createPurchaseInvoiceLine(caller, part),
    await invoicing.updatePurchaseInvoiceLine(caller, {
      ...part,
      id: id("posted-line")
    }),
    await invoicing.mapPurchaseInvoiceLines(caller, {
      invoiceId: id("posted"),
      mappings: [
        { lineId: id("posted-comment"), action: "map", itemId: company.partId }
      ]
    })
  ];

  expect(results.map((result) => result.error?.category)).toEqual([
    "rule",
    "rule",
    "rule"
  ]);
  expect(await linesOf(company)).toEqual(before);
});

test("refuses an update that names a Draft invoice for a posted invoice's line", async ({
  as,
  company
}) => {
  const id = await invoices(company);
  const before = await linesOf(company);

  const result = await invoicing.updatePurchaseInvoiceLine(
    as.employee(INVOICING),
    {
      id: id("posted-line"),
      invoiceId: id("draft"),
      invoiceLineType: "Part",
      supplierUnitPrice: 300
    }
  );

  expect(result.error?.category).toBe("notFound");
  expect(await linesOf(company)).toEqual(before);
});
