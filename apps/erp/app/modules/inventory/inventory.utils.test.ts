// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import {
  batchPropertyColumns,
  batchPropertyFilter,
  batchPropertyValue,
  inventoryCountLineState,
  isShippableEntityStatus,
  kanbanReplenishment,
  type NonNettableUnit,
  nonNettableSource,
  receiptLinesMissingDefaultBin,
  shippableEntityStatuses,
  trackedEntityItemFilter,
  trackedEntityItemId,
  writeOffRestoreQuantity
} from "./inventory.utils";

// Shipment tracking, the shipment page and the post modal all read this one
// rule, so a status one accepts the others never refuse.
describe("shippableEntityStatuses", () => {
  it("ships rejected units back to the supplier on a supplier return", () => {
    expect(shippableEntityStatuses("Purchase Return Order")).toEqual([
      "Available",
      "Rejected"
    ]);
    expect(isShippableEntityStatus("Purchase Return Order", "Rejected")).toBe(
      true
    );
    // Units still awaiting inspection stay in the warehouse.
    expect(isShippableEntityStatus("Purchase Return Order", "On Hold")).toBe(
      false
    );
  });

  it("ships returned stock (On Hold) and serviced units (Available) back to the customer on a sales return", () => {
    expect(shippableEntityStatuses("Sales Return Order")).toEqual([
      "On Hold",
      "Available"
    ]);
    // A unit that already left on a shipment cannot ship again.
    expect(isShippableEntityStatus("Sales Return Order", "Consumed")).toBe(
      false
    );
  });

  it("ships only Available stock on every other source", () => {
    for (const source of ["Sales Order", "Purchase Order", null, undefined]) {
      expect(shippableEntityStatuses(source)).toEqual(["Available"]);
      expect(isShippableEntityStatus(source, "Rejected")).toBe(false);
    }
    expect(isShippableEntityStatus("Sales Order", null)).toBe(false);
  });
});

// A non-tracked lot an inspection rejected is written off at the reject, so a
// return shipment puts those units back before shipping them — once.
describe("writeOffRestoreQuantity", () => {
  it("leaves out units the line's earlier shipments already put back", () => {
    expect(
      writeOffRestoreQuantity({ shipped: 3, writtenOff: 3, shippedBefore: 1 })
    ).toBe(2);
    expect(
      writeOffRestoreQuantity({ shipped: 2, writtenOff: 3, shippedBefore: 3 })
    ).toBe(0);
  });
});

describe("nonNettableSource", () => {
  const unit = (
    id: string,
    overrides: Partial<NonNettableUnit> = {}
  ): NonNettableUnit => ({
    id,
    name: id,
    parentId: null,
    nettable: true,
    storageTypeIds: [],
    ...overrides
  });
  const units = (...list: NonNettableUnit[]) =>
    new Map(list.map((u) => [u.id, u]));
  const quarantine = new Map([["t-q", "Quarantine"]]);

  it("names the unit's own non-nettable storage type before any parent", () => {
    expect(
      nonNettableSource(
        { parentId: "rack", storageTypeIds: ["t-q"] },
        units(unit("rack", { nettable: false })),
        quarantine
      )
    ).toEqual({ via: "storageType", name: "Quarantine" });
  });

  it("names a parent that is non-nettable through its storage type", () => {
    expect(
      nonNettableSource(
        { parentId: "shelf", storageTypeIds: [] },
        units(
          unit("shelf", { parentId: "area" }),
          unit("area", { storageTypeIds: ["t-q"] })
        ),
        quarantine
      )
    ).toEqual({ via: "parent", name: "area" });
  });

  it("finds nothing when every unit above is nettable", () => {
    expect(
      nonNettableSource(
        { parentId: "shelf", storageTypeIds: ["t-other"] },
        units(unit("shelf", { parentId: "area" }), unit("area")),
        quarantine
      )
    ).toBeNull();
  });

  it("stops at a parent it was not given", () => {
    expect(
      nonNettableSource(
        { parentId: "missing", storageTypeIds: [] },
        units(),
        quarantine
      )
    ).toBeNull();
  });
});

