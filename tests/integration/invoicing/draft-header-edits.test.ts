// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { parseDate } from "@internationalized/date";
import { keyCaller } from "@tests/helpers/callers";
import { type Company, seedBatch, USER } from "@tests/helpers/company";
import { runBehindWrite } from "@tests/helpers/row-lock-race";
import { expect, test } from "@tests/helpers/test";
import { describe } from "vitest";
import {
  updateMemo,
  updatePayment
} from "~/modules/invoicing/invoicing.server";

type Header = "payment" | "memo";
type Status = "Draft" | "Posted" | "Voided";
type Caller = Parameters<typeof updatePayment>[0];

const INVOICING = { invoicing: "all" } as const;
const idOf = (company: Company, suffix: string) =>
  `${company.prefix}-${suffix}`;
const editDate = (company: Company) =>
  parseDate(company.today).add({ days: 7 }).toString();

async function headers(company: Company, status: Status = "Draft") {
  const common = {
    status,
    postingDate: status === "Draft" ? null : company.today,
    currencyCode: "USD",
    exchangeRate: 1,
    customerId: company.customerId,
    companyId: company.companyId,
    createdBy: USER
  };

  await seedBatch(company, async (trx) => {
    await trx
      .insertInto("currency")
      .values({
        code: "EUR",
        decimalPlaces: 2,
        companyGroupId: company.groupId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("account")
      .values({
        id: idOf(company, "second-bank"),
        name: "Second bank",
        class: "Asset",
        incomeBalance: "Balance Sheet",
        companyGroupId: company.groupId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("customer")
      .values({
        id: idOf(company, "second-customer"),
        readableId: "CUS-2",
        name: "Second customer",
        companyId: company.companyId
      })
      .execute();
    await trx
      .insertInto("taxCode")
      .values({
        id: idOf(company, "tax"),
        name: "Local tax",
        calculationType: "Normal",
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("taxCodeComponent")
      .values({
        taxCodeId: idOf(company, "tax"),
        name: "Local tax",
        sequence: 1,
        taxPercent: 0.08,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("payment")
      .values({
        ...common,
        id: idOf(company, "payment"),
        paymentId: "PAY-1",
        paymentType: "Receipt",
        paymentDate: company.today,
        totalAmount: 100,
        bankAccount: company.account("bank"),
        postError: status === "Draft" ? "Check the bank account" : null
      })
      .execute();
    await trx
      .insertInto("memo")
      .values({
        ...common,
        id: idOf(company, "memo"),
        memoId: "MEM-1",
        direction: "Credit",
        memoDate: company.today,
        amount: 100
      })
      .execute();
  });
}

const readHeader = (company: Company, table: Header) =>
  company.db
    .selectFrom(table)
    .selectAll()
    .where("companyId", "=", company.companyId)
    .where("id", "=", idOf(company, table))
    .executeTakeFirstOrThrow();

const paymentEdit = (company: Company, id = idOf(company, "payment")) => ({
  id,
  paymentId: "PAY-2",
  paymentType: "Disbursement" as const,
  supplierId: company.supplierId,
  paymentDate: editDate(company),
  currencyCode: "EUR",
  exchangeRate: 1.25,
  totalAmount: 500,
  bankAccount: idOf(company, "second-bank"),
  reference: "Bank transfer",
  memo: "Supplier payment",
  customFields: { remittance: true }
});

const memoEdit = (company: Company, id = idOf(company, "memo")) => ({
  id,
  memoId: "MEM-2",
  direction: "Debit" as const,
  customerId: idOf(company, "second-customer"),
  memoDate: editDate(company),
  currencyCode: "EUR",
  exchangeRate: 1.25,
  netAmount: 125,
  taxCodeId: idOf(company, "tax"),
  reference: "Adjustment",
  notes: "Delivery charge",
  customFields: { confirmed: true }
});

test("edits the full header of a Draft payment and clears the prior post error", async ({
  as,
  company
}) => {
  await headers(company);
  const input = paymentEdit(company);
  const edited = await updatePayment(as.employee(INVOICING), input);

  expect(edited).toBeOk({ id: input.id, paymentId: input.paymentId });
  expect(await readHeader(company, "payment")).toMatchObject({
    ...input,
    status: "Draft",
    customerId: null,
    postError: null
  });
});

test("saves three identical concurrent Draft memo edits and computes tax", async ({
  as,
  company,
  connect
}) => {
  await headers(company);
  const { netAmount, ...input } = memoEdit(company);
  const caller = as.employee(INVOICING);
  const edits = await runBehindWrite(
    connect,
    company.db,
    (trx) =>
      trx
        .selectFrom("memo")
        .select("id")
        .where("id", "=", input.id)
        .where("companyId", "=", company.companyId)
        .forUpdate()
        .executeTakeFirstOrThrow(),
    () =>
      Promise.all(
        [1, 2, 3].map(() => updateMemo(caller, { ...input, netAmount }))
      ),
    3
  );

  for (const edited of edits) {
    expect(edited).toBeOk({ id: input.id, memoId: input.memoId });
  }
  expect(await readHeader(company, "memo")).toMatchObject({
    ...input,
    status: "Draft",
    amount: 135,
    taxAmount: 10
  });
});

describe.each([
  {
    table: "payment" as const,
    edit: (ctx: Caller, company: Company, id?: string) =>
      updatePayment(ctx, paymentEdit(company, id)),
    message: "Only draft payments can be edited"
  },
  {
    table: "memo" as const,
    edit: (ctx: Caller, company: Company, id?: string) =>
      updateMemo(ctx, memoEdit(company, id)),
    message: "Only draft memos can be edited"
  }
])("$table header", ({ table, edit, message }) => {
  test.for(["Posted", "Voided"] as const)(
    "refuses an edit and its retry while %s, leaving the whole row unchanged",
    async (status, { as, company }) => {
      await headers(company, status);
      const before = await readHeader(company, table);
      const caller = as.apiKey(INVOICING);

      expect(await edit(caller, company)).toBeRefused({
        category: "rule",
        message
      });
      expect(await edit(caller, company)).toBeRefused({
        category: "rule",
        message
      });
      expect(await readHeader(company, table)).toEqual(before);
    }
  );

  test("refuses an edit waiting behind a post when the post commits", async ({
    as,
    company,
    connect
  }) => {
    await headers(company);
    const before = await readHeader(company, table);
    const caller = as.employee(INVOICING);
    const edited = await runBehindWrite(
      connect,
      company.db,
      (trx) =>
        trx
          .updateTable(table)
          .set({ status: "Posted", postingDate: company.today })
          .where("id", "=", idOf(company, table))
          .where("companyId", "=", company.companyId)
          .where("status", "=", "Draft")
          .returning("id")
          .executeTakeFirstOrThrow(),
      async () => edit(caller, company)
    );

    // A payment that changed after validation already has a stale-edit response.
    expect(edited).toBeRefused(
      table === "payment"
        ? {
            category: "conflict",
            message: "The payment changed. Reload it before saving."
          }
        : { category: "rule", message }
    );
    expect(await readHeader(company, table)).toEqual({
      ...before,
      status: "Posted",
      postingDate: company.today
    });
  });

  test("keeps the not-found refusal for an absent row or another company's row", async ({
    as,
    company,
    otherCompany
  }) => {
    await headers(otherCompany);
    const before = await readHeader(otherCompany, table);
    const caller = as.apiKey(INVOICING, {
      caller: await keyCaller(company, {
        "invoicing.payments": "Full",
        "invoicing.creditMemos": "Full"
      })
    });

    const missing = idOf(company, "missing");
    const foreign = idOf(otherCompany, table);
    for (const id of [missing, foreign]) {
      expect(await edit(caller, company, id)).toBeRefused({
        category: "notFound",
        message:
          table === "payment"
            ? "No matching record was found."
            : `memo ${id} was not found`
      });
    }
    expect(await readHeader(otherCompany, table)).toEqual(before);
  });
});
