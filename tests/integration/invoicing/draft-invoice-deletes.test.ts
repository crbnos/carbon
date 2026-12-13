// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Deleting a Draft invoice or one of its lines. A line is deleted only from
// its own invoice, and an invoice a payment is applied to stays: deleting it
// would leave the payment applied to nothing.

import { type Company, USER, seedBatch } from "@tests/helpers/company";
import {
  draftServiceInvoice,
  draftSuppliesInvoice
} from "@tests/helpers/documents";
import { expect, test } from "@tests/helpers/test";
import { describe } from "vitest";
import * as invoicing from "~/modules/invoicing/invoicing.server";

const INVOICING = { invoicing: "all" } as const;

const salesLineIds = async (company: Company, invoiceId: string) =>
  (
    await company.db
      .selectFrom("salesInvoiceLine")
      .select("id")
      .where("invoiceId", "=", invoiceId)
      .where("companyId", "=", company.companyId)
      .execute()
  ).map((line) => line.id);

const purchaseLineIds = async (company: Company, invoiceId: string) =>
  (
    await company.db
      .selectFrom("purchaseInvoiceLine")
      .select("id")
      .where("invoiceId", "=", invoiceId)
      .where("companyId", "=", company.companyId)
      .execute()
  ).map((line) => line.id);

const salesInvoicesOf = (company: Company) =>
  company.db
    .selectFrom("salesInvoice")
    .select("id")
    .where("companyId", "=", company.companyId)
    .execute();

const purchaseInvoicesOf = (company: Company) =>
  company.db
    .selectFrom("purchaseInvoice")
    .select("id")
    .where("companyId", "=", company.companyId)
    .execute();

