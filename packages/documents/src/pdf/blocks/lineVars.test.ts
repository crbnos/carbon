// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { DEFAULT_DOCUMENT_FORMATS } from "../../utils/formats";
import {
  buildPackingSlipEntityVars,
  buildPackingSlipLineVars
} from "./packingSlip/vars";
import { buildPurchaseOrderLineVars } from "./purchaseOrder/vars";
import {
  buildSalesOrderLineVars,
  salesOrderDeliveryPlaces,
  salesOrderLinesInPrintOrder
} from "./salesOrder/vars";
import { buildStockTransferLineVars } from "./stockTransfer/vars";
import { addressVars } from "./textVars";
import { buildSalesInvoiceLineVars } from "./vars";

const formatter = new Intl.NumberFormat("en-US", {
  minimumFractionDigits: 2
});
const formats = {
  numberFormatter: formatter,
  rateFormatter: formatter,
  formats: DEFAULT_DOCUMENT_FORMATS
};

describe("table row variables", () => {
  it("prints only the description on a comment line", () => {
    const row = buildPurchaseOrderLineVars(
      {
        purchaseOrderLineType: "Comment",
        description: "Handle with care",
        purchaseQuantity: 5,
        supplierUnitPrice: 2
      } as never,
      3,
      { ...formats, purchaseOrder: { purchaseOrderType: "Purchase" } as never }
    );
    expect(row["line.description"]).toBe("Handle with care");
    expect(row["line.number"]).toBe("");
    expect(row["line.quantity"]).toBe("");
    expect(row["line.total"]).toBe("");
  });

  const poLine = (overrides: Record<string, unknown>) =>
    buildPurchaseOrderLineVars(
      {
        purchaseOrderLineType: "Part",
        itemReadableId: "P000123.B",
        supplierPartId: "SW-1045-50R",
        purchaseQuantity: 5,
        supplierUnitPrice: 2,
        ...overrides
      } as never,
      1,
      {
        ...formats,
        purchaseOrder: { purchaseOrderType: "Purchase" } as never,
        partNumberDisplayDraft: overrides.draft as never
      }
    );

  it("titles a PO line per its display choice, and keeps both numbers", () => {
    const row = poLine({ partNumberDisplay: "Theirs First" });
    expect(row["line.description"]).toBe("SW-1045-50R (P000123.B)");
    // The title shows it, so the default template's row stays empty.
    expect(row["line.supplierPartId"]).toBe("");
    expect(row["line.itemId"]).toBe("P000123.B");
    expect(row["line.supplierPartNumber"]).toBe("SW-1045-50R");
  });

  it("prints a legacy PO line as before: our number, the supplier's beneath", () => {
    const row = poLine({ partNumberDisplay: null });
    expect(row["line.description"]).toBe("P000123.B");
    expect(row["line.supplierPartId"]).toBe("SW-1045-50R");
  });

  it("prints a Service line's supplier number beneath its description", () => {
    const service = {
      purchaseOrderLineType: "Service",
      description: "Anodize, Type II",
      supplierPartId: "SVC-ANO-2"
    };
    expect(
      poLine({ ...service, partNumberDisplay: "Theirs First" })[
        "line.supplierPartId"
      ]
    ).toBe("SVC-ANO-2");
    expect(
      poLine({ ...service, partNumberDisplay: "Ours Only" })[
        "line.supplierPartId"
      ]
    ).toBe("");
  });

  it("prints a missing quantity or unit as nothing, not as a word", () => {
    const order = buildSalesOrderLineVars(
      { salesOrderLineType: "Part", saleQuantity: null } as never,
      1,
      formats
    );
    expect(order["line.quantity"]).toBe("");
    const transfer = buildStockTransferLineVars(
      { quantity: null, unitOfMeasure: null } as never,
      1,
      "Any",
      formats
    );
    expect(transfer["line.quantity"]).toBe("");
    expect(transfer["line.unit"]).toBe("");
  });
});

