// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The post operations around the posting bodies: the claim a post takes on
// the invoice, what a failed post gives back, and a failure after the post.
//
import { createServiceContext } from "@carbon/api/service-fn.server";
import { MissingAccountDefaultError } from "@carbon/database/journal-posting-status";
import {
  type Company,
  USER,
  seedBatch,
  withEmail
} from "@tests/helpers/company";
import {
  payInvoice,
  postServiceInvoice,
  postSuppliesInvoice
} from "@tests/helpers/documents";
import { receivedEvents } from "@tests/helpers/inngest-receiver";
import { createReimbursement } from "@tests/helpers/reimbursement";
import { getTestServiceRoleClient } from "@tests/helpers/supabase";
import { expect, test } from "@tests/helpers/test";
import { postReimbursementTransaction } from "~/modules/accounting/accounting.service";
import {
  payReimbursement,
  postPurchaseInvoice,
  postSalesInvoice,
  updatePurchaseInvoice,
  voidPurchaseInvoice,
  voidSalesInvoice
} from "~/modules/invoicing/invoicing.server";
import {
  PURCHASE_INVOICE_SETTLED_VOID_ERROR,
  SALES_INVOICE_SETTLED_VOID_ERROR,
  sendPostedSalesInvoice
} from "~/modules/invoicing/invoicing.service";

const client = getTestServiceRoleClient();

/** The operation's context, as the system on behalf of the test user. */
function contextOf(f: Pick<Company, "db" | "companyId" | "groupId">) {
  return createServiceContext({
    actor: { type: "system", onBehalfOf: USER },
    company: { id: f.companyId, groupId: f.groupId },
    caller: client,
    system: () => client,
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
    .select(["status", "postingDate", "sendError"])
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

test("an Email post copies the CC and blind-copies the BCC, and records both", async ({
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

  // The customer requires no Certificate of Conformance, so none is issued.
  expect(result).toBeOk({
    invoiceId,
    sentVia: "Email",
    warning: null,
    certificate: null
  });
  const emails = receivedEvents({ companyId: company.companyId })
    .filter((event) => event.name === "carbon/send-email")
    .map(({ data }) => ({ to: data.to, cc: data.cc, bcc: data.bcc }));
  // The sender is on `to` too, as before.
  expect(emails).toEqual([
    {
      to: [expect.any(String), "ap@buyer.test"],
      cc: ["ops@seller.test"],
      bcc: ["ar@seller.test"]
    }
  ]);
  const sent = await company.db
    .selectFrom("salesInvoice")
    .select("sentTo")
    .where("id", "=", invoiceId)
    .executeTakeFirstOrThrow();
  expect(sent.sentTo).toBe("ap@buyer.test, ops@seller.test, ar@seller.test");
});

test("a send that fails after the post keeps the invoice posted, stamps the error and warns", async ({
  client,
  company,
  db
}) => {
  const invoiceId = await salesInvoice(company, "1");
  const posted = await postSalesInvoice(contextOf(company), { invoiceId });
  expect(posted).toBeOk();

  // The post refuses a contact it cannot email, so the send fails after
  // the post only when it is called on its own: here, with no contact.
  const warning = await sendPostedSalesInvoice(contextOf(company), {
    invoiceId,
    notification: "Email",
    customerContact: `${company.prefix}-no-contact`,
    stripeSend: null,
    locale: "en-US"
  });

  expect(warning).toEqual(expect.any(String));
  const row = await salesInvoiceRow(company, invoiceId);
  expect(row.status).toBe("Submitted");
  expect(row.postingDate).toBe(company.today);
  expect(row.sendError).toEqual(expect.any(String));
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
