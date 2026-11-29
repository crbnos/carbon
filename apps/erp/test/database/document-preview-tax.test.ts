// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The document preview reads tax codes and registrations as the service role:
// whoever edits settings sees their own company's, and no one else's.
import { sql } from "kysely";
import { expect } from "vitest";
import { buildPreviewProps } from "~/modules/settings/settings.service";
import { postgrestTest } from "./fixtures/local-supabase";
import { paymentFixture } from "./fixtures/payment";

type Fixture = Awaited<ReturnType<typeof paymentFixture>>;

/** The company's own code (4% + 2%) and tax registration. */
async function taxSetup(f: Fixture, clause: string) {
  const id = `${f.companyId}-code`;
  await f.db.transaction().execute(async (trx) => {
    await sql`SET LOCAL "app.sync_in_progress" = 'true'`.execute(trx);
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

postgrestTest(
  "a previewed document shows its own company's tax, clauses and seller tax ID",
  async (client) => {
    const f = await paymentFixture();
    const other = await paymentFixture();
    try {
      const own = await taxSetup(f, "Our clause");
      const foreign = await taxSetup(other, "Their clause");
      const salesOrderId = crypto.randomUUID();
      const quoteId = crypto.randomUUID();
      const itemId = `${f.companyId}-part`;
      await f.db.transaction().execute(async (trx) => {
        // Lines that name another company's code, which no write would save.
        await sql`SET LOCAL session_replication_role = replica`.execute(trx);
        await trx
          .updateTable("salesInvoice")
          .set({ status: "Draft", dateIssued: "2026-06-01" })
          .where("id", "=", f.invoiceId)
          .execute();
        await trx
          .updateTable("salesInvoiceLine")
          .set({ taxCodeId: own, taxPercent: 0.06 })
          .where("invoiceId", "=", f.invoiceId)
          .execute();
        await trx
          .insertInto("salesInvoiceLine")
          .values({
            invoiceId: f.invoiceId,
            invoiceLineType: "Comment",
            unitOfMeasureCode: "EA",
            taxCodeId: foreign,
            companyId: f.companyId,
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
            companyId: f.companyId,
            createdBy: "system"
          })
          .execute();
        const document = {
          customerId: f.customerId,
          currencyCode: "EUR",
          companyId: f.companyId,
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
              companyId: f.companyId,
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
              companyId: f.companyId,
              createdBy: "system"
            }))
          )
          .execute();
      });
      const preview = (type: string, id: string) =>
        buildPreviewProps(client, f.companyId, type, id, "en-US");

      const invoice = await preview("salesInvoice", f.invoiceId);
      // 100 of base at 1.1 is 110 EUR.
      expect(invoice?.taxSummary).toEqual([
        expect.objectContaining({ name: "City Tax", rate: 0.02, tax: 2.2 }),
        expect.objectContaining({ name: "State Tax", rate: 0.04, tax: 4.4 })
      ]);
      expect(invoice?.invoiceMessages).toEqual(["Our clause"]);
      expect(invoice?.sellerRegistration).toBe(`${f.companyId}-registration`);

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
    } finally {
      await f.cleanup();
      await other.cleanup();
    }
  }
);
