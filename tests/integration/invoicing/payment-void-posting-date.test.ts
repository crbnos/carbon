// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { parseDate } from "@internationalized/date";
import {
  type Company,
  seedBatch,
  stampCutover,
  USER,
  unwrap
} from "@tests/helpers/company";
import { draftSuppliesInvoice } from "@tests/helpers/documents";
import { handlesOf } from "@tests/helpers/handles";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import {
  postPurchaseInvoice,
  voidPayment
} from "~/modules/invoicing/invoicing.server";
import { postPayment } from "~/modules/invoicing/invoicing.service";
import { invokePosting } from "~/modules/shared/shared.service";

const paid = "2026-11-20";
const voidOn = "2026-11-25";
const finance = {
  "invoicing.payments": "all",
  "invoicing.purchaseInvoices": "all",
  "accounting.journalEntries": ["update"]
} as const;
const noJournalEdit = {
  "invoicing.payments": "all",
  "invoicing.purchaseInvoices": "all"
} as const;

/** A November period from the 2026-11-01 cutover. */
const november = (company: Company) =>
  stampCutover({
    ...company,
    cutoverDate: "2026-11-01",
    periodEnd: "2026-11-30",
    fiscalYear: 2026,
    periodNumber: 11
  });

type Party = "supplier" | "customer";

