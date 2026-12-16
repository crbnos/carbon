// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

// Turning sync on after go-live: the sweep looks back a week, so invoices
// posted earlier never reached the ledger and their payments waited for ever.
// A history send covers what the ledger needs from the go-live date: what was
// posted from it, what was posted before it and is still open, and the posted
// payments of those.

import { collectHistoryCandidates } from "@carbon/ee/accounting";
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
