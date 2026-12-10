// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A supplier file has one row per serial unit and no quantity column. The
// planner proposes how many of each order line this delivery receives and
// where each unit goes, or every problem it can find. All data is synthetic.

import { parseCsvLines } from "@carbon/files/csv";
import { describe, expect, it } from "vitest";
import {
  planReceiptSerialImport,
  type ReceiptSerialImportMapping,
  type ReceiptSerialImportState,
  readReceiptSerialImportFile,
  receiptSerialImportResultKey,
  receiptSerialImportStateKey
} from "./inventory.models";

const MAPPING: ReceiptSerialImportMapping = {
  partNumber: "Part Number",
  serialNumber: "Serial Number"
};

const read = (text: string, mapping = MAPPING) =>
  readReceiptSerialImportFile(parseCsvLines(text), mapping);

/** A file of `serials` for one part. */
const fileOf = (part: string, serials: string[]) =>
  read(
    ["Part Number,Serial Number", ...serials.map((s) => `${part},${s}`)].join(
      "\n"
    )
  );

type Line = ReceiptSerialImportState["lines"][number];
type OrderLine = ReceiptSerialImportState["purchaseOrderLines"][number];

const orderLine = (over: Partial<OrderLine> = {}): OrderLine => ({
  id: "pol-1",
  purchaseOrderId: "po-1",
  itemId: "item-1",
  purchaseOrderLineType: "Part",
  purchaseQuantity: 10,
  quantityReceived: 0,
  conversionFactor: 1,
  receivedComplete: false,
  sortOrder: 1,
  createdAt: "2026-12-01 00:00:01+00",
  ...over
});

const receiptLine = (over: Partial<Line> = {}): Line => ({
  id: "rl-1",
  itemId: "item-1",
  lineId: "pol-1",
  receivedQuantity: 0,
  outstandingQuantity: 10,
  orderQuantity: 10,
  conversionFactor: 1,
  unitPrice: 9,
  storageUnitId: null,
  storageUnitName: null,
  locationId: "loc-1",
  requiresSerialTracking: true,
  requiresBatchTracking: false,
  requiresInspection: false,
  createdAt: "2026-12-01 00:00:01+00",
  ...over
});

/** A Draft receipt for ten of one serial part at $9, nothing entered yet. */
const base = (
  over: Partial<ReceiptSerialImportState> = {}
): ReceiptSerialImportState => ({
  receipt: {
    id: "rcpt-1",
    status: "Draft",
    sourceDocument: "Purchase Order",
    sourceDocumentId: "po-1",
    locationId: "loc-1",
    supplierId: "sup-1",
    postingDate: null
  },
  purchaseOrder: {
    id: "po-1",
    status: "To Receive and Invoice",
    purchaseOrderType: "Purchase"
  },
  lines: [receiptLine()],
  purchaseOrderLines: [orderLine()],
  items: [
    {
      id: "item-1",
      readableId: "00042",
      readableIdWithRevision: "00042",
      itemTrackingType: "Serial",
      shelfLifeMode: null,
      resolvedExpirationDate: null,
      batchPropertyIds: []
    }
  ],
  units: [],
  claims: [],
  fixedAssetLines: [],
  ...over
});

type Unit = ReceiptSerialImportState["units"][number];
const unit = (
  over: Partial<Unit> & { id: string; serialNumber: string }
): Unit => ({
  itemId: "item-1",
  receiptLineId: "rl-1",
  index: 0,
  expirationDate: null,
  hasLiveHistory: false,
  properties: {},
  ...over
});

const serials = (count: number, from = 1) =>
  Array.from(
    { length: count },
    (_, i) => `SN-${String(from + i).padStart(4, "0")}`
  );

const issueMessages = (plan: ReturnType<typeof planReceiptSerialImport>) =>
  plan.issues.map((issue) => [issue.line, issue.message]);