/** Posts a payment of 30 on `paid`: on account, or settling `invoiceId`. */
async function postedPayment(
  company: Company,
  party: Party,
  { invoiceId, key = "payment" }: { invoiceId?: string; key?: string } = {}
) {
  const paymentId = `${company.prefix}-${party}-${key}`;
  await seedBatch(company, async (trx) => {
    await trx
      .insertInto("payment")
      .values({
        id: paymentId,
        paymentId: `PAY-${party}-${key}`,
        ...(party === "supplier"
          ? { paymentType: "Disbursement", supplierId: company.supplierId }
          : { paymentType: "Receipt", customerId: company.customerId }),
        paymentDate: paid,
        postingDate: paid,
        currencyCode: "USD",
        totalAmount: 30,
        exchangeRate: 1,
        bankAccount: company.account("bank"),
        status: "Draft",
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    if (invoiceId) {
      await trx
        .insertInto("invoiceSettlement")
        .values({
          paymentId,
          targetPurchaseInvoiceId: invoiceId,
          sourceAmount: 30,
          appliedAmount: 30,
          sourceExchangeRate: 1,
          targetExchangeRate: 1,
          appliedDate: paid,
          companyId: company.companyId,
          createdBy: USER
        })
        .execute();
    }
  });
  unwrap(
    await invokePosting(
      handlesOf(company.ctx),
      "post-payment",
      { type: "post", paymentId },
      postPayment
    )
  );
  return paymentId;
}

/** The payment's status and void instant, and every journal it posted, with
 *  the sum of each journal's lines by account. */
async function ledgerOf(company: Company, paymentId: string) {
  const { db, companyId } = company;
  const payment = await db
    .selectFrom("payment")
    .select(["status", "voidedAt"])
    .where("id", "=", paymentId)
    .where("companyId", "=", companyId)
    .executeTakeFirstOrThrow();
  const rows = await db
    .selectFrom("journal")
    .innerJoin("journalLine", (join) =>
      join
        .onRef("journalLine.journalId", "=", "journal.id")
        .onRef("journalLine.companyId", "=", "journal.companyId")
    )
    .select([
      "journal.id",
      "journal.description",
      "journal.status",
      "journal.accountingPeriodId",
      sql<string>`journal."postingDate"::text`.as("postingDate"),
      "journalLine.accountId",
      sql<string>`sum("journalLine".amount)`.as("amount")
    ])
    .where("journal.companyId", "=", companyId)
    .where("journalLine.documentType", "=", "Payment")
    .where("journalLine.documentId", "=", paymentId)
    .groupBy(["journal.id", "journalLine.accountId"])
    .orderBy("journal.journalEntryId")
    .execute();
  const journals = new Map<
    string,
    {
      description: string | null;
      status: string;
      accountingPeriodId: string | null;
      postingDate: string;
      lines: Record<string, number>;
    }
  >();
  for (const row of rows) {
    const journal = journals.get(row.id) ?? {
      description: row.description,
      status: row.status,
      accountingPeriodId: row.accountingPeriodId,
      postingDate: row.postingDate,
      lines: {}
    };
    journal.lines[row.accountId ?? ""] = Number(row.amount);
    journals.set(row.id, journal);
  }
  return { payment, journals: [...journals.values()] };
}

/** The void journal's lines are the posting's, negated. */
const negated = (lines: Record<string, number>) =>
  Object.fromEntries(
    Object.entries(lines).map(([account, amount]) => [account, -amount])
  );

for (const party of ["supplier", "customer"] as const) {
  test(`a ${party} payment voided on a past date reverses on that date, in that date's period, and keeps the void's real instant`, async ({
    company,
    as
  }) => {
    const periodId = await november(company);
    const paymentId = await postedPayment(company, party);
    const before = await ledgerOf(company, paymentId);
    expect(before.journals).toHaveLength(1);
    const startedAt = Date.now();

    unwrap(
      await voidPayment(as.apiKey(finance), { paymentId, postingDate: voidOn })
    );

    const after = await ledgerOf(company, paymentId);
    expect(after.payment.status).toBe("Voided");
    expect(new Date(after.payment.voidedAt!).getTime()).toBeGreaterThanOrEqual(
      startedAt - 1000
    );
    expect(after.journals).toEqual([
      before.journals[0],
      {
        description: expect.stringMatching(/^VOID Payment/),
        status: "Posted",
        accountingPeriodId: periodId,
        postingDate: voidOn,
        lines: negated(before.journals[0]!.lines)
      }
    ]);
  });
}

test("a void with no date, or with today's date, reverses today and needs no Edit on Journal Entries", async ({
  company,
  as
}) => {
  await november(company);
  for (const postingDate of [undefined, company.today]) {
    const paymentId = await postedPayment(company, "supplier", {
      key: postingDate ?? "no-date"
    });
    unwrap(
      await voidPayment(as.apiKey(noJournalEdit), { paymentId, postingDate })
    );
    const { journals } = await ledgerOf(company, paymentId);
    expect(journals.map((journal) => journal.postingDate)).toEqual([
      paid,
      company.today
    ]);
  }
});

test("a void is refused a future date, a date before the cutover, a date before the payment posted, a closed period and a caller without Edit on Journal Entries", async ({
  company,
  as
}) => {
  await november(company);
  const paymentId = await postedPayment(company, "supplier");
  const before = await ledgerOf(company, paymentId);
  const refused = async (
    held: typeof finance | typeof noJournalEdit,
    postingDate: string,
    reason: RegExp
  ) => {
    expect(
      await voidPayment(as.apiKey(held), { paymentId, postingDate })
    ).toBeRefused({ message: expect.stringMatching(reason) });
    expect(await ledgerOf(company, paymentId)).toEqual(before);
  };

  await refused(
    finance,
    parseDate(company.today).add({ days: 1 }).toString(),
    /after today/i
  );
  await refused(finance, "2026-10-31", /before the accounting cutover/i);
  await refused(finance, "2026-11-19", /posted on 2026-11-20/);
  await refused(noJournalEdit, voidOn, /Edit on Journal Entries/);
  await seedBatch(company, (trx) =>
    trx
      .updateTable("accountingPeriod")
      .set({ closeStatus: "Closed" })
      .where("companyId", "=", company.companyId)
      .where("startDate", "<=", voidOn)
      .where("endDate", ">=", voidOn)
      .execute()
  );
  await refused(finance, voidOn, /November 2026.*closed/);
});

test("a second void is a no-op, whatever date it asks for", async ({
  company,
  as
}) => {
  await november(company);
  const paymentId = await postedPayment(company, "supplier");
  const caller = as.apiKey(finance);
  unwrap(await voidPayment(caller, { paymentId, postingDate: voidOn }));
  const voided = await ledgerOf(company, paymentId);
  unwrap(await voidPayment(caller, { paymentId, postingDate: "2026-11-28" }));
  unwrap(await voidPayment(caller, { paymentId }));
  expect(await ledgerOf(company, paymentId)).toEqual(voided);
});

test("voiding a payment that settled an invoice restores its balance, and releases the payment's settlement on the void date", async ({
  company,
  as
}) => {
  await november(company);
  const caller = as.apiKey(finance);
  const invoiceId = await draftSuppliesInvoice(company, {
    dateIssued: "2026-11-10"
  });
  unwrap(
    await postPurchaseInvoice(caller, { invoiceId, postingDate: "2026-11-10" })
  );
  const balance = async () =>
    Number(
      (
        await company.db
          .selectFrom("purchaseInvoices")
          .select("balance")
          .where("id", "=", invoiceId)
          .where("companyId", "=", company.companyId)
          .executeTakeFirstOrThrow()
      ).balance
    );
  expect(await balance()).toBe(60);
  const paymentId = await postedPayment(company, "supplier", { invoiceId });
  expect(await balance()).toBe(30);

  unwrap(await voidPayment(caller, { paymentId, postingDate: voidOn }));

  expect(await balance()).toBe(60);
  // The release a later payment is checked against
  // (`refuseCreditReleasedAfter`) is the latest of the payment's journals
  // other than its posting: the void, on the date asked.
  const release = await company.db
    .selectFrom("journal")
    .innerJoin("journalLine", (join) =>
      join
        .onRef("journalLine.journalId", "=", "journal.id")
        .onRef("journalLine.companyId", "=", "journal.companyId")
    )
    .innerJoin("payment", (join) =>
      join
        .onRef("payment.id", "=", "journalLine.documentId")
        .onRef("payment.companyId", "=", "journalLine.companyId")
    )
    .select(sql<string>`max(journal."postingDate")::text`.as("releasedOn"))
    .where("journal.companyId", "=", company.companyId)
    .where("journalLine.documentType", "=", "Payment")
    .where("journalLine.documentId", "=", paymentId)
    .where("journal.sourceType", "=", "Payment")
    .whereRef("journal.id", "!=", "payment.journalId")
    .executeTakeFirstOrThrow();
  expect(release.releasedOn).toBe(voidOn);
});

// Before the cutover a void reverses each journal on its own date, so the
// cutover's enable nets them: no other date can be honored.
test("before the cutover a void refuses a past date, and today's date keeps the reversal on the payment's own date", async ({
  company,
  as
}) => {
  const paymentId = await postedPayment(company, "supplier");
  const caller = as.apiKey(finance);
  const before = await ledgerOf(company, paymentId);
  expect(before.journals[0]).toMatchObject({
    status: "Provisional",
    postingDate: paid
  });

  expect(
    await voidPayment(caller, { paymentId, postingDate: voidOn })
  ).toBeRefused({ message: expect.stringMatching(/not enabled/) });
  expect(await ledgerOf(company, paymentId)).toEqual(before);

  unwrap(await voidPayment(caller, { paymentId, postingDate: company.today }));
  const { journals } = await ledgerOf(company, paymentId);
  expect(journals.map((journal) => journal.postingDate)).toEqual([paid, paid]);
});

test("a posting date is refused on a post: a payment posts on its payment date", async ({
  company
}) => {
  await november(company);
  const paymentId = `${company.prefix}-draft`;
  await seedBatch(company, (trx) =>
    trx
      .insertInto("payment")
      .values({
        id: paymentId,
        paymentId: "PAY-draft",
        paymentType: "Disbursement",
        supplierId: company.supplierId,
        paymentDate: paid,
        currencyCode: "USD",
        totalAmount: 30,
        exchangeRate: 1,
        bankAccount: company.account("bank"),
        status: "Draft",
        companyId: company.companyId,
        createdBy: USER
      })
      .execute()
  );
  const posted = await invokePosting(
    handlesOf(company.ctx),
    "post-payment",
    { type: "post", paymentId, postingDate: voidOn },
    postPayment
  );
  expect(posted.error?.message).toMatch(/posts on its payment date/);
});
