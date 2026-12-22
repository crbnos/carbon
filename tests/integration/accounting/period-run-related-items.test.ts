// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A run's Documents panel takes journal ids from the caller, so it names only
// run journals of a run page the caller holds, never any journal by id.
import type { Company } from "@tests/helpers/company";
import { expect, test } from "@tests/helpers/test";
import { getPeriodRunRelatedItems } from "~/modules/accounting/accounting.server";

async function insertJournal(
  company: Company,
  sourceType: "Manual" | "Asset Depreciation" | "Revenue Recognition"
) {
  const { id } = await company.db
    .insertInto("journal")
    .values({
      journalEntryId: `${company.prefix}-${sourceType}`,
      companyId: company.companyId,
      sourceType,
      status: "Provisional",
      postingDate: "2026-11-30",
      createdBy: "system"
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  return id;
}

test("names only the run journals of the pages the caller holds", async ({
  company,
  as
}) => {
  const manual = await insertJournal(company, "Manual");
  const depreciation = await insertJournal(company, "Asset Depreciation");
  const recognition = await insertJournal(company, "Revenue Recognition");
  const journalIds = [manual, depreciation, recognition];

  const ids = async (held: Parameters<typeof as.employee>[0]) => {
    const result = await getPeriodRunRelatedItems(as.employee(held), {
      periodEnd: "2026-11-30",
      journalIds
    });
    expect(result).toBeOk();
    return result
      .unwrap()
      .journals.map((journal) => journal.id)
      .sort();
  };

  expect(await ids({ "accounting.depreciation": ["view"] })).toEqual([
    depreciation
  ]);
  expect(await ids({ "accounting.revenueRecognition": ["view"] })).toEqual([
    recognition
  ]);
  expect(
    await ids({
      "accounting.depreciation": ["view"],
      "accounting.revenueRecognition": ["view"]
    })
  ).toEqual([depreciation, recognition].sort());
});