describe("reading the file", () => {
  it("keeps leading zeroes and case, and reads BOM, CRLF, quoted delimiters and embedded newlines", () => {
    const text =
      '﻿Serial Number,Note,Part Number\r\n0007a,"a, b",00042\r\n"0008B","two\nlines",00042\r\n\r\n';
    const file = read(text);
    expect(file).toEqual({
      headers: ["Serial Number", "Note", "Part Number"],
      rowCount: 2,
      rows: [
        {
          line: 2,
          partNumber: "00042",
          serialNumber: "0007a",
          expirationDate: ""
        },
        {
          line: 3,
          partNumber: "00042",
          serialNumber: "0008B",
          expirationDate: ""
        }
      ],
      issues: []
    });
  });

  it.each([
    ["an empty file", "", "The file is empty"],
    [
      "a header with no rows",
      "Part Number,Serial Number\n",
      "The file has no rows"
    ],
    [
      "a mapped header that is missing",
      "Part,Serial Number\nA,1",
      'The file has no column "Part Number" for Part Number'
    ],
    [
      "a mapped header that appears twice",
      "Part Number,Serial Number,Serial Number\nA,1,2",
      'The file has more than one column "Serial Number"; rename one and map it again'
    ]
  ])("refuses %s as a problem of the whole file", (_, text, message) => {
    expect(read(text).issues).toEqual([
      { line: null, partNumber: null, serialNumber: null, message }
    ]);
  });

  it("refuses one column mapped to two fields", () => {
    const file = read("Part Number,Serial Number\nA,1", {
      ...MAPPING,
      expirationDate: "Serial Number"
    });
    expect(file.issues.map((issue) => issue.message)).toEqual([
      'The column "Serial Number" is mapped to both Serial Number and Expiration Date'
    ]);
  });

  it("refuses a file it cannot parse, naming no row", () => {
    const file = read('Part Number,Serial Number\n00042,"SN-1\n');
    expect(file.rows).toEqual([]);
    expect(file.issues[0]).toMatchObject({ line: null });
  });

  it("names the physical line of each row with too few cells or a blank part or serial", () => {
    const file = read(
      "Part Number,Serial Number\n00042\n,SN-2\n00042,\n00042,SN-4"
    );
    expect(file.issues).toEqual([
      {
        line: 2,
        partNumber: "00042",
        serialNumber: null,
        message: "The row has 1 cells and the header has 2"
      },
      {
        line: 3,
        partNumber: null,
        serialNumber: "SN-2",
        message: "Part Number is required"
      },
      {
        line: 4,
        partNumber: "00042",
        serialNumber: null,
        message: "Serial Number is required"
      }
    ]);
    expect(file.rows.map((row) => row.line)).toEqual([5]);
  });
});

