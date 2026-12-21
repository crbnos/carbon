// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import {
  intercompanyTransactionValidator,
  journalEntryReverseValidator,
  journalEntryValidator
} from "./accounting.models";

const REFUSAL = {
  path: ["postingDate"],
  message:
    "The year 25 is before 1900. Check the date and enter all four digits of the year."
};
const intercompany = {
  sourceCompanyId: "source",
  targetCompanyId: "target",
  amount: "100",
  currencyCode: "USD",
  description: "Shared rent",
  debitAccountId: "bank",
  creditAccountId: "sales"
};

describe("a posting date in the year 25", () => {
  it("is refused on the Posting Date field of a journal entry", () => {
    const parsed = journalEntryValidator.safeParse({
      postingDate: "0025-12-16"
    });
    expect(parsed.error?.issues).toMatchObject([REFUSAL]);
  });

  it("is refused on the Posting Date field of an intercompany transaction", () => {
    const parsed = intercompanyTransactionValidator.safeParse({
      ...intercompany,
      postingDate: "0025-12-16"
    });
    expect(parsed.error?.issues).toMatchObject([REFUSAL]);
  });

  it("is accepted for a reversal, which can correct an entry on its own date", () => {
    const parsed = journalEntryReverseValidator.safeParse({
      postingDate: "0025-12-16"
    });
    expect(parsed.success).toBe(true);
  });
});

it("an intercompany transaction needs no posting date", () => {
  expect(intercompanyTransactionValidator.safeParse(intercompany).success).toBe(
    true
  );
});