describe("inventoryCountLineState", () => {
  it("reads a line added while counting as Unexpected", () => {
    expect(
      inventoryCountLineState({ countedQuantity: 1, foundDuringCount: true })
    ).toBe("Unexpected");
  });
  it("reads an uncounted snapshot line as Not counted", () => {
    expect(
      inventoryCountLineState({
        countedQuantity: null,
        foundDuringCount: false
      })
    ).toBe("Not counted");
  });
  it("reads a snapshot line counted 0 as Missing", () => {
    expect(
      inventoryCountLineState({ countedQuantity: 0, foundDuringCount: false })
    ).toBe("Missing");
  });
  it("reads a snapshot line counted above 0 as Found", () => {
    expect(
      inventoryCountLineState({ countedQuantity: 1, foundDuringCount: false })
    ).toBe("Found");
  });
});

describe("batch property columns", () => {
  const property = (
    id: string,
    itemId: string,
    label: string,
    dataType: "text" | "numeric" | "boolean" | "list" | "date" = "text",
    listOptions: string[] | null = null
  ) => ({ id, itemId, label, dataType, listOptions });

  it("gives one column to a label several items share", () => {
    const columns = batchPropertyColumns([
      property("bp1", "AL6061", "Heat number"),
      property("bp2", "SS304", "Heat Number "),
      property("bp3", "SS304", "Mill cert received", "boolean")
    ]);

    expect(columns.map((c) => [c.key, c.label, c.properties])).toEqual([
      [
        "property.heat-number",
        "Heat number",
        [
          { id: "bp1", itemId: "AL6061" },
          { id: "bp2", itemId: "SS304" }
        ]
      ],
      [
        "property.mill-cert-received",
        "Mill cert received",
        [{ id: "bp3", itemId: "SS304" }]
      ]
    ]);
  });

  it("reads a label whose items disagree on the type as text", () => {
    const [column] = batchPropertyColumns([
      property("bp1", "A", "Grade", "list", ["A", "B"]),
      property("bp2", "B", "Grade", "list", ["B", "C"]),
      property("bp3", "C", "Grade", "numeric")
    ]);

    expect(column.dataType).toBe("text");
    expect(column.listOptions).toEqual(["A", "B", "C"]);
  });

  it("reads the value of the row's own item", () => {
    const [column] = batchPropertyColumns([
      property("bp1", "A", "Heat number"),
      property("bp2", "B", "Heat number")
    ]);

    expect(
      batchPropertyValue(column, {
        itemId: "B",
        attributes: { bp1: "stale", bp2: "H-42" }
      })
    ).toBe("H-42");
    expect(
      batchPropertyValue(column, { itemId: "C", attributes: { bp1: "H-1" } })
    ).toBeUndefined();
  });

  it("filters a value on every item with the label", () => {
    const [column] = batchPropertyColumns([
      property("bp1", "A", "Heat number"),
      property("bp2", "B", "Heat number")
    ]);

    expect(batchPropertyFilter(column, "in", 'H-42,H "7"')).toBe(
      'attributes->>bp1.in.("H-42","H \\"7\\""),attributes->>bp2.in.("H-42","H \\"7\\"")'
    );
  });

  it("finds a yes/no property never set when filtering No", () => {
    const [column] = batchPropertyColumns([
      property("bp1", "A", "Mill cert received", "boolean")
    ]);

    expect(batchPropertyFilter(column, "eq", "false")).toBe(
      'attributes->>bp1.in.("false"),and(itemId.eq."A",attributes->>bp1.is.null)'
    );
    expect(batchPropertyFilter(column, "eq", "true")).toBe(
      'attributes->>bp1.in.("true")'
    );
  });

  it("bounds a date range on either side", () => {
    const [column] = batchPropertyColumns([
      property("bp1", "A", "Formation date", "date")
    ]);

    expect(batchPropertyFilter(column, "between", "2026-01-01,")).toBe(
      'and(attributes->>bp1.gte."2026-01-01")'
    );
  });
});

// A unit started on a job names the job as its source document; one written
// before `itemId` names its item only as its source document.
describe("trackedEntityItemId", () => {
  it.each([
    ["Job", "job-1", "item-1", "item-1"],
    ["Item", "item-1", null, "item-1"],
    ["Job", "job-1", null, null]
  ])(
    "a unit with source document %s %s and itemId %s is of item %s",
    (sourceDocument, sourceDocumentId, itemId, expected) => {
      expect(
        trackedEntityItemId({ sourceDocument, sourceDocumentId, itemId })
      ).toBe(expected);
    }
  );
});