describe("proposing the delivery", () => {
  it("receives six of ten and leaves four open", () => {
    const plan = planReceiptSerialImport(fileOf("00042", serials(6)), base());
    expect(plan.issues).toEqual([]);
    expect(plan.quantities).toEqual([
      { receiptLineId: "rl-1", receivedQuantity: 6 }
    ]);
    expect(plan.changesQuantity).toBe(true);
    expect(plan.lines[0]).toMatchObject({
      openQuantity: 10,
      currentQuantity: 0,
      proposedQuantity: 6,
      remainingOpen: 4
    });
    expect(
      plan.units.map((u) => [u.index, u.serialNumber, u.entityId])
    ).toEqual(serials(6).map((serial, index) => [index, serial, null]));
  });

  it("lowers an outstanding quantity to the units the file brings", () => {
    const plan = planReceiptSerialImport(
      fileOf("00042", serials(6)),
      base({ lines: [receiptLine({ receivedQuantity: 10 })] })
    );
    expect(plan.quantities).toEqual([
      { receiptLineId: "rl-1", receivedQuantity: 6 }
    ]);
  });

  it("counts two scanned serials once and adds six new ones after them: 8 to receive", () => {
    const plan = planReceiptSerialImport(
      fileOf("00042", serials(6, 3)),
      base({
        lines: [receiptLine({ receivedQuantity: 2 })],
        units: [
          unit({ id: "te-1", serialNumber: "SN-0001", index: 0 }),
          unit({ id: "te-2", serialNumber: "SN-0002", index: 1 })
        ]
      })
    );
    expect(plan.issues).toEqual([]);
    expect(plan.lines[0]!.splits[0]).toMatchObject({
      currentQuantity: 2,
      proposedQuantity: 8,
      enteredCount: 2,
      matchedCount: 0,
      newCount: 6,
      emptyIndexes: []
    });
  });

  it("changes nothing for a file of serials already on the draft", () => {
    const state = base({
      lines: [receiptLine({ receivedQuantity: 2 })],
      units: [
        unit({ id: "te-1", serialNumber: "SN-0001", index: 0 }),
        unit({ id: "te-2", serialNumber: "SN-0002", index: 1 })
      ]
    });
    const plan = planReceiptSerialImport(fileOf("00042", serials(2)), state);
    expect(plan).toMatchObject({
      issues: [],
      units: [],
      quantities: [],
      changesQuantity: false
    });
    expect(plan.lines[0]!.splits[0]).toMatchObject({
      matchedCount: 2,
      proposedQuantity: 2
    });
    // What it promises is the draft as it is.
    expect(receiptSerialImportResultKey(state, plan)).toBe(
      receiptSerialImportResultKey(state)
    );
  });

  it("fills free boxes first and receives up to the highest filled one: a serial in box 5 and two new is five with two boxes to fill", () => {
    const plan = planReceiptSerialImport(
      fileOf("00042", ["SN-A", "SN-B"]),
      base({
        lines: [receiptLine({ receivedQuantity: 5 })],
        units: [unit({ id: "te-5", serialNumber: "SN-E", index: 4 })]
      })
    );
    expect(plan.lines[0]!.splits[0]).toMatchObject({
      proposedQuantity: 5,
      emptyIndexes: [2, 3],
      units: [
        { index: 0, serialNumber: "SN-A", origin: "new", expirationDate: null },
        { index: 1, serialNumber: "SN-B", origin: "new", expirationDate: null },
        {
          index: 4,
          serialNumber: "SN-E",
          origin: "entered",
          expirationDate: null
        }
      ]
    });
  });

  it.each([0, 1])(
    "spreads four units over order lines open for two and three as 2 + 2 (lines starting at %s × outstanding)",
    (start) => {
      const plan = planReceiptSerialImport(
        fileOf("00042", serials(4)),
        base({
          purchaseOrderLines: [
            orderLine({
              id: "pol-b",
              purchaseQuantity: 3,
              sortOrder: 2,
              createdAt: "2026-12-01 00:00:00+00"
            }),
            orderLine({
              id: "pol-a",
              purchaseQuantity: 2,
              sortOrder: 1,
              createdAt: "2026-12-01 00:00:09+00"
            })
          ],
          lines: [
            receiptLine({
              id: "rl-b",
              lineId: "pol-b",
              outstandingQuantity: 3,
              orderQuantity: 3,
              unitPrice: 11,
              storageUnitId: "bin-b",
              receivedQuantity: 3 * start
            }),
            receiptLine({
              id: "rl-a",
              lineId: "pol-a",
              outstandingQuantity: 2,
              orderQuantity: 2,
              unitPrice: 9,
              storageUnitId: "bin-a",
              receivedQuantity: 2 * start
            })
          ]
        })
      );
      expect(plan.issues).toEqual([]);
      expect(plan.quantities).toEqual([
        { receiptLineId: "rl-a", receivedQuantity: 2 },
        { receiptLineId: "rl-b", receivedQuantity: 2 }
      ]);
      expect(
        plan.lines.map((line) => [
          line.purchaseOrderLineId,
          line.splits[0]!.unitPrice,
          line.splits[0]!.storageUnitId,
          line.proposedQuantity
        ])
      ).toEqual([
        ["pol-a", 9, "bin-a", 2],
        ["pol-b", 11, "bin-b", 2]
      ]);
    }
  );

  it("refuses a file a sibling's own quantity leaves no room for, naming it, rather than moving a row to that sibling", () => {
    // Ten ordered: the later split already receives eight with no serials,
    // the file brings three, which the first split alone has room for.
    const plan = planReceiptSerialImport(
      fileOf("00042", serials(3)),
      base({
        lines: [
          receiptLine({
            id: "rl-1",
            outstandingQuantity: 10,
            createdAt: "2026-12-01 00:00:01+00"
          }),
          receiptLine({
            id: "rl-2",
            outstandingQuantity: 10,
            receivedQuantity: 8,
            storageUnitId: "bin-b",
            storageUnitName: "Bin B",
            createdAt: "2026-12-01 00:00:02+00"
          })
        ]
      })
    );
    // The third serial is the first that does not fit beside the eight.
    expect(plan.issues).toEqual([
      {
        line: 4,
        partNumber: "00042",
        serialNumber: "SN-0003",
        message:
          "Serial SN-0003 goes over part 00042's purchase order line (1 over in all): the line in Bin B already receives 8. Adjust that line or the file and preview again"
      }
    ]);
    expect(plan.units.map((u) => u.receiptLineId)).toEqual([
      "rl-1",
      "rl-1",
      "rl-1"
    ]);
  });

  it("fills two splits each receiving two with empty boxes: 2 + 2 in their own bins", () => {
    // One order line open for four, split in the draft into two bins of two.
    const plan = planReceiptSerialImport(
      fileOf("00042", serials(4)),
      base({
        purchaseOrderLines: [orderLine({ purchaseQuantity: 4 })],
        lines: [
          receiptLine({
            id: "rl-a",
            receivedQuantity: 2,
            outstandingQuantity: 2,
            orderQuantity: 4,
            storageUnitId: "bin-a",
            createdAt: "2026-12-01 00:00:01+00"
          }),
          receiptLine({
            id: "rl-b",
            receivedQuantity: 2,
            outstandingQuantity: 2,
            orderQuantity: 4,
            storageUnitId: "bin-b",
            createdAt: "2026-12-01 00:00:02+00"
          })
        ]
      })
    );
    expect(plan.issues).toEqual([]);
    expect(
      plan.units.map((u) => [u.serialNumber, u.receiptLineId, u.index])
    ).toEqual([
      ["SN-0001", "rl-a", 0],
      ["SN-0002", "rl-a", 1],
      ["SN-0003", "rl-b", 0],
      ["SN-0004", "rl-b", 1]
    ]);
    expect(plan.changesQuantity).toBe(false);
  });

  it("refuses every row that goes over beside a sibling, in file order, with the total excess", () => {
    // Ten ordered, three received elsewhere: seven open. Bin B holds six,
    // so only the first of four serials fits.
    const plan = planReceiptSerialImport(
      fileOf("00042", serials(4)),
      base({
        purchaseOrderLines: [orderLine({ quantityReceived: 3 })],
        lines: [
          receiptLine({ id: "rl-a", outstandingQuantity: 4 }),
          receiptLine({
            id: "rl-b",
            outstandingQuantity: 6,
            receivedQuantity: 6,
            storageUnitName: "Bin B",
            createdAt: "2026-12-01 00:00:02+00"
          })
        ]
      })
    );
    const why =
      "goes over part 00042's purchase order line (3 over in all): the line in Bin B already receives 6. Adjust that line or the file and preview again";
    expect(plan.issues).toEqual(
      [2, 3, 4].map((n) => ({
        line: n + 1,
        partNumber: "00042",
        serialNumber: `SN-000${n}`,
        message: `Serial SN-000${n} ${why}`
      }))
    );
  });

  it("names the sibling when the draft was over before any row of the file", () => {
    // Ten ordered: two matched on one line, nine on another in Bin B.
    const plan = planReceiptSerialImport(
      fileOf("00042", serials(2)),
      base({
        lines: [
          receiptLine({ id: "rl-1", receivedQuantity: 2 }),
          receiptLine({
            id: "rl-2",
            receivedQuantity: 9,
            storageUnitName: "Bin B",
            createdAt: "2026-12-01 00:00:02+00"
          })
        ],
        units: [
          unit({ id: "te-1", serialNumber: "SN-0001", index: 0 }),
          unit({ id: "te-2", serialNumber: "SN-0002", index: 1 })
        ]
      })
    );
    expect(issueMessages(plan)).toEqual([
      [
        null,
        "Part 00042 would be received 1 over its purchase order line: the line in Bin B already receives 9. Adjust that line or the file and preview again"
      ]
    ]);
  });

  it("receives three units over two splits of two as 2 + 1: a split the file adds to receives what it holds", () => {
    const plan = planReceiptSerialImport(
      fileOf("00042", serials(3)),
      base({
        purchaseOrderLines: [orderLine({ purchaseQuantity: 4 })],
        lines: [
          receiptLine({
            id: "rl-a",
            receivedQuantity: 2,
            outstandingQuantity: 2,
            orderQuantity: 4,
            createdAt: "2026-12-01 00:00:01+00"
          }),
          receiptLine({
            id: "rl-b",
            receivedQuantity: 2,
            outstandingQuantity: 2,
            orderQuantity: 4,
            createdAt: "2026-12-01 00:00:02+00"
          })
        ]
      })
    );
    expect(plan.issues).toEqual([]);
    expect(
      plan.units.map((u) => [u.serialNumber, u.receiptLineId, u.index])
    ).toEqual([
      ["SN-0001", "rl-a", 0],
      ["SN-0002", "rl-a", 1],
      ["SN-0003", "rl-b", 0]
    ]);
    expect([plan.quantities, plan.changesQuantity]).toEqual([
      [
        { receiptLineId: "rl-a", receivedQuantity: 2 },
        { receiptLineId: "rl-b", receivedQuantity: 1 }
      ],
      true
    ]);
  });

  it("receives six units of a case of four as six each: 1.5 cases", () => {
    const plan = planReceiptSerialImport(
      fileOf("00042", serials(6)),
      base({
        purchaseOrderLines: [
          orderLine({ purchaseQuantity: 3, conversionFactor: 4 })
        ],
        lines: [
          receiptLine({
            conversionFactor: 4,
            outstandingQuantity: 12,
            orderQuantity: 12
          })
        ]
      })
    );
    expect(plan.issues).toEqual([]);
    expect(plan.lines[0]).toMatchObject({
      openQuantity: 12,
      proposedQuantity: 6,
      remainingOpen: 6
    });
  });

  it("refuses a seventh unit of a line ordered as 1.5 cases of four", () => {
    const plan = planReceiptSerialImport(
      fileOf("00042", serials(7)),
      base({
        purchaseOrderLines: [
          orderLine({ purchaseQuantity: 1.5, conversionFactor: 4 })
        ],
        lines: [
          receiptLine({
            conversionFactor: 4,
            outstandingQuantity: 6,
            orderQuantity: 6
          })
        ]
      })
    );
    expect(issueMessages(plan)).toEqual([
      [8, "No open quantity is left for part 00042 on this purchase order"]
    ]);
  });

  it("refuses splits whose unit conversion differs from the order line's", () => {
    const plan = planReceiptSerialImport(
      fileOf("00042", serials(1)),
      base({ lines: [receiptLine({ conversionFactor: 2 })] })
    );
    expect(plan.issues.map((issue) => issue.message)).toEqual([
      "The receipt lines for part 00042 do not share the purchase order line's unit conversion",
      "Part 00042 cannot be received from this file"
    ]);
  });

  it("lists the other lines and checked fixed assets that would post too", () => {
    const plan = planReceiptSerialImport(
      fileOf("00042", serials(1)),
      base({
        lines: [
          receiptLine(),
          receiptLine({
            id: "rl-other",
            itemId: "item-2",
            lineId: "pol-2",
            requiresSerialTracking: false,
            receivedQuantity: 3
          }),
          receiptLine({
            id: "rl-zero",
            itemId: "item-2",
            lineId: "pol-2",
            requiresSerialTracking: false,
            receivedQuantity: 0
          })
        ],
        purchaseOrderLines: [
          orderLine(),
          orderLine({ id: "pol-2", itemId: "item-2" })
        ],
        items: [
          ...base().items,
          {
            id: "item-2",
            readableId: "BOLT",
            readableIdWithRevision: "BOLT",
            itemTrackingType: "Inventory",
            shelfLifeMode: null,
            resolvedExpirationDate: null,
            batchPropertyIds: []
          }
        ],
        fixedAssetLines: [
          { id: "fa-1", received: true, serialNumber: "FA-1" },
          { id: "fa-2", received: false, serialNumber: "FA-2" }
        ]
      })
    );
    expect(plan.alsoPosting).toEqual([
      {
        type: "line",
        receiptLineId: "rl-other",
        itemId: "item-2",
        partNumber: "BOLT",
        receivedQuantity: 3
      },
      { type: "fixedAsset", fixedAssetLineId: "fa-1", serialNumber: "FA-1" }
    ]);
  });
});