/** A Draft payment of 10 applied to the invoice. */
async function applyDraftPayment(
  company: Company,
  target: { targetSalesInvoiceId: string } | { targetPurchaseInvoiceId: string }
) {
  const paymentId = `${company.prefix}-payment`;
  const sales = "targetSalesInvoiceId" in target;
  await seedBatch(company, async (trx) => {
    await trx
      .insertInto("payment")
      .values({
        id: paymentId,
        paymentId: "PAY-1",
        paymentType: sales ? "Receipt" : "Disbursement",
        ...(sales
          ? { customerId: company.customerId }
          : { supplierId: company.supplierId }),
        paymentDate: company.today,
        postingDate: company.today,
        currencyCode: "USD",
        totalAmount: 10,
        exchangeRate: 1,
        bankAccount: company.account("bank"),
        status: "Draft",
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("invoiceSettlement")
      .values({
        paymentId,
        ...target,
        sourceAmount: 10,
        appliedAmount: 10,
        sourceExchangeRate: 1,
        targetExchangeRate: 1,
        appliedDate: company.today,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
  });
}

describe("deleting a line of a Draft sales invoice", () => {
  test("removes the line from its invoice", async ({ as, company }) => {
    const invoiceId = await draftServiceInvoice(company, {}, "-a");
    const [lineId] = await salesLineIds(company, invoiceId);

    const result = await invoicing.deleteDraftSalesInvoiceLine(
      as.employee(INVOICING),
      { invoiceId, lineId: lineId! }
    );

    expect(result).toBeOk({ invoiceId, lineId });
    expect(await salesLineIds(company, invoiceId)).toEqual([]);
  });

  test("is refused for a line of another invoice, which keeps it", async ({
    as,
    company
  }) => {
    const invoiceId = await draftServiceInvoice(company, {}, "-a");
    const otherInvoiceId = await draftServiceInvoice(company, {}, "-b");
    const [otherLineId] = await salesLineIds(company, otherInvoiceId);

    const result = await invoicing.deleteDraftSalesInvoiceLine(
      as.employee(INVOICING),
      { invoiceId, lineId: otherLineId! }
    );

    expect(result).toBeRefused({
      category: "internal",
      message: "Failed to delete sales invoice line"
    });
    expect(await salesLineIds(company, otherInvoiceId)).toEqual([otherLineId]);
  });
});

describe("deleting a Draft sales invoice", () => {
  test("removes the invoice and its lines", async ({ as, company }) => {
    const invoiceId = await draftServiceInvoice(company);

    const result = await invoicing.deleteDraftSalesInvoice(
      as.employee(INVOICING),
      { invoiceId }
    );

    expect(result).toBeOk({ invoiceId });
    expect(await salesInvoicesOf(company)).toEqual([]);
    expect(await salesLineIds(company, invoiceId)).toEqual([]);
  });

  test("is refused while a payment is applied to it, and keeps it", async ({
    as,
    company
  }) => {
    const invoiceId = await draftServiceInvoice(company);
    await applyDraftPayment(company, { targetSalesInvoiceId: invoiceId });

    const result = await invoicing.deleteDraftSalesInvoice(
      as.employee(INVOICING),
      { invoiceId }
    );

    expect(result).toBeRefused({
      category: "conflict",
      message: expect.stringMatching(
        /^Failed to delete sales invoice.*still used by a "invoiceSettlement" record/
      )
    });
    expect(await salesInvoicesOf(company)).toEqual([{ id: invoiceId }]);
    expect(await salesLineIds(company, invoiceId)).toHaveLength(1);
  });
});

describe("deleting a line of a Draft purchase invoice", () => {
  test("removes the line from its invoice", async ({ as, company }) => {
    const invoiceId = await draftSuppliesInvoice(company, {}, "-a");
    const [lineId] = await purchaseLineIds(company, invoiceId);

    const result = await invoicing.deleteDraftPurchaseInvoiceLine(
      as.employee(INVOICING),
      { invoiceId, lineId: lineId! }
    );

    expect(result).toBeOk({ invoiceId, lineId });
    expect(await purchaseLineIds(company, invoiceId)).toEqual([]);
  });

  test("is refused for a line of another invoice, which keeps it", async ({
    as,
    company
  }) => {
    const invoiceId = await draftSuppliesInvoice(company, {}, "-a");
    const otherInvoiceId = await draftSuppliesInvoice(company, {}, "-b");
    const [otherLineId] = await purchaseLineIds(company, otherInvoiceId);

    const result = await invoicing.deleteDraftPurchaseInvoiceLine(
      as.employee(INVOICING),
      { invoiceId, lineId: otherLineId! }
    );

    expect(result).toBeRefused({
      category: "internal",
      message: "Failed to delete purchase invoice line"
    });
    expect(await purchaseLineIds(company, otherInvoiceId)).toEqual([
      otherLineId
    ]);
  });
});

describe("deleting a Draft purchase invoice", () => {
  test("removes the invoice and its lines", async ({ as, company }) => {
    const invoiceId = await draftSuppliesInvoice(company);

    const result = await invoicing.deleteDraftPurchaseInvoice(
      as.employee(INVOICING),
      { invoiceId }
    );

    expect(result).toBeOk({ invoiceId });
    expect(await purchaseInvoicesOf(company)).toEqual([]);
    expect(await purchaseLineIds(company, invoiceId)).toEqual([]);
  });

  test("is refused while a payment is applied to it, and keeps it", async ({
    as,
    company
  }) => {
    const invoiceId = await draftSuppliesInvoice(company);
    await applyDraftPayment(company, { targetPurchaseInvoiceId: invoiceId });

    const result = await invoicing.deleteDraftPurchaseInvoice(
      as.employee(INVOICING),
      { invoiceId }
    );

    expect(result).toBeRefused({
      category: "conflict",
      message: expect.stringMatching(
        /^Failed to delete purchase invoice.*still used by a "invoiceSettlement" record/
      )
    });
    expect(await purchaseInvoicesOf(company)).toEqual([{ id: invoiceId }]);
    expect(await purchaseLineIds(company, invoiceId)).toHaveLength(1);
  });
});
