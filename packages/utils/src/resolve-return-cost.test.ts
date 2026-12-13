// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { expect, it } from "vitest";
import { resolveReturnUnitCost } from "./resolve-return-cost";

it("single consumption row yields its unit cost", () => {
  // shipment consumed 5 units at total cost 50 (negative rows in the ledger)
  expect(resolveReturnUnitCost([{ quantity: -5, cost: -50 }])).toEqual(10);
});

it("empty rows yield null (caller falls back to current cost)", () => {
  expect(resolveReturnUnitCost([])).toBe(null);
});

it("zero-quantity rows yield null instead of dividing by zero", () => {
  expect(resolveReturnUnitCost([{ quantity: 0, cost: 100 }])).toBe(null);
});
