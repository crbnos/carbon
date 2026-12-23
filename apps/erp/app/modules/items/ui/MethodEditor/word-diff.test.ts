// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { diffWords } from "./word-diff";

describe("diffWords", () => {
  it("marks the words removed and added between the words both texts keep", () => {
    expect(
      diffWords(
        "Torque the nut to 12 Nm by hand",
        "Torque the nut to 15 Nm with the driver"
      )
    ).toEqual([
      { kind: "same", text: "Torque the nut to " },
      { kind: "removed", text: "12 " },
      { kind: "added", text: "15 " },
      { kind: "same", text: "Nm " },
      { kind: "removed", text: "by hand" },
      { kind: "added", text: "with the driver" }
    ]);
  });

  it("is all added from nothing, and all removed to nothing", () => {
    expect(diffWords("", "Seat the bearing")).toEqual([
      { kind: "added", text: "Seat the bearing" }
    ]);
    expect(diffWords("Seat the bearing", "")).toEqual([
      { kind: "removed", text: "Seat the bearing" }
    ]);
  });

  it("is one shared run when nothing changed", () => {
    expect(diffWords("Deburr all edges", "Deburr all edges")).toEqual([
      { kind: "same", text: "Deburr all edges" }
    ]);
  });
});
