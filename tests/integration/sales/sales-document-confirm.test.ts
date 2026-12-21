// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Moving a sales document on: an RFQ to Ready for Quote, a quote to Sent, an
// order, a return or a contract to confirmed. A step the document cannot
// move without (its notification, its PDF, its Stripe customer) leaves it
// where it was; one it can do without (a return's PDF) only says so.

import { clientRefusing } from "@tests/helpers/callers";
import {
  type Company,
  USER,
  seedBatch,
  withEmail
} from "@tests/helpers/company";
import {
  receivedEvents,
  refusingEvents
} from "@tests/helpers/inngest-receiver";
import { expect, test } from "@tests/helpers/test";
import { describe } from "vitest";
import * as sales from "~/modules/sales/sales.server";

const SALES = { sales: "all" } as const;

/** The caller's client, whose reads of `path` fail: what a PDF reads as the
 *  caller, so the PDF alone fails. */
const readsFailing = (path: string) =>
  clientRefusing(
    (request) => request.method === "GET" && request.path === path
  );

const statusOf = async (
  company: Company,
  table:
    | "salesRfq"
    | "quote"
    | "salesOrder"
    | "salesReturnOrder"
    | "customerContract",
  id: string
) =>
  (
    await company.db
      .selectFrom(table)
      .select("status")
      .where("id", "=", id)
      .where("companyId", "=", company.companyId)
      .executeTakeFirstOrThrow()
  ).status;

describe("setting an RFQ Ready for Quote", () => {
  /** A Draft RFQ, and the group the company tells when one is ready. */
  async function draftRfq(company: Company) {
    const id = `${company.prefix}-rfq`;
    const groupId = `${company.prefix}-estimators`;
    await seedBatch(company, async (trx) => {
      await trx
        .insertInto("salesRfq")
        .values({
          id,
          rfqId: "RFQ-1",
          customerId: company.customerId,
          status: "Draft",
          locationId: company.locationId,
          companyId: company.companyId,
          createdBy: USER
        })
        .execute();
      await trx
        .updateTable("companySettings")
        .set({ rfqReadyNotificationGroup: [groupId] })
        .where("id", "=", company.companyId)
        .execute();
    });
    return { id, groupId };
  }

  const notificationsOf = (company: Company, id: string) =>
    receivedEvents({ companyId: company.companyId, documentId: id }).map(
      (event) => ({ event: event.data.event, recipient: event.data.recipient })
    );

  test("tells the company's RFQ group", async ({ as, company }) => {
    const rfq = await draftRfq(company);

    const result = await sales.setSalesRfqStatus(as.employee(SALES), {
      id: rfq.id,
      status: "Ready for Quote"
    });

    expect(result).toBeOk({ id: rfq.id, status: "Ready for Quote" });
    expect(await statusOf(company, "salesRfq", rfq.id)).toBe("Ready for Quote");
    expect(notificationsOf(company, rfq.id)).toEqual([
      {
        event: "sales-rfq-ready",
        recipient: { type: "group", groupIds: [rfq.groupId] }
      }
    ]);
  });

  test("is refused when the group cannot be told, and stays a Draft", async ({
    as,
    company
  }) => {
    const rfq = await draftRfq(company);

    const result = await refusingEvents({ companyId: company.companyId }, () =>
      sales.setSalesRfqStatus(as.employee(SALES), {
        id: rfq.id,
        status: "Ready for Quote"
      })
    );

    expect(result).toBeRefused({
      category: "internal",
      message: "Failed to send notification"
    });
    expect(await statusOf(company, "salesRfq", rfq.id)).toBe("Draft");
  });
});

describe("finalizing a quote", () => {
  async function draftQuote(company: Company, expirationDate?: string) {
    const id = `${company.prefix}-quote`;
    await seedBatch(company, async (trx) => {
      const opportunity = await trx
        .insertInto("opportunity")
        .values({
          customerId: company.customerId,
          companyId: company.companyId
        })
        .returning("id")
        .executeTakeFirstOrThrow();
      await trx
        .insertInto("quote")
        .values({
          id,
          quoteId: "Q-1",
          customerId: company.customerId,
          status: "Draft",
          currencyCode: "USD",
          exchangeRate: 1,
          expirationDate,
          opportunityId: opportunity.id,
          companyId: company.companyId,
          createdBy: USER
        })
        .execute();
      await trx
        .insertInto("quotePayment")
        .values({ id, companyId: company.companyId })
        .execute();
      await trx
        .insertInto("quoteShipment")
        .values({ id, companyId: company.companyId })
        .execute();
    });
    return id;
  }

  /** A contact of the customer's that can be emailed. */
  async function customerContact(company: Company) {
    const id = `${company.prefix}-contact`;
    await seedBatch(company, async (trx) => {
      const contact = await trx
        .insertInto("contact")
        .values({
          firstName: "Ada",
          lastName: "Buyer",
          email: "ada@buyer.test",
          isCustomer: true,
          companyId: company.companyId
        })
        .returning("id")
        .executeTakeFirstOrThrow();
      await trx
        .insertInto("customerContact")
        .values({
          id,
          customerId: company.customerId,
          contactId: contact.id,
          companyId: company.companyId
        })
        .execute();
    });
    return id;
  }

  test("is refused when its PDF cannot be made, and stays a Draft", async ({
    as,
    company
  }) => {
    const quoteId = await draftQuote(company);

    const result = await sales.finalizeAndSendQuote(
      as.employee(SALES, { caller: readsFailing("quoteCustomerDetails") }),
      { quoteId }
    );

    expect(result).toBeRefused({
      category: "internal",
      message: "Failed to generate PDF"
    });
    expect(await statusOf(company, "quote", quoteId)).toBe("Draft");
  });

  test("emails its expiration date in the company's date format", async ({
    as,
    company
  }) => {
    await withEmail(company);
    const quoteId = await draftQuote(company, "2099-12-31");
    const contactId = await customerContact(company);
    await seedBatch(company, (trx) =>
      trx
        .updateTable("companySettings")
        .set({ dateFormat: "dd.MM.yyyy" })
        .where("id", "=", company.companyId)
        .execute()
    );

    const result = await sales.finalizeAndSendQuote(as.employee(SALES), {
      quoteId,
      notification: "Email",
      customerContact: contactId
    });

    expect(result).toBeOk({ quoteId, warning: null });
    const emails = receivedEvents({ companyId: company.companyId })
      .filter((event) => event.name === "carbon/send-email")
      .map(({ data }) => data.html);
    expect(emails).toEqual([expect.stringContaining("31.12.2099")]);
  });
});

