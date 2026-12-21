// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import type { BuilderEdge, BuilderNode } from "~/modules/workflows/types";
import { layoutPositions } from "./layout";

const node = (
  id: string,
  type: BuilderNode["type"] = "action"
): BuilderNode => ({
  id,
  name: id,
  type,
  position: { x: 0, y: 0 },
  data: {}
});

const edge = (source: string, target: string): BuilderEdge => ({
  id: `${source}->${target}`,
  source,
  target,
  sourceHandle: "out",
  targetHandle: "in"
});

describe("layoutPositions", () => {
  it("lays a chain out left to right", () => {
    const nodes = [node("a", "trigger"), node("b"), node("c")];
    const positions = layoutPositions(nodes, [edge("a", "b"), edge("b", "c")]);

    expect(Object.keys(positions).sort()).toEqual(["a", "b", "c"]);
    expect(positions.a.x).toBeLessThan(positions.b.x);
    expect(positions.b.x).toBeLessThan(positions.c.x);
  });
});