describe("sales line part numbers", () => {
  const customerPart = {
    itemId: "item_1",
    itemReadableId: "P000123.B",
    customerPartId: "C-100",
    customerPartRevision: "3"
  };

  it("keeps the customer part number when the line prints ours only", () => {
    const row = buildSalesOrderLineVars(
      {
        salesOrderLineType: "Part",
        ...customerPart,
        partNumberDisplay: "Ours Only"
      } as never,
      1,
      formats
    );
    expect(row["line.description"]).toBe("P000123.B");
    expect(row["line.customerPartId"]).toBe("C-100");
    expect(row["line.customerPartRevision"]).toBe("3");
  });

  it("prints a legacy packing slip line's item ID only", () => {
    const row = buildPackingSlipLineVars(
      { ...customerPart, partNumberDisplay: null } as never,
      [],
      formats
    );
    expect(row["line.item"]).toBe("P000123.B");
  });

  it("prints a packing slip line's serial numbers, not entity ids", () => {
    const entities = [
      { id: "sUEpWL7sFEEf7Ya5ZIQ4A", serialBatch: "41013" },
      { id: "Hq2xK9vLmN3pR7sT1uW4Y", serialBatch: "41014" }
    ];
    const row = buildPackingSlipLineVars(
      { ...customerPart, partNumberDisplay: null } as never,
      entities,
      formats
    );
    expect(row["line.serialBatch"]).toBe("41013, 41014");
    expect(row["line.trackedEntityId"]).toBe(
      "sUEpWL7sFEEf7Ya5ZIQ4A, Hq2xK9vLmN3pR7sT1uW4Y"
    );
    expect(
      buildPackingSlipEntityVars(entities[0]!, DEFAULT_DOCUMENT_FORMATS)
    ).toEqual({
      "line.serialBatch": "41013",
      "line.trackedEntityId": "sUEpWL7sFEEf7Ya5ZIQ4A",
      "line.expirationDate": ""
    });
  });

  it("prints each batch's expiry in the document's date format, and none for a batch without one", () => {
    const entities = [
      { id: "te-a", serialBatch: "LOT-A", expirationDate: "2027-01-10" },
      { id: "te-b", serialBatch: "LOT-B", expirationDate: null }
    ];
    const row = buildPackingSlipLineVars(
      { ...customerPart, partNumberDisplay: null } as never,
      entities,
      formats
    );
    expect(row["line.expirationDate"]).toBe("Jan 10, 2027");
    expect(
      buildPackingSlipEntityVars(entities[0]!, DEFAULT_DOCUMENT_FORMATS)[
        "line.expirationDate"
      ]
    ).toBe("Jan 10, 2027");
    expect(
      buildPackingSlipEntityVars(entities[1]!, DEFAULT_DOCUMENT_FORMATS)[
        "line.expirationDate"
      ]
    ).toBe("");
  });

  it("prints the line item's shelf-life type and custom fields, and nothing for another item", () => {
    const itemFacts = {
      "item-1": {
        shelfLifeType: "Fixed Shelf Life",
        customFields: { cf1: "Yes" }
      }
    };
    const own = buildPackingSlipLineVars(
      { ...customerPart, itemId: "item-1", partNumberDisplay: null } as never,
      [],
      { ...formats, itemFacts }
    );
    expect(own["line.shelfLifeType"]).toBe("Fixed Shelf Life");
    expect(own["line.custom.cf1"]).toBe("Yes");
    const other = buildPackingSlipLineVars(
      { ...customerPart, itemId: "item-2", partNumberDisplay: null } as never,
      [],
      { ...formats, itemFacts }
    );
    expect(other["line.shelfLifeType"]).toBe("");
    expect(other["line.custom.cf1"]).toBeUndefined();
  });
});