describe("naming the part", () => {
  const revisions = base({
    items: [
      {
        id: "item-a",
        readableId: "PUMP",
        readableIdWithRevision: "PUMP.A",
        itemTrackingType: "Serial",
        shelfLifeMode: null,
        resolvedExpirationDate: null,
        batchPropertyIds: []
      },
      {
        id: "item-b",
        readableId: "PUMP",
        readableIdWithRevision: "PUMP.B",
        itemTrackingType: "Serial",
        shelfLifeMode: null,
        resolvedExpirationDate: null,
        batchPropertyIds: []
      },
      {
        id: "item-1",
        readableId: "00042",
        readableIdWithRevision: "00042.C",
        itemTrackingType: "Serial",
        shelfLifeMode: null,
        resolvedExpirationDate: null,
        batchPropertyIds: []
      }
    ],
    lines: [
      receiptLine({ id: "rl-a", itemId: "item-a", lineId: "pol-a" }),
      receiptLine({ id: "rl-b", itemId: "item-b", lineId: "pol-b" }),
      receiptLine()
    ],
    purchaseOrderLines: [
      orderLine({ id: "pol-a", itemId: "item-a" }),
      orderLine({ id: "pol-b", itemId: "item-b" }),
      orderLine()
    ]
  });

  it("takes a revision's number, or a base number only one item on the receipt has", () => {
    const plan = planReceiptSerialImport(
      read("Part Number,Serial Number\nPUMP.B,1\n00042,2\n00042.C,3"),
      revisions
    );
    expect(plan.issues).toEqual([]);
    expect(plan.units.map((u) => [u.itemId, u.serialNumber])).toEqual([
      ["item-b", "1"],
      ["item-1", "2"],
      ["item-1", "3"]
    ]);
  });

  it("refuses a base number two revisions share, a part not on the receipt and a serial repeated under an alias", () => {
    const plan = planReceiptSerialImport(
      read("Part Number,Serial Number\nPUMP,1\nNOPE,2\n00042,3\n00042.C,3"),
      revisions
    );
    expect(issueMessages(plan)).toEqual([
      [
        2,
        "Part PUMP matches more than one revision on this receipt (PUMP.A, PUMP.B); use the revision's number"
      ],
      [3, "Part NOPE is not on this receipt"],
      [5, "Serial 3 is already on line 4 of the file"]
    ]);
  });
});

