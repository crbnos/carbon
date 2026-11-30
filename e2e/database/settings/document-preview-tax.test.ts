// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The document preview reads tax codes and registrations as the service role:
// whoever edits settings sees their own company's, and no one else's.
import { seed } from "@e2e/helpers/company";
import { fixtureDatabase } from "@e2e/helpers/database";
import {
  type InvoicedCompany,
  createInvoicedCompany
} from "@e2e/helpers/payment";
import { expect, test } from "@e2e/helpers/test";
import { sql } from "kysely";
import { buildPreviewProps } from "~/modules/settings/settings.service";

/** The company's own code (4% + 2%) and tax registration. */
async function taxSetup(f: InvoicedCompany, clause: string) {
  const id = `${f.companyId}-code`;
  await seed(f, async (trx) => {
    await trx
      .insertInto("taxCode")
      .values(
        [id, `${id}-unused`].map((codeId) => ({
          id: codeId,
          name: codeId,
          calculationType: "Normal" as const,
          invoiceMessage: clause,
          companyId: f.companyId,
          createdBy: "system"
        }))
      )
      .execute();
    await trx
      .insertInto("taxCodeComponent")
      .values(
        [
          { name: "State Tax", taxPercent: 0.04 },
          { name: "City Tax", taxPercent: 0.02 }
        ].map((component, index) => ({
          ...component,
          taxCodeId: id,
          sequence: index + 1,
          companyId: f.companyId,
          createdBy: "system"
        }))
      )
      .execute();
    await trx
      .insertInto("taxRegistration")
      .values({
        countryCode: "US",
        registrationNumber: `${f.companyId}-registration`,
        companyId: f.companyId,
        createdBy: "system"
      })
      .execute();
    await trx
      .updateTable("company")
      .set({ countryCode: "US" })
      .where("id", "=", f.companyId)
      .execute();
  });
  return id;
}

test("a previewed document shows its own company's tax, clauses and seller tax ID", async ({
  client,
  db
}) => {
  const otherCompany = await createInvoicedCompany(db);
  const company = await createInvoicedCompany(db);
  const own = await taxSetup(company, "Our clause");
  const foreign = await taxSetup(otherCompany, "Their clause");
  const salesOrderId = crypto.randomUUID();
  const quoteId = crypto.randomUUID();
  const itemId = `${company.companyId}-part`;
  await fixtureDatabase(db)
    .transaction()
    .execute(async (trx) => {
      // Lines that name another company's code, which no write would save.
      await sql`SET LOCAL session_replication_role = replica`.execute(trx);
      await trx
        .updateTable("salesInvoice")
        .set({ status: "Draft", dateIssued: "2026-06-01" })
        .where("id", "=", company.invoiceId)
        .execute();
      await trx
        .updateTable("salesInvoiceLine")
        .set({ taxCodeId: own, taxPercent: 0.06 })
        .where("invoiceId", "=", company.invoiceId)
        .execute();
      await trx
        .insertInto("salesInvoiceLine")
        .values({
          invoiceId: company.invoiceId,
          invoiceLineType: "Comment",
          unitOfMeasureCode: "EA",
          taxCodeId: foreign,
          companyId: company.companyId,
          createdBy: "system"
        })
        .execute();
      await trx
        .insertInto("item")
        .values({
          id: itemId,
          readableId: itemId,
          name: "Part",
          type: "Part",
          itemTrackingType: "Inventory",
          replenishmentSystem: "Buy",
          companyId: company.companyId,
          createdBy: "system"
        })
        .execute();
      const document = {
        customerId: company.customerId,
        currencyCode: "EUR",
        companyId: company.companyId,
        createdBy: "system"
      };
      await trx
        .insertInto("salesOrder")
        .values({
          ...document,
          id: salesOrderId,
          salesOrderId,
          orderDate: "2026-06-01"
        })
        .execute();
      await trx
        .insertInto("salesOrderLine")
        .values(
          [own, foreign].map((taxCodeId) => ({
            salesOrderId,
            salesOrderLineType: "Part" as const,
            itemId,
            unitOfMeasureCode: "EA",
            taxCodeId,
            companyId: company.companyId,
            createdBy: "system"
          }))
        )
        .execute();
      await trx
        .insertInto("quote")
        .values({ ...document, id: quoteId, quoteId })
        .execute();
      await trx
        .insertInto("quoteLine")
        .values(
          [own, foreign].map((taxCodeId) => ({
            quoteId,
            taxCodeId,
            description: "Line",
            itemId,
            methodType: "Pull from Inventory" as const,
            companyId: company.companyId,
            createdBy: "system"
          }))
        )
        .execute();
    });
  const preview = (type: string, id: string) =>
    buildPreviewProps(client, company.companyId, type, id, "en-US");

  const invoice = await preview("salesInvoice", company.invoiceId);
  // 100 of base at 1.1 is 110 EUR.
  expect(invoice?.taxSummary).toEqual([
    expect.objectContaining({ name: "City Tax", rate: 0.02, tax: 2.2 }),
    expect.objectContaining({ name: "State Tax", rate: 0.04, tax: 4.4 })
  ]);
  expect(invoice?.invoiceMessages).toEqual(["Our clause"]);
  expect(invoice?.sellerRegistration).toBe(`${company.companyId}-registration`);

  for (const [type, id] of [
    ["salesOrder", salesOrderId],
    ["quote", quoteId]
  ] as const) {
    const props = await preview(type, id);
    expect(props?.taxCodes).toMatchObject([
      {
        id: own,
        invoiceMessage: "Our clause",
        taxCodeComponent: expect.arrayContaining([
          expect.objectContaining({ name: "State Tax", taxPercent: 0.04 }),
          expect.objectContaining({ name: "City Tax", taxPercent: 0.02 })
        ])
      }
    ]);
    expect(props?.taxDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  }
});
