// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { expect, it } from "vitest";
import { settleQuantity, statusAfterQuantityChange } from "./entity-drain";

it("a Scrapped lot stays Scrapped even at zero", () => {
  expect(statusAfterQuantityChange(0, "Scrapped")).toEqual("Scrapped");
  expect(statusAfterQuantityChange(5, "Scrapped")).toEqual("Scrapped");
});

it("settleQuantity: a surviving remainder keeps its status", () => {
  expect(settleQuantity({ quantity: 1 - 0.98, status: "Available" })).toEqual({
    quantity: 0.02,
    status: "Available"
  });
});

it("settleQuantity: refuses a negative settle rather than clamping", () => {
  expect(() => settleQuantity({ quantity: -0.5, status: "Available" })).toThrow(
    "refusing to write a negative tracked quantity"
  );
  // A caller-supplied refusal wins, so each writer explains its own divergence.
  expect(() =>
    settleQuantity({
      quantity: -1,
      status: "Available",
      refusal: "partial consumption must be unconsumed first"
    })
  ).toThrow("partial consumption must be unconsumed first");
});

it("settleQuantity: float noise below a minor unit is not negative", () => {
  // round(-1e-17) is 0, so this settles instead of refusing.
  expect(settleQuantity({ quantity: -1e-17, status: "Available" })).toEqual({
    quantity: 0,
    status: "Consumed"
  });
});
