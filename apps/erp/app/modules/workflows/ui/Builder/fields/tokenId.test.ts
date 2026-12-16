// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { decodeTokenId, leafOfLabel, refLabel, refLeafLabel } from "./tokenId";

describe("token id codec", () => {
  it("returns undefined for anything it did not write", () => {
    expect(decodeTokenId("not json")).toBeUndefined();
    expect(decodeTokenId("null")).toBeUndefined();
    expect(decodeTokenId(JSON.stringify({ kind: "ref" }))).toBeUndefined();
    expect(
      decodeTokenId(JSON.stringify({ kind: "text", path: [] }))
    ).toBeUndefined();
    expect(
      decodeTokenId(JSON.stringify({ kind: "item", path: [1] }))
    ).toBeUndefined();
  });
});

describe("refLabel", () => {
  it("falls back to the id when the node is gone", () => {
    const ref = {
      kind: "ref" as const,
      nodeId: "n1",
      output: "record",
      path: []
    };
    expect(refLabel(ref, undefined)).toBe("n1 › Record");
  });
});

describe("refLeafLabel", () => {
  it("falls back to the output when there is no path", () => {
    expect(
      refLeafLabel({ kind: "ref", nodeId: "n1", output: "record", path: [] })
    ).toBe("Record");
  });

  it("returns the last path segment", () => {
    expect(
      refLeafLabel({
        kind: "ref",
        nodeId: "n1",
        output: "record",
        path: ["customer", "name"]
      })
    ).toBe("name");
  });

  it("names the loop item when an item ref has no path", () => {
    expect(refLeafLabel({ kind: "item", path: [] })).toBe("Current item");
  });
});

describe("leafOfLabel", () => {
  it("takes the last segment of a rendered label", () => {
    expect(leafOfLabel("when-order-created › record › customer")).toBe(
      "customer"
    );
  });
});