describe("trackedEntityItemFilter", () => {
  it("finds a unit by its itemId or by its Item source document", () => {
    expect(trackedEntityItemFilter("eq", "item-1")).toBe(
      'itemId.in.("item-1"),and(itemId.is.null,sourceDocument.eq.Item,sourceDocumentId.in.("item-1"))'
    );
  });

  it("quotes each item of an in filter", () => {
    expect(trackedEntityItemFilter("in", 'A,B "2"')).toBe(
      'itemId.in.("A","B \\"2\\""),and(itemId.is.null,sourceDocument.eq.Item,sourceDocumentId.in.("A","B \\"2\\""))'
    );
  });

  it("leaves another operator to the column filter", () => {
    expect(trackedEntityItemFilter("neq", "item-1")).toBeNull();
  });
});

describe("receiptLinesMissingDefaultBin", () => {
  const facts = {
    defaults: new Set(["item_rm100:loc_main"]),
    nonInventory: new Set(["item_ni"]),
    readableIds: new Map([
      ["item_rm100", "RM-100"],
      ["item_ni", "NI-1"]
    ])
  };
  const line = {
    itemId: "item_rm100",
    locationId: "loc_main",
    storageUnitId: null,
    receivedQuantity: 5
  };

  it("a line with no bin refuses when its item has a default bin there", () => {
    expect(receiptLinesMissingDefaultBin([line, line], facts)).toEqual([
      "RM-100"
    ]);
    expect(
      receiptLinesMissingDefaultBin([{ ...line, storageUnitId: "su_1" }], facts)
    ).toEqual([]);
  });

  it("a Non-Inventory line passes", () => {
    const defaults = new Set([...facts.defaults, "item_ni:loc_main"]);
    expect(
      receiptLinesMissingDefaultBin([{ ...line, itemId: "item_ni" }], {
        ...facts,
        defaults
      })
    ).toEqual([]);
  });

  it("a line with quantity 0 passes", () => {
    expect(
      receiptLinesMissingDefaultBin(
        [
          { ...line, receivedQuantity: 0 },
          { ...line, receivedQuantity: "0" },
          { ...line, receivedQuantity: null }
        ],
        facts
      )
    ).toEqual([]);
  });

  it("a default at another location does not count", () => {
    expect(
      receiptLinesMissingDefaultBin([{ ...line, locationId: "loc_b" }], facts)
    ).toEqual([]);
  });
});

describe("kanbanReplenishment", () => {
  const card = {
    replenishmentSystem: "Make" as const,
    autoRelease: false,
    autoStartJob: false,
    jobReadableId: null,
    supplierName: "Northwind Metals",
    fromStorageUnitName: "Stores A1"
  };

  it("adds a Buy card's line to a purchase order for its supplier", () => {
    expect(
      kanbanReplenishment({ ...card, replenishmentSystem: "Buy" })
    ).toEqual({ kind: "purchaseOrderLine", supplierName: "Northwind Metals" });
  });

  it("releases a Transfer card's stock transfer from its From storage unit", () => {
    expect(
      kanbanReplenishment({ ...card, replenishmentSystem: "Transfer" })
    ).toEqual({ kind: "stockTransfer", fromStorageUnitName: "Stores A1" });
  });

  // Auto Start starts the timer only on a job that Auto Release released.
  it.each([
    [false, false, { kind: "job", releases: false, startsTimer: false }],
    [true, false, { kind: "job", releases: true, startsTimer: false }],
    [false, true, { kind: "job", releases: false, startsTimer: false }],
    [true, true, { kind: "job", releases: true, startsTimer: true }]
  ])(
    "makes a Make card's job: auto release %s, auto start %s",
    (autoRelease, autoStartJob, made) => {
      expect(
        kanbanReplenishment({ ...card, autoRelease, autoStartJob })
      ).toEqual(made);
    }
  );

  // A Make card whose job is still open opens the collision page instead.
  it("makes nothing for a Make card whose job is still open, and starts no timer", () => {
    expect(
      kanbanReplenishment({
        ...card,
        autoRelease: true,
        autoStartJob: true,
        jobReadableId: "J000042"
      })
    ).toEqual({ kind: "openJob", jobReadableId: "J000042" });
  });
});
