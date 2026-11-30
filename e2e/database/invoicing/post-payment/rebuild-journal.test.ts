// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A payment's journal built again from its stored rows is the journal its
// posting wrote: the same lines, stand-in roles and dimensions.

import { fixtureDatabase } from "@e2e/helpers/database";
import {
  type InvoicedCompany,
  createInvoicedCompany
} from "@e2e/helpers/payment";
import { expect, test } from "@e2e/helpers/test";
import { sql } from "kysely";
import {
  postPaymentTransaction,
  rebuildPaymentJournals
} from "~/modules/invoicing/invoicing.service";

/** The journal's lines, in a fixed order, with what the parity compares. */
async function postedLines(f: InvoicedCompany, journalId: string) {
  const lines = await f.db
    .selectFrom("journalLine")
    .select([
      "id",
      "accountId",
      "amount",
      "description",
      "accountDefaultRole",
      "documentLineReference"
    ])
    .where("companyId", "=", f.companyId)
    .where("journalId", "=", journalId)
    .execute();
  const dimensions = await f.db
    .selectFrom("journalLineDimension")
    .select(["journalLineId", "dimensionId", "valueId"])
    .where("companyId", "=", f.companyId)
    .where(
      "journalLineId",
      "in",
      lines.map((line) => line.id)
    )
    .execute();
  return sortLines(
    lines.map(({ id, ...line }) => ({
      ...line,
      amount: Number(line.amount),
      dimensions: dimensions
        .filter((dimension) => dimension.journalLineId === id)
        .map(({ dimensionId, valueId }) => ({ dimensionId, valueId }))
    }))
  );
}

function sortLines<T extends { description: string | null; amount: number }>(
  lines: T[]
): T[] {
  return [...lines].sort(
    (a, b) =>
      (a.description ?? "").localeCompare(b.description ?? "") ||
      a.amount - b.amount
  );
}

/** Builds the payment's journal again from its stored rows. */
async function rebuilt(f: InvoicedCompany, paymentId: string) {
  return f.db.transaction().execute(async (trx) => {
    const payment = await trx
      .selectFrom("payment")
      .selectAll()
      .where("id", "=", paymentId)
      .where("companyId", "=", f.companyId)
      .executeTakeFirstOrThrow();
    const [journal] = await rebuildPaymentJournals(
      trx,
      [payment],
      f.companyId,
      {
        postingStatus: "Posted",
        feeByPaymentId: new Map()
      }
    );
    return sortLines(
      journal!.lines.map((line) => ({
        accountId: line.accountId,
        amount: line.amount,
        description: line.description,
        accountDefaultRole: line.accountDefaultRole,
        documentLineReference: line.documentLineReference ?? null,
        dimensions: journal!.dimensions
      }))
    );
  });
}

test("a payment's journal built again from its stored rows equals the journal its posting wrote", async ({
  db
}) => {
  const company = await createInvoicedCompany(db);

  // A Customer dimension, so every line carries the party.
  const [dimension] = await db
    .insertInto("dimension")
    .values({
      name: "Customer",
      entityType: "Customer",
      companyGroupId: company.groupId,
      createdBy: "system"
    })
    .returning("id")
    .execute();
  // An intercompany customer with an empty Intercompany Receivables
  // default, after the cutover: the control falls back to receivables.
  await db
    .updateTable("customer")
    .set({ intercompanyCompanyId: company.companyId })
    .where("id", "=", company.customerId)
    .where("companyId", "=", company.companyId)
    .execute();
  // 165 EUR at 1.1 is 150 base: 100 settles the invoice and 50 stays on
  // account.
  const paymentId = await company.payment({ amount: 165 });
  const { journalId } = await postPaymentTransaction(db, {
    ...company.args,
    paymentId
  });

  const posted = await postedLines(company, journalId!);
  expect(posted).toEqual([
    {
      accountId: company.account("control"),
      amount: -100,
      description: "Accounts Receivable",
      accountDefaultRole: null,
      documentLineReference: company.invoiceId,
      dimensions: [{ dimensionId: dimension!.id, valueId: company.customerId }]
    },
    {
      accountId: company.account("control"),
      amount: -50,
      description: "Accounts Receivable (on-account credit)",
      accountDefaultRole: null,
      documentLineReference: null,
      dimensions: [{ dimensionId: dimension!.id, valueId: company.customerId }]
    },
    {
      accountId: company.account("bank"),
      amount: 150,
      description: "Bank / Cash",
      accountDefaultRole: null,
      documentLineReference: null,
      dimensions: [{ dimensionId: dimension!.id, valueId: company.customerId }]
    }
  ]);
  expect(await rebuilt(company, paymentId)).toEqual(posted);
});

test("two targets whose control lines stand in for different defaults keep their own roles", async ({
  db
}) => {
  const company = await createInvoicedCompany(db);
  await db
    .updateTable("companySettings")
    .set({ accountingCutoverDate: null })
    .where("id", "=", company.companyId)
    .execute();
  // Two invoices whose control lines are stand-ins on the same account,
  // each naming another default.
  const first = await company.invoice();
  const second = await company.invoice();
  await fixtureDatabase(db)
    .transaction()
    .execute(async (trx) => {
      await sql`SET LOCAL session_replication_role = replica`.execute(trx);
      await sql`UPDATE "journalLine" SET "accountDefaultRole" =
            CASE "documentId" WHEN ${first} THEN 'intercompanyReceivablesAccount'
              ELSE 'contractAssetAccount' END
          WHERE "companyId" = ${company.companyId}
            AND "documentId" IN (${first}, ${second})
            AND "accountId" = ${company.account("control")}`.execute(trx);
    });
  // 275 EUR at 1.1: 100 base to each invoice and 50 on account, on the
  // same receivables account as both stand-ins.
  const paymentId = await company.payment({ amount: 275, invoiceId: first });
  await db
    .insertInto("invoiceSettlement")
    .values({
      paymentId,
      targetSalesInvoiceId: second,
      sourceAmount: 110,
      appliedAmount: 100,
      sourceExchangeRate: 99,
      targetExchangeRate: 99,
      appliedDate: "2026-09-01",
      companyId: company.companyId,
      createdBy: "system"
    })
    .execute();
  const { journalId } = await postPaymentTransaction(db, {
    ...company.args,
    paymentId
  });

  const roles = (lines: Awaited<ReturnType<typeof postedLines>>) =>
    lines
      .filter((line) => line.accountId === company.account("control"))
      .map(({ documentLineReference, accountDefaultRole }) => ({
        documentLineReference,
        accountDefaultRole
      }))
      .sort((a, b) =>
        (a.documentLineReference ?? "").localeCompare(
          b.documentLineReference ?? ""
        )
      );
  const expected = [
    // The new on-account credit wants the receivables default, which is
    // set: no stand-in.
    { documentLineReference: null, accountDefaultRole: null },
    {
      documentLineReference: first,
      accountDefaultRole: "intercompanyReceivablesAccount"
    },
    {
      documentLineReference: second,
      accountDefaultRole: "contractAssetAccount"
    }
  ].sort((a, b) =>
    (a.documentLineReference ?? "").localeCompare(b.documentLineReference ?? "")
  );
  expect(roles(await postedLines(company, journalId!))).toEqual(expected);
  expect(roles(await rebuilt(company, paymentId))).toEqual(expected);
});
