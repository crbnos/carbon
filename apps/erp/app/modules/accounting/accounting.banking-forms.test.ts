// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { expect, it } from "vitest";
import { bankStatementFormValidator } from "./accounting.models";

it("previews a bank statement but requires the reviewer to confirm before import", () => {
  const statement = {
    bankAccountId: "checking",
    format: "CSV",
    content: "Date,Amount\n12/07/2026,10.22"
  };
  const preview = { ...statement, intent: "preview" };
  const commit = { ...statement, intent: "import" };
  expect(bankStatementFormValidator.parse(preview)).toMatchObject(preview);
  expect(
    bankStatementFormValidator.safeParse(commit).error?.issues
  ).toMatchObject([{ path: ["reviewed"] }]);
  expect(
    bankStatementFormValidator.parse({ ...commit, reviewed: "on" })
  ).toMatchObject(commit);
});