describe("expiration dates", () => {
  const withMode = (
    mode: ReceiptSerialImportState["items"][number]["shelfLifeMode"],
    over: Partial<ReceiptSerialImportState> = {}
  ) =>
    base({
      items: [
        {
          ...base().items[0]!,
          shelfLifeMode: mode,
          resolvedExpirationDate:
            mode === "Fixed Duration" ? "2027-06-30" : null
        }
      ],
      ...over
    });
  const dated = (rows: string[]) =>
    read(["Part Number,Serial Number,Expires", ...rows].join("\n"), {
      ...MAPPING,
      expirationDate: "Expires"
    });

  it("keeps each unit's own date when the part's date is set on receipt", () => {
    const plan = planReceiptSerialImport(
      dated(["00042,1,2027-01-31", "00042,2,2027-02-28"]),
      withMode("Set on Receipt")
    );
    expect(plan.units.map((u) => u.expirationDate)).toEqual([
      "2027-01-31",
      "2027-02-28"
    ]);
  });

  it("refuses a missing, malformed or impossible date for a new unit, and a date the part does not take", () => {
    expect(
      issueMessages(
        planReceiptSerialImport(
          dated(["00042,1,", "00042,2,31/01/2027", "00042,3,2027-02-29"]),
          withMode("Set on Receipt")
        )
      )
    ).toEqual([
      [2, "Expiration Date is required for part 00042"],
      [3, 'Expiration Date "31/01/2027" is not a date written YYYY-MM-DD'],
      [4, 'Expiration Date "2027-02-29" is not a date written YYYY-MM-DD']
    ]);
    expect(
      issueMessages(
        planReceiptSerialImport(
          dated(["00042,1,2027-01-31"]),
          withMode("Fixed Duration")
        )
      )
    ).toEqual([[2, "Part 00042 takes no expiration date on receipt"]]);
  });

  it("gives a new unit of a fixed-duration part the date the receipt resolves", () => {
    const plan = planReceiptSerialImport(
      dated(["00042,1,"]),
      withMode("Fixed Duration")
    );
    expect(plan.units[0]!.expirationDate).toBe("2027-06-30");
  });

  it("keeps a matched unit's saved date when the file gives none, and refuses a different one", () => {
    const state = withMode("Set on Receipt", {
      lines: [receiptLine({ receivedQuantity: 1 })],
      units: [
        unit({ id: "te-1", serialNumber: "1", expirationDate: "2027-01-31" })
      ]
    });
    expect(
      planReceiptSerialImport(dated(["00042,1,"]), state).lines[0]!.splits[0]!
        .units
    ).toEqual([
      {
        index: 0,
        serialNumber: "1",
        expirationDate: "2027-01-31",
        origin: "matched"
      }
    ]);
    expect(
      issueMessages(
        planReceiptSerialImport(dated(["00042,1,2027-03-01"]), state)
      )
    ).toEqual([
      [2, "Serial 1 is on this receipt with expiration date 2027-01-31"]
    ]);
  });
});

