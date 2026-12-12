// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import {
  childWbsCode,
  computeWbsCodes,
  type WbsNode,
  wbsSequence
} from "./wbs";

let sequence = 0;
const node = (
  id: string,
  parentId: string | null,
  sortOrder: number,
  extra: Partial<WbsNode> = {}
): WbsNode => ({
  id,
  parentId,
  type: "Task",
  sortOrder,
  sequence: ++sequence,
  wbsCode: null,
  ...extra
});

const codesOf = (nodes: WbsNode[]) =>
  Object.fromEntries(computeWbsCodes(nodes).codes);

describe("computeWbsCodes", () => {
  it("breaks a sort order tie by the readable id sequence", () => {
    const codes = codesOf([
      node("A", null, 1),
      node("late", "A", 1, { sequence: 9 }),
      node("early", "A", 1, { sequence: 3 })
    ]);
    expect(codes.early).toBe("1.1");
    expect(codes.late).toBe("1.2");
  });

  it("skips a Parameter and its subtree without shifting siblings", () => {
    const codes = codesOf([
      node("A", null, 1),
      node("t1", "A", 1),
      node("p", "A", 2, { type: "Parameter" }),
      node("pp", "p", 1, { type: "Parameter" }),
      node("t2", "A", 3)
    ]);
    expect(codes.t2).toBe("1.2");
    expect(codes.p).toBeUndefined();
    expect(codes.pp).toBeUndefined();
  });

  it("reports a pinned code that collides with a derived one", () => {
    const { duplicates } = computeWbsCodes([
      node("A", null, 1),
      node("a1", "A", 1),
      node("a2", "A", 2),
      node("a3", "A", 3, { wbsCode: "1.2" })
    ]);
    expect([...duplicates]).toEqual(["1.2"]);
  });
});

describe("childWbsCode", () => {
  it("appends the position", () => {
    expect(childWbsCode("1.2", 4)).toBe("1.2.4");
    expect(childWbsCode("1.0", 4)).toBe("1.4");
  });
});

describe("wbsSequence", () => {
  it("reads the number after the last dash", () => {
    expect(wbsSequence("OB2-17")).toBe(17);
    expect(wbsSequence("TPL-A-3")).toBe(3);
  });
});
