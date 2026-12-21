// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";

import { humanizeField, labelText } from "./meta";

describe("labelText", () => {
  it("returns the label text, not the generated message id", () => {
    expect(labelText("purchaseOrder.created")).toBe(
      "A purchase order is created"
    );
    expect(labelText("purchaseOrder.created")).not.toBe("U2ehIB");
  });

  it("returns undefined for an unknown key", () => {
    expect(labelText("nope.not.a.key")).toBeUndefined();
  });
});

describe("humanizeField", () => {
  it("turns a camelCase field into a sentence-case label", () => {
    expect(humanizeField("orderTotal")).toBe("Order total");
  });
});