describe("serials that exist elsewhere", () => {
  const claimed = (
    candidate: ReceiptSerialImportState["claims"][number]["candidates"][number]
  ) =>
    base({
      claims: [
        { itemId: "item-1", serialNumber: "SN-0001", candidates: [candidate] }
      ]
    });

  it("takes over a unit from a voided receipt under its own id", () => {
    const plan = planReceiptSerialImport(
      fileOf("00042", serials(1)),
      claimed({
        id: "te-void",
        receiptId: "rcpt-void",
        onVoidedReceipt: true,
        hasLiveHistory: false
      })
    );
    expect(plan.units.map((u) => u.entityId)).toEqual(["te-void"]);
  });

  it.each([
    [
      {
        id: "te-x",
        receiptId: "rcpt-2",
        onVoidedReceipt: false,
        hasLiveHistory: false
      },
      "Serial SN-0001 is on another receipt"
    ],
    [
      {
        id: "te-x",
        receiptId: null,
        onVoidedReceipt: false,
        hasLiveHistory: false
      },
      "Serial SN-0001 is reserved by another document"
    ],
    [
      {
        id: "te-x",
        receiptId: "rcpt-void",
        onVoidedReceipt: true,
        hasLiveHistory: true
      },
      "Serial SN-0001 already belongs to a unit with stock history"
    ]
  ])("refuses a serial held elsewhere (%#)", (candidate, message) => {
    expect(
      issueMessages(
        planReceiptSerialImport(fileOf("00042", serials(1)), claimed(candidate))
      )
    ).toEqual([[2, message]]);
  });

  // The draft's own unit does not make another live unit of the serial go away.
  it("refuses a serial already on the draft that is also live elsewhere", () => {
    const state = {
      ...claimed({
        id: "te-x",
        receiptId: "rcpt-2",
        onVoidedReceipt: false,
        hasLiveHistory: true
      }),
      lines: [receiptLine({ receivedQuantity: 1 })],
      units: [unit({ id: "te-1", serialNumber: "SN-0001", index: 0 })]
    };
    const plan = planReceiptSerialImport(fileOf("00042", serials(2)), state);
    expect(issueMessages(plan)).toEqual([
      [2, "Serial SN-0001 already belongs to a unit with stock history"]
    ]);
  });

  it("keeps a serial already on the draft when its only other unit is on a voided receipt", () => {
    const state = {
      ...claimed({
        id: "te-void",
        receiptId: "rcpt-void",
        onVoidedReceipt: true,
        hasLiveHistory: false
      }),
      lines: [receiptLine({ receivedQuantity: 1 })],
      units: [unit({ id: "te-1", serialNumber: "SN-0001", index: 0 })]
    };
    const plan = planReceiptSerialImport(fileOf("00042", serials(1)), state);
    expect([plan.issues, plan.units]).toEqual([[], []]);
  });
});

