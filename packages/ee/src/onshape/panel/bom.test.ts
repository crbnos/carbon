// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { describe, expect, it } from "vitest";
import {
  describeBomPayload,
  firstOwnAssemblyPart,
  flattenBomTree,
  missingBomColumnsMessage,
  parseBomTree,
  withoutProperties
} from "./bom";

const H = [
  { id: "h-item", name: "Item" },
  { id: "h-pn", name: "Part number" },
  { id: "h-rev", name: "Revision" },
  { id: "h-name", name: "Name" },
  { id: "h-qty", name: "Quantity" },
  { id: "h-pl", name: "Purchasing Level" }
];

const row = (
  item: string,
  pn: string | null,
  qty: unknown,
  purchasing = "Made",
  extra: Record<string, unknown> = {}
) => ({
  headerIdToValue: {
    "h-item": item,
    "h-pn": pn,
    "h-rev": { displayName: "A" },
    "h-name": `Name ${item}`,
    "h-qty": qty,
    "h-pl": purchasing
  },
  ...extra
});

describe("parseBomTree", () => {
  it("builds the tree from dotted indexes and separates the root row", () => {
    const { root, lines } = parseBomTree({
      headers: H,
      rows: [
        row("0", "WB-100", 1),
        row("1.1", "LEG-003", 4),
        row("1", "SUB-001", 2),
        row("2", "TOP-001", 1, "Purchased")
      ]
    });

    expect(root?.partNumber).toBe("WB-100");
    expect(lines.map((l) => l.index)).toEqual(["1", "2"]);
    expect(lines[0]?.children.map((c) => c.partNumber)).toEqual(["LEG-003"]);
    expect(lines[0]?.quantity).toBe(2);
    expect(lines[0]?.revision).toBe("A");
  });

  it("keeps each row's non-empty cells as properties", () => {
    const { lines } = parseBomTree({
      headers: [...H, { id: "p-make", name: "Make or buy", valueType: "ENUM" }],
      rows: [
        {
          headerIdToValue: {
            "h-item": "1",
            "h-pn": "BRG-6203",
            "h-qty": 2,
            "h-pl": "",
            "p-make": { displayName: "Buy" }
          }
        }
      ]
    });
    expect(lines[0]?.properties).toEqual([
      { propertyId: "h-item", name: "Item", valueType: "STRING", value: "1" },
      {
        propertyId: "h-pn",
        name: "Part number",
        valueType: "STRING",
        value: "BRG-6203"
      },
      { propertyId: "h-qty", name: "Quantity", valueType: "STRING", value: 2 },
      {
        propertyId: "p-make",
        name: "Make or buy",
        valueType: "ENUM",
        value: { displayName: "Buy" }
      }
    ]);
    expect(withoutProperties(lines)[0]).not.toHaveProperty("properties");
  });

  it("marks a row from Standard content", () => {
    const { lines } = parseBomTree({
      headers: H,
      rows: [
        row("1", "SCREW-M4", 8, "", {
          itemSource: { documentId: "d", isStandardContent: true }
        }),
        row("2", "SCREW-M5", 8, "", { isStandardContent: true }),
        row("3", "BRACKET-1", 1)
      ]
    });
    expect(lines.map((line) => line.standardContent)).toEqual([
      true,
      true,
      undefined
    ]);
  });

  it("defaults a missing or bad quantity to 1 and survives missing columns", () => {
    const { lines } = parseBomTree({
      headers: H,
      rows: [row("1", null, "not-a-number"), row("2", "X-1", null)]
    });
    expect(lines[0]?.quantity).toBe(1);
    expect(lines[0]?.partNumber).toBeNull();
    expect(lines[1]?.quantity).toBe(1);
  });

  it("keeps itemSource when present and flattens depth-first", () => {
    const { lines } = parseBomTree({
      headers: H,
      rows: [
        row("1", "A-1", 1, "Made", {
          itemSource: { documentId: "d1", elementId: "e1", partId: "p1" }
        }),
        row("1.1", "A-2", 3),
        row("2", "B-1", 1)
      ]
    });
    expect(lines[0]?.itemSource?.partId).toBe("p1");
    expect(flattenBomTree(lines).map((n) => n.index)).toEqual([
      "1",
      "1.1",
      "2"
    ]);
  });

  it("keeps the row's configuration, which a configured part's identity needs", () => {
    const { lines } = parseBomTree({
      headers: H,
      rows: [
        row("1", "A-1", 1, "Made", {
          itemSource: {
            documentId: "d1",
            elementId: "e1",
            partId: "p1",
            configuration: "List_abc=Large"
          }
        })
      ]
    });
    expect(lines[0]?.itemSource?.configuration).toBe("List_abc=Large");
  });

  it("tolerates an empty payload", () => {
    const { root, lines, missingColumns } = parseBomTree(null);
    expect(root).toBeNull();
    expect(lines).toEqual([]);
    expect(missingColumns).toEqual([]);
  });

  it("names every missing required column", () => {
    const { missingColumns } = parseBomTree({
      headers: H.filter(
        (header) => header.name !== "Item" && header.name !== "Part number"
      ),
      rows: [row("1", "A-1", 1)]
    });
    expect(missingColumns).toEqual(["Item", "Part number"]);
    expect(missingBomColumnsMessage(missingColumns)).toContain(
      '"Item" and "Part number"'
    );
  });
});

