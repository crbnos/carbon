// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { ValueOrRef } from "@carbon/ee/workflows";
import { describe, expect, it } from "vitest";
import { encodeTokenId } from "./tokenId";
import { fromEditorParts, toEditorParts, withoutEdgeSpace } from "./valueParts";

const names: Record<string, string> = { n1: "when-order-created" };
const nodeName = (id: string) => names[id];

const ref = {
  kind: "ref" as const,
  nodeId: "n1",
  output: "record",
  path: ["customer"]
};

const COLLAPSE = { collapseSingleRef: true };

describe("fromEditorParts", () => {
  it("is undefined when the field is empty", () => {
    expect(fromEditorParts([], COLLAPSE)).toBeUndefined();
    expect(
      fromEditorParts([{ kind: "text", text: "" }], COLLAPSE)
    ).toBeUndefined();
  });

  it("drops a token it cannot decode instead of writing junk", () => {
    expect(
      fromEditorParts([{ kind: "token", id: "garbage", label: "x" }], COLLAPSE)
    ).toBeUndefined();
  });
});

describe("round trip", () => {
  const cases: ValueOrRef[] = [
    { kind: "literal", type: { kind: "primitive", of: "string" }, value: "hi" },
    ref,
    { kind: "item", path: [] },
    { kind: "template", parts: [{ kind: "text", text: "Hi " }, ref] }
  ];

  for (const value of cases) {
    it(`survives editor conversion: ${value.kind}`, () => {
      expect(fromEditorParts(toEditorParts(value, nodeName), COLLAPSE)).toEqual(
        value
      );
    });
  }

  it("shows the node name but stores the node id", () => {
    const [part] = toEditorParts(ref, nodeName);
    if (part.kind !== "token") throw new Error("expected a token");
    expect(part.label).toContain("When Order Created");
    expect(part.label).not.toContain("n1");
    expect(fromEditorParts([part], COLLAPSE)).toEqual(ref);
  });
});

// A template always reads as text, so collapsing is what decides whether a clause can
// still offer "greater than" / "less than" on a number.
describe("withoutEdgeSpace", () => {
  const token = {
    kind: "token" as const,
    id: encodeTokenId(ref),
    label: "total"
  };
  const space = { kind: "text" as const, text: " " };

  it("collapses to a bare ref once the trailing space is gone", () => {
    const parts = withoutEdgeSpace([token, space]);
    expect(fromEditorParts(parts, COLLAPSE)).toEqual(ref);
  });

  it("collapses to a bare ref when a removed token left a space before it", () => {
    const parts = withoutEdgeSpace([space, token, space]);
    expect(fromEditorParts(parts, COLLAPSE)).toEqual(ref);
  });

  it("keeps the words before it", () => {
    expect(withoutEdgeSpace([token, { kind: "text", text: " kg  " }])).toEqual([
      token,
      { kind: "text", text: " kg" }
    ]);
  });

  it("keeps the words after leading space", () => {
    expect(
      withoutEdgeSpace([{ kind: "text", text: "  Order " }, token])
    ).toEqual([{ kind: "text", text: "Order " }, token]);
  });

  it("leaves plain text alone, where a trailing space may be deliberate", () => {
    const parts = [{ kind: "text" as const, text: "Note: " }];
    expect(withoutEdgeSpace(parts)).toBe(parts);
  });
});
