// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Sales and purchase invoices of a company whose optional account defaults
// are empty (.ai/specs/implemented/2026-10-08-accounting-cutover.md section
// 1): a default with no fallback becomes a stand-in line before the cutover,
// a default with a fallback uses it in both states, and a default a schedule
// row needs refuses the posting in both states.

import { MissingAccountDefaultError } from "@carbon/database/journal-posting-status";
import {
  expectPostedJournals,
  expectProvisionalJournals,
  type Company,
  journalLinesOf,
  newJournals,
  stampCutover,
  USER,
  unwrap,
  seedBatch
} from "@tests/helpers/company";
import { postSuppliesInvoice } from "@tests/helpers/documents";
import { handlesOf } from "@tests/helpers/handles";
import { expect, test } from "@tests/helpers/test";
import { postSalesInvoice } from "~/modules/invoicing/invoicing.service";
import { invokePosting } from "~/modules/shared/shared.service";

/** A Draft service invoice to the fixture's customer for 100, with shipping
 *  and an optional service period. */
async function draftSalesInvoice(
  company: Company,
  key: string,
  options: {
    shippingCost?: number;
    servicePeriod?: { start: string; end: string };
  } = {}
): Promise<string> {
  const invoiceId = `${company.prefix}-sales-invoice-${key}`;
  await seedBatch(company, async (trx) => {
    await trx
      .insertInto("salesInvoice")
      .values({
        id: invoiceId,
        invoiceId: `INV-${key}`,
        customerId: company.customerId,
        currencyCode: "USD",
        exchangeRate: 1,
        status: "Draft",
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("salesInvoiceShipment")
      .values({
        id: invoiceId,
        shippingCost: options.shippingCost ?? 0,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("salesInvoiceLine")
      .values({
        invoiceId,
        invoiceLineType: "Service",
        itemId: company.serviceId,
        quantity: 1,
        unitPrice: 100,
        exchangeRate: 1,
        unitOfMeasureCode: "EA",
        serviceStartDate: options.servicePeriod?.start ?? null,
        serviceEndDate: options.servicePeriod?.end ?? null,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
  });
  return invoiceId;
}

/** Makes the fixture's customer and supplier trade with a second company of
 *  the group. */
async function makeIntercompany(f: Company) {
  const partnerId = `${f.prefix}-partner`;
  await seedBatch(f, async (trx) => {
    const company = await trx
      .selectFrom("company")
      .select("companyGroupId")
      .where("id", "=", f.companyId)
      .executeTakeFirstOrThrow();
    await trx
      .insertInto("company")
      .values({
        id: partnerId,
        name: partnerId,
        companyGroupId: company.companyGroupId,
        baseCurrencyCode: "USD"
      })
      .execute();
    await trx
      .updateTable("customer")
      .set({ intercompanyCompanyId: partnerId })
      .where("id", "=", f.customerId)
      .execute();
    await trx
      .updateTable("supplier")
      .set({ intercompanyCompanyId: partnerId })
      .where("id", "=", f.supplierId)
      .execute();
  });
}

test("a sales invoice posts an empty shipping revenue default as a stand-in line on retained earnings before the cutover", async ({
  company
}) => {
  const invoiceId = await draftSalesInvoice(company, "1", { shippingCost: 10 });
  const journals = await newJournals(company, async () =>
    unwrap(
      await invokePosting(
        handlesOf(company.ctx),
        "post-sales-invoice",
        { type: "post", invoiceId },
        postSalesInvoice
      )
    )
  );
  await expectProvisionalJournals(company, journals, "Sales Invoice");

  const lines = await journalLinesOf(company, journals);
  // The placeholder the builders checked the class of is never stored.
  expect(lines.some((line) => line.accountId?.startsWith("stand-in:"))).toBe(
    false
  );
  expect(lines.filter((line) => line.accountDefaultRole !== null)).toEqual([
    expect.objectContaining({
      accountId: company.account("retained-earnings"),
      accountDefaultRole: "salesShippingRevenueAccount",
      amount: 10
    })
  ]);
});

test("an intercompany invoice with no intercompany default posts to receivables and payables in both states, with no stand-in", async ({
  company
}) => {
  await makeIntercompany(company);

  const sales = await draftSalesInvoice(company, "1");
  const provisional = await newJournals(company, async () =>
    unwrap(
      await invokePosting(
        handlesOf(company.ctx),
        "post-sales-invoice",
        { type: "post", invoiceId: sales },
        postSalesInvoice
      )
    )
  );
  const purchase = await newJournals(company, () =>
    postSuppliesInvoice(company)
  );
  await expectProvisionalJournals(company, provisional, "Sales Invoice");
  await expectProvisionalJournals(company, purchase, "Purchase Invoice");
  const provisionalLines = await journalLinesOf(company, [
    ...provisional,
    ...purchase
  ]);
  expect(
    provisionalLines.filter((line) => line.accountDefaultRole !== null)
  ).toEqual([]);
  expect(provisionalLines.map((line) => line.accountId)).toEqual(
    expect.arrayContaining([
      company.account("receivables"),
      company.account("payables")
    ])
  );

  const periodId = await stampCutover(company);
  const later = await draftSalesInvoice(company, "2");
  const posted = await newJournals(company, async () =>
    unwrap(
      await invokePosting(
        handlesOf(company.ctx),
        "post-sales-invoice",
        { type: "post", invoiceId: later },
        postSalesInvoice
      )
    )
  );
  await expectPostedJournals(company, posted, "Sales Invoice", periodId);
  expect(
    (await journalLinesOf(company, posted)).map((l) => l.accountId)
  ).toContain(company.account("receivables"));
});

test("a service invoice with dates refuses an empty deferred revenue default before the cutover, since its schedule rows name the account", async ({
  company,
  db
}) => {
  const invoiceId = await draftSalesInvoice(company, "1", {
    servicePeriod: { start: company.cutoverDate, end: company.periodEnd }
  });
  const journals = await newJournals(company, async () => {
    const result = await invokePosting(
      handlesOf(company.ctx),
      "post-sales-invoice",
      {
        type: "post",
        invoiceId
      },
      postSalesInvoice
    );
    expect(result.error).toMatchObject({
      status: 400,
      message: new MissingAccountDefaultError("deferredRevenueAccount").message
    });
  });
  expect(journals).toEqual([]);
  const schedule = await db
    .selectFrom("revenueRecognitionSchedule")
    .select("id")
    .where("companyId", "=", company.companyId)
    .execute();
  expect(schedule).toEqual([]);
});
