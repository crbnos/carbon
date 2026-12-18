// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Postings on an earlier day. With accounting on, most postings are dated
// today; a report that spans months needs them on other days.

import { parseDate } from "@internationalized/date";
import { type Company, stampCutover } from "./company";
import { withoutTriggers } from "./database";

/** The two whole months before today's, each with the date of its `day`. */
export function monthsBefore(company: Pick<Company, "cutoverDate">) {
  const thisMonth = parseDate(company.cutoverDate);
  const month = (ago: number) => {
    const startDate = thisMonth.subtract({ months: ago });
    return {
      startDate: startDate.toString(),
      endDate: startDate.add({ months: 1 }).subtract({ days: 1 }).toString(),
      day: (day: number) => startDate.set({ day }).toString()
    };
  };
  return { first: month(2), second: month(1) };
}

/** Starts the company's ledger on the first day of `monthsBefore().first`. */
export async function openLedger(company: Company) {
  const months = monthsBefore(company);
  await stampCutover({ ...company, cutoverDate: months.first.startDate });
  return months;
}

/** Runs `action` and dates what it posted today `date`. A posted row's date
 *  is guarded, so the rows change with triggers off. */
export async function postedOn<T>(
  company: Company,
  date: string,
  action: () => Promise<T>
): Promise<T> {
  const result = await action();
  await withoutTriggers(company.db, async (trx) => {
    for (const table of [
      "journal",
      "itemLedger",
      "costLedger",
      "receipt",
      "shipment",
      "salesInvoice",
      "memo"
    ] as const) {
      await trx
        .updateTable(table)
        .set({ postingDate: date })
        .where("companyId", "=", company.companyId)
        .where("postingDate", "=", company.today)
        .execute();
    }
  });
  return result;
}