test("a sales order whose PDF cannot be made is not confirmed", async ({
  as,
  company
}) => {
  const salesOrderId = `${company.prefix}-order`;
  await seedBatch(company, async (trx) => {
    const opportunity = await trx
      .insertInto("opportunity")
      .values({ customerId: company.customerId, companyId: company.companyId })
      .returning("id")
      .executeTakeFirstOrThrow();
    await trx
      .insertInto("salesOrder")
      .values({
        id: salesOrderId,
        salesOrderId: "SO-1",
        customerId: company.customerId,
        status: "Draft",
        currencyCode: "USD",
        exchangeRate: 1,
        opportunityId: opportunity.id,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("salesOrderLine")
      .values({
        salesOrderId,
        salesOrderLineType: "Part",
        itemId: company.partId,
        saleQuantity: 4,
        unitPrice: 25,
        locationId: company.locationId,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
  });

  const result = await sales.confirmSalesOrder(
    as.employee(SALES, { caller: readsFailing("salesOrderLocations") }),
    { salesOrderId }
  );

  expect(result).toBeRefused({
    category: "internal",
    message: "Failed to generate PDF"
  });
  expect(await statusOf(company, "salesOrder", salesOrderId)).toBe("Draft");
});

describe("confirming a customer return", () => {
  /** A Draft return of 2 parts from the customer, on no source document. */
  async function draftReturn(company: Company, { lines = 1 } = {}) {
    const id = `${company.prefix}-rma`;
    await seedBatch(company, async (trx) => {
      await trx
        .insertInto("salesReturnOrder")
        .values({
          id,
          salesReturnOrderId: "RMA-1",
          customerId: company.customerId,
          currencyCode: "USD",
          orderDate: company.today,
          locationId: company.locationId,
          status: "Draft",
          companyId: company.companyId,
          createdBy: USER
        })
        .execute();
      if (lines === 0) return;
      await trx
        .insertInto("salesReturnOrderLine")
        .values({
          salesReturnOrderId: id,
          itemId: company.partId,
          quantity: 2,
          companyId: company.companyId,
          createdBy: USER
        })
        .execute();
    });
    return id;
  }

  test("authorizes it to be received, and says so when its PDF cannot be made", async ({
    as,
    company
  }) => {
    const id = await draftReturn(company);

    const result = await sales.confirmReturnOrder(
      as.employee(SALES, { caller: readsFailing("salesReturnOrderLine") }),
      { salesReturnOrderId: id }
    );

    expect(result).toBeOk({
      salesReturnOrderId: id,
      warning: "Return order confirmed, but the PDF could not be generated"
    });
    expect(await statusOf(company, "salesReturnOrder", id)).toBe("To Receive");
  });

  test("is refused for a return with no lines, which stays a Draft", async ({
    as,
    company
  }) => {
    const id = await draftReturn(company, { lines: 0 });

    const result = await sales.confirmReturnOrder(as.employee(SALES), {
      salesReturnOrderId: id
    });

    expect(result).toBeRefused({
      category: "rule",
      message: "Cannot confirm a return order with no lines"
    });
    expect(await statusOf(company, "salesReturnOrder", id)).toBe("Draft");
  });
});

test("a contract billed through Stripe is not confirmed while Stripe is not connected", async ({
  as,
  company
}) => {
  const contractId = `${company.prefix}-contract`;
  await seedBatch(company, (trx) =>
    trx
      .insertInto("customerContract")
      .values({
        id: contractId,
        customerContractId: "CON-1",
        name: "Support",
        customerId: company.customerId,
        closeDate: company.today,
        startDate: company.today,
        endDate: null,
        billingFrequency: "Month",
        billingAlignment: "Calendar",
        billingTiming: "Advance",
        currencyCode: "USD",
        invoiceAutomation: "Post and Send via Stripe",
        companyId: company.companyId,
        createdBy: USER
      })
      .execute()
  );

  const result = await sales.confirmContract(
    as.employee({ ...SALES, invoicing: "all" }),
    { id: contractId, stripeCustomerAction: "create" }
  );

  expect(result).toBeRefused({
    category: "rule",
    message:
      "Contract not confirmed — Stripe Connect is not connected for this company"
  });
  expect(await statusOf(company, "customerContract", contractId)).toBe("Draft");
});
