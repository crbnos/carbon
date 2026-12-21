// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import {
  adjustmentNeedsNumber,
  batchPropertyColumns,
  batchPropertyFilter,
  batchPropertyValue,
  blankUnitNumberRefusal,
  inventoryCountLineState,
  isShippableEntityStatus,
  type NonNettableUnit,
  nonNettableSource,
  shippableEntityStatuses,
  stockIncreaseRefusal,
  untrackedIssueRefusal,
  untrackedUnscrapRefusal,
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

// Batch and serial stock belongs to a numbered unit. The adjustment posting
// reads this for every caller: the quantities page, the API, MCP and the MES.
describe("stockIncreaseRefusal", () => {
  const increase = (
    overrides: Partial<Parameters<typeof stockIncreaseRefusal>[0]> = {}
  ) =>
    stockIncreaseRefusal({
      itemTrackingType: "Batch",
      trackedEntityId: "te-1",
      createsUnit: true,
      readableId: "LOT-1",
      ...overrides
    });

  it.each(["Batch", "Serial"] as const)(
    "refuses a %s increase that names no unit",
    (itemTrackingType) => {
      expect(
        increase({ itemTrackingType, trackedEntityId: undefined })
      ).toEqual(expect.any(String));
    }
  );

  it.each([undefined, null, "", "  "])(
    "refuses a new unit whose number is %j",
    (readableId) => {
      expect(increase({ readableId })).toEqual(expect.any(String));
      expect(increase({ itemTrackingType: "Serial", readableId })).toEqual(
        expect.any(String)
      );
    }
  );

  it("takes a new unit with its number", () => {
    expect(increase()).toBeNull();
  });

  it.each([undefined, null])(
    "adds to a numbered unit when the number sent is %j",
    (readableId) => {
      expect(
        increase({ createsUnit: false, readableId, currentReadableId: "LOT-1" })
      ).toBeNull();
    }
  );

  it.each(["", "  "])(
    "refuses blanking an existing unit's number with %j",
    (readableId) => {
      expect(
        increase({ createsUnit: false, readableId, currentReadableId: "LOT-1" })
      ).toEqual(expect.any(String));
    }
  );

  it("refuses adding to a unit with no number unless one is sent", () => {
    expect(
      increase({
        createsUnit: false,
        readableId: undefined,
        currentReadableId: null
      })
    ).toEqual(expect.any(String));
    expect(
      increase({
        createsUnit: false,
        readableId: "LOT-9",
        currentReadableId: null
      })
    ).toBeNull();
  });

  it.each(["Inventory", "Non-Inventory", null] as const)(
    "leaves a %s item's increase alone",
    (itemTrackingType) => {
      expect(
        increase({
          itemTrackingType,
          trackedEntityId: undefined,
          readableId: undefined
        })
      ).toBeNull();
      expect(increase({ itemTrackingType, readableId: undefined })).toBeNull();
    }
  );
});

// A quantity-only issue writes stock movements for untracked items only, so a
// batch or serial item issued that way would count as issued and move nothing.
describe("untrackedIssueRefusal", () => {
  it.each(["Batch", "Serial"] as const)(
    "refuses a quantity-only issue of a %s item, naming it",
    (itemTrackingType) => {
      expect(
        untrackedIssueRefusal({
          itemTrackingType,
          readableIdWithRevision: "PART-7.A"
        })
      ).toContain("PART-7.A");
    }
  );

  it.each(["Inventory", "Non-Inventory"] as const)(
    "lets a %s item be issued by quantity",
    (itemTrackingType) => {
      expect(
        untrackedIssueRefusal({
          itemTrackingType,
          readableIdWithRevision: "PART-7.A"
        })
      ).toBeNull();
    }
  );
});

// An Unscrap that names no unit books untracked stock, so a batch or serial
// item refuses it. The refusal names the item, not an id the caller should
// send: an Unscrap only restores a unit that is already scrapped.
describe("untrackedUnscrapRefusal", () => {
  it.each(["Batch", "Serial"] as const)(
    "refuses an untracked Unscrap of a %s item, naming it",
    (itemTrackingType) => {
      expect(
        untrackedUnscrapRefusal({
          itemTrackingType,
          readableIdWithRevision: "PART-7.A"
        })
      ).toContain("PART-7.A");
    }
  );

  it.each(["Inventory", "Non-Inventory"] as const)(
    "lets a %s item be unscrapped by quantity",
    (itemTrackingType) => {
      expect(
        untrackedUnscrapRefusal({
          itemTrackingType,
          readableIdWithRevision: "PART-7.A"
        })
      ).toBeNull();
    }
  );
});

// A unit keeps its number whatever an adjustment does to its quantity.
describe("blankUnitNumberRefusal", () => {
  it.each(["", "  "])(
    "refuses blanking a unit's number with %j",
    (readableId) => {
      expect(
        blankUnitNumberRefusal({ itemTrackingType: "Batch", readableId })
      ).toEqual(expect.any(String));
      expect(
        blankUnitNumberRefusal({ itemTrackingType: "Serial", readableId })
      ).toEqual(expect.any(String));
    }
  );

  it.each([undefined, null, "LOT-2"])(
    "lets the number sent as %j through",
    (readableId) => {
      expect(
        blankUnitNumberRefusal({ itemTrackingType: "Batch", readableId })
      ).toBeNull();
    }
  );

  it("leaves an untracked item alone", () => {
    expect(
      blankUnitNumberRefusal({ itemTrackingType: "Inventory", readableId: "" })
    ).toBeNull();
  });
});

// The adjustment form marks the number required exactly when the posting
// would refuse the adjustment without one.
describe("adjustmentNeedsNumber", () => {
  const unnumbered = { quantity: 3, readableId: null };

  it.each(["Positive Adjmt.", "Set Quantity"])(
    "asks a new unit for its number on %s",
    (adjustmentType) => {
      expect(
        adjustmentNeedsNumber({ adjustmentType, unit: null, quantity: 1 })
      ).toBe(true);
    }
  );

  it("asks an unnumbered unit for a number when Set Quantity raises it", () => {
    expect(
      adjustmentNeedsNumber({
        adjustmentType: "Set Quantity",
        unit: unnumbered,
        quantity: 4
      })
    ).toBe(true);
  });

  it.each([3, 2, 0])(
    "leaves the number optional when Set Quantity takes an unnumbered unit to %d",
    (quantity) => {
      expect(
        adjustmentNeedsNumber({
          adjustmentType: "Set Quantity",
          unit: unnumbered,
          quantity
        })
      ).toBe(false);
    }
  );

  it.each(["Negative Adjmt.", "Scrap"])(
    "leaves the number optional on %s",
    (adjustmentType) => {
      expect(
        adjustmentNeedsNumber({ adjustmentType, unit: null, quantity: 1 })
      ).toBe(false);
      expect(
        adjustmentNeedsNumber({ adjustmentType, unit: unnumbered, quantity: 1 })
      ).toBe(false);
    }
  );

  it("never asks a numbered unit again", () => {
    expect(
      adjustmentNeedsNumber({
        adjustmentType: "Set Quantity",
        unit: { quantity: 3, readableId: "LOT-1" },
        quantity: 9
      })
    ).toBe(false);
  });
});
