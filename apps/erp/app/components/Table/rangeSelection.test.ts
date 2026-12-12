// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { clickSelects, rangeBetween } from "./rangeSelection";

const ids = ["a", "b", "c", "d", "e"];

describe("rangeBetween", () => {
  it("returns the same range when the click is above the anchor", () => {
    expect(rangeBetween(ids, "d", "b")).toEqual(["b", "c", "d"]);
  });

  it("returns null with no anchor", () => {
    expect(rangeBetween(ids, null, "c")).toBeNull();
  });

  it("returns null when the anchor is no longer visible", () => {
    expect(rangeBetween(ids, "gone", "c")).toBeNull();
  });

  it("returns null when the clicked id is not in the list", () => {
    expect(rangeBetween(ids, "a", "gone")).toBeNull();
  });
});

describe("clickSelects", () => {
  const selectedOf = (...selectedIds: string[]) => {
    const selected = new Set(selectedIds);
    return (id: string) => selected.has(id);
  };

  // A partly selected parent shows as checked, so its checkbox reports "uncheck".
  it("deselects a parent whose children are all selected", () => {
    expect(clickSelects(["a", "b"], selectedOf("a", "b"))).toBe(false);
  });

  it("selects a parent with nothing selected", () => {
    expect(clickSelects(["a", "b"], selectedOf())).toBe(true);
  });

  it("selects a parent with no children", () => {
    expect(clickSelects([], selectedOf())).toBe(true);
  });
});
