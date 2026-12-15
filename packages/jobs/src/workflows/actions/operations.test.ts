// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { chooseComputation } from "./operations";

// What each calculation answers, from whose rows, is in the database tests
// (tests/integration/workflows/operations.test.ts).

describe("chooseComputation", () => {
  it("refuses an id it has no implementation for", () => {
    expect(chooseComputation("purchaseOrder.vibes", {})).toEqual({
      ok: false,
      error: "This calculation is no longer available."
    });
  });

  it("refuses a record that was not supplied", () => {
    expect(
      chooseComputation("purchaseOrder.total", {
        purchaseOrder: { kind: "primitive", of: "null", value: null }
      })
    ).toEqual({
      ok: false,
      error: "This calculation needs a record to work from."
    });
  });
});
