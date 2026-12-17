// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Sending a posted sales invoice that goes by email queues the email job to
// the invoice's contact. When the queue refuses, or the invoice could not go
// out, the person is told. The Stripe route and a chosen contact are in
// invoice-post-operations.test.ts.

import { queueSend } from "@carbon/database/document-send";
import { salesInvoiceDocument } from "@carbon/database/invoice-automation";
import { datetime } from "@carbon/utils/datetime";
import { type Company, seedBatch, withEmail } from "@tests/helpers/company";
import { postServiceInvoice } from "@tests/helpers/documents";
import {
  receivedEvents,
  refusingEvents
} from "@tests/helpers/inngest-receiver";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import { sendSalesInvoice } from "~/modules/invoicing/invoicing.server";
import {
  SALES_INVOICE_SEND_TIMEOUT_MINUTES,
  salesInvoiceSendInFlightSince
} from "~/modules/invoicing/invoicing.utils";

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

// A second send while one runs would overwrite how the invoice is being sent.
// Past the timeout the first send counts as failed, and Send works again.
test("a send while another may still be running is refused, and one after it timed out is queued", async ({
  as,
  client,
  company
}) => {
  await withEmail(company);
  const invoiceId = await postServiceInvoice(company);
  await withInvoiceContact(company, invoiceId);
  const queuedMinutesAgo = (minutes: number) =>
    seedBatch(company, (trx) =>
      trx
        .updateTable("salesInvoice")
        .set({
          sendQueuedAt: sql`now() - make_interval(mins => ${minutes})`,
          sendVia: "Email"
        })
        .where("id", "=", invoiceId)
        .where("companyId", "=", company.companyId)
        .execute()
    );

  await queuedMinutesAgo(1);
  expect(
    await sendSalesInvoice(as.employee(INVOICING), { invoiceId })
  ).toBeRefused({
    category: "rule",
    message: "This invoice is already being sent"
  });
  // The queue refuses it too, so two callers cannot both get past the read.
  const queuedAt = datetime.timestamp();
  const queued = await queueSend(
    client,
    salesInvoiceDocument({ companyId: company.companyId, invoiceId }),
    {
      queuedAt,
      sendVia: "Email",
      inFlightSince: salesInvoiceSendInFlightSince(queuedAt)
    }
  );
  expect(queued).toMatchObject({ error: null, count: 0 });
  expect(emailsOf(company, invoiceId)).toEqual([]);

  await queuedMinutesAgo(16);
  expect(await sendSalesInvoice(as.employee(INVOICING), { invoiceId })).toBeOk({
    invoiceId
  });
  expect(emailsOf(company, invoiceId)).toHaveLength(1);
});

// The salesInvoices view states the timeout in SQL: it must agree with the
// constant the badge and Send read, or the list and the invoice disagree.
test("the invoice list counts a send for review once the badge reads Not sent", async ({
  client,
  company
}) => {
  const invoiceId = await postServiceInvoice(company);
  const needsReviewAfter = async (minutes: number) => {
    await seedBatch(company, (trx) =>
      trx
        .updateTable("salesInvoice")
        .set({
          sendQueuedAt: sql`now() - make_interval(mins => ${minutes})`,
          sendVia: "Email"
        })
        .where("id", "=", invoiceId)
        .where("companyId", "=", company.companyId)
        .execute()
    );
    const row = await client
      .from("salesInvoices")
      .select("needsReview")
      .eq("id", invoiceId)
      .eq("companyId", company.companyId)
      .single();
    return row.data?.needsReview;
  };

  expect(await needsReviewAfter(SALES_INVOICE_SEND_TIMEOUT_MINUTES - 1)).toBe(
    false
  );
  expect(await needsReviewAfter(SALES_INVOICE_SEND_TIMEOUT_MINUTES + 1)).toBe(
    true
  );
});
