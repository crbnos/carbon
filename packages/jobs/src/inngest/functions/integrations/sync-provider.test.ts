// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { SPEND_DRAIN_ONLY } from "./sync-provider";

// That the claim leaves a retried pull row to its family is in the ERP's
// database tests (ramp-sync-bill.test.ts).

describe("a spend provider's drain", () => {
  it("claims only the pushes its syncers handle", () => {
    expect(SPEND_DRAIN_ONLY).toEqual({
      entityTypes: ["purchaseOrder", "bill"],
      direction: "push-to-accounting"
    });
  });
});
