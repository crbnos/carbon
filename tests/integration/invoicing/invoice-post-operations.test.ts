// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The post operations around the posting bodies: the claim a post takes on
// the invoice, what a failed post gives back, and a failure after the post.
//
import { createServiceContext } from "@carbon/api/service-fn.server";
import type { Database } from "@carbon/database";
import { MissingAccountDefaultError } from "@carbon/database/journal-posting-status";
import { createClient } from "@supabase/supabase-js";
import {
  type Company,
  seed,
  seedBatch,
  USER,
  withEmail
} from "@tests/helpers/company";
import {
  payInvoice,
  postServiceInvoice,
  postSuppliesInvoice
} from "@tests/helpers/documents";
import {
  receivedEvents,
  refusingEvents
} from "@tests/helpers/inngest-receiver";
import { createReimbursement } from "@tests/helpers/reimbursement";
import { getTestServiceRoleClient, localEnv } from "@tests/helpers/supabase";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import { postReimbursementTransaction } from "~/modules/accounting/accounting.service";
import {
  payReimbursement,
  postPurchaseInvoice,
  postSalesInvoice,
  sendSalesInvoice,
  updatePurchaseInvoice,
  voidPurchaseInvoice,
  voidSalesInvoice
} from "~/modules/invoicing/invoicing.server";
import {
  PURCHASE_INVOICE_SETTLED_VOID_ERROR,
  SALES_INVOICE_SETTLED_VOID_ERROR,
  sendPostedSalesInvoice
} from "~/modules/invoicing/invoicing.service";
import {
  SALES_INVOICE_SEND_TIMEOUT_MINUTES,
  salesInvoiceSendState
} from "~/modules/invoicing/invoicing.utils";

const client = getTestServiceRoleClient();

/** The service role, with the posted PDF's upload answered here: the test
 *  stack runs no storage, and a send follows only a filed PDF. */
const filingClient = (() => {
  const env = localEnv();
  return createClient<Database>(
    `http://127.0.0.1:${env.PORT_API}`,
    env.SUPABASE_SERVICE_ROLE_KEY!,
    {
      auth: { autoRefreshToken: false, persistSession: false },
      global: {
        fetch: async (input, init) => {
          const { pathname } = new URL(
            input instanceof Request ? input.url : String(input)
          );
          return pathname.startsWith("/storage/v1/object/")
            ? Response.json({ Id: "1", Key: pathname })
            : fetch(input, init);
        }
      }
    }
  );
})();

/** The operation's context, as the system on behalf of the test user. */
function contextOf(
  f: Pick<Company, "db" | "companyId" | "groupId">,
  system = client
) {
  return createServiceContext({
    actor: { type: "system", onBehalfOf: USER },
    company: { id: f.companyId, groupId: f.groupId },
    caller: client,
    system: () => system,
    pg: () => f.db,
    kv: () => {
      throw new Error("No post operation reads the cache");
    }
  });
}

