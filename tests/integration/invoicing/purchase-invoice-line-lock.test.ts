// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A posted purchase invoice's lines, exchange rate, currency and shipping cost
// are what its journal booked. The operations refuse to change them, whoever
// calls: the API and MCP call the operation, not the route that also checks.
// The refusal is decided in the write itself (under the invoice's row lock, or
// in the UPDATE's WHERE), so a write cannot land between a post's claim and
// its read of the invoice.

import { errorIn, expectRefusal } from "@carbon/testing/result";
import { type Company, seed, USER } from "@tests/helpers/company";
import { backendPid, waitUntilBlocked } from "@tests/helpers/row-lock-race";
import { expect, test } from "@tests/helpers/test";
import * as invoicing from "~/modules/invoicing/invoicing.server";

const INVOICING = { invoicing: "all" } as const;

/** A Draft invoice and a posted (Open) one, in USD at 1 with a shipping cost
 *  of 10. Each has a Part line of 2 at 100 (sort order 1) and a Comment line
 *  as extraction leaves it (sort order 2). */
async function invoices(company: Company) {
  const id = (key: string) => `${company.prefix}-${key}`;
  const keys = ["draft", "posted"] as const;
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
        keys.map((key) => ({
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
      .insertInto("purchaseInvoiceDelivery")
      .values(
        keys.map((key) => ({
          id: id(key),
          supplierShippingCost: 10,
          companyId: company.companyId
        }))
      )
      .execute();
    await trx
      .insertInto("purchaseInvoiceLine")
      .values(
        keys.flatMap((key) => [
          {
            id: id(`${key}-line`),
            invoiceId: id(key),
            invoiceLineType: "Part" as const,
            itemId: company.partId,
            quantity: 2,
            supplierUnitPrice: 100,
            locationId: company.locationId,
            sortOrder: 1,
            companyId: company.companyId,
            createdBy: USER
          },
          {
            id: id(`${key}-comment`),
            invoiceId: id(key),
            invoiceLineType: "Comment" as const,
            description: "Bracket",
            sortOrder: 2,
            companyId: company.companyId,
            createdBy: USER
          }
        ])
      )
      .execute();
  });
  return id;
}

const linesOf = (company: Company) =>
  company.db
    .selectFrom("purchaseInvoiceLine")
    .select([
      "id",
      "invoiceId",
      "invoiceLineType",
      "itemId",
      "quantity",
      "supplierUnitPrice",
      "sortOrder"
    ])
    .where("companyId", "=", company.companyId)
    .orderBy("invoiceId")
    .orderBy("sortOrder")
    .execute();

/** What a post booked besides the lines, per invoice. */
const amountsOf = (company: Company) =>
  company.db
    .selectFrom("purchaseInvoice")
    .innerJoin("purchaseInvoiceDelivery", (join) =>
      join
        .onRef("purchaseInvoiceDelivery.id", "=", "purchaseInvoice.id")
        .onRef(
          "purchaseInvoiceDelivery.companyId",
          "=",
          "purchaseInvoice.companyId"
        )
    )
    .select([
      "purchaseInvoice.id",
      "purchaseInvoice.currencyCode",
      "purchaseInvoice.exchangeRate",
      "purchaseInvoiceDelivery.supplierShippingCost"
    ])
    .where("purchaseInvoice.companyId", "=", company.companyId)
    .orderBy("purchaseInvoice.id")
    .execute();

/** Changes an invoice's exchange rate, then its currency and rate, then its
 *  shipping cost, through the operations the API and MCP call. */
const reprice = async (
  caller: Parameters<typeof invoicing.updatePurchaseInvoice>[0],
  id: string
) => [
  await invoicing.updatePurchaseInvoiceExchangeRate(caller, {
    id,
    exchangeRate: 1.5
  }),
  await invoicing.updatePurchaseInvoice(caller, {
    id,
    currencyCode: "EUR",
    exchangeRate: 2
  }),
  await invoicing.upsertPurchaseInvoiceDelivery(caller, {
    id,
    supplierShippingCost: 50
  })
];

const partLine = (company: Company, invoiceId: string) => ({
  invoiceId,
  invoiceLineType: "Part" as const,
  itemId: company.partId,
  quantity: 2,
  supplierUnitPrice: 300,
  locationId: company.locationId
});

test("adds, reprices and maps a Draft invoice's lines", async ({
  as,
  company
}) => {
  const id = await invoices(company);
  const caller = as.employee(INVOICING);

  const created = await invoicing.createPurchaseInvoiceLine(
    caller,
    partLine(company, id("draft"))
  );
  const updated = await invoicing.updatePurchaseInvoiceLine(caller, {
    ...partLine(company, id("draft")),
    id: id("draft-line"),
    supplierUnitPrice: 150
  });
  const mapped = await invoicing.mapPurchaseInvoiceLines(caller, {
    invoiceId: id("draft"),
    mappings: [
      { lineId: id("draft-comment"), action: "map", itemId: company.partId }
    ]
  });

  expect([errorIn(created), errorIn(updated), errorIn(mapped)]).toEqual([
    null,
    null,
    null
  ]);
  const draft = (await linesOf(company)).filter(
    (line) => line.invoiceId === id("draft")
  );
  expect(draft).toEqual([
    expect.objectContaining({
      id: id("draft-line"),
      supplierUnitPrice: 150,
      sortOrder: 1
    }),
    expect.objectContaining({
      id: id("draft-comment"),
      invoiceLineType: "Part",
      itemId: company.partId,
      sortOrder: 2
    }),
    // A new line goes after the last.
    expect.objectContaining({
      id: created.unwrap()!.id,
      supplierUnitPrice: 300,
      sortOrder: 3
    })
  ]);
});

test("refuses adding, repricing or mapping a posted invoice's lines, and writes nothing", async ({
  as,
  company
}) => {
  const id = await invoices(company);
  const before = await linesOf(company);
  const caller = as.employee(INVOICING);

  const results = [
    await invoicing.createPurchaseInvoiceLine(
      caller,
      partLine(company, id("posted"))
    ),
    await invoicing.updatePurchaseInvoiceLine(caller, {
      ...partLine(company, id("posted")),
      id: id("posted-line")
    }),
    await invoicing.mapPurchaseInvoiceLines(caller, {
      invoiceId: id("posted"),
      mappings: [
        { lineId: id("posted-comment"), action: "map", itemId: company.partId }
      ]
    })
  ];

  expect(
    results.map((result) =>
      result.isErr() ? result.error.category : undefined
    )
  ).toEqual(["rule", "rule", "rule"]);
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
    { ...partLine(company, id("draft")), id: id("posted-line") }
  );

  expect(expectRefusal(result).category).toBe("notFound");
  expect(await linesOf(company)).toEqual(before);
});

