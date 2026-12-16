// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import {
  dropBoxEditsFrom,
  retireShownEdits,
  createReceiptSaveTracker,
  indexReceiptTracking,
  isCalendarDate,
  matchReceiptSerialImportHeaders,
  nextBoxEdit,
  planSerialExpiryWrite,
  serialBoxesOf,
  serialExpiryArgument,
  sharedLineDate
} from "./inventory.utils";

describe("planSerialExpiryWrite", () => {
  const mixed = ["2030-01-01", null, "2030-02-02"];

  it("writes the per-serial editor's date even on a line of mixed dates", () => {
    expect(
      planSerialExpiryWrite({
        scope: "unit",
        date: "2031-05-05",
        target: { expirationDate: "2030-02-02" },
        lineDates: mixed
      })
    ).toEqual({ kind: "set", date: "2031-05-05" });
  });

  it("refuses a line-wide date for a unit whose own date differs on a mixed line", () => {
    expect(
      planSerialExpiryWrite({
        date: "2030-01-01",
        target: { expirationDate: "2030-02-02" },
        lineDates: mixed
      })
    ).toEqual({ kind: "stale" });
  });

  // An existing unit without a date is not an empty box.
  it("refuses a line-wide date for an undated unit among dated siblings", () => {
    expect(
      planSerialExpiryWrite({
        date: "2030-01-01",
        target: { expirationDate: null },
        lineDates: mixed
      })
    ).toEqual({ kind: "stale" });
  });

  it("takes a line-wide date for a new unit and for a line of one date", () => {
    expect(
      planSerialExpiryWrite({ date: "2030-01-01", lineDates: mixed })
    ).toEqual({ kind: "set", date: "2030-01-01" });
    expect(
      planSerialExpiryWrite({
        date: "2031-01-01",
        target: { expirationDate: "2030-01-01" },
        lineDates: ["2030-01-01", "2030-01-01"]
      })
    ).toEqual({ kind: "set", date: "2031-01-01" });
  });

  it("passes a kept unit's saved date back, so a calculated date is not worked out again", () => {
    const write = planSerialExpiryWrite({
      target: { expirationDate: "2030-01-01" },
      lineDates: mixed
    });
    expect(write).toEqual({ kind: "keep" });
    expect(serialExpiryArgument(write, { expirationDate: "2030-01-01" })).toBe(
      "2030-01-01"
    );
    expect(serialExpiryArgument(write, undefined)).toBeNull();
  });
});

describe("isCalendarDate", () => {
  it("accepts a real YYYY-MM-DD date only", () => {
    expect(isCalendarDate("2028-02-29")).toBe(true);
    expect(isCalendarDate("2027-02-29")).toBe(false);
    expect(isCalendarDate("2027-2-01")).toBe(false);
  });
});

describe("serialBoxesOf", () => {
  const units = indexReceiptTracking([
    {
      id: "b",
      readableId: "SN-2",
      expirationDate: "2030-02-02",
      attributes: { "Receipt Line": "line", "Receipt Line Index": 1 }
    },
    {
      id: "a",
      readableId: "SN-1",
      expirationDate: "2030-01-01",
      attributes: { "Receipt Line": "line", "Receipt Line Index": 0 }
    }
  ]).get("line");

  it("shows each unit in its own box with its own date", () => {
    const boxes = serialBoxesOf({
      quantity: "3",
      units,
      serialEdits: undefined,
      dateEdits: undefined
    });
    expect(
      boxes.map((box) => [box.number, box.expirationDate, !!box.unit])
    ).toEqual([
      ["SN-1", "2030-01-01", true],
      ["SN-2", "2030-02-02", true],
      ["", null, false]
    ]);
    expect(sharedLineDate(units)).toBeNull();
  });

  // A → B saved, the read returns B, then C is typed: C shows. And B saved
  // while C is being typed does not replace C.
  it("keeps the person's newer typing over a save that lands later", () => {
    const shown = (edit: ReturnType<typeof nextBoxEdit>, server: string) =>
      serialBoxesOf({
        quantity: 1,
        units: new Map([[0, { readableId: server, expirationDate: null }]]),
        serialEdits: { 0: edit },
        dateEdits: undefined
      })[0].number;

    const b = nextBoxEdit(undefined, "B", "A");
    expect(shown(b, "A")).toBe("B");
    expect(shown(nextBoxEdit(b, "C", "B"), "B")).toBe("C");

    const typing = nextBoxEdit(b, "C", "A");
    expect(shown(typing, "B")).toBe("C");
    expect(shown(typing, "Z")).toBe("Z");
  });
});

