// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { insertAt } from "./VariableInput";

describe("insertAt", () => {
  it("puts the variable at the caret and the caret after it", () => {
    expect(insertAt("SN-", "{serial}", 3)).toEqual({
      value: "SN-{serial}",
      caret: 11
    });
    expect(insertAt("Lot  of", "{lot}", 4)).toEqual({
      value: "Lot {lot} of",
      caret: 9
    });
  });

  it("replaces the selected text, and stays inside a value that got shorter", () => {
    expect(insertAt("Ref: XXX", "{ref}", 5, 8)).toEqual({
      value: "Ref: {ref}",
      caret: 10
    });
    expect(insertAt("ab", "{x}", 9, 12)).toEqual({ value: "ab{x}", caret: 5 });
  });
});
