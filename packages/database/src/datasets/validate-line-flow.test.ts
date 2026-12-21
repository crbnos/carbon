// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { motor } from "./data/motor/index.ts";
import { validateDataset } from "./validate.ts";

// A copy of motor with the line-flow fields patched in. Only the touched
// sections are copied: the dataset holds functions structuredClone refuses.

describe("line-flow validation", () => {
  it("accepts motor as it ships", () => {
    expect(validateDataset(motor)).toEqual([]);
  });

  // Every refusal is of the serials, and says which rule they break.
});
