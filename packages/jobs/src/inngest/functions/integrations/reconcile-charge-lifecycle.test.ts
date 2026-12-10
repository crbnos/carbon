// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The reconcile half of a card void. The syncer half (delete remotely, mark
// the mapping voided only on confirmed deletion) is pinned by the Xero and
// QuickBooks charge tests in @carbon/ee.
import { describe, expect, it } from "vitest";
import { providerSupportsNativeVoid } from "./reconcile-executor";

describe("providerSupportsNativeVoid", () => {
  it.each([
    ["charge", "xero", true],
    ["charge", "quickbooks", true],
    ["charge", "rillet", true],
    // Invoices and bills fall back to the default set: Rillet deletes, Xero voids.
    ["invoice", "xero", true],
    ["bill", "xero", true],
    ["invoice", "quickbooks", false],
    ["invoice", "rillet", true]
  ] as const)("%s on %s: %s", (entityType, providerId, expected) => {
    expect(providerSupportsNativeVoid(entityType, providerId)).toBe(expected);
  });
});
