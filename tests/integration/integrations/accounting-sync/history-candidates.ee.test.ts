// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

// Turning sync on after go-live: the sweep looks back a week, so invoices
// posted earlier never reached the ledger and their payments waited for ever.
// A history send covers what the ledger needs from the go-live date: what was
// posted from it, what was posted before it and is still open, and the posted
// payments of those.

import { collectHistoryCandidates } from "@carbon/ee/accounting";
import { seedBatch } from "@tests/helpers/company";
import { createInvoicedCompany } from "@tests/helpers/payment";
import { expect, test } from "@tests/helpers/test";

const NOTHING_ELSE = {
  invoice: false,
  bill: false,
  creditMemo: false,
  supplierCredit: false,
  payment: false,
  journalEntry: false
};

test("a history send takes invoices posted from go-live, earlier ones still open, and the posted payments of those", async ({
  db,
  client
}) => {
  const f = await createInvoicedCompany(db);
  const openBefore = f.invoiceId;
  const paidBefore = await f.invoice();
  const fromGoLive = await f.invoice();
  for (const [id, postingDate, status] of [
    [openBefore, "2026-08-15", "Partially Paid"],
    [paidBefore, "2026-08-15", "Paid"],
    [fromGoLive, "2026-09-10", "Paid"]
  ] as const) {
    await db
      .updateTable("salesInvoice")
      .set({ postingDate, status })
      .where("id", "=", id)
      .where("companyId", "=", f.companyId)
      .execute();
  }
  // Every payment posts 2026-09-01, before go-live.
  const settlesOpen = await f.payment({
    status: "Posted",
    invoiceId: openBefore
  });
  await f.payment({ status: "Posted", invoiceId: paidBefore });
  await f.payment({ status: "Draft", invoiceId: fromGoLive });

  const candidates = await collectHistoryCandidates(client, {
    companyId: f.companyId,
    fromDate: "2026-09-05",
    scope: { ...NOTHING_ELSE, invoice: true, payment: true }
  });

  expect({ ...candidates, invoice: [...candidates.invoice].sort() }).toEqual({
    invoice: [openBefore, fromGoLive].sort(),
    bill: [],
    creditMemo: [],
    supplierCredit: [],
    payment: [settlesOpen],
    journalEntry: []
  });
});

test("a history send takes nothing its integration does not push", async ({
  db,
  client
}) => {
  const f = await createInvoicedCompany(db);
  await db
    .updateTable("salesInvoice")
    .set({ postingDate: "2026-09-10" })
    .where("id", "=", f.invoiceId)
    .where("companyId", "=", f.companyId)
    .execute();

  expect(
    await collectHistoryCandidates(client, {
      companyId: f.companyId,
      fromDate: "2026-09-05",
      scope: NOTHING_ELSE
    })
  ).toEqual({
    invoice: [],
    bill: [],
    creditMemo: [],
    supplierCredit: [],
    payment: [],
    journalEntry: []
  });
});

test("a history send takes an earlier credit applied only to what it sends", async ({
  db,
  client
}) => {
  const f = await createInvoicedCompany(db);
  const closed = await f.invoice();
  const { companyId } = f;
  const memo = (name: string) => `${companyId}-${name}`;
  await seedBatch(f, async (trx) => {
    for (const [id, status] of [
      [f.invoiceId, "Partially Paid"],
      [closed, "Paid"]
    ] as const) {
      await trx
        .updateTable("salesInvoice")
        .set({ postingDate: "2026-08-15", status })
        .where("id", "=", id)
        .where("companyId", "=", companyId)
        .execute();
    }
    await trx
      .insertInto("memo")
      .values(
        (["whole", "shared", "draft"] as const).map((name) => ({
          id: memo(name),
          memoId: name,
          direction: "Credit" as const,
          status: name === "draft" ? ("Draft" as const) : ("Posted" as const),
          customerId: f.customerId,
          memoDate: "2026-08-20",
          currencyCode: "EUR",
          exchangeRate: 1,
          amount: 20,
          companyId,
          createdBy: "system"
        }))
      )
      .execute();
    await trx
      .insertInto("invoiceSettlement")
      .values(
        [
          ["whole", f.invoiceId],
          ["shared", f.invoiceId],
          ["shared", closed],
          ["draft", f.invoiceId]
        ].map(([name, targetSalesInvoiceId]) => ({
          memoId: memo(name!),
          targetSalesInvoiceId: targetSalesInvoiceId!,
          sourceAmount: 10,
          appliedAmount: 10,
          sourceExchangeRate: 1,
          targetExchangeRate: 1,
          appliedDate: "2026-08-20",
          companyId,
          createdBy: "system"
        }))
      )
      .execute();
  });

  const collect = async (creditMemo: boolean) =>
    (
      await collectHistoryCandidates(client, {
        companyId,
        fromDate: "2026-09-05",
        scope: { ...NOTHING_ELSE, invoice: true, creditMemo }
      })
    ).creditMemo;
  expect(await collect(true)).toEqual([memo("whole")]);
  expect(await collect(false)).toEqual([]);
});
