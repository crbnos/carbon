// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { topologyRows } from "./topology-rows";

describe("topologyRows", () => {
  it("throws, naming the company, when the integration read failed", () => {
    expect(() =>
      topologyRows(
        { data: null, error: { message: "connection reset" } },
        "co_1"
      )
    ).toThrow(/co_1.*connection reset/);
  });

  it("is empty only when the read came back empty", () => {
    expect(topologyRows({ data: [], error: null }, "co_1")).toEqual([]);
    expect(
      topologyRows({ data: [{ id: "ramp" }], error: null }, "co_1")
    ).toEqual([{ id: "ramp" }]);
  });
});
