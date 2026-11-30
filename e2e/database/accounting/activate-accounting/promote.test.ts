// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { repointStandInLines } from "~/modules/accounting/accounting.service";
import { createUnbookedCompany } from "../../../helpers/accounting-activation";
import { USER } from "../../../helpers/company";
import { expect, test } from "../../../helpers/test";

// A sales invoice to a sister company posted before the cutover with an empty
// shipping revenue default: its shipping line stands in on retained
// earnings, and the elimination line the posting copied from it does too.
test("re-pointing a stand-in line moves the intercompany elimination line copied from it", async ({
  db
}) => {
  const company = await createUnbookedCompany(db);

  await db
    .updateTable("accountDefault")
    .set({
      salesShippingRevenueAccount: company.account("shipping-revenue")
    })
    .where("companyId", "=", company.companyId)
    .execute();
  const journal = await db
    .insertInto("journal")
    .values({
      journalEntryId: `${company.prefix}-JE-IC`,
      description: "Sales Invoice INV-IC",
      postingDate: company.today,
      sourceType: "Sales Invoice",
      status: "Provisional",
      accountingPeriodId: null,
      companyId: company.companyId,
      createdBy: USER
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  const line = await db
    .insertInto("journalLine")
    .values({
      journalId: journal.id,
      accountId: company.account("retained-earnings"),
      accountDefaultRole: "salesShippingRevenueAccount",
      description: "Shipping Revenue",
      amount: 15,
      quantity: 1,
      documentType: "Invoice",
      documentId: `${company.prefix}-invoice-ic`,
      journalLineReference: "ic-shipping",
      companyId: company.companyId,
      createdBy: USER
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  const transaction = await db
    .insertInto("intercompanyTransaction")
    .values({
      companyGroupId: company.groupId,
      sourceCompanyId: company.companyId,
      targetCompanyId: company.companyId,
      sourceJournalLineId: line.id,
      amount: 15,
      currencyCode: "USD",
      status: "Unmatched"
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  const elimination = await db
    .insertInto("intercompanyEliminationLine")
    .values({
      intercompanyTransactionId: transaction.id,
      role: "Revenue",
      journalLineId: line.id,
      accountId: company.account("retained-earnings"),
      amount: 15,
      companyId: company.companyId,
      createdBy: USER
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  const defaults = await db
    .selectFrom("accountDefault")
    .selectAll()
    .where("companyId", "=", company.companyId)
    .executeTakeFirstOrThrow();

  await db
    .transaction()
    .execute((trx) =>
      repointStandInLines(
        trx,
        company.companyId,
        { journalIds: [journal.id] },
        defaults
      )
    );

  expect(
    await db
      .selectFrom("journalLine")
      .select(["accountId", "accountDefaultRole"])
      .where("id", "=", line.id)
      .executeTakeFirstOrThrow()
  ).toEqual({
    accountId: company.account("shipping-revenue"),
    accountDefaultRole: null
  });
  expect(
    (
      await db
        .selectFrom("intercompanyEliminationLine")
        .select("accountId")
        .where("id", "=", elimination.id)
        .executeTakeFirstOrThrow()
    ).accountId
  ).toBe(company.account("shipping-revenue"));
});
