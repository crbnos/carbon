// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Migration Clearing's ignore and apply, against the live database. Another
// system kept the books before the cutover, so an invoice open in Carbon may
// be settled there: the user ignores it, Carbon leaves it out of its opening
// total, and the enable closes it as Paid the day before the cutover.

import {
  applyCarbonToOpeningTrialBalance,
  getMigrationClearing,
  getOpeningTrialBalance,
  setCutoverInvoiceIgnored
} from "@carbon/database/accounting-cutover-reads";
import { sql } from "kysely";
import { activateAccounting } from "~/modules/accounting/accounting.service";
import { postPayment } from "~/modules/invoicing/invoicing.service";
import { invokePosting } from "~/modules/shared/shared.service";
import {
  moveBeforeCutover,
  pay,
  postServiceInvoice,
  createUnbookedCompany
} from "../../../helpers/accounting-activation";
import { USER, unwrap } from "../../../helpers/company";
import { handlesOf } from "../../../helpers/handles";
import { expect, test } from "../../../helpers/test";

test("an ignored invoice leaves Carbon's opening total and closes as Paid the day before the cutover", async ({
  db
}) => {
  const company = await createUnbookedCompany(db);
  const invoiceId = await postServiceInvoice(company);
  await moveBeforeCutover(company);
  const args = {
    companyId: company.companyId,
    cutoverDate: company.cutoverDate
  };

  const before = await getMigrationClearing(db, args);
  expect(before.items.map((item) => item.documentId)).toContain(invoiceId);
  expect(before.total).toBe(-100);

  await setCutoverInvoiceIgnored(db, {
    ...args,
    userId: USER,
    invoiceId,
    ignored: true
  });
  const ignored = await getMigrationClearing(db, args);
  expect(ignored.items.map((item) => item.documentId)).not.toContain(invoiceId);
  expect(ignored.ignoredItems).toEqual([
    expect.objectContaining({
      openItemType: "Receivable",
      documentId: invoiceId,
      reference: "INV-1",
      amount: 100
    })
  ]);
  expect(ignored.total).toBe(0);

  unwrap(
    await invokePosting(
      handlesOf(company.ctx),
      "activate-accounting",
      {
        ...args,
        confirmation: company.companyName
      },
      activateAccounting
    )
  );

  const invoice = await db
    .selectFrom("salesInvoice")
    .select(["status", "datePaid"])
    .where("id", "=", invoiceId)
    .executeTakeFirstOrThrow();
  expect(invoice).toEqual({
    status: "Paid",
    datePaid: company.beforeCutover
  });
  const open = await sql<{ documentId: string }>`
        SELECT "documentId"
        FROM get_ar_open_by_customer(${company.companyId}, ${company.cutoverDate}::date)
      `.execute(db);
  expect(open.rows).toEqual([]);
});

test("stops ignoring an invoice, and applies Carbon's totals to the trial balance's control accounts", async ({
  db
}) => {
  const company = await createUnbookedCompany(db);
  const invoiceId = await postServiceInvoice(company);
  await moveBeforeCutover(company);
  const args = {
    companyId: company.companyId,
    cutoverDate: company.cutoverDate
  };
  const ignore = (ignored: boolean) =>
    setCutoverInvoiceIgnored(db, {
      ...args,
      userId: USER,
      invoiceId,
      ignored
    });
  await ignore(true);
  await ignore(true);
  await ignore(false);
  expect((await getMigrationClearing(db, args)).ignoredItems).toEqual([]);

  await applyCarbonToOpeningTrialBalance(db, { ...args, userId: USER });

  const { lines } = await getOpeningTrialBalance(db, args);
  expect(lines).toHaveLength(2);
  expect(lines).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        accountId: company.account("receivables"),
        debit: 100,
        credit: 0
      }),
      // Nothing in the trial balance offset the receivable: the
      // difference lands on retained earnings.
      expect.objectContaining({
        accountId: company.account("retained-earnings"),
        debit: 0,
        credit: 100
      })
    ])
  );
  const clearing = await getMigrationClearing(db, args);
  expect(clearing.rows.every((row) => row.difference === 0)).toBe(true);
  expect(clearing.total).toBe(0);
});

test("an invoice Carbon is paid on after the cutover cannot be ignored", async ({
  db
}) => {
  const company = await createUnbookedCompany(db);
  const invoiceId = await postServiceInvoice(company);
  await moveBeforeCutover(company);
  // Paid in Carbon after the cutover: its journal credits receivables,
  // so the invoice must open there.
  unwrap(
    await invokePosting(
      handlesOf(company.ctx),
      "post-payment",
      {
        type: "post",
        paymentId: await pay(company, { id: "pay-1", invoiceId, amount: 100 })
      },
      postPayment
    )
  );
  const args = {
    companyId: company.companyId,
    cutoverDate: company.cutoverDate
  };
  await setCutoverInvoiceIgnored(db, {
    ...args,
    userId: USER,
    invoiceId,
    ignored: true
  });

  const clearing = await getMigrationClearing(db, args);
  expect(clearing.settledFromCutoverIds.has(invoiceId)).toBe(true);
  expect(clearing.ignoredItems).toEqual([]);
  expect(clearing.items.map((item) => item.documentId)).toContain(invoiceId);
});
