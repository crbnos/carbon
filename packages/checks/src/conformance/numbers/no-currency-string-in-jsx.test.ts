// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { noCurrencyStringInJsx } from "./no-currency-string-in-jsx";

// The plugin rule's own cases are in sources/oxlint.test.ts.
describe("noCurrencyStringInJsx", () => {
  it("no-currency-string-in-jsx: reports the plugin's findings and no other rule's", () => {
    const violation = (snippet: string) => ({
      file: "apps/erp/app/modules/sales/ui/Quotes/QuoteSummary.tsx",
      line: 12,
      snippet,
      message: "Render the amount with <Money>."
    });
    expect(
      noCurrencyStringInJsx.find({
        findings: [
          {
            checkId: "no-currency-string-in-jsx",
            violation: violation("formatter.format(total)")
          },
          {
            checkId: "route-action-shape",
            violation: violation('client.from("job").update')
          }
        ]
      })
    ).toEqual([violation("formatter.format(total)")]);
  });
});
