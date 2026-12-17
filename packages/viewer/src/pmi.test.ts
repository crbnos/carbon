// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import {
  formatPmiItem,
  groupPmiItems,
  type PmiDimension,
  type PmiDocument,
  type PmiItem,
  type PmiTolerance,
  parsePmiDocument,
  pmiInspectionCharacteristics,
  pmiItemBounds,
  pmiViewBounds,
  visibleItemIds
} from "./pmi";

function item(overrides: Partial<PmiItem> & Pick<PmiItem, "id" | "kind">) {
  return {
    name: null,
    dimension: null,
    tolerance: null,
    datum: null,
    lines: [],
    mesh: null,
    plane: null,
    textPosition: null,
    faces: [],
    edges: [],
    ...overrides
  } satisfies PmiItem;
}

function dimension(overrides: Partial<PmiDimension>): PmiItem {
  return item({
    id: "d1",
    kind: "dimension",
    dimension: {
      type: "linearDistance",
      value: 10,
      upper: null,
      lower: null,
      upperBound: null,
      lowerBound: null,
      fitClass: null,
      qualifier: null,
      decimals: null,
      modifiers: [],
      descriptions: [],
      ...overrides
    }
  });
}

function tolerance(overrides: Partial<PmiTolerance>): PmiItem {
  return item({
    id: "t1",
    kind: "tolerance",
    tolerance: {
      type: "position",
      value: 0.1,
      zoneShape: null,
      material: null,
      zoneModifier: null,
      zoneModifierValue: null,
      modifiers: [],
      maxValue: null,
      datums: [],
      ...overrides
    }
  });
}

function doc(overrides: Partial<PmiDocument> = {}): PmiDocument {
  return {
    version: 1,
    unit: "mm",
    sourceUnit: "mm",
    items: [],
    faces: [],
    edges: [],
    views: [],
    ...overrides
  };
}

const label = (
  pmi: PmiItem,
  unit: "mm" | "in" = "mm",
  sourceUnit: "mm" | "in" | null = "mm"
) => formatPmiItem(pmi, unit, sourceUnit).label;

describe("parsePmiDocument", () => {
  it("accepts a version 1 document and keeps extra fields", () => {
    const json = {
      ...doc({
        items: [
          dimension({ value: 5 }),
          item({ id: "a1", kind: "datum", datum: null })
        ],
        faces: [{ positions: [0, 0, 0, 1, 0, 0, 0, 1, 0], indices: [0, 1, 2] }],
        edges: [[0, 0, 0, 1, 1, 1]],
        views: [
          {
            id: "v1",
            name: "Front",
            direction: [0, 1, 0],
            up: [0, 0, 1],
            projection: "parallel",
            itemIds: ["d1"]
          }
        ]
      }),
      future: "field"
    };
    const parsed = parsePmiDocument(JSON.parse(JSON.stringify(json)));
    expect(parsed?.items).toHaveLength(2);
    expect(parsed?.views[0]?.name).toBe("Front");
  });

  it("refuses another version or a wrong shape", () => {
    expect(parsePmiDocument({ ...doc(), version: 2 })).toBeNull();
    expect(parsePmiDocument({ ...doc(), items: {} })).toBeNull();
    expect(parsePmiDocument({ ...doc(), views: [{ id: "v1" }] })).toBeNull();
    expect(
      parsePmiDocument({ ...doc(), items: [{ id: "x", kind: "weld" }] })
    ).toBeNull();
    expect(parsePmiDocument({ ...doc(), sourceUnit: "ft" })).toBeNull();
    expect(parsePmiDocument(null)).toBeNull();
    expect(parsePmiDocument("pmi")).toBeNull();
  });
});

describe("formatPmiItem — tolerances, datums and notes", () => {
  it("prints a datum as its letter", () => {
    expect(
      formatPmiItem(
        item({
          id: "a1",
          kind: "datum",
          datum: { name: "B", modifiers: [], target: null }
        }),
        "mm",
        null
      )
    ).toEqual({ label: "B", symbol: null, title: "Datum B" });
  });

  it("numbers a note whose name is a CAD exporter's generic one", () => {
    expect(label(item({ id: "n7", kind: "note", name: "DGT:Dimension" }))).toBe(
      "Note 7"
    );
  });
});

describe("groupPmiItems", () => {
  it("groups in panel order and skips empty groups", () => {
    const groups = groupPmiItems(
      doc({
        items: [
          item({ id: "n1", kind: "note" }),
          tolerance({}),
          dimension({}),
          item({ id: "n2", kind: "note" })
        ]
      })
    );
    expect(groups.map((g) => g.title)).toEqual([
      "Dimensions",
      "Tolerances",
      "Notes"
    ]);
    expect(groups[2]?.items.map((i) => i.id)).toEqual(["n1", "n2"]);
  });
});

