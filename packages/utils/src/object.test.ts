// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { patchOf } from "./object";

type Row = { name?: string; quantity?: number };

describe("patchOf", () => {
  it("sets only the named column", () => {
    const patch: Row = patchOf("quantity", 3);
    expect(patch).toEqual({ quantity: 3 });
  });
});