describe("lines that take no serials from a file", () => {
  it.each([
    [
      "a batch line",
      {
        lines: [
          receiptLine({
            requiresSerialTracking: false,
            requiresBatchTracking: true
          })
        ]
      },
      "is batch tracked, not serial tracked"
    ],
    [
      "an outside processing order",
      {
        purchaseOrder: {
          id: "po-1",
          status: "To Receive",
          purchaseOrderType: "Outside Processing"
        }
      },
      "is an outside processing line, which is received without serials"
    ],
    [
      "a closed order",
      {
        purchaseOrder: {
          id: "po-1",
          status: "Closed",
          purchaseOrderType: "Purchase"
        }
      },
      "is on a closed purchase order line"
    ],
    [
      "a negative line",
      { lines: [receiptLine({ orderQuantity: -2, outstandingQuantity: -2 })] },
      "has no positive quantity to receive"
    ],
    [
      "a line linked to another order",
      { purchaseOrderLines: [orderLine({ purchaseOrderId: "po-2" })] },
      "is linked to a line of another purchase order"
    ],
    [
      "a line linked to an order line for another part",
      { purchaseOrderLines: [orderLine({ itemId: "item-2" })] },
      "is linked to a purchase order line for another part"
    ]
  ] as const)("refuses rows for %s", (_, over, reason) => {
    const plan = planReceiptSerialImport(
      fileOf("00042", serials(1)),
      base(over as Partial<ReceiptSerialImportState>)
    );
    expect(issueMessages(plan)).toEqual([
      [null, `The receipt line for part 00042 ${reason}`],
      [2, "Part 00042 has no receipt line that takes serials"]
    ]);
  });

  // Matching writes nothing, but Apply would still confirm a line Post refuses.
  it.each<[string, Partial<ReceiptSerialImportState>, string]>([
    [
      "a completed order line",
      { purchaseOrderLines: [orderLine({ receivedComplete: true })] },
      "Serial SN-0001 is on a receipt line that is on a closed purchase order line"
    ],
    [
      "a line with nothing left to receive",
      { lines: [receiptLine({ receivedQuantity: 1, outstandingQuantity: 0 })] },
      "Serial SN-0001 is on a receipt line that has no positive quantity to receive"
    ]
  ])("refuses a serial already on %s", (_, over, message) => {
    const plan = planReceiptSerialImport(
      fileOf("00042", serials(1)),
      base({
        lines: [receiptLine({ receivedQuantity: 1 })],
        units: [unit({ id: "te-1", serialNumber: "SN-0001", index: 0 })],
        ...over
      })
    );
    expect(issueMessages(plan)).toEqual([[2, message]]);
  });

  it("refuses a file of matches once another delivery has used the order line's balance", () => {
    const plan = planReceiptSerialImport(
      fileOf("00042", serials(2)),
      base({
        lines: [receiptLine({ receivedQuantity: 2 })],
        purchaseOrderLines: [orderLine({ quantityReceived: 9 })],
        units: [
          unit({ id: "te-1", serialNumber: "SN-0001", index: 0 }),
          unit({ id: "te-2", serialNumber: "SN-0002", index: 1 })
        ]
      })
    );
    expect(issueMessages(plan)).toEqual([
      [
        null,
        "Part 00042 would be received 1 over its purchase order line; adjust the draft and preview again"
      ]
    ]);
  });

  // Post needs a serial of the line's part in every box; an import that
  // counted these occupants would confirm a draft Post refuses.
  it.each<[string, Partial<Unit>, string]>([
    ["no serial", { serialNumber: null }, "has a box with no serial"],
    ["a blank serial", { serialNumber: " " }, "has a box with no serial"],
    ["no part", { itemId: null }, "has a serial of no known part"],
    ["another part", { itemId: "item-2" }, "has a serial of another part"]
  ])(
    "refuses to fill a line with an occupant of %s, valid rows included",
    (_, over, reason) => {
      const plan = planReceiptSerialImport(
        fileOf("00042", serials(2, 5)),
        base({
          lines: [receiptLine({ receivedQuantity: 1 })],
          units: [
            { ...unit({ id: "te-bad", serialNumber: "SN-0001" }), ...over }
          ]
        })
      );
      expect(issueMessages(plan)).toEqual([
        [
          null,
          `The receipt line for part 00042 ${reason}; clear that box on the receipt and preview again`
        ],
        [2, "Part 00042 cannot be received from this file"],
        [3, "Part 00042 cannot be received from this file"]
      ]);
    }
  );

  it("refuses a serial already on the draft whose unit has stock history of its own", () => {
    const plan = planReceiptSerialImport(
      fileOf("00042", serials(2)),
      base({
        lines: [receiptLine({ receivedQuantity: 1 })],
        units: [
          unit({ id: "te-1", serialNumber: "SN-0001", hasLiveHistory: true })
        ]
      })
    );
    expect(issueMessages(plan)).toEqual([
      [2, "Serial SN-0001 already belongs to a unit with stock history"]
    ]);
  });

  it("refuses to fill a line whose saved serials hold no valid position", () => {
    const plan = planReceiptSerialImport(
      fileOf("00042", serials(1, 5)),
      base({
        lines: [receiptLine({ receivedQuantity: 2 })],
        units: [unit({ id: "te-1", serialNumber: "SN-0001", index: "0" })]
      })
    );
    expect(plan.issues.map((issue) => issue.message)).toEqual([
      "The receipt line for part 00042 has a serial with no valid position; clear that box on the receipt and preview again",
      "Part 00042 cannot be received from this file"
    ]);
  });
});

