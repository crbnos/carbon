// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { describe, expect, it } from "vitest";
import {
  buildAssemblyLineStatuses,
  buildPartStatuses,
  externalIdForAssembly,
  externalIdForBomLine,
  externalIdForPart,
  normalizeConfiguration,
  releasedRevisionsByPartNumber
} from "./status";

const item = (id: string, readableId: string) => ({
  id,
  readableId,
  revision: "0",
  name: readableId
});

describe("buildPartStatuses", () => {
  const documentId = "d1";
  const elementId = "e1";

  it("prefers a mapping over a part-number match and reports the rest", () => {
    const statuses = buildPartStatuses({
      documentId,
      elementId,
      parts: [
        { partId: "p1", name: "Foot pad", partNumber: "WB-101", revision: "A" },
        {
          partId: "p2",
          name: "Leg tube",
          partNumber: "WB-102",
          revision: null
        },
        { partId: "p3", name: "Stringer", partNumber: null, revision: null }
      ],
      mappings: [
        {
          entityId: "item-1",
          externalId: externalIdForPart(documentId, elementId, "p1"),
          lastSyncedAt: "2026-08-28T00:00:00Z"
        }
      ],
      items: [item("item-1", "OTHER-NUMBER"), item("item-2", "WB-102")]
    });

    expect(statuses.map((s) => s.state)).toEqual([
      "linked",
      "matched",
      "missing"
    ]);
    expect(statuses[0]?.item?.id).toBe("item-1");
    expect(statuses[0]?.lastSyncedAt).toBe("2026-08-28T00:00:00Z");
    expect(statuses[1]?.item?.id).toBe("item-2");
    expect(statuses[2]?.item).toBeNull();
  });

  it("treats a mapping whose item is gone as not linked", () => {
    const statuses = buildPartStatuses({
      documentId,
      elementId,
      parts: [
        { partId: "p1", name: "Foot pad", partNumber: "WB-101", revision: "A" }
      ],
      mappings: [
        {
          entityId: "deleted-item",
          externalId: externalIdForPart(documentId, elementId, "p1"),
          lastSyncedAt: null
        }
      ],
      items: [item("item-9", "WB-101")]
    });

    expect(statuses[0]?.state).toBe("matched");
    expect(statuses[0]?.item?.id).toBe("item-9");
  });

  it("skips hidden parts and mappings from other elements", () => {
    const statuses = buildPartStatuses({
      documentId,
      elementId,
      parts: [
        {
          partId: "p1",
          name: "Ghost",
          partNumber: null,
          revision: null,
          isHidden: true
        },
        { partId: "p2", name: "Real", partNumber: null, revision: null }
      ],
      mappings: [
        {
          entityId: "item-1",
          externalId: externalIdForPart(documentId, "other-element", "p2"),
          lastSyncedAt: null
        }
      ],
      items: []
    });

    expect(statuses).toHaveLength(1);
    expect(statuses[0]?.state).toBe("missing");
  });
});

const line = (
  index: string,
  partNumber: string | null,
  itemSource: {
    documentId?: string;
    elementId?: string;
    partId?: string;
  } | null
) => ({
  index,
  level: 1,
  partNumber,
  name: partNumber,
  quantity: 1,
  itemSource
});

describe("buildAssemblyLineStatuses", () => {
  it("falls back to the part-number match when the row names no source", () => {
    const statuses = buildAssemblyLineStatuses({
      lines: [line("1", "WB-101", null), line("2", "WB-999", null)],
      mappings: [],
      items: [item("item-1", "WB-101")]
    });

    expect(statuses.map((s) => s.state)).toEqual(["matched", "missing"]);
    expect(statuses[0]?.itemId).toBe("item-1");
  });

  it("does not link through a mapping whose item is gone", () => {
    const statuses = buildAssemblyLineStatuses({
      lines: [
        line("1", "WB-101", {
          documentId: "d1",
          elementId: "ps-el",
          partId: "p1"
        })
      ],
      mappings: [
        {
          entityId: "deleted-item",
          externalId: externalIdForPart("d1", "ps-el", "p1"),
          lastSyncedAt: "2026-08-28T00:00:00Z"
        }
      ],
      items: [item("item-1", "WB-101")]
    });

    expect(statuses[0]?.state).toBe("matched");
    expect(statuses[0]?.itemId).toBe("item-1");
  });

  it("ignores a partial itemSource", () => {
    expect(externalIdForBomLine({ documentId: "d1" })).toBeNull();
    expect(externalIdForBomLine(null)).toBeNull();
    expect(
      externalIdForBomLine({
        documentId: "d1",
        elementId: "e1",
        partId: "p1"
      })
    ).toBe(externalIdForPart("d1", "e1", "p1"));
  });
});

