// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A voided invoice owes nothing, against the live database: the invoice list
// views read its balance as 0, so the list's Balance total and the exports
// leave it out.

import { type Company } from "@tests/helpers/company";
import {
  postServiceInvoice,
  postSuppliesInvoice
} from "@tests/helpers/documents";
import { handlesOf } from "@tests/helpers/handles";
import { expect, test } from "@tests/helpers/test";
import {
  postPurchaseInvoice,
  postSalesInvoice
} from "~/modules/invoicing/invoicing.service";
import { invokePosting } from "~/modules/shared/shared.service";

/** NUMERIC reads as a string; a NULL balance stays null so it fails `0`. */
function amount(value: unknown) {
  return value === null ? null : Number(value);
}

async function salesListRow(company: Company, invoiceId: string) {
  const row = await company.db
    .selectFrom("salesInvoices")
    .select(["status", "balance"])
    .where("id", "=", invoiceId)
    .where("companyId", "=", company.companyId)
    .executeTakeFirstOrThrow();
  return { status: row.status, balance: amount(row.balance) };
}

async function purchaseListRow(company: Company, invoiceId: string) {
  const row = await company.db
    .selectFrom("purchaseInvoices")
    .select(["status", "balance"])
    .where("id", "=", invoiceId)
    .where("companyId", "=", company.companyId)
    .executeTakeFirstOrThrow();
  return { status: row.status, balance: amount(row.balance) };
}

test("a voided sales invoice has no balance", async ({ company }) => {
  // The service invoice bills 100 with no tax.
  const invoiceId = await postServiceInvoice(company);
  expect(await salesListRow(company, invoiceId)).toEqual({
    status: "Submitted",
    balance: 100
  });

  const voided = await invokePosting(
    handlesOf(company.ctx),
    "post-sales-invoice",
    { type: "void", invoiceId },
    postSalesInvoice
  );
  expect(voided.error).toBeNull();
  expect(await salesListRow(company, invoiceId)).toEqual({
    status: "Voided",
    balance: 0
  });
});

test("a voided purchase invoice has no balance", async ({ company }) => {
  // The supplies invoice bills 60 with no tax.
  const invoiceId = await postSuppliesInvoice(company);
  expect(await purchaseListRow(company, invoiceId)).toEqual({
    status: "Open",
    balance: 60
  });

  const voided = await invokePosting(
    handlesOf(company.ctx),
    "post-purchase-invoice",
    { type: "void", invoiceId },
    postPurchaseInvoice
  );
  expect(voided.error).toBeNull();
  expect(await purchaseListRow(company, invoiceId)).toEqual({
    status: "Voided",
    balance: 0
  });
});
