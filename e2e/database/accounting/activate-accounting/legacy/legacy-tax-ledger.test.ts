// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The enable writes the tax ledger of each legacy invoice beside its journal,
// as the posting writes it (.ai/specs/2026-10-16-multi-jurisdiction-tax.md,
// "The tax subledger"): the same rows, now on the rebuilt journal.

import { activateAccounting } from "~/modules/accounting/accounting.service";
import {
  postPurchaseInvoice,
  postSalesInvoice
} from "~/modules/invoicing/invoicing.service";
import { invokePosting } from "~/modules/shared/shared.service";
import {
  deleteJournals,
  type UnbookedCompany,
  createUnbookedCompany
} from "../../../../helpers/accounting-activation";
import { USER, unwrap, seed } from "../../../../helpers/company";
import { handlesOf } from "../../../../helpers/handles";
import { expect, test } from "../../../../helpers/test";

async function taxCode(
  company: UnbookedCompany,
  key: string,
  components: Array<{
    name: string;
    taxPercent: number;
    recoverablePercent?: number;
    taxReceivedAccountId?: string;
  }>
): Promise<string> {
  const id = `${company.prefix}-tax-${key}`;
  await company.db
    .insertInto("taxCode")
    .values({ id, name: id, companyId: company.companyId, createdBy: USER })
    .execute();
  await company.db
    .insertInto("taxCodeComponent")
    .values(
      components.map((c, index) => ({
        id: `${id}-${index}`,
        taxCodeId: id,
        name: c.name,
        taxPercent: c.taxPercent,
        recoverablePercent: c.recoverablePercent ?? 0,
        taxReceivedAccountId: c.taxReceivedAccountId ?? null,
        sequence: index + 1,
        companyId: company.companyId,
        createdBy: USER
      }))
    )
    .execute();
  return id;
}

async function ledgerOf(company: UnbookedCompany) {
  return company.db
    .selectFrom("taxLedger")
    .innerJoin("journal", (join) =>
      join
        .onRef("journal.id", "=", "taxLedger.journalId")
        .onRef("journal.companyId", "=", "taxLedger.companyId")
    )
    .select([
      "taxLedger.documentId",
      "taxLedger.componentName",
      "taxLedger.taxableAmount",
      "taxLedger.taxAmount",
      "taxLedger.recoverableAmount",
      "taxLedger.documentTaxAmount",
      "journal.sourceType"
    ])
    .where("taxLedger.companyId", "=", company.companyId)
    .orderBy("taxLedger.documentId")
    .orderBy("taxLedger.componentName")
    .execute();
}

async function taxLines(company: UnbookedCompany) {
  return company.db
    .selectFrom("journalLine")
    .select(["accountId", "amount", "description"])
    .where("companyId", "=", company.companyId)
    .where("description", "in", ["Tax Received", "Tax Paid"])
    .orderBy("description")
    .orderBy("amount")
    .execute();
}

test("enabling accounting writes the tax ledger of legacy invoices beside their rebuilt journals", async ({
  db
}) => {
  const company = await createUnbookedCompany(db);
  await db
    .updateTable("accountDefault")
    .set({
      taxReceivedAccount: company.account("grni"),
      taxPaidAccount: company.account("filler")
    })
    .where("companyId", "=", company.companyId)
    .execute();
  const salesCode = await taxCode(company, "austin", [
    { name: "TX State", taxPercent: 0.0625 },
    {
      name: "City of Austin",
      taxPercent: 0.02,
      taxReceivedAccountId: company.account("deferred-revenue")
    }
  ]);
  const purchaseCode = await taxCode(company, "uk20", [
    { name: "VAT", taxPercent: 0.2, recoverablePercent: 1 }
  ]);

  const salesInvoiceId = `${company.prefix}-taxed-sale`;
  const purchaseInvoiceId = `${company.prefix}-taxed-bill`;
  await seed({ db }, async (trx) => {
    await trx
      .insertInto("salesInvoice")
      .values({
        id: salesInvoiceId,
        invoiceId: "INV-TAX",
        customerId: company.customerId,
        currencyCode: "USD",
        exchangeRate: 1,
        status: "Draft",
        postingDate: company.today,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("salesInvoiceShipment")
      .values({
        id: salesInvoiceId,
        shippingCost: 0,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("salesInvoiceLine")
      .values({
        invoiceId: salesInvoiceId,
        invoiceLineType: "Service",
        itemId: company.serviceId,
        quantity: 1,
        unitPrice: 1000,
        taxPercent: 0.0825,
        taxCodeId: salesCode,
        exchangeRate: 1,
        unitOfMeasureCode: "EA",
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();

    const interaction = await trx
      .insertInto("supplierInteraction")
      .values({ supplierId: company.supplierId, companyId: company.companyId })
      .returning("id")
      .executeTakeFirstOrThrow();
    await trx
      .insertInto("purchaseInvoice")
      .values({
        id: purchaseInvoiceId,
        invoiceId: "PI-VAT",
        supplierId: company.supplierId,
        supplierInteractionId: interaction.id,
        currencyCode: "USD",
        exchangeRate: 1,
        status: "Draft",
        postingDate: company.today,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("purchaseInvoiceDelivery")
      .values({ id: purchaseInvoiceId, companyId: company.companyId })
      .execute();
    await trx
      .insertInto("purchaseInvoiceLine")
      .values({
        invoiceId: purchaseInvoiceId,
        invoiceLineType: "G/L Account",
        accountId: company.account("travel"),
        quantity: 1,
        supplierUnitPrice: 500,
        supplierTaxAmount: 100,
        taxPercent: 0.2,
        taxCodeId: purchaseCode,
        exchangeRate: 1,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
  });
  unwrap(
    await invokePosting(
      handlesOf(company.ctx),
      "post-sales-invoice",
      { type: "post", invoiceId: salesInvoiceId },
      postSalesInvoice
    )
  );
  unwrap(
    await invokePosting(
      handlesOf(company.ctx),
      "post-purchase-invoice",
      { type: "post", invoiceId: purchaseInvoiceId },
      postPurchaseInvoice
    )
  );

  const posted = await ledgerOf(company);
  const postedTaxLines = await taxLines(company);
  expect(
    posted.map((row) => [row.componentName, Number(row.taxAmount)])
  ).toEqual([
    ["VAT", 100],
    ["City of Austin", 20],
    ["TX State", 62.5]
  ]);

  // Gone, as the reset left them.
  await deleteJournals(company, ["Sales Invoice", "Purchase Invoice"]);
  expect(await ledgerOf(company)).toEqual([]);

  await db
    .updateTable("accountDefault")
    .set({ scrapAccount: company.account("scrap") })
    .where("companyId", "=", company.companyId)
    .execute();
  unwrap(
    await invokePosting(
      handlesOf(company.ctx),
      "activate-accounting",
      { cutoverDate: company.cutoverDate, confirmation: company.companyName },
      activateAccounting
    )
  );

  expect(await ledgerOf(company)).toEqual(posted);
  expect(await taxLines(company)).toEqual(postedTaxLines);
});
