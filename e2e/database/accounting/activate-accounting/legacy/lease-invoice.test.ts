// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A legacy purchase invoice's Lease line is journaled as `post-purchase-invoice`
// posts it (`resolveLeasePostingLine`): the liability takes the nominal
// payment, and a line the posting would refuse is refused here too.

import { buildLegacyPurchaseInvoiceJournals } from "~/modules/accounting/accounting.service";
import {
  createLeaseInvoices,
  postLeaseAction as postLease
} from "~/modules/purchasing/purchasing.service";
import { invokePosting } from "~/modules/shared/shared.service";
import { handlesOf } from "../../../../helpers/handles";
import { type Lease, createLease } from "../../../../helpers/lease";
import { expect, test } from "../../../../helpers/test";

/** Drafts the invoices due by `asOf` and marks them posted with no journal,
 *  as an invoice posted before accounting was enabled. */
async function legacyInvoices(f: Lease, asOf: string): Promise<string[]> {
  expect(
    (
      await invokePosting(
        handlesOf(f.ctx),
        "post-lease",
        { type: "activate", leaseId: f.leaseId },
        postLease
      )
    ).error
  ).toBeNull();
  const drafted = await invokePosting(
    handlesOf(f.ctx),
    "create-lease-invoices",
    { asOf },
    createLeaseInvoices
  );
  expect(drafted.data?.failures).toEqual([]);
  const invoiceIds = drafted.data!.invoiceIds;
  await f.db
    .updateTable("purchaseInvoice")
    .set({ status: "Open", postingDate: asOf })
    .where("companyId", "=", f.companyId)
    .where("id", "in", invoiceIds)
    .execute();
  const invoices = await f.db
    .selectFrom("purchaseInvoice")
    .select("id")
    .where("companyId", "=", f.companyId)
    .where("id", "in", invoiceIds)
    .orderBy("dateIssued")
    .execute();
  return invoices.map((invoice) => invoice.id);
}

async function build(f: Lease) {
  const company = await f.db
    .selectFrom("company")
    .select("companyGroupId")
    .where("id", "=", f.companyId)
    .executeTakeFirstOrThrow();
  const defaults = await f.db
    .selectFrom("accountDefault")
    .selectAll()
    .where("companyId", "=", f.companyId)
    .executeTakeFirstOrThrow();
  return f.db.transaction().execute((trx) =>
    buildLegacyPurchaseInvoiceJournals(trx, {
      companyId: f.companyId,
      companyGroupId: company.companyGroupId!,
      cutoverDate: "2026-01-01",
      defaults
    })
  );
}

test("a legacy capitalized lease line debits the liability with the nominal payment and its tax to lease expense", async ({
  db
}) => {
  const lease = await createLease(db);
  const [invoiceId] = await legacyInvoices(lease, "2027-01-31");
  await db
    .updateTable("purchaseInvoiceLine")
    .set({ supplierTaxAmount: 825 })
    .where("companyId", "=", lease.companyId)
    .where("invoiceId", "=", invoiceId!)
    .execute();

  const [journal] = await build(lease);
  expect(
    journal!.lines.map(({ accountId, amount }) => ({ accountId, amount }))
  ).toEqual([
    { accountId: lease.accounts.liability, amount: -10000 },
    { accountId: lease.accounts.opex, amount: 825 },
    { accountId: lease.accounts.other, amount: 10825 }
  ]);
});

test("a legacy lease line naming a payment row another line bills is refused", async ({
  db
}) => {
  const lease = await createLease(db);
  const [january, february] = await legacyInvoices(lease, "2027-02-28");
  const lineOf = (invoiceId: string) =>
    db
      .selectFrom("purchaseInvoiceLine")
      .select(["id", "leasePaymentId"])
      .where("companyId", "=", lease.companyId)
      .where("invoiceId", "=", invoiceId)
      .executeTakeFirstOrThrow();
  const januaryLine = await lineOf(january!);
  const februaryLine = await lineOf(february!);
  await db
    .updateTable("purchaseInvoiceLine")
    .set({ leasePaymentId: januaryLine.leasePaymentId })
    .where("companyId", "=", lease.companyId)
    .where("id", "=", februaryLine.id)
    .execute();

  await expect(build(lease)).rejects.toThrow(
    "payment is billed by another invoice line"
  );
});