// A post claims the invoice (Draft to Pending), then reads its lines. Here the
// claim is held open on its own connection while a line write starts: the
// write must wait for it and then refuse. A status check outside the write's
// transaction reads the Draft the claim has not committed, and writes.
test("waits for a post's claim in flight, then refuses the line write", async ({
  as,
  company,
  connect
}) => {
  const id = await invoices(company);
  const before = await linesOf(company);
  const [claimer, writer] = await Promise.all([connect(), connect()]);
  const [claimerPid, writerPid] = await Promise.all([
    backendPid(claimer),
    backendPid(writer)
  ]);

  let finished = false;
  let write!: ReturnType<typeof invoicing.updatePurchaseInvoiceLine>;
  await claimer.transaction().execute(async (trx) => {
    await trx
      .updateTable("purchaseInvoice")
      .set({ status: "Pending" })
      .where("companyId", "=", company.companyId)
      .where("id", "=", id("draft"))
      .where("status", "=", "Draft")
      .execute();
    write = invoicing
      .updatePurchaseInvoiceLine(as.employee(INVOICING, { pg: writer }), {
        ...partLine(company, id("draft")),
        id: id("draft-line")
      })
      .finally(() => {
        finished = true;
      });
    await waitUntilBlocked(company.db, claimerPid, writerPid, () => finished);
  });

  expect(expectRefusal(await write).category).toBe("rule");
  expect(await linesOf(company)).toEqual(before);
});

test("changes a Draft invoice's exchange rate, currency and shipping cost", async ({
  as,
  company
}) => {
  const id = await invoices(company);

  const results = await reprice(as.employee(INVOICING), id("draft"));

  expect(
    results.map((result) => (result.isErr() ? result.error : null))
  ).toEqual([null, null, null]);
  expect(await amountsOf(company)).toEqual([
    {
      id: id("draft"),
      currencyCode: "EUR",
      exchangeRate: 2,
      supplierShippingCost: 50
    },
    {
      id: id("posted"),
      currencyCode: "USD",
      exchangeRate: 1,
      supplierShippingCost: 10
    }
  ]);
});

test("refuses changing a posted invoice's exchange rate, currency or shipping cost, and writes nothing", async ({
  as,
  company
}) => {
  const id = await invoices(company);
  const before = await amountsOf(company);

  const results = await reprice(as.employee(INVOICING), id("posted"));

  expect(
    results.map((result) =>
      result.isErr() ? result.error.category : undefined
    )
  ).toEqual(["rule", "rule", "rule"]);
  expect(await amountsOf(company)).toEqual(before);
});
