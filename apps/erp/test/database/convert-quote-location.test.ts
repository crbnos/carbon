// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A quote with no location (Paperless Parts imports never set one) still
// converts to a sales order with a location on the order, its lines and its
// shipment: the company's first location.
// Runs against the local database (SUPABASE_DB_URL); skipped without one.

import { parseDate } from "@internationalized/date";
import {
  convertDocument,
  invokePosting
} from "~/modules/shared/shared.service";
import { type Company, seed, USER, unwrap } from "./fixtures/company";
import { expect, test } from "./test";

// A Sent quote of one Pull from Inventory line for 4 of the fixture's part,
// converted to a sales order. Returns the order id.
async function convertQuote(
  company: Company,
  tax?: { taxCodeId: string; taxPercent: number }
) {
  const quoteId = `${company.prefix}-quote`;
  const quoteLineId = `${company.prefix}-quote-line`;
  await seed(company, async (trx) => {
    await trx
      .insertInto("sequence")
      .values({
        table: "salesOrder",
        name: "Sales Order",
        prefix: "SO-",
        companyId: company.companyId
      })
      .execute();
    await trx
      .insertInto("quote")
      .values({
        id: quoteId,
        quoteId: "Q-1",
        customerId: company.customerId,
        status: "Sent",
        currencyCode: "USD",
        exchangeRate: 1,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("quotePayment")
      .values({ id: quoteId, companyId: company.companyId })
      .execute();
    await trx
      .insertInto("quoteShipment")
      .values({ id: quoteId, companyId: company.companyId })
      .execute();
    await trx
      .insertInto("quoteLine")
      .values({
        id: quoteLineId,
        quoteId,
        itemId: company.partId,
        itemType: "Part",
        description: "Bracket",
        methodType: "Pull from Inventory",
        unitOfMeasureCode: "EA",
        quantity: [4],
        ...tax,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("quoteLinePrice")
      .values({
        quoteId,
        quoteLineId,
        quantity: 4,
        unitPrice: 25,
        leadTime: 0,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
  });

  const { convertedId } = unwrap(
    await invokePosting(
      company.service,
      "convert",
      {
        type: "quoteToSalesOrder",
        id: quoteId,
        selectedLines: { [quoteLineId]: { quantity: 4 } }
      },
      convertDocument
    )
  );
  return convertedId!;
}

test("a quote with no location converts to an order at the first location", async ({
  company,
  db
}) => {
  const convertedId = await convertQuote(company);
  const order = await db
    .selectFrom("salesOrder")
    .select("locationId")
    .where("id", "=", convertedId)
    .executeTakeFirstOrThrow();
  const lines = await db
    .selectFrom("salesOrderLine")
    .select("locationId")
    .where("salesOrderId", "=", convertedId)
    .execute();
  const shipment = await db
    .selectFrom("salesOrderShipment")
    .select("locationId")
    .where("id", "=", convertedId)
    .executeTakeFirstOrThrow();

  expect(order.locationId).toBe(company.locationId);
  expect(lines.map((line) => line.locationId)).toEqual([company.locationId]);
  expect(shipment.locationId).toBe(company.locationId);
});

test("a quote line with no default bin converts to the bin that holds its stock", async ({
  company,
  db
}) => {
  const shelf = `${company.prefix}-shelf`;
  await seed(company, async (trx) => {
    await trx
      .insertInto("storageUnit")
      .values({
        id: shelf,
        name: "Shelf",
        locationId: company.locationId,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("itemLedger")
      .values({
        entryType: "Positive Adjmt.",
        itemId: company.partId,
        locationId: company.locationId,
        storageUnitId: shelf,
        quantity: 10,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
  });

  const convertedId = await convertQuote(company);

  const lines = await db
    .selectFrom("salesOrderLine")
    .select("storageUnitId")
    .where("salesOrderId", "=", convertedId)
    .execute();
  expect(lines).toEqual([{ storageUnitId: shelf }]);
});

test("a converted line keeps its tax code and takes the code's rate on the new document's date", async ({
  company,
  db
}) => {
  // 17.5% until yesterday, 20% from today: the quote was rated at 17.5%.
  const yesterday = parseDate(company.today).subtract({ days: 1 }).toString();
  const taxCodeId = `${company.prefix}-vat`;
  await seed(company, async (trx) => {
    await trx
      .insertInto("taxCode")
      .values({
        id: taxCodeId,
        name: "VAT",
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("taxCodeComponent")
      .values([
        {
          taxCodeId,
          name: "VAT 17.5",
          taxPercent: 0.175,
          expirationDate: yesterday,
          sequence: 1,
          companyId: company.companyId,
          createdBy: USER
        },
        {
          taxCodeId,
          name: "VAT 20",
          taxPercent: 0.2,
          effectiveDate: company.today,
          sequence: 1,
          companyId: company.companyId,
          createdBy: USER
        }
      ])
      .execute();
  });

  const convertedId = await convertQuote(company, {
    taxCodeId,
    taxPercent: 0.175
  });

  const lines = await db
    .selectFrom("salesOrderLine")
    .select(["taxCodeId", "taxPercent"])
    .where("salesOrderId", "=", convertedId)
    .execute();
  expect(
    lines.map((line) => [line.taxCodeId, Number(line.taxPercent)])
  ).toEqual([[taxCodeId, 0.2]]);
});
