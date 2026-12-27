// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { innermostHit } from "./tree-drop";

const box = (
  id: string,
  top: number,
  bottom: number,
  left = 0,
  right = 400
) => ({
  id,
  box: { top, bottom, left, right }
});

describe("innermostHit", () => {
  // Op 1's block holds its header and a step; Op 2's block starts below it.
  const places = [
    box("op1-block", 0, 200),
    box("op1-header", 0, 56),
    box("op1-step", 56, 88),
    box("op2-block", 200, 400),
    box("op2-header", 200, 256)
  ];

  it("takes the operation header under the pointer, not the next operation's", () => {
    expect(innermostHit({ x: 10, y: 30 }, places)?.id).toBe("op1-header");
    expect(innermostHit({ x: 10, y: 210 }, places)?.id).toBe("op2-header");
  });

  it("takes the smallest place holding the pointer: a row over its block", () => {
    expect(innermostHit({ x: 10, y: 70 }, places)?.id).toBe("op1-step");
  });

  it("takes the block where no row holds the pointer", () => {
    expect(innermostHit({ x: 10, y: 150 }, places)?.id).toBe("op1-block");
  });

  it("takes nothing off every place, or over an empty one", () => {
    expect(innermostHit({ x: 10, y: 500 }, places)).toBeNull();
    expect(innermostHit({ x: 500, y: 30 }, places)).toBeNull();
    expect(innermostHit({ x: 0, y: 0 }, [box("collapsed", 0, 0)])).toBeNull();
  });
});