describe("createReceiptSaveTracker", () => {
  it("waits for saves in flight, then reports failures and checks", async () => {
    const saves = createReceiptSaveTracker();
    saves.begin("serial:l:0");
    saves.mark("receivedQuantity:l");
    saves.check("properties-unsaved:l", () => "enter a serial");
    const settled = saves.settle(1000);
    saves.end("receivedQuantity:l", null);
    saves.end("serial:l:0", "duplicate");
    await expect(settled).resolves.toEqual({
      problems: ["duplicate", "enter a serial"],
      timedOut: false
    });
  });

  it("stops waiting at the timeout", async () => {
    const saves = createReceiptSaveTracker();
    saves.begin("serial:l:0");
    await expect(saves.settle(5)).resolves.toEqual({
      problems: [],
      timedOut: true
    });
  });
});

describe("matchReceiptSerialImportHeaders", () => {
  it("matches a supplier's headers without asking anyone, the date optional", () => {
    expect(matchReceiptSerialImportHeaders(["P/N", " S/N ", "Qty"])).toEqual({
      mapping: { partNumber: "P/N", serialNumber: "S/N" },
      ambiguous: []
    });
  });

  it("recognizes a manufacturer part column, serial and use-by date in any order", () => {
    expect(
      matchReceiptSerialImportHeaders(["S/N", "Use By", "Mfr Part"])
    ).toEqual({
      mapping: {
        partNumber: "Mfr Part",
        serialNumber: "S/N",
        expirationDate: "Use By"
      },
      ambiguous: []
    });
  });

  it("asks which part to use when the supplier also includes the PO part", () => {
    expect(
      matchReceiptSerialImportHeaders([
        "Part Number",
        "Manufacturer Part No.",
        "Serial"
      ])
    ).toEqual({
      mapping: { serialNumber: "Serial" },
      ambiguous: ["partNumber"]
    });
  });

  it("leaves a field two headers fit, and never uses a repeated header", () => {
    expect(
      matchReceiptSerialImportHeaders(["Part", "Item", "Serial", "Serial"])
    ).toEqual({ mapping: {}, ambiguous: ["partNumber"] });
  });

  it("leaves a column the person set to none without one", () => {
    expect(
      matchReceiptSerialImportHeaders(["Part Number", "Serial", "Expiry"], {
        expirationDate: null
      })
    ).toEqual({
      mapping: {
        partNumber: "Part Number",
        serialNumber: "Serial",
        expirationDate: null
      },
      ambiguous: []
    });
  });

  // Replacing the file keeps the person's choices the new file still allows.
  it("keeps a chosen column while the new file has that header once", () => {
    expect(
      matchReceiptSerialImportHeaders(["Vendor PN", "Unit ID", "Expiry"], {
        partNumber: "Vendor PN",
        serialNumber: "Lot Serial"
      })
    ).toEqual({
      mapping: { partNumber: "Vendor PN", expirationDate: "Expiry" },
      ambiguous: []
    });
  });
});

describe("an edit the server has taken", () => {
  // Kept, the edit would return over the empty box of a unit released later.
  it("is retired once the server shows its value, and the box is the server's again", () => {
    const edits = {
      line: {
        0: { value: "SN-A", bases: [""] },
        1: { value: "SN-B", bases: [""] }
      }
    };
    const retired = retireShownEdits(edits, (_line, index) =>
      index === 0 ? "SN-A" : ""
    );
    expect(retired).toEqual({ line: { 1: { value: "SN-B", bases: [""] } } });
    expect(
      serialBoxesOf({
        quantity: 1,
        units: new Map(),
        serialEdits: retired.line,
        dateEdits: {}
      }).map((box) => box.number)
    ).toEqual([""]);
  });

  it("goes with its box when the received quantity is lowered past it", () => {
    expect(
      dropBoxEditsFrom(
        {
          line: {
            0: { value: "SN-A", bases: [""] },
            2: { value: "SN-C", bases: [""] }
          },
          other: { 2: { value: "SN-X", bases: [""] } }
        },
        "line",
        1
      )
    ).toEqual({
      line: { 0: { value: "SN-A", bases: [""] } },
      other: { 2: { value: "SN-X", bases: [""] } }
    });
  });
});