describe("a sales order delivery schedule", () => {
  const soLine = (overrides: Record<string, unknown>) =>
    ({
      salesOrderLineType: "Part",
      itemReadableId: "BRACKET-22",
      saleQuantity: 2,
      convertedUnitPrice: 12,
      deliveryScheduleId: null,
      promisedDate: null,
      sortOrder: 0,
      ...overrides
    }) as never;

  it("a delivery line prints its place in the schedule and its date", () => {
    const lines = [
      soLine({
        id: "a",
        deliveryScheduleId: "s1",
        promisedDate: "2027-02-18",
        sortOrder: 1
      }),
      soLine({
        id: "b",
        deliveryScheduleId: "s1",
        promisedDate: "2027-01-18",
        sortOrder: 2
      }),
      soLine({
        id: "c",
        deliveryScheduleId: "s1",
        promisedDate: "2027-01-18",
        sortOrder: 3
      }),
      soLine({ id: "other", promisedDate: "2027-01-01" })
    ];
    const places = salesOrderDeliveryPlaces(lines);
    const row = buildSalesOrderLineVars(lines[0]!, 1, formats, places.get("a"));
    expect(row["line.deliveryNumber"]).toBe("3");
    expect(row["line.deliveryCount"]).toBe("3");
    expect(row["line.promisedDate"]).toBe("Feb 18, 2027");
    // A tie on the date keeps the schedule's sort order.
    expect(places.get("b")).toEqual({ number: 1, count: 3 });
    expect(places.get("c")).toEqual({ number: 2, count: 3 });
  });

  it("a schedule's deliveries print together in date order, where its first line sits", () => {
    const lines = [
      soLine({ id: "first" }),
      soLine({
        id: "late",
        deliveryScheduleId: "s1",
        promisedDate: "2027-03-01",
        sortOrder: 1
      }),
      soLine({ id: "middle", sortOrder: 2 }),
      soLine({
        id: "early",
        deliveryScheduleId: "s1",
        promisedDate: "2027-01-04",
        sortOrder: 3
      }),
      soLine({ id: "last", sortOrder: 4 })
    ];
    expect(
      salesOrderLinesInPrintOrder(lines).map(
        (line) => (line as { id: string }).id
      )
    ).toEqual(["first", "early", "late", "middle", "last"]);
  });

  it("a line outside a schedule prints no delivery text", () => {
    const line = soLine({ id: "other", promisedDate: "2027-01-01" });
    expect(salesOrderDeliveryPlaces([line]).has("other")).toBe(false);
    const row = buildSalesOrderLineVars(line, 1, formats);
    expect(row["line.deliveryNumber"]).toBe("");
    expect(row["line.deliveryCount"]).toBe("");
    // Its own promised date is still a variable a text can print.
    expect(row["line.promisedDate"]).toBe("Jan 1, 2027");
  });
});

describe("a rental invoice line", () => {
  // A rental line has no item: its generated sentence is its name, printed once.
  const line = {
    id: "a",
    invoiceLineType: "Rental",
    itemReadableId: null,
    description: "2026-08-07 – 2026-09-03 · 28 days — Smallsat Bus",
    quantity: 1
  } as never;

  it("prints its sentence as one value", () => {
    const row = buildSalesInvoiceLineVars(line, 1, formats);
    expect([row["line.description"], row["line.details"]]).toEqual([
      "2026-08-07 – 2026-09-03 · 28 days — Smallsat Bus",
      ""
    ]);
  });
});

describe("addressVars", () => {
  it("names each line after the party and joins state and postal code", () => {
    expect(
      addressVars("supplier", {
        name: "Steelworks Ltd",
        city: "Leeds",
        stateProvince: "WY",
        postalCode: null
      })
    ).toEqual({
      "supplier.name": "Steelworks Ltd",
      "supplier.addressLine1": "",
      "supplier.addressLine2": "",
      "supplier.city": "Leeds",
      "supplier.statePostal": "WY",
      "supplier.country": ""
    });
  });
});
