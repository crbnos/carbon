// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import {
  addRow,
  type BatchRow,
  editRow,
  inputsOfMaterial,
  removeRow,
  shownRows
} from "./trackedMaterials";

// The dialog fills in the lots a picking list brought, and they can arrive
// before or after the operator types: what the operator set stands, and the
// rest follows what was filled in.
describe("shownRows", () => {
  const blank: BatchRow = { index: 0, id: "", quantity: 2 };
  const picked: BatchRow[] = [
    { index: 0, id: "lot-a", quantity: 2 },
    { index: 1, id: "lot-b", quantity: 1 }
  ];

  it("shows the filled-in rows until the operator sets something", () => {
    expect(shownRows(picked, null, blank)).toEqual(picked);
  });

  it("keeps a lot the picked lots filled in when a quantity is typed after", () => {
    const typed = editRow<BatchRow>(null, {
      count: picked.length,
      index: 0,
      change: { quantity: 0.5 }
    });
    expect(shownRows(picked, typed, blank)).toEqual([
      { index: 0, id: "lot-a", quantity: 0.5 },
      { index: 1, id: "lot-b", quantity: 1 }
    ]);
  });

  it("adds and removes rows without losing the lots filled in", () => {
    const added = addRow<BatchRow>(null, {
      count: picked.length,
      row: { id: "lot-c", quantity: 1 }
    });
    const removed = removeRow(shownRows(picked, added, blank), 0);
    expect(shownRows(picked, removed, blank)).toEqual([
      { index: 0, id: "lot-b", quantity: 1 },
      { index: 1, id: "lot-c", quantity: 1 }
    ]);
  });
});

// One item can be on several lines of a job. A part given back or scrapped
// under a line it was not consumed on moves the wrong line's issued quantity.
describe("inputsOfMaterial", () => {
  const input = (id: string, activityAttributes: unknown) => ({
    id,
    activityAttributes
  });
  const inputs = [
    input("lot-42", { "Job Material": "line-1" }),
    input("lot-45", { "Job Material": "line-2" }),
    input("legacy", null)
  ];

  it("lists the parts consumed on the line, and those whose record names no line", () => {
    expect(inputsOfMaterial(inputs, "line-2").map((i) => i.id)).toEqual([
      "lot-45",
      "legacy"
    ]);
  });

  it("lists nothing without a line to book against", () => {
    expect(inputsOfMaterial(inputs, undefined)).toEqual([]);
  });
});