describe("parseBomTree with a chosen Item or Quantity column", () => {
  const headers = [
    ...H,
    { id: "c-find", name: "Find" },
    { id: "c-count", name: "Count" }
  ];
  const chosenRow = (
    own: string,
    pn: string,
    cells: { find?: unknown; count?: unknown } = {}
  ) => ({
    headerIdToValue: {
      "h-item": own,
      "h-pn": pn,
      "h-qty": 1,
      "c-find": cells.find,
      "c-count": cells.count
    }
  });
  const chosenItem = {
    identity: {},
    bomLine: { item: { headerId: "c-find", name: "Find" } }
  };
  const chosenQuantity = {
    identity: {},
    bomLine: { quantity: { headerId: "c-count", name: "Count" } }
  };

  it("refuses a chosen Item column that is blank on a line, instead of reading the line as the root", () => {
    const { missingColumns, blankColumns } = parseBomTree(
      {
        headers,
        rows: [chosenRow("0", "ASM-1"), chosenRow("1", "P-1")]
      },
      chosenItem
    );
    expect(missingColumns).toEqual(["Find"]);
    expect(blankColumns).toEqual(["Find"]);
  });

  it("takes the first row as the assembly when the BOM has no Item column of Onshape's", () => {
    const { root, lines, missingColumns } = parseBomTree(
      {
        headers: headers.filter((header) => header.id !== "h-item"),
        rows: [chosenRow("", "ASM-1"), chosenRow("", "P-1", { find: "10" })]
      },
      chosenItem
    );
    expect(root?.partNumber).toBe("ASM-1");
    expect(lines.map((line) => line.partNumber)).toEqual(["P-1"]);
    expect(missingColumns).toEqual([]);
  });

  it.each([null, "", "N/A", "several", 0, -2])(
    "refuses a chosen Quantity of %s on a line, instead of writing 1",
    (count) => {
      const { missingColumns, blankColumns } = parseBomTree(
        {
          headers,
          rows: [chosenRow("0", "ASM-1"), chosenRow("1", "P-1", { count })]
        },
        chosenQuantity
      );
      expect(missingColumns).toEqual(["Count"]);
      expect(blankColumns).toEqual(["Count"]);
    }
  );

  it("reads a chosen Quantity and ignores it on the assembly's own row", () => {
    const { lines, missingColumns } = parseBomTree(
      {
        headers,
        rows: [chosenRow("0", "ASM-1"), chosenRow("1", "P-1", { count: 3 })]
      },
      chosenQuantity
    );
    expect(lines[0]?.quantity).toBe(3);
    expect(missingColumns).toEqual([]);
  });

  it("reads a part number Onshape fills with N/A as no part number", () => {
    const { root, lines } = parseBomTree(
      {
        headers,
        rows: [chosenRow("0", "N/A"), chosenRow("1", "N/A")]
      },
      {
        identity: { partNumber: { propertyId: "h-pn", name: "Method type" } },
        bomLine: {}
      }
    );
    expect(root?.partNumber).toBeNull();
    expect(lines[0]?.partNumber).toBeNull();
  });
});

