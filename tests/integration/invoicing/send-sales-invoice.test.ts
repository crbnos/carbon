// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Sending a posted sales invoice that goes by email queues the email job to
// the invoice's contact. When the queue refuses, or the invoice could not go
// out, the person is told. The Stripe route and a chosen contact are in
// invoice-post-operations.test.ts.

import { type Company, seedBatch, withEmail } from "@tests/helpers/company";
import { postServiceInvoice } from "@tests/helpers/documents";
import {
  receivedEvents,
  refusingEvents
} from "@tests/helpers/inngest-receiver";
import { expect, test } from "@tests/helpers/test";
import { sendSalesInvoice } from "~/modules/invoicing/invoicing.server";

const INVOICING = { invoicing: "all" } as const;

/** The invoice emails queued for the invoice. */
const emailsOf = (company: Company, invoiceId: string) =>
  receivedEvents({ companyId: company.companyId, invoiceId }).filter(
    (event) => event.name === "carbon/sales-invoice.email"
  );

/** Gives the invoice a contact of its customer, with an email. */
async function withInvoiceContact(company: Company, invoiceId: string) {
  const customerContactId = `${company.prefix}-invoice-contact`;
  await seedBatch(company, async (trx) => {
    const contact = await trx
      .insertInto("contact")
      .values({
        email: "ap@buyer.com",
        firstName: "Ada",
        lastName: "Payable",
        isCustomer: true,
        companyId: company.companyId
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    await trx
      .insertInto("customerContact")
      .values({
        id: customerContactId,
        customerId: company.customerId,
        contactId: contact.id,
        companyId: company.companyId
      })
      .execute();
    await trx
      .updateTable("salesInvoice")
      .set({ invoiceCustomerContactId: customerContactId })
      .where("id", "=", invoiceId)
      .where("companyId", "=", company.companyId)
      .execute();
  });
  return customerContactId;
}

test("a posted invoice not yet sent is queued to email its contact again", async ({
  as,
  company
}) => {
  await withEmail(company);
  const invoiceId = await postServiceInvoice(company);
  const customerContactId = await withInvoiceContact(company, invoiceId);

  const result = await sendSalesInvoice(as.employee(INVOICING), { invoiceId });

  expect(result).toBeOk({ invoiceId });
  expect(emailsOf(company, invoiceId).map(({ data }) => data)).toEqual([
    expect.objectContaining({ invoiceId, customerContactId, cc: null })
  ]);
});

// Without Email the job would send nothing, and Send would read as done.
test("an invoice is not sent again by a company with no Email set up", async ({
  as,
  company
}) => {
  const invoiceId = await postServiceInvoice(company);
  await withInvoiceContact(company, invoiceId);

  const result = await sendSalesInvoice(as.employee(INVOICING), { invoiceId });

  expect(result).toBeRefused({
    category: "rule",
    message:
      "Email isn't set up for this company, so this can't be emailed. Send it without email, or set up Email in Settings → Integrations."
  });
  expect(emailsOf(company, invoiceId)).toEqual([]);
});

test("a send the queue refuses is refused", async ({ as, company }) => {
  await withEmail(company);
  const invoiceId = await postServiceInvoice(company);
  await withInvoiceContact(company, invoiceId);

  const result = await refusingEvents({ companyId: company.companyId }, () =>
    sendSalesInvoice(as.employee(INVOICING), { invoiceId })
  );

  expect(result).toBeRefused({
    category: "internal",
    message: "Failed to send email"
  });
  expect(emailsOf(company, invoiceId)).toEqual([]);
});