it("reports every problem of a mixed file and plans nothing to write from it", () => {
  const plan = planReceiptSerialImport(
    read(
      [
        "Part Number,Serial Number",
        "00042,SN-0001",
        "00042,SN-0001",
        "WRONG,SN-0003",
        ...serials(10, 4).map((serial) => `00042,${serial}`)
      ].join("\n")
    ),
    base()
  );
  expect(issueMessages(plan)).toEqual([
    [3, "Serial SN-0001 is already on line 2 of the file"],
    [4, "Part WRONG is not on this receipt"],
    [14, "No open quantity is left for part 00042 on this purchase order"]
  ]);
});

describe("what a confirmation binds", () => {
  it("reads a changed quantity, position, date or claim as a different state", () => {
    const state = base({
      units: [unit({ id: "te-1", serialNumber: "SN-0001" })],
      lines: [receiptLine({ receivedQuantity: 1 })]
    });
    const key = receiptSerialImportStateKey(state);
    expect(receiptSerialImportStateKey(structuredClone(state))).toBe(key);
    for (const changed of [
      { ...state, lines: [receiptLine({ receivedQuantity: 2 })] },
      { ...state, units: [{ ...state.units[0]!, index: 3 }] },
      {
        ...state,
        units: [{ ...state.units[0]!, expirationDate: "2027-01-01" }]
      },
      { ...state, purchaseOrderLines: [orderLine({ quantityReceived: 1 })] },
      {
        ...state,
        claims: [{ itemId: "item-1", serialNumber: "SN-9", candidates: [] }]
      },
      {
        ...state,
        items: [{ ...state.items[0]!, resolvedExpirationDate: "2027-07-01" }]
      }
    ]) {
      expect(receiptSerialImportStateKey(changed)).not.toBe(key);
    }
  });

  it("promises the draft written under the ids it names, and no other records", () => {
    const state = base();
    const plan = planReceiptSerialImport(fileOf("00042", serials(2)), state);
    const idOf = (u: { serialNumber: string }) => `new-${u.serialNumber}`;
    const written = (ids: string[]): ReceiptSerialImportState => ({
      ...state,
      lines: [receiptLine({ receivedQuantity: 2 })],
      units: plan.units.map((u, i) =>
        unit({ id: ids[i]!, serialNumber: u.serialNumber, index: u.index })
      )
    });
    const promised = receiptSerialImportResultKey(state, plan, idOf);
    expect(
      receiptSerialImportResultKey(written(["new-SN-0001", "new-SN-0002"]))
    ).toBe(promised);
    // The same serial cleared and entered again is another record.
    expect(
      receiptSerialImportResultKey(written(["new-SN-0001", "re-entered"]))
    ).not.toBe(promised);
  });

  it("promises an all-match file's draft with the records it matched", () => {
    const state = base({
      lines: [receiptLine({ receivedQuantity: 1 })],
      units: [unit({ id: "te-a", serialNumber: "SN-0001" })]
    });
    const plan = planReceiptSerialImport(fileOf("00042", serials(1)), state);
    expect(plan.units).toEqual([]);
    const replaced = {
      ...state,
      units: [unit({ id: "te-b", serialNumber: "SN-0001" })]
    };
    expect(receiptSerialImportResultKey(replaced)).not.toBe(
      receiptSerialImportResultKey(state, plan)
    );
  });
});
