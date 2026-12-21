// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { motorLine } from "./data/motor-line/index.ts";
import type { Dataset } from "./types.ts";
import { validateDataset } from "./validate.ts";

const base = (patch: Partial<Dataset> = {}): Dataset => ({
  ...motorLine,
  ...patch
});

describe("a walkthrough dataset", () => {
  it("passes the structural rules without demo coverage", () => {
    expect(validateDataset(base())).toEqual([]);
  });
});