/** A sales invoice for one service line of 100, in `status`. */
async function salesInvoice(
  company: Company,
  key: string,
  options: {
    status?: "Draft" | "Pending";
    servicePeriod?: { start: string; end: string };
  } = {}
) {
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
        status: options.status ?? "Draft",
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("salesInvoiceShipment")
      .values({
        id: invoiceId,
        shippingCost: 0,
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

function salesInvoiceRow(company: Company, invoiceId: string) {
  return company.db
    .selectFrom("salesInvoice")
    .select([
      "status",
      "postingDate",
      "sendError",
      "sentAt",
      "sendQueuedAt",
      "sendVia"
    ])
    .where("id", "=", invoiceId)
    .executeTakeFirstOrThrow();
}

/** A purchase invoice with one G/L Account line of 60 on `accountId`. */
async function purchaseInvoice(
  company: Company,
  key: string,
  accountId: string,
  status: "Draft" | "Open" = "Draft"
) {
  const invoiceId = `${company.prefix}-purchase-invoice-${key}`;
  await seedBatch(company, async (trx) => {
    const interaction = await trx
      .insertInto("supplierInteraction")
      .values({ supplierId: company.supplierId, companyId: company.companyId })
      .returning("id")
      .executeTakeFirstOrThrow();
    await trx
      .insertInto("purchaseInvoice")
      .values({
        id: invoiceId,
        invoiceId: `PI-${key}`,
        supplierId: company.supplierId,
        supplierInteractionId: interaction.id,
        currencyCode: "USD",
        exchangeRate: 1,
        status,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("purchaseInvoiceDelivery")
      .values({ id: invoiceId, companyId: company.companyId })
      .execute();
    await trx
      .insertInto("purchaseInvoiceLine")
      .values({
        invoiceId,
        invoiceLineType: "G/L Account",
        accountId,
        quantity: 1,
        supplierUnitPrice: 60,
        exchangeRate: 1,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
  });
  return invoiceId;
}

async function purchaseInvoiceStatus(company: Company, invoiceId: string) {
  const row = await company.db
    .selectFrom("purchaseInvoice")
    .select("status")
    .where("id", "=", invoiceId)
    .executeTakeFirstOrThrow();
  return row.status;
}

test("a sales invoice whose post fails goes back to Draft with the posting's refusal", async ({
  client,
  company
}) => {
  // Its schedule rows need the deferred revenue default, which is empty.
  const invoiceId = await salesInvoice(company, "1", {
    servicePeriod: { start: company.cutoverDate, end: company.periodEnd }
  });

  const result = await postSalesInvoice(contextOf(company), { invoiceId });

  expect(result).toBeRefused({
    message: new MissingAccountDefaultError("deferredRevenueAccount").message
  });
  expect((await salesInvoiceRow(company, invoiceId)).status).toBe("Draft");
});

test("a sales invoice that is no longer a Draft is refused and left as it is", async ({
  client,
  company
}) => {
  // Pending is another post's claim: posting it again could post twice.
  const invoiceId = await salesInvoice(company, "1", { status: "Pending" });

  const result = await postSalesInvoice(contextOf(company), { invoiceId });

  expect(result).toBeRefused({ category: "conflict" });
  expect(await salesInvoiceRow(company, invoiceId)).toMatchObject({
    status: "Pending",
    postingDate: null
  });
});

test("an Email post whose contact has no email is refused before anything posts", async ({
  client,
  company
}) => {
  await withEmail(company);
  const invoiceId = await salesInvoice(company, "1");
  // A real contact of the invoice's customer, saved with a name only.
  const customerContactId = `${company.prefix}-contact-no-email`;
  await seedBatch(company, async (trx) => {
    const contact = await trx
      .insertInto("contact")
      .values({
        firstName: "No",
        lastName: "Email",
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
  });

  const result = await postSalesInvoice(contextOf(company), {
    invoiceId,
    notification: "Email",
    customerContact: customerContactId
  });

  expect(result).toBeRefused({ category: "rule" });
  expect(await salesInvoiceRow(company, invoiceId)).toMatchObject({
    status: "Draft",
    postingDate: null,
    sendError: null
  });
});

test("an Email post hands the email job its CC and BCC", async ({
  client,
  company
}) => {
  await withEmail(company);
  const invoiceId = await salesInvoice(company, "1");
  const customerContactId = `${company.prefix}-contact-ap`;
  await seedBatch(company, async (trx) => {
    const contact = await trx
      .insertInto("contact")
      .values({
        firstName: "Accounts",
        lastName: "Payable",
        email: "ap@buyer.test",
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
  });

  const result = await postSalesInvoice(contextOf(company), {
    invoiceId,
    notification: "Email",
    customerContact: customerContactId,
    cc: ["ops@seller.test"],
    bcc: ["ar@seller.test"]
  });

  expect(result).toBeOk({ invoiceId, sentVia: "Email", warning: null });
  // The email job sends it and records who got it, BCC included
  // (automate-invoice.test.ts).
  expect(emailEvents(company, invoiceId).map(({ data }) => data)).toEqual([
    expect.objectContaining({
      customerContactId,
      cc: ["ops@seller.test"],
      bcc: ["ar@seller.test"]
    })
  ]);
});

test("a send that fails after the post keeps the invoice posted, stamps the error and warns", async ({
  client,
  company,
  db
}) => {
  const invoiceId = await salesInvoice(company, "1");
  const posted = await postSalesInvoice(contextOf(company), { invoiceId });
  expect(posted).toBeOk();

  // Post checks the contact before posting, so a send fails after the post
  // only past that: here, when the job runner refuses the email.
  const warning = await refusingEvents({ invoiceId }, () =>
    sendPostedSalesInvoice(contextOf(company), {
      invoiceId,
      notification: "Email",
      customerContact: `${company.prefix}-no-contact`,
      stripeSend: null,
      locale: "en-US"
    })
  );

  expect(warning).toBe("Failed to send email");
  const row = await salesInvoiceRow(company, invoiceId);
  expect(row.status).toBe("Submitted");
  expect(row.postingDate).toBe(company.today);
  expect(row.sendError).toEqual(expect.any(String));
});

/** A contact of the invoice's customer with an email, as a person picks it. */
async function emailableContact(company: Company) {
  const customerContactId = `${company.prefix}-contact-buyer`;
  await seed(company, async (trx) => {
    const contact = await trx
      .insertInto("contact")
      .values({
        email: "buyer@buyer.com",
        firstName: "Bea",
        lastName: "Buyer",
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
  });
  return customerContactId;
}

const emailEvents = (company: Company, invoiceId: string) =>
  receivedEvents({ invoiceId, companyId: company.companyId }).filter(
    (event) => event.name === "carbon/sales-invoice.email"
  );

// "Emailed" means the mail server took it: the post only hands the send on.
test("an Email post queues the send: the invoice reads Sending, not Emailed, and the email job gets the chosen contact, CC and the person's locale", async ({
  client,
  company
}) => {
  await withEmail(company);
  const invoiceId = await salesInvoice(company, "1");
  const customerContact = await emailableContact(company);

  const posted = await postSalesInvoice(contextOf(company, filingClient), {
    invoiceId,
    notification: "Email",
    customerContact,
    cc: ["cc@buyer.com"],
    locale: "de-DE"
  });

  expect(posted.isErr() ? posted.error : null).toBeNull();
  expect(await salesInvoiceRow(company, invoiceId)).toMatchObject({
    status: "Submitted",
    sentAt: null,
    sendError: null,
    sendQueuedAt: expect.anything()
  });
  expect(emailEvents(company, invoiceId).map(({ data }) => data)).toEqual([
    {
      companyId: company.companyId,
      invoiceId,
      customerContactId: customerContact,
      cc: ["cc@buyer.com"],
      // None chosen: the job blind-copies the company's default BCC.
      bcc: null,
      locale: "de-DE",
      senderUserId: USER,
      queuedAt: expect.any(String)
    }
  ]);
});

test("a send the job runner refuses reads Not sent", async ({
  client,
  company
}) => {
  await withEmail(company);
  const invoiceId = await salesInvoice(company, "1");
  const customerContact = await emailableContact(company);

  await refusingEvents({ invoiceId }, () =>
    postSalesInvoice(contextOf(company, filingClient), {
      invoiceId,
      notification: "Email",
      customerContact
    })
  );

  expect(await salesInvoiceRow(company, invoiceId)).toMatchObject({
    status: "Submitted",
    sentAt: null,
    sendError: "Failed to send email",
    sendQueuedAt: null
  });
});

test("a posted invoice never sent is sent to the chosen contact and CC, in the person's locale", async ({
  client,
  company
}) => {
  await withEmail(company);
  const invoiceId = await salesInvoice(company, "1");
  const customerContact = await emailableContact(company);
  const posted = await postSalesInvoice(contextOf(company, filingClient), {
    invoiceId,
    notification: "None"
  });
  expect(posted.isErr() ? posted.error : null).toBeNull();

  const sent = await sendSalesInvoice(contextOf(company, filingClient), {
    invoiceId,
    customerContact,
    cc: ["cc@buyer.com"],
    locale: "fr-FR"
  });

  expect(sent.isErr() ? sent.error : null).toBeNull();
  expect(await salesInvoiceRow(company, invoiceId)).toMatchObject({
    sentAt: null,
    sendError: null,
    sendQueuedAt: expect.anything()
  });
  expect(emailEvents(company, invoiceId).map(({ data }) => data)).toEqual([
    {
      companyId: company.companyId,
      invoiceId,
      customerContactId: customerContact,
      cc: ["cc@buyer.com"],
      // None chosen: the job blind-copies the company's default BCC.
      bcc: null,
      locale: "fr-FR",
      senderUserId: USER,
      queuedAt: expect.any(String)
    }
  ]);
});

test("an invoice already emailed is refused a second send", async ({
  client,
  company
}) => {
  const invoiceId = await salesInvoice(company, "1");
  const customerContact = await emailableContact(company);
  const posted = await postSalesInvoice(contextOf(company, filingClient), {
    invoiceId
  });
  expect(posted.isErr() ? posted.error : null).toBeNull();
  await seed(company, (trx) =>
    trx
      .updateTable("salesInvoice")
      .set({ sentAt: "2026-12-10T08:00:00Z", sentTo: "buyer@buyer.com" })
      .where("id", "=", invoiceId)
      .where("companyId", "=", company.companyId)
      .execute()
  );

  const sent = await sendSalesInvoice(contextOf(company, filingClient), {
    invoiceId,
    customerContact,
    cc: []
  });

  expect(sent.isErr() ? sent.error.category : undefined).toBe("rule");
  expect(emailEvents(company, invoiceId)).toEqual([]);
});

// Send with no contact chosen emails the invoice's own contact, through the
// same queue and job as a chosen one.
test("a send with no contact emails the invoice's contact, reads Sending, from the person, in their locale", async ({
  client,
  company
}) => {
  await withEmail(company);
  const invoiceId = await salesInvoice(company, "1");
  const posted = await postSalesInvoice(contextOf(company, filingClient), {
    invoiceId,
    notification: "None"
  });
  expect(posted.isErr() ? posted.error : null).toBeNull();
  const customerContactId = await emailableContact(company);
  await seed(company, (trx) =>
    trx
      .updateTable("salesInvoice")
      .set({ invoiceCustomerContactId: customerContactId })
      .where("id", "=", invoiceId)
      .where("companyId", "=", company.companyId)
      .execute()
  );

  const sent = await sendSalesInvoice(contextOf(company, filingClient), {
    invoiceId,
    locale: "de-DE"
  });

  expect(sent.isErr() ? sent.error : null).toBeNull();
  expect(emailEvents(company, invoiceId).map(({ data }) => data)).toEqual([
    {
      companyId: company.companyId,
      invoiceId,
      customerContactId,
      // None chosen: the job copies the default CC and receivables, and
      // blind-copies the default BCC.
      cc: null,
      bcc: null,
      locale: "de-DE",
      senderUserId: USER,
      queuedAt: expect.any(String)
    }
  ]);
  expect(await salesInvoiceRow(company, invoiceId)).toMatchObject({
    sentAt: null,
    sendError: null,
    sendVia: "Email",
    sendQueuedAt: expect.anything()
  });
});

test("a send with no contact, of an invoice that has none, is refused", async ({
  client,
  company
}) => {
  await withEmail(company);
  const invoiceId = await salesInvoice(company, "1");
  const posted = await postSalesInvoice(contextOf(company, filingClient), {
    invoiceId,
    notification: "None"
  });
  expect(posted.isErr() ? posted.error : null).toBeNull();

  const sent = await sendSalesInvoice(contextOf(company, filingClient), {
    invoiceId
  });

  expect(sent.isErr() ? sent.error.category : undefined).toBe("rule");
  expect(receivedEvents({ invoiceId, companyId: company.companyId })).toEqual(
    []
  );
  expect(await salesInvoiceRow(company, invoiceId)).toMatchObject({
    sendQueuedAt: null
  });
});

// A person's own Post with Send Via Stripe that failed has no recurring
// source to say so: the invoice remembers how it was sent.
test("a send with no contact after a person's failed Stripe send retries through Stripe", async ({
  client,
  company
}) => {
  const invoiceId = await salesInvoice(company, "1");
  const posted = await postSalesInvoice(contextOf(company, filingClient), {
    invoiceId,
    notification: "None"
  });
  expect(posted.isErr() ? posted.error : null).toBeNull();
  await seed(company, (trx) =>
    trx
      .updateTable("salesInvoice")
      .set({ sendVia: "Stripe", sendError: "No Stripe customer is linked" })
      .where("id", "=", invoiceId)
      .where("companyId", "=", company.companyId)
      .execute()
  );

  const sent = await sendSalesInvoice(contextOf(company, filingClient), {
    invoiceId
  });

  expect(sent.isErr() ? sent.error : null).toBeNull();
  expect(
    receivedEvents({ invoiceId, companyId: company.companyId })
      .filter((event) => event.name === "carbon/invoice.automate")
      .map(({ data }) => data)
  ).toEqual([
    {
      companyId: company.companyId,
      invoiceId,
      locale: "en-US",
      senderUserId: USER,
      queuedAt: expect.any(String),
      mode: "Post and Send via Stripe"
    }
  ]);
});

/** A posted invoice whose own Stripe send failed: Send goes via Stripe. */
async function failedStripeInvoice(company: Company) {
  const invoiceId = await salesInvoice(company, "1");
  const posted = await postSalesInvoice(contextOf(company, filingClient), {
    invoiceId,
    notification: "None"
  });
  expect(posted.isErr() ? posted.error : null).toBeNull();
  await seed(company, (trx) =>
    trx
      .updateTable("salesInvoice")
      .set({ sendVia: "Stripe", sendError: "No Stripe customer is linked" })
      .where("id", "=", invoiceId)
      .where("companyId", "=", company.companyId)
      .execute()
  );
  return invoiceId;
}

const automateEvents = (company: Company, invoiceId: string) =>
  receivedEvents({ invoiceId, companyId: company.companyId }).filter(
    (event) => event.name === "carbon/invoice.automate"
  );

// A contact would quietly switch a customer who pays through Stripe to an
// emailed PDF with no payment link: only an explicit "Email" does that.
test("a contact for an invoice sent via Stripe is refused, and nothing is sent", async ({
  client,
  company
}) => {
  const invoiceId = await failedStripeInvoice(company);
  const customerContact = await emailableContact(company);

  const sent = await sendSalesInvoice(contextOf(company, filingClient), {
    invoiceId,
    customerContact
  });

  expect(sent.isErr() ? sent.error.category : undefined).toBe("rule");
  expect(sent.isErr() ? sent.error.message : undefined).toContain(
    'via "Email"'
  );
  expect(receivedEvents({ invoiceId, companyId: company.companyId })).toEqual(
    []
  );
  expect(await salesInvoiceRow(company, invoiceId)).toMatchObject({
    sendVia: "Stripe",
    sendError: "No Stripe customer is linked",
    sendQueuedAt: null
  });
});

// A Stripe send that keeps failing can fall back to email.
test("a send via Email of an invoice sent via Stripe emails the contact", async ({
  client,
  company
}) => {
  await withEmail(company);
  const invoiceId = await failedStripeInvoice(company);
  const customerContact = await emailableContact(company);

  const sent = await sendSalesInvoice(contextOf(company, filingClient), {
    invoiceId,
    via: "Email",
    customerContact,
    cc: ["cc@buyer.com"],
    bcc: ["owner@seller.com"]
  });

  expect(sent.isErr() ? sent.error : null).toBeNull();
  expect(emailEvents(company, invoiceId).map(({ data }) => data)).toEqual([
    expect.objectContaining({
      customerContactId: customerContact,
      cc: ["cc@buyer.com"],
      bcc: ["owner@seller.com"]
    })
  ]);
  expect(automateEvents(company, invoiceId)).toEqual([]);
  expect(await salesInvoiceRow(company, invoiceId)).toMatchObject({
    sendVia: "Email",
    sendError: null
  });
});

test("a send via Stripe takes no contact or CC", async ({
  client,
  company
}) => {
  const invoiceId = await salesInvoice(company, "1");
  const posted = await postSalesInvoice(contextOf(company, filingClient), {
    invoiceId,
    notification: "None"
  });
  expect(posted.isErr() ? posted.error : null).toBeNull();

  const sent = await sendSalesInvoice(contextOf(company, filingClient), {
    invoiceId,
    via: "Stripe",
    cc: ["cc@buyer.com"]
  });

  expect(sent.isErr() ? sent.error.category : undefined).toBe("validation");
  expect(receivedEvents({ invoiceId, companyId: company.companyId })).toEqual(
    []
  );
});

test("a send via Stripe of an emailed invoice goes through Stripe", async ({
  client,
  company
}) => {
  const invoiceId = await salesInvoice(company, "1");
  const posted = await postSalesInvoice(contextOf(company, filingClient), {
    invoiceId,
    notification: "None"
  });
  expect(posted.isErr() ? posted.error : null).toBeNull();

  const sent = await sendSalesInvoice(contextOf(company, filingClient), {
    invoiceId,
    via: "Stripe"
  });

  expect(sent.isErr() ? sent.error : null).toBeNull();
  expect(emailEvents(company, invoiceId)).toEqual([]);
  expect(automateEvents(company, invoiceId).map(({ data }) => data)).toEqual([
    expect.objectContaining({ mode: "Post and Send via Stripe" })
  ]);
});

/** A contact of a customer other than the invoice's, with an email. */
async function otherCustomersContact(company: Company) {
  const customerContactId = `${company.prefix}-contact-other`;
  await seed(company, async (trx) => {
    const customer = await trx
      .insertInto("customer")
      .values({
        name: `${company.prefix} Other Buyer`,
        readableId: `${company.prefix}-OTHER`,
        companyId: company.companyId,
        createdBy: USER
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    const contact = await trx
      .insertInto("contact")
      .values({
        email: "other@elsewhere.com",
        firstName: "Otto",
        lastName: "Other",
        isCustomer: true,
        companyId: company.companyId
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    await trx
      .insertInto("customerContact")
      .values({
        id: customerContactId,
        customerId: customer.id,
        contactId: contact.id,
        companyId: company.companyId
      })
      .execute();
  });
  return customerContactId;
}

test("an invoice is neither posted nor sent to another customer's contact", async ({
  client,
  company
}) => {
  await withEmail(company);
  const invoiceId = await salesInvoice(company, "1");
  const otherContact = await otherCustomersContact(company);

  const refusedPost = await postSalesInvoice(contextOf(company, filingClient), {
    invoiceId,
    notification: "Email",
    customerContact: otherContact
  });
  expect(refusedPost.isErr() ? refusedPost.error.category : undefined).toBe(
    "rule"
  );
  expect((await salesInvoiceRow(company, invoiceId)).status).toBe("Draft");

  const posted = await postSalesInvoice(contextOf(company, filingClient), {
    invoiceId,
    notification: "None"
  });
  expect(posted.isErr() ? posted.error : null).toBeNull();
  const refusedSend = await sendSalesInvoice(contextOf(company, filingClient), {
    invoiceId,
    customerContact: otherContact
  });
  expect(refusedSend.isErr() ? refusedSend.error.category : undefined).toBe(
    "rule"
  );
  expect(emailEvents(company, invoiceId)).toEqual([]);
});

// The invoice page and the list read a send nothing ended within 15 minutes
// as failed: the view's Needs Review counts it at the same minute as the code.
test("a send queued more than 15 minutes ago needs review, as its badge reads Not sent; a newer one does not", async ({
  client,
  company
}) => {
  const invoiceId = await salesInvoice(company, "1");
  const posted = await postSalesInvoice(contextOf(company, filingClient), {
    invoiceId,
    notification: "None"
  });
  expect(posted.isErr() ? posted.error : null).toBeNull();
  const queuedAgo = (minutes: number) =>
    seed(company, (trx) =>
      trx
        .updateTable("salesInvoice")
        .set({
          sendQueuedAt: sql<string>`now() - make_interval(mins => ${minutes})`
        })
        .where("id", "=", invoiceId)
        .where("companyId", "=", company.companyId)
        .execute()
    );
  const read = async () => {
    const row = await company.db
      .selectFrom("salesInvoices")
      .select([
        "needsReview",
        "status",
        "postingDate",
        "automationHoldReason",
        "automateOn",
        "agreementInvoiceAutomation",
        "sentAt",
        "sentTo",
        "sendError",
        "sendVia",
        // ISO text, as the app reads them; pg hands timestamptz back as Date.
        sql<string>`to_json("sendQueuedAt")#>>'{}'`.as("sendQueuedAt"),
        sql<string>`to_json(now())#>>'{}'`.as("asOf")
      ])
      .where("id", "=", invoiceId)
      .executeTakeFirstOrThrow();
    return {
      needsReview: row.needsReview,
      sendState: salesInvoiceSendState(row, row.asOf)
    };
  };

  await queuedAgo(SALES_INVOICE_SEND_TIMEOUT_MINUTES - 1);
  expect(await read()).toEqual({ needsReview: false, sendState: "Sending" });
  await queuedAgo(SALES_INVOICE_SEND_TIMEOUT_MINUTES + 1);
  expect(await read()).toEqual({ needsReview: true, sendState: "Not sent" });
});

test("a purchase invoice whose post fails goes back to Draft with the posting's refusal", async ({
  client,
  company
}) => {
  const groupAccountId = `${company.prefix}-group-account`;
  await seedBatch(company, (trx) =>
    trx
      .insertInto("account")
      .values({
        id: groupAccountId,
        name: "group",
        class: "Expense",
        incomeBalance: "Income Statement",
        isGroup: true,
        companyGroupId: company.groupId,
        createdBy: USER
      })
      .execute()
  );
  const invoiceId = await purchaseInvoice(company, "1", groupAccountId);

  const result = await postPurchaseInvoice(contextOf(company), { invoiceId });

  expect(result).toBeRefused({ message: "Cannot post to a group account" });
  expect(await purchaseInvoiceStatus(company, invoiceId)).toBe("Draft");
});

test("a posted purchase invoice is refused and left posted", async ({
  client,
  company
}) => {
  const invoiceId = await purchaseInvoice(
    company,
    "1",
    company.account("supplies"),
    "Open"
  );

  const result = await postPurchaseInvoice(contextOf(company), { invoiceId });

  expect(result).toBeRefused({ category: "conflict" });
  expect(await purchaseInvoiceStatus(company, invoiceId)).toBe("Open");
});

test("a reimbursement payout whose post fails keeps the applied Draft payment and warns", async ({
  client,
  db
}) => {
  const reimbursement = await createReimbursement(db);

  await postReimbursementTransaction(reimbursement.db, reimbursement.args);
  await reimbursement.db
    .insertInto("sequence")
    .values({
      table: "payment",
      name: "Payment",
      prefix: "PAY-",
      companyId: reimbursement.companyId
    })
    .execute();

  const result = await payReimbursement(contextOf(reimbursement), {
    reimbursementId: reimbursement.reimbursementId,
    amount: 620,
    paymentDate: "2026-09-12",
    // Not an Asset account: the post refuses it, after the application.
    bankAccount: reimbursement.account("expense")
  });

  expect(result).toBeOk();
  expect(result.unwrap().warning).toEqual(expect.any(String));
  const payment = await reimbursement.db
    .selectFrom("payment")
    .select(["status", "employeeId"])
    .where("id", "=", result.unwrap()!.paymentId)
    .executeTakeFirstOrThrow();
  expect(payment).toEqual({
    status: "Draft",
    employeeId: reimbursement.employeeId
  });
  const applied = await reimbursement.db
    .selectFrom("invoiceSettlement")
    .select(["targetReimbursementId", "sourceAmount"])
    .where("paymentId", "=", result.unwrap()!.paymentId)
    .execute();
  expect(
    applied.map((row) => [row.targetReimbursementId, Number(row.sourceAmount)])
  ).toEqual([[reimbursement.reimbursementId, 620]]);
});

/** A second supplier for the company. */
async function otherSupplier(company: Company) {
  const id = `${company.prefix}-other-supplier`;
  await seedBatch(company, (trx) =>
    trx
      .insertInto("supplier")
      .values({
        id,
        readableId: `${company.prefix}-S2`,
        name: `${company.prefix} other supplier`,
        companyId: company.companyId
      } as never)
      .execute()
  );
  return id;
}

async function purchaseInvoiceRow(company: Company, invoiceId: string) {
  return company.db
    .selectFrom("purchaseInvoice")
    .select(["supplierId", "supplierReference"])
    .where("id", "=", invoiceId)
    .executeTakeFirstOrThrow();
}

// The posting booked the supplier's payable, and an accounting provider finds
// its copy of the bill by number and supplier: a new supplier on a posted
// bill makes a retried push create a second bill.
test("a posted purchase invoice refuses a new supplier and keeps its own", async ({
  company
}) => {
  const other = await otherSupplier(company);
  const invoiceId = await purchaseInvoice(
    company,
    "1",
    company.account("supplies"),
    "Open"
  );

  const result = await updatePurchaseInvoice(contextOf(company), {
    id: invoiceId,
    supplierId: other
  });

  expect(result).toBeRefused({ category: "rule" });
  expect(await purchaseInvoiceRow(company, invoiceId)).toEqual({
    supplierId: company.supplierId,
    supplierReference: null
  });
});

test("a posted purchase invoice still takes its other fields with the same supplier", async ({
  company
}) => {
  const invoiceId = await purchaseInvoice(
    company,
    "1",
    company.account("supplies"),
    "Open"
  );

  const result = await updatePurchaseInvoice(contextOf(company), {
    id: invoiceId,
    supplierId: company.supplierId,
    supplierReference: "REF-2"
  });

  expect(result).toBeOk();
  expect(await purchaseInvoiceRow(company, invoiceId)).toEqual({
    supplierId: company.supplierId,
    supplierReference: "REF-2"
  });
});

test("a draft purchase invoice changes supplier", async ({ company }) => {
  const other = await otherSupplier(company);
  const invoiceId = await purchaseInvoice(
    company,
    "1",
    company.account("supplies")
  );

  const result = await updatePurchaseInvoice(contextOf(company), {
    id: invoiceId,
    supplierId: other
  });

  expect(result).toBeOk();
  expect((await purchaseInvoiceRow(company, invoiceId)).supplierId).toBe(other);
});

test("the sales void operation refuses a settled invoice before the posting runs", async ({
  company
}) => {
  const invoiceId = await postServiceInvoice(company);
  await payInvoice(company, invoiceId);

  const result = await voidSalesInvoice(contextOf(company), { invoiceId });

  expect(result).toBeRefused({ category: "rule" });
  expect(result).toBeRefused({ message: SALES_INVOICE_SETTLED_VOID_ERROR });
  expect((await salesInvoiceRow(company, invoiceId)).status).not.toBe("Voided");
});

test("the purchase void operation refuses a settled invoice before the posting runs", async ({
  company
}) => {
  const invoiceId = await postSuppliesInvoice(company);
  // A posted disbursement that only writes the invoice off.
  const paymentId = `${company.prefix}-disbursement`;
  await seedBatch(company, async (trx) => {
    await trx
      .insertInto("payment")
      .values({
        id: paymentId,
        paymentId: "PAY-2",
        paymentType: "Disbursement",
        supplierId: company.supplierId,
        paymentDate: company.today,
        postingDate: company.today,
        currencyCode: "USD",
        totalAmount: 0,
        exchangeRate: 1,
        bankAccount: company.account("bank"),
        status: "Posted",
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("invoiceSettlement")
      .values({
        paymentId,
        targetPurchaseInvoiceId: invoiceId,
        sourceAmount: 0,
        appliedAmount: 0,
        writeOffAmount: 60,
        sourceExchangeRate: 1,
        targetExchangeRate: 1,
        appliedDate: company.today,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
  });

  const result = await voidPurchaseInvoice(contextOf(company), { invoiceId });

  expect(result).toBeRefused({ category: "rule" });
  expect(result).toBeRefused({ message: PURCHASE_INVOICE_SETTLED_VOID_ERROR });
  expect(await purchaseInvoiceStatus(company, invoiceId)).not.toBe("Voided");
});
