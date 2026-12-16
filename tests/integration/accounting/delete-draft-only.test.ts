// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A delete allowed only on a Draft (journal entry, fixed asset, depreciation
// run) refuses anything else by name. Reporting success for a record it kept
// tells an API caller the entry is gone when it still posts.

import {
  type Company,
  stampCutover,
  USER,
  seedBatch
} from "@tests/helpers/company";
import { expect, test } from "@tests/helpers/test";
import { deleteJournalEntry } from "~/modules/accounting/accounting.service";

async function journal(company: Company, status: "Draft" | "Posted") {
  const periodId = await stampCutover(company);
  const id = `${company.prefix}-je-${status}`;
  await seedBatch(company, (trx) =>
    trx
      .insertInto("journal")
      .values({
        id,
        journalEntryId: `${company.prefix}-JE-${status}`,
        companyId: company.companyId,
        description: "Accrual",
        postingDate: company.cutoverDate,
        accountingPeriodId: periodId,
        sourceType: "Manual",
        status,
        createdBy: USER
      })
      .execute()
  );
  return id;
}

const stillThere = (company: Company, id: string) =>
  company.db
    .selectFrom("journal")
    .select("status")
    .where("id", "=", id)
    .executeTakeFirst();

test("a posted journal entry is refused by its status and kept", async ({
  company,
  client
}) => {
  const id = await journal(company, "Posted");

  const result = await deleteJournalEntry(client, id);

  expect(result).toEqual({
    data: null,
    error: {
      code: "CARBON_RULE",
      message: "Only a Draft journal entry can be deleted; this one is Posted."
    }
  });
  expect(await stillThere(company, id)).toEqual({ status: "Posted" });
});

test("a draft journal entry is deleted", async ({ company, client }) => {
  const id = await journal(company, "Draft");

  const result = await deleteJournalEntry(client, id);

  expect(result).toEqual({ data: null, error: null });
  expect(await stillThere(company, id)).toBeUndefined();
});

test("a journal entry that does not exist is not reported deleted", async ({
  client
}) => {
  const result = await deleteJournalEntry(client, "no-such-journal");

  expect(result.error).toMatchObject({ code: "CARBON_NOT_APPLIED" });
});
