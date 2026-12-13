// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// An invoice is overdue from the day after its due date, by the company's
// calendar. The database's own day is UTC's, which is a day ahead of a company
// west of it for part of every day, and a day behind one east of it.

import { type Company } from "@tests/helpers/company";
import {
  postServiceInvoice,
  postSuppliesInvoice
} from "@tests/helpers/documents";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";

// At any moment, one of these two is on another day than UTC.
const ZONES = ["Etc/GMT+12", "Pacific/Kiritimati"];

/** Puts the company in `zone` and the invoice's due date `daysAgo` days
 *  before the company's today; returns the status its list shows. */
async function statusWhenDue(
  company: Company,
  invoice: { table: "salesInvoice" | "purchaseInvoice"; id: string },
  zone: string,
  daysAgo: number
) {
  await company.db
    .updateTable("company")
    .set({ timezone: zone })
    .where("id", "=", company.companyId)
    .execute();
  await company.db
    .updateTable(invoice.table)
    .set({
      dateDue: sql<string>`((now() AT TIME ZONE ${zone})::date - ${daysAgo}::int)`
    })
    .where("id", "=", invoice.id)
    .where("companyId", "=", company.companyId)
    .execute();
  const row = await company.db
    .selectFrom(
      invoice.table === "salesInvoice" ? "salesInvoices" : "purchaseInvoices"
    )
    .select("status")
    .where("id", "=", invoice.id)
    .where("companyId", "=", company.companyId)
    .executeTakeFirstOrThrow();
  return row.status;
}

test("a sales invoice is overdue the day after it is due, on the company's calendar", async ({
  company
}) => {
  const invoice = {
    table: "salesInvoice" as const,
    id: await postServiceInvoice(company)
  };
  for (const zone of ZONES) {
    expect([zone, await statusWhenDue(company, invoice, zone, 0)]).toEqual([
      zone,
      "Submitted"
    ]);
    expect([zone, await statusWhenDue(company, invoice, zone, 1)]).toEqual([
      zone,
      "Overdue"
    ]);
  }
});

test("a purchase invoice is overdue the day after it is due, on the company's calendar", async ({
  company
}) => {
  const invoice = {
    table: "purchaseInvoice" as const,
    id: await postSuppliesInvoice(company)
  };
  for (const zone of ZONES) {
    expect([zone, await statusWhenDue(company, invoice, zone, 0)]).toEqual([
      zone,
      "Open"
    ]);
    expect([zone, await statusWhenDue(company, invoice, zone, 1)]).toEqual([
      zone,
      "Overdue"
    ]);
  }
});