describe("visibleItemIds", () => {
  const pmi = doc({
    items: [dimension({}), tolerance({}), item({ id: "a1", kind: "datum" })],
    views: [
      {
        id: "v1",
        name: "Front",
        direction: [0, 1, 0],
        up: [0, 0, 1],
        projection: null,
        itemIds: ["t1", "a1"]
      },
      {
        id: "v2",
        name: "Camera only",
        direction: [1, 0, 0],
        up: [0, 0, 1],
        projection: null,
        itemIds: []
      }
    ]
  });

  it("shows every item for no view, an unknown view or an empty view", () => {
    expect([...visibleItemIds(pmi, null)]).toEqual(["d1", "t1", "a1"]);
    expect([...visibleItemIds(pmi, "nope")]).toEqual(["d1", "t1", "a1"]);
    expect([...visibleItemIds(pmi, "v2")]).toEqual(["d1", "t1", "a1"]);
  });
});

describe("bounds", () => {
  const withGeometry = doc({
    items: [
      item({
        id: "d1",
        kind: "dimension",
        lines: [[0, 0, 0, 10, 0, 0]],
        textPosition: [5, 2, 0],
        faces: [0],
        edges: [0]
      }),
      item({
        id: "t1",
        kind: "tolerance",
        mesh: { positions: [20, 20, 20, 21, 21, 21, 20, 21, 20], indices: [] }
      })
    ],
    faces: [{ positions: [0, 0, -5, 1, 1, -5, 0, 1, -5], indices: [0, 1, 2] }],
    edges: [[0, -3, 0, 0, 3, 0]],
    views: [
      {
        id: "v1",
        name: "Top",
        direction: [0, 0, -1],
        up: [0, 1, 0],
        projection: null,
        itemIds: ["t1"]
      }
    ]
  });
  const [d1] = withGeometry.items as [PmiItem, PmiItem];

  it("adds the referenced faces and edges on request", () => {
    expect(pmiItemBounds(withGeometry, d1, true)).toEqual({
      min: [0, -3, -5],
      max: [10, 3, 0]
    });
  });

  it("spans a view's items, or every item with no view", () => {
    expect(pmiViewBounds(withGeometry, "v1")).toEqual({
      min: [20, 20, 20],
      max: [21, 21, 21]
    });
    expect(pmiViewBounds(withGeometry, null)).toEqual({
      min: [0, -3, -5],
      max: [21, 21, 21]
    });
  });
});

describe("pmiInspectionCharacteristics", () => {
  const characteristics = (items: PmiItem[], sourceUnit: "mm" | "in" = "mm") =>
    pmiInspectionCharacteristics(doc({ items, sourceUnit }));

  it("takes a ± dimension's nominal and deviations", () => {
    const [row] = characteristics([
      dimension({ type: "diameter", value: 10, upper: 0.05, lower: -0.02 })
    ]);
    expect(row).toMatchObject({
      pmiItemId: "d1",
      label: "1",
      nominalValue: "10",
      tolerancePlus: "0.05",
      toleranceMinus: "0.02",
      unit: "mm"
    });
    expect(row?.description).toContain("Diameter");
    expect(row?.description).toContain("⌀10");
  });

  it("keeps an angle in degrees in an inch model", () => {
    const [row] = characteristics(
      [dimension({ type: "angular", value: 45, upper: 0.5, lower: -0.5 })],
      "in"
    );
    expect(row).toMatchObject({
      nominalValue: "45",
      tolerancePlus: "0.5",
      unit: "deg"
    });
  });

  it("converts lengths to inches for an inch model", () => {
    const [row] = characteristics(
      [dimension({ value: 25.4, upper: 0.127, lower: -0.127 })],
      "in"
    );
    expect(row).toMatchObject({
      nominalValue: "1",
      tolerancePlus: "0.005",
      toleranceMinus: "0.005",
      unit: "in"
    });
  });

  it("measures a geometric tolerance as a deviation within its zone", () => {
    const [row] = characteristics([
      tolerance({ type: "flatness", value: 0.02 })
    ]);
    expect(row).toMatchObject({
      pmiItemId: "t1",
      nominalValue: "0",
      tolerancePlus: "0.02",
      toleranceMinus: "0",
      unit: "mm"
    });
    expect(row?.description).toBe("Flatness ⏥ | 0.02");
  });

  it("numbers characteristics in file order, skipping what it leaves out", () => {
    const rows = characteristics([
      { ...dimension({ value: 5, upper: 0.1, lower: -0.1 }), id: "d1" },
      item({
        id: "a1",
        kind: "datum",
        datum: { name: "A", modifiers: [], target: null }
      }),
      { ...tolerance({ value: 0.1 }), id: "t1" },
      { ...dimension({ value: 7, upper: 0.1, lower: -0.1 }), id: "d2" }
    ]);
    expect(rows.map((r) => [r.label, r.pmiItemId])).toEqual([
      ["1", "d1"],
      ["2", "t1"],
      ["3", "d2"]
    ]);
  });
});