describe("externalIdForBomLine", () => {
  it("keys a sub-assembly row the way that assembly's own push keys it", () => {
    expect(
      externalIdForBomLine({ documentId: "d1", elementId: "sub-el" })
    ).toBe(externalIdForAssembly("d1", "sub-el"));
  });
});

describe("configurations in identity", () => {
  it("reads the default configuration as no configuration, however it arrives", () => {
    for (const value of [null, undefined, "", "  ", "default", "Default"]) {
      expect(normalizeConfiguration(value)).toBeNull();
    }
  });

  it("keeps the default key unchanged, so links written before still match", () => {
    expect(externalIdForPart("d", "e", "p", "default")).toBe("d:e:p");
    expect(externalIdForAssembly("d", "e", null)).toBe("d:e:assembly");
  });

  it("links two configurations of one part to their own items", () => {
    const statuses = buildAssemblyLineStatuses({
      lines: [
        {
          index: "1",
          level: 1,
          partNumber: "DOOR-L",
          name: "Door",
          quantity: 1,
          itemSource: {
            documentId: "d",
            elementId: "e",
            partId: "RvED",
            configuration: "List_abc=Large"
          }
        },
        {
          index: "2",
          level: 1,
          partNumber: "DOOR-D",
          name: "Door",
          quantity: 1,
          itemSource: {
            documentId: "d",
            elementId: "e",
            partId: "RvED",
            configuration: "default"
          }
        }
      ],
      mappings: [
        {
          entityId: "large",
          externalId: "d:e:RvED:List_abc=Large",
          lastSyncedAt: null
        },
        { entityId: "default", externalId: "d:e:RvED", lastSyncedAt: null }
      ],
      items: [item("large", "DOOR-L"), item("default", "DOOR-D")]
    });
    expect(
      statuses.map((line) => [line.partNumber, line.state, line.itemId])
    ).toEqual([
      ["DOOR-L", "linked", "large"],
      ["DOOR-D", "linked", "default"]
    ]);
  });
});

describe("released parts", () => {
  const rows = [
    { id: "top-0", readableId: "TOP-001", revision: "0", name: "Top" },
    { id: "top-a", readableId: "TOP-001", revision: "A", name: "Top" },
    { id: "top-c", readableId: "TOP-001", revision: "C", name: "Top" },
    { id: "leg-0", readableId: "LEG-003", revision: "0", name: "Leg" }
  ];
  const released = releasedRevisionsByPartNumber(
    rows,
    new Set(["top-a", "top-c"])
  );

  it("shows a released part as released, even when the workspace is linked", () => {
    const [top, leg] = buildPartStatuses({
      documentId: "d",
      elementId: "e",
      parts: [
        { partId: "p1", name: "Top", partNumber: "TOP-001", revision: "C" },
        { partId: "p2", name: "Leg", partNumber: "LEG-003", revision: null }
      ],
      mappings: [
        {
          entityId: "top-0",
          externalId: externalIdForPart("d", "e", "p1"),
          lastSyncedAt: null
        }
      ],
      items: rows,
      released
    });
    expect(top?.state).toBe("released");
    expect(top?.item?.id).toBe("top-c");
    expect(leg?.state).toBe("matched");
  });

  it("shows a released BOM line with its released revision", () => {
    const [line] = buildAssemblyLineStatuses({
      lines: [
        {
          index: "1",
          level: 1,
          partNumber: "TOP-001",
          name: "Top",
          quantity: 1,
          itemSource: null
        }
      ],
      mappings: [],
      items: rows,
      released
    });
    expect(line).toMatchObject({
      state: "released",
      itemId: "top-c",
      releasedRevision: "C"
    });
  });
});