describe("parseBomTree Subassembly BOM behavior", () => {
  const headers = [...H, { id: "h-sbb", name: "Subassembly BOM behavior" }];
  const withBehavior = (item: string, pn: string, behavior: string) => {
    const r = row(item, pn, 1);
    return {
      ...r,
      headerIdToValue: { ...r.headerIdToValue, "h-sbb": behavior }
    };
  };

  it("marks a sub-assembly Onshape shows as one unit, for structure only", () => {
    const { lines } = parseBomTree({
      headers,
      rows: [
        withBehavior("1", "ASM-009", "Show Assembly only"),
        withBehavior("2", "ASM-008", "Show Assembly and components"),
        withBehavior("3", "PAD-005", "N/A")
      ]
    });
    expect(lines.map((line) => [line.partNumber, line.shownAsUnit])).toEqual([
      ["ASM-009", true],
      ["ASM-008", undefined],
      ["PAD-005", undefined]
    ]);
  });
});

describe("firstOwnAssemblyPart", () => {
  const part = (extra: Record<string, unknown>) => ({
    documentId: "d1",
    elementId: "e1",
    partId: "JHD",
    ...extra
  });

  it("takes the first part that is not Standard content, at its linked version", () => {
    expect(
      firstOwnAssemblyPart({
        parts: [
          part({ partId: "NUT", isStandardContent: true }),
          part({ documentVersion: "v1", documentMicroversion: "m1" })
        ]
      })
    ).toEqual({
      documentId: "d1",
      wvm: "v",
      wvmId: "v1",
      elementId: "e1",
      partId: "JHD"
    });
  });

  it("names no version for a part in the same document", () => {
    expect(firstOwnAssemblyPart({ parts: [part({})] })).toEqual({
      documentId: "d1",
      wvm: null,
      wvmId: null,
      elementId: "e1",
      partId: "JHD"
    });
  });

  it("skips malformed entries and is null when no part is left", () => {
    expect(
      firstOwnAssemblyPart({
        parts: [
          part({ partId: "" }),
          "garbage",
          part({ isStandardContent: true })
        ]
      })
    ).toBeNull();
    expect(firstOwnAssemblyPart({})).toBeNull();
    expect(firstOwnAssemblyPart(null)).toBeNull();
  });
});

describe("describeBomPayload", () => {
  it("reports the headers Onshape sent, with their property names", () => {
    const report = describeBomPayload({
      formatVersion: "1.0",
      templateId: "tpl-1",
      headers: [
        { id: "h-item", name: "Pos.", propertyName: "item" },
        { id: "h-qty", name: "Qty", propertyName: "quantity" }
      ],
      rows: [row("1", "A-1", 1), row("2", "B-1", 2)],
      topLevelAssemblyRow: {}
    });
    expect(report).toEqual({
      payloadKeys: [
        "formatVersion",
        "templateId",
        "headers",
        "rows",
        "topLevelAssemblyRow"
      ],
      headersType: "array",
      headerCount: 2,
      headers: [
        { id: "h-item", name: "Pos.", propertyName: "item" },
        { id: "h-qty", name: "Qty", propertyName: "quantity" }
      ],
      rowCount: 2,
      formatVersion: "1.0",
      templateId: "tpl-1",
      topLevelAssemblyRow: true
    });
  });

  it("says when the headers are missing or not a list", () => {
    expect(describeBomPayload({ rows: [row("1", "A-1", 1)] })).toMatchObject({
      headersType: "missing",
      headerCount: 0,
      rowCount: 1
    });
    expect(describeBomPayload({ headers: {}, rows: [] }).headersType).toBe(
      "object"
    );
    expect(describeBomPayload("<html>").payloadKeys).toEqual([]);
    expect(describeBomPayload(null).headersType).toBe("missing");
  });
});
