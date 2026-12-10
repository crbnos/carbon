// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { distinctItemText, partLinkLabel, resolveItemRefs } from "./items";

describe("distinctItemText", () => {
  it("keeps a name that differs from the readable id", () => {
    expect(distinctItemText("BRG-608", "Ball Bearing 608")).toBe(
      "Ball Bearing 608"
    );
  });

  it("drops a name that repeats the readable id", () => {
    expect(
      distinctItemText("Thermal Vacuum Test", "Thermal Vacuum Test")
    ).toBeUndefined();
  });

  it("ignores surrounding whitespace when comparing", () => {
    expect(distinctItemText("Calibration ", " Calibration")).toBeUndefined();
  });

  it("keeps an edited description of a service", () => {
    expect(
      distinctItemText("Thermal Vacuum Test", "Thermal Vacuum Test – 48h soak")
    ).toBe("Thermal Vacuum Test – 48h soak");
  });

  it("drops empty secondary text", () => {
    expect(distinctItemText("BRG-608", "")).toBeUndefined();
    expect(distinctItemText("BRG-608", null)).toBeUndefined();
    expect(distinctItemText("BRG-608", "  ")).toBeUndefined();
  });

  it("keeps secondary text when there is no primary", () => {
    expect(distinctItemText(undefined, "Ball Bearing 608")).toBe(
      "Ball Bearing 608"
    );
  });
});

// A part link shows the number an operator matches to the bin label, and the
// name that says what the part is; a name cut off still leaves the number.
describe("partLinkLabel", () => {
  it("shows the part number, then its name", () => {
    expect(
      partLinkLabel({
        name: "Reaction Wheel",
        readableIdWithRevision: "RW-010"
      })
    ).toBe("RW-010 · Reaction Wheel");
  });

  it("shows the revision the link points at", () => {
    expect(
      partLinkLabel({ name: "Strut", readableIdWithRevision: "ST-050.B" })
    ).toBe("ST-050.B · Strut");
  });

  it.each([null, "", "BOLT"])(
    "shows the number alone when the name is %j",
    (name) => {
      expect(partLinkLabel({ name, readableIdWithRevision: "BOLT" })).toBe(
        "BOLT"
      );
    }
  );
});

describe("resolveItemRefs", () => {
  const item = (
    readableId: string,
    revision = "",
    name: string | null = null
  ) => ({
    id: `item_${readableId}${revision}`,
    name,
    readableId,
    readableIdWithRevision: revision ? `${readableId}.${revision}` : readableId
  });

  it("finds a part by its number and names it as the editor does", () => {
    expect(
      resolveItemRefs(
        ["RW-010", "BOLT"],
        [item("RW-010", "", "Reaction Wheel"), item("BOLT")]
      )
    ).toEqual({
      found: new Map([
        ["RW-010", { id: "item_RW-010", label: "RW-010 · Reaction Wheel" }],
        ["BOLT", { id: "item_BOLT", label: "BOLT" }]
      ]),
      unknown: [],
      ambiguous: []
    });
  });

  it("takes the revision a number names, and the one revision a bare number has", () => {
    const { found } = resolveItemRefs(
      ["ST-050.B", "PCB-1"],
      [item("ST-050", "A"), item("ST-050", "B"), item("PCB-1", "C")]
    );
    expect(found).toEqual(
      new Map([
        ["ST-050.B", { id: "item_ST-050B", label: "ST-050.B" }],
        ["PCB-1", { id: "item_PCB-1C", label: "PCB-1.C" }]
      ])
    );
  });

  it("refuses to guess between revisions of a bare number", () => {
    expect(
      resolveItemRefs(["ST-050"], [item("ST-050", "B"), item("ST-050", "A")])
    ).toEqual({
      found: new Map(),
      unknown: [],
      ambiguous: [{ ref: "ST-050", options: ["ST-050.A", "ST-050.B"] }]
    });
  });

  it("refuses to guess between items that share a number", () => {
    const part = item("ST-050");
    const tool = { ...item("ST-050"), id: "tool_ST-050" };
    expect(resolveItemRefs(["ST-050"], [part, tool])).toEqual({
      found: new Map(),
      unknown: [],
      ambiguous: [{ ref: "ST-050", options: ["ST-050"] }]
    });
  });

  it("reports a number no item has", () => {
    expect(resolveItemRefs(["RW-999"], [item("RW-010")]).unknown).toEqual([
      "RW-999"
    ]);
  });
});
