// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The refusal text keys off the table PostgREST names in an RLS error; this
// pins that the real message still names it.
import { describeCause } from "@carbon/utils/error-reason";
import { keyCaller } from "@tests/helpers/callers";
import { expect, test } from "@tests/helpers/test";

test("an RLS refusal on a journal insert names the journal table", async ({
  company
}) => {
  // A key with a grant outside Accounting: no Journal Entries, no Intercompany.
  const caller = await keyCaller(company, { "production.jobs": "View" });

  const { error } = await caller.from("journal").insert({
    companyId: company.companyId,
    journalEntryId: "JE-RLS-1",
    status: "Draft"
  });

  expect(error?.code).toBe("42501");
  expect(error?.message).toContain('for table "journal"');
  expect(describeCause(error)).toEqual({
    code: "forbidden",
    values: { table: "journal" }
  });
});
