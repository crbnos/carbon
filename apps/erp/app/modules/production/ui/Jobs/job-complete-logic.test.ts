// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import type { JobReceiptTracking } from "~/modules/production/types";
import {
  getDefaultSerialCompleteQuantity,
  getEarlyReceiptConfirmation,
  getEarlyReceiptCumulativeQuantity,
  getEarlyReceiptRefusal,
  getEarlyReceiptSummary,
  getFinishedQuantity,
  getFinishedReceivableSerialUnits,
  getFinishedUnreceivedQuantity,
  getReceiptConfirmation,
  getReceivableSerialUnits,
  getSerialCompleteChoice,
  getTrackedReceiptQuantity,
  isSerialReceiptBlockedByHolds,
  type JobReceiptSnapshot,
  type JobSerialUnit
} from "~/modules/production/ui/Jobs/job-complete-logic";

const unit = (overrides: Partial<JobSerialUnit>): JobSerialUnit => ({
  id: overrides.readableId ?? "unit",
  status: "Reserved",
  quantity: 1,
  readableId: null,
  createdAt: "2026-09-14T09:00:00.000Z",
  ...overrides
});

type TrackedUnit = JobReceiptTracking["trackedEntities"][number];

/** A unit as the receipt preview lists it: finished on the shop floor, named
 * by the final operations, not received, not held. */
const finished = (overrides: Partial<TrackedUnit>): TrackedUnit => ({
  ...unit({ status: "Available", finishedAtTerminal: true, ...overrides }),
  held: false,
  issued: false,
  received: null,
  fixedAsset: false,
  ...overrides
});

/** What the dialog reads for a serial job that has received nothing. The
 * received and issued ids follow the units, as getJobReceiptPreview has them. */
const receipts = (
  overrides: Partial<JobReceiptTracking> = {}
): Pick<
  JobReceiptSnapshot,
  | "tracking"
  | "trackedEntityIds"
  | "issuedTrackedEntityIds"
  | "quantityReceivedToInventory"
  | "receiptPreview"
  | "earlyReceiptPreview"
> => {
  const tracking: JobReceiptTracking = {
    itemTrackingType: "Serial",
    itemId: "item",
    consumeToProject: false,
    fixedAssetId: null,
    fixedAssetClassId: null,
    salesOrderId: null,
    salesOrderLineId: null,
    locationId: "location",
    storageUnitId: null,
    quantity: 4,
    quantityReceived: 0,
    requiresSerialTracking: true,
    requiresBatchTracking: false,
    sequenceId: null,
    serialReceiptCapacity: { held: 0, openHeld: 0, receivable: 0 },
    reportedFinishedQuantity: 0,
    unattributablePriorQuantity: 0,
    finishedSerialsInconsistent: false,
    trackedEntities: [],
    ...overrides
  };
  return {
    tracking,
    receiptPreview: "complete-hash",
    earlyReceiptPreview: "early-hash",
    quantityReceivedToInventory: tracking.quantityReceived,
    trackedEntityIds: tracking.trackedEntities
      .filter((entity) => entity.received !== null)
      .map((entity) => entity.id),
    issuedTrackedEntityIds: tracking.trackedEntities
      .filter((entity) => entity.issued && entity.quantity === 1)
      .map((entity) => entity.id)
  };
};

/** What stock control leaves of a received unit it takes out of stock again:
 * a write-off leaves the row holding 0, a scrap marks it Scrapped. The job's
 * receipt of it stays. */
const OUT_OF_STOCK: [string, Partial<TrackedUnit>][] = [
  ["written off", { status: "Consumed", quantity: 0, issued: true }],
  ["scrapped in stock", { status: "Scrapped" }]
];

/** The same for an untracked job that reported `reported` good units at its
 * final operations and has received `received` of them. */
const untracked = (reported: number, received = 0) =>
  receipts({
    itemTrackingType: "Inventory",
    requiresSerialTracking: false,
    serialReceiptCapacity: null,
    reportedFinishedQuantity: reported,
    quantityReceived: received
  });

describe("getReceivableSerialUnits", () => {
  it("preserves database collation for serials with the same status", () => {
    expect(
      getReceivableSerialUnits([
        unit({ readableId: "Z-1" }),
        unit({ readableId: "a-1" })
      ])
    ).toMatchObject([{ readableId: "Z-1" }, { readableId: "a-1" }]);
  });

  it("puts units finished on the shop floor first", () => {
    expect(
      getReceivableSerialUnits([
        unit({ readableId: "SN-0001" }),
        unit({ readableId: "SN-0002" }),
        unit({ readableId: "SN-0003", status: "Available" })
      ])
    ).toMatchObject([
      { readableId: "SN-0003" },
      { readableId: "SN-0001" },
      { readableId: "SN-0002" }
    ]);
  });

  it("never offers consumed, rejected or scrapped units", () => {
    expect(
      getReceivableSerialUnits([
        unit({ readableId: "SN-0001", status: "Consumed" }),
        unit({ readableId: "SN-0002", status: "Rejected" }),
        unit({ readableId: "SN-0003", status: "Scrapped" }),
        unit({ readableId: "SN-0004" })
      ])
    ).toMatchObject([{ readableId: "SN-0004" }]);
  });

  it("never offers units the job already received", () => {
    expect(
      getReceivableSerialUnits(
        [
          unit({ readableId: "SN-0001", status: "Available" }),
          unit({ readableId: "SN-0002", status: "Available" }),
          unit({ readableId: "SN-0003" })
        ],
        new Set(["SN-0001"])
      )
    ).toMatchObject([{ readableId: "SN-0002" }, { readableId: "SN-0003" }]);
  });

  it("offers a finished unit issued into another job before its job was received, first", () => {
    // complete_job_to_inventory receives an issued unit (Consumed and booked
    // out of stock) with the shop-floor-finished units, before reserved ones.
    expect(
      getReceivableSerialUnits(
        [
          unit({ readableId: "SN-0001" }),
          unit({ readableId: "SN-0002", status: "Consumed" }),
          unit({ readableId: "SN-0003", status: "Consumed" }),
          unit({ readableId: "SN-0004", status: "Available" })
        ],
        new Set(),
        new Set(["SN-0002"])
      )
    ).toMatchObject([
      { readableId: "SN-0002" },
      { readableId: "SN-0004" },
      { readableId: "SN-0001" }
    ]);
  });

  it("never offers an issued unit the job already received", () => {
    expect(
      getReceivableSerialUnits(
        [
          unit({ readableId: "SN-0001", status: "Consumed" }),
          unit({ readableId: "SN-0002" })
        ],
        new Set(["SN-0001"]),
        new Set(["SN-0001"])
      )
    ).toMatchObject([{ readableId: "SN-0002" }]);
  });

  it("keeps the quantity locked when a unit has no serial number yet", () => {
    expect(
      getReceivableSerialUnits([
        unit({ readableId: "SN-0001" }),
        unit({ readableId: null })
      ])
    ).toBeNull();
  });

  it("keeps the quantity locked for an unsplit seed entity", () => {
    expect(
      getReceivableSerialUnits([unit({ readableId: "SN-0001", quantity: 3 })])
    ).toBeNull();
  });

  it("returns null when nothing is left to receive", () => {
    expect(
      getReceivableSerialUnits([
        unit({ readableId: "SN-0001", status: "Consumed" })
      ])
    ).toBeNull();
    expect(
      getReceivableSerialUnits(
        [unit({ readableId: "SN-0001", status: "Available" })],
        new Set(["SN-0001"])
      )
    ).toBeNull();
  });
});

describe("getFinishedUnreceivedQuantity", () => {
  it("counts units finished on the shop floor that were not received", () => {
    expect(
      getFinishedUnreceivedQuantity(
        [
          unit({ readableId: "SN-0001", status: "Available" }),
          unit({ readableId: "SN-0002", status: "Available" }),
          unit({ readableId: "SN-0003" })
        ],
        new Set(["SN-0001"])
      )
    ).toBe(1);
  });

  it("counts a finished unit issued into another job before its job was received", () => {
    expect(
      getFinishedUnreceivedQuantity(
        [
          unit({ readableId: "SN-0001", status: "Consumed" }),
          unit({ readableId: "SN-0002", status: "Consumed" }),
          unit({ readableId: "SN-0003", status: "Consumed" }),
          unit({ readableId: "SN-0004" })
        ],
        new Set(["SN-0003"]),
        new Set(["SN-0001", "SN-0003"])
      )
    ).toBe(1);
  });
});

describe("getFinishedQuantity", () => {
  it("counts every finished unit, received or not, issued since or not", () => {
    expect(
      getFinishedQuantity(
        [
          unit({ id: "received", status: "Available" }),
          unit({ id: "finished", status: "Available" }),
          unit({ id: "issued", status: "Consumed" }),
          unit({ id: "never-left-stock", status: "Consumed" }),
          unit({ id: "scrapped", status: "Scrapped" }),
          unit({ id: "seed", quantity: 2 })
        ],
        new Set(["issued"])
      )
    ).toBe(3);
  });

  it("counts the units of a finished multi-unit entity", () => {
    expect(
      getFinishedQuantity([
        unit({ id: "lot", status: "Available", quantity: 4 })
      ])
    ).toBe(4);
  });
});

describe("getDefaultSerialCompleteQuantity", () => {
  it("defaults to the units finished on the shop floor", () => {
    expect(
      getDefaultSerialCompleteQuantity({
        finishedUnreceivedQuantity: 1,
        jobQuantity: 3,
        priorReceivedQuantity: 0,
        receivableSerialCount: 3
      })
    ).toBe(1);
  });

  it("defaults to the job quantity when nothing was finished on the shop floor", () => {
    expect(
      getDefaultSerialCompleteQuantity({
        finishedUnreceivedQuantity: 0,
        jobQuantity: 3,
        priorReceivedQuantity: 0,
        receivableSerialCount: 3
      })
    ).toBe(3);
  });

  it("never defaults above the units that can be received", () => {
    expect(
      getDefaultSerialCompleteQuantity({
        finishedUnreceivedQuantity: 0,
        jobQuantity: 5,
        priorReceivedQuantity: 0,
        receivableSerialCount: 2
      })
    ).toBe(2);
  });

  it("adds new units on top of what a partial completion already received", () => {
    expect(
      getDefaultSerialCompleteQuantity({
        finishedUnreceivedQuantity: 0,
        jobQuantity: 3,
        priorReceivedQuantity: 2,
        receivableSerialCount: 1
      })
    ).toBe(3);
  });

  it("adds newly finished units on top of what was already received", () => {
    expect(
      getDefaultSerialCompleteQuantity({
        finishedUnreceivedQuantity: 1,
        jobQuantity: 3,
        priorReceivedQuantity: 2,
        receivableSerialCount: 1
      })
    ).toBe(3);
  });
});

describe("getSerialCompleteChoice", () => {
  const seed = unit({ id: "seed", quantity: 3 });
  const none = new Set<string>();
  /** Nothing received or issued, on an item with a serial sequence. */
  const choice = (
    args: Partial<Parameters<typeof getSerialCompleteChoice>[0]> &
      Pick<
        Parameters<typeof getSerialCompleteChoice>[0],
        "trackedEntities" | "jobQuantity"
      >
  ) =>
    getSerialCompleteChoice({
      receivedEntityIds: none,
      issuedEntityIds: none,
      hasSerialSequence: true,
      ...args
    });

  it("lists the serials when every unit left is numbered, with or without a sequence", () => {
    const units = [
      unit({ readableId: "SN-0001" }),
      unit({ readableId: "SN-0002" })
    ];
    for (const hasSerialSequence of [false, true]) {
      expect(
        choice({ trackedEntities: units, hasSerialSequence, jobQuantity: 2 })
      ).toMatchObject({
        mode: "serials",
        serials: [{ readableId: "SN-0001" }, { readableId: "SN-0002" }]
      });
    }
  });

  it("offers the Reserved replacement without treating the units on a held seed as unstarted", () => {
    const replacement = unit({ id: "replacement", readableId: "SN-0005" });
    const offered = choice({
      trackedEntities: [unit({ id: "held", quantity: 3 }), replacement],
      heldUnitIds: new Set(["held"]),
      jobQuantity: 4
    });
    expect(offered).toEqual({ mode: "serials", serials: [replacement] });
    expect(
      getDefaultSerialCompleteQuantity({
        finishedUnreceivedQuantity: 0,
        priorReceivedQuantity: 3,
        jobQuantity: 4,
        receivableSerialCount: 1
      })
    ).toBe(4);
  });

  it("stays locked for an unsplit seed when the item has no serial sequence", () => {
    expect(
      choice({
        trackedEntities: [seed],
        hasSerialSequence: false,
        jobQuantity: 3
      })
    ).toEqual({ mode: "locked" });
  });

  it("unlocks an unsplit seed when the item has a serial sequence", () => {
    expect(choice({ trackedEntities: [seed], jobQuantity: 3 })).toEqual({
      mode: "numberOnReceipt",
      receivableCount: 3
    });
  });

  it("counts numbered and unnumbered units left to receive, not received or scrapped ones", () => {
    const units = [
      unit({ id: "done", status: "Available", readableId: "SN-0001" }),
      unit({ id: "blank", status: "Reserved" }),
      unit({ id: "received", status: "Available", readableId: "SN-0002" }),
      unit({ id: "scrapped", status: "Scrapped" }),
      unit({ id: "consumed", status: "Consumed", readableId: "SN-0003" })
    ];
    expect(
      choice({
        trackedEntities: units,
        receivedEntityIds: new Set(["received"]),
        jobQuantity: 4
      })
    ).toEqual({ mode: "numberOnReceipt", receivableCount: 2 });
    expect(
      choice({
        trackedEntities: units,
        receivedEntityIds: new Set(["received"]),
        hasSerialSequence: false,
        jobQuantity: 4
      })
    ).toEqual({ mode: "locked" });
  });

  it("offers every unit of a job with one unit issued before receipt", () => {
    // Three numbered units; the first was finished, then issued into another
    // job. complete_job_to_inventory receives all three, the issued one first.
    const units = [
      unit({ id: "issued", status: "Consumed", readableId: "SN-0001" }),
      unit({ id: "b", readableId: "SN-0002" }),
      unit({ id: "c", readableId: "SN-0003" })
    ];
    for (const hasSerialSequence of [false, true]) {
      expect(
        choice({
          trackedEntities: units,
          issuedEntityIds: new Set(["issued"]),
          hasSerialSequence,
          jobQuantity: 3
        })
      ).toMatchObject({
        mode: "serials",
        serials: [
          { readableId: "SN-0001" },
          { readableId: "SN-0002" },
          { readableId: "SN-0003" }
        ]
      });
    }
  });

  it("counts an issued unit among the units numbered on receipt", () => {
    // The shop floor finished the seed's first unit and issued it; the next
    // unit carries the other two, unnumbered.
    const units = [
      unit({ id: "issued", status: "Consumed", readableId: "SN-0001" }),
      unit({ id: "next", quantity: 2 })
    ];
    expect(
      choice({
        trackedEntities: units,
        issuedEntityIds: new Set(["issued"]),
        jobQuantity: 3
      })
    ).toEqual({ mode: "numberOnReceipt", receivableCount: 3 });
  });

  it("stays locked when the receipts could not be read", () => {
    expect(
      choice({
        trackedEntities: [seed],
        receivedEntityIds: null,
        jobQuantity: 3
      })
    ).toEqual({ mode: "locked" });
  });

  it("stays locked when nothing is left to receive", () => {
    expect(
      choice({
        trackedEntities: [unit({ id: "received", status: "Available" })],
        receivedEntityIds: new Set(["received"]),
        jobQuantity: 1
      })
    ).toEqual({ mode: "locked" });
  });

  it("counts the units no row holds yet after the shop floor worked the seed", () => {
    // The first completion left the seed holding one unit and spawned one more.
    const units = [
      unit({ id: "done", status: "Available", readableId: "SN-0001" }),
      unit({ id: "spawned", status: "Reserved" })
    ];
    expect(choice({ trackedEntities: units, jobQuantity: 3 })).toEqual({
      mode: "numberOnReceipt",
      receivableCount: 3
    });
    expect(
      choice({
        trackedEntities: units,
        hasSerialSequence: false,
        jobQuantity: 3
      })
    ).toEqual({ mode: "locked" });
  });

  it("does not list the serials while units are still missing", () => {
    const units = [
      unit({ id: "done", status: "Available", readableId: "SN-0001" }),
      unit({ id: "started", status: "Reserved", readableId: "SN-0002" })
    ];
    expect(choice({ trackedEntities: units, jobQuantity: 3 })).toEqual({
      mode: "numberOnReceipt",
      receivableCount: 3
    });
    expect(
      choice({
        trackedEntities: units,
        hasSerialSequence: false,
        jobQuantity: 3
      })
    ).toMatchObject({
      mode: "serials",
      serials: [{ readableId: "SN-0001" }, { readableId: "SN-0002" }]
    });
  });

  it("still owes a scrapped unit", () => {
    const units = [
      unit({ id: "scrapped", status: "Scrapped", readableId: "SN-0001" }),
      unit({ id: "replacement", status: "Reserved" })
    ];
    expect(choice({ trackedEntities: units, jobQuantity: 3 })).toEqual({
      mode: "numberOnReceipt",
      receivableCount: 3
    });
  });

  // The job made it and received it. Counted as a unit still to make, it
  // would stand in for the unit on hold beside it.
  it.each([
    ["written off", { status: "Consumed", quantity: 0 }],
    ["scrapped in stock", { status: "Scrapped" }]
  ])("does not owe a received unit that stock control has %s", (_, gone) => {
    expect(
      choice({
        trackedEntities: [
          {
            ...unit({ id: "gone", readableId: "SN-0001", ...gone }),
            received: 1
          },
          unit({ id: "held", readableId: "SN-0002" })
        ],
        heldUnitIds: new Set(["held"]),
        receivedEntityIds: new Set(["gone"]),
        jobQuantity: 2
      })
    ).toEqual({ mode: "locked" });
  });

  it("numbers on receipt a seed left by a timing that changed back to job creation", () => {
    // Created under a deferred timing, the job still holds its unsplit seed
    // after the item switched to jobCreation: only the receipt can number it.
    expect(choice({ trackedEntities: [seed], jobQuantity: 3 })).toEqual({
      mode: "numberOnReceipt",
      receivableCount: 3
    });
  });

  it("lists the serials of a released job whose units were numbered at release", () => {
    const units = [
      unit({ id: "a", readableId: "SN-0001" }),
      unit({ id: "b", readableId: "SN-0002" }),
      unit({ id: "c", readableId: "SN-0003" })
    ];
    expect(choice({ trackedEntities: units, jobQuantity: 3 })).toMatchObject({
      mode: "serials",
      serials: [
        { readableId: "SN-0001" },
        { readableId: "SN-0002" },
        { readableId: "SN-0003" }
      ]
    });
  });
});

describe("receipt capacity with a held sibling", () => {
  it.each([
    [null, false],
    [{ held: 0, openHeld: 0, receivable: 0 }, false],
    [{ held: 1, openHeld: 1, receivable: 2 }, false],
    [{ held: 2, openHeld: 2, receivable: 0 }, true]
  ])("capacity %j blocks the receipt: %s", (serialReceiptCapacity, blocked) => {
    expect(
      isSerialReceiptBlockedByHolds({
        serialReceiptCapacity,
        quantityReceived: 0
      })
    ).toBe(blocked);
  });

  // A unit closed as Scrap or Return to Supplier stays held and never enters
  // stock. Waiting for it would leave a job that received its good units with
  // no way to complete.
  it.each([
    [{ held: 2, openHeld: 0, receivable: 0 }, 18, false],
    [{ held: 2, openHeld: 1, receivable: 0 }, 18, true],
    [{ held: 2, openHeld: 0, receivable: 0 }, 0, true],
    [{ held: 2, openHeld: 1, receivable: 1 }, 18, false]
  ])(
    "capacity %j with %i received blocks the receipt: %s",
    (serialReceiptCapacity, quantityReceived, blocked) => {
      expect(
        isSerialReceiptBlockedByHolds({
          serialReceiptCapacity,
          quantityReceived
        })
      ).toBe(blocked);
    }
  );
});

describe("getTrackedReceiptQuantity", () => {
  // The database refuses a completion below what the job received. A received
  // unit scrapped in stock is no longer finished, so the count alone falls
  // under it.
  it("never opens a locked dialog below what the job already received", () => {
    expect(
      getTrackedReceiptQuantity(
        receipts({
          quantity: 3,
          quantityReceived: 3,
          trackedEntities: [
            finished({ readableId: "SN-0001", received: 1 }),
            finished({ readableId: "SN-0002", received: 1 }),
            finished({ readableId: "SN-0003", received: 1, status: "Scrapped" })
          ]
        })
      )
    ).toEqual({ choice: { mode: "locked" }, quantity: 3 });
  });

  // The completed quantity is cumulative. Counted by the finished units
  // alone, the dialog would complete the job at what it received and leave
  // the unit finished since on the floor.
  it.each<[string, Partial<TrackedUnit>]>([
    ...OUT_OF_STOCK,
    ["put on hold", { held: true }]
  ])(
    "opens a locked dialog at a received unit since %s plus the unit finished beside it",
    (_, since) => {
      expect(
        getTrackedReceiptQuantity(
          receipts({
            quantity: 3,
            quantityReceived: 1,
            trackedEntities: [
              finished({ readableId: "SN-0001", received: 1, ...since }),
              finished({ readableId: "SN-0002" }),
              // It has no serial number yet, so the quantity cannot be chosen.
              finished({
                id: "unnumbered",
                status: "Reserved",
                finishedAtTerminal: false
              })
            ]
          })
        )
      ).toEqual({ choice: { mode: "locked" }, quantity: 2 });
    }
  );
});

describe("getFinishedReceivableSerialUnits", () => {
  // A receipt that leaves the job open takes no unit on inference: only the
  // serials the final operations name are finished.
  it("offers only the serials the final operations finished", () => {
    expect(
      getFinishedReceivableSerialUnits([
        finished({ readableId: "SN-0001" }),
        finished({ readableId: "SN-0002", finishedAtTerminal: false }),
        finished({ readableId: "SN-0003", finishedAtTerminal: undefined }),
        finished({ readableId: "SN-0004" })
      ])
    ).toMatchObject([{ readableId: "SN-0001" }, { readableId: "SN-0004" }]);
  });

  it("never offers a finished unit that Quality holds", () => {
    expect(
      getFinishedReceivableSerialUnits([
        finished({ readableId: "SN-0001", held: true }),
        finished({ readableId: "SN-0002" })
      ])
    ).toMatchObject([{ readableId: "SN-0002" }]);
  });

  it("never offers a unit the job already received", () => {
    expect(
      getFinishedReceivableSerialUnits(
        [
          finished({ readableId: "SN-0001" }),
          finished({ readableId: "SN-0002" })
        ],
        new Set(["SN-0001"])
      )
    ).toMatchObject([{ readableId: "SN-0002" }]);
  });

  it("never offers a rejected or scrapped unit, or one consumed without leaving stock", () => {
    expect(
      getFinishedReceivableSerialUnits([
        finished({ readableId: "SN-0001", status: "Rejected" }),
        finished({ readableId: "SN-0002", status: "Scrapped" }),
        finished({ readableId: "SN-0003", status: "Consumed" }),
        finished({ readableId: "SN-0004" })
      ])
    ).toMatchObject([{ readableId: "SN-0004" }]);
  });

  it("never offers a seed that still holds several units", () => {
    expect(
      getFinishedReceivableSerialUnits([
        finished({ readableId: "SN-0001", quantity: 3 })
      ])
    ).toEqual([]);
  });

  // The receipt names the units it takes, so it also takes a finished single
  // unit that has no serial number yet. The Complete dialog would lock.
  it("offers a finished single unit that has no serial number yet", () => {
    expect(
      getFinishedReceivableSerialUnits([finished({ id: "unnumbered" })])
    ).toMatchObject([{ id: "unnumbered", readableId: null }]);
  });

  it("takes units in the order the receipt does: finished or issued first, then reserved", () => {
    expect(
      getFinishedReceivableSerialUnits(
        [
          finished({ readableId: "SN-0001", status: "Reserved" }),
          finished({ readableId: "SN-0002" }),
          finished({ readableId: "SN-0003", status: "Consumed" }),
          finished({ readableId: "SN-0004" })
        ],
        new Set(),
        new Set(["SN-0003"])
      )
    ).toMatchObject([
      { readableId: "SN-0002" },
      { readableId: "SN-0003" },
      { readableId: "SN-0004" },
      { readableId: "SN-0001" }
    ]);
  });
});

describe("getEarlyReceiptSummary", () => {
  it("offers the finished serials of a job with units on hold and units still in work", () => {
    const first = finished({ readableId: "SN-0001" });
    const second = finished({ readableId: "SN-0002" });
    expect(
      getEarlyReceiptSummary(
        receipts({
          trackedEntities: [
            first,
            second,
            finished({ readableId: "SN-0003", held: true }),
            finished({
              readableId: "SN-0004",
              status: "Reserved",
              finishedAtTerminal: false
            })
          ]
        })
      )
    ).toEqual({
      tracking: "serial",
      finishedUnits: [first, second],
      maxReceive: 2,
      priorReceived: 0,
      inconsistent: false,
      unattributablePrior: false
    });
  });

  it("offers what is finished after an earlier receipt", () => {
    const third = finished({ readableId: "SN-0003" });
    expect(
      getEarlyReceiptSummary(
        receipts({
          quantityReceived: 2,
          trackedEntities: [
            finished({ readableId: "SN-0001", received: 1 }),
            finished({ readableId: "SN-0002", received: 1 }),
            third
          ]
        })
      )
    ).toEqual({
      tracking: "serial",
      finishedUnits: [third],
      maxReceive: 1,
      priorReceived: 2,
      inconsistent: false,
      unattributablePrior: false
    });
  });

  // A receipt against a multi-unit seed names no serial, so the rest of it
  // cannot be told from a finished serial.
  it("offers nothing when an earlier receipt names no serial", () => {
    expect(
      getEarlyReceiptSummary(
        receipts({
          quantityReceived: 2,
          unattributablePriorQuantity: 1,
          trackedEntities: [
            finished({ readableId: "SN-0001", received: 1 }),
            finished({ readableId: "SN-0002", finishedAtTerminal: false })
          ]
        })
      )
    ).toMatchObject({
      tracking: "serial",
      maxReceive: 0,
      priorReceived: 2,
      unattributablePrior: true
    });
  });

  it("offers nothing when the final operations disagree on the finished serials", () => {
    expect(
      getEarlyReceiptSummary(
        receipts({
          finishedSerialsInconsistent: true,
          trackedEntities: [
            finished({ readableId: "SN-0001", finishedAtTerminal: false }),
            finished({ readableId: "SN-0002", finishedAtTerminal: false })
          ]
        })
      )
    ).toMatchObject({ tracking: "serial", maxReceive: 0, inconsistent: true });
  });

  // 6 good units reported and 4 received: 2 are ready.
  it("offers an untracked job what its final operations reported, less what it received", () => {
    expect(getEarlyReceiptSummary(untracked(6, 4))).toEqual({
      tracking: "untracked",
      maxReceive: 2,
      priorReceived: 4
    });
  });

  it.each([
    [1.5, 1, 0.5],
    // 0.3 - 0.1 is 0.19999999999999998 in floating point.
    [0.3, 0.1, 0.2],
    [1.5, 1.5, 0]
  ])(
    "offers a fraction exactly: %f reported and %f received leave %f",
    (reported, received, maxReceive) => {
      expect(getEarlyReceiptSummary(untracked(reported, received))).toEqual({
        tracking: "untracked",
        maxReceive,
        priorReceived: received
      });
    }
  );

  it("offers an untracked job nothing before its final operations report output", () => {
    expect(getEarlyReceiptSummary(untracked(0))).toEqual({
      tracking: "untracked",
      maxReceive: 0,
      priorReceived: 0
    });
  });

  it("offers nothing, never a negative quantity, when the report falls below what was received", () => {
    expect(getEarlyReceiptSummary(untracked(3, 4))).toEqual({
      tracking: "untracked",
      maxReceive: 0,
      priorReceived: 4
    });
  });

  it.each<[string, Partial<JobReceiptTracking>]>([
    [
      "batch-tracked",
      { requiresSerialTracking: false, requiresBatchTracking: true }
    ],
    ["Make to Asset, to a new asset", { fixedAssetClassId: "class" }],
    ["Make to Asset, to an existing asset", { fixedAssetId: "asset" }],
    ["consume-to-project", { consumeToProject: true }],
    ["non-stocked", { itemTrackingType: "Non-Inventory" }]
  ])("has no early receipt for a %s job", (_job, overrides) => {
    expect(getEarlyReceiptSummary(receipts(overrides))).toBeNull();
  });
});

describe("getEarlyReceiptCumulativeQuantity", () => {
  it.each([
    [15, 3, 18],
    [1, 0.5, 1.5],
    // 0.1 + 0.2 is 0.30000000000000004 in floating point.
    [0.1, 0.2, 0.3]
  ])(
    "%f received and %f more is a total of %f",
    (priorReceived, quantityToReceive, total) => {
      expect(
        getEarlyReceiptCumulativeQuantity(priorReceived, quantityToReceive)
      ).toBe(total);
    }
  );
});

describe("getEarlyReceiptRefusal", () => {
  const serial = (overrides: Partial<JobReceiptTracking> = {}) =>
    getEarlyReceiptSummary(
      receipts({
        trackedEntities: [
          finished({ readableId: "SN-0001" }),
          finished({ readableId: "SN-0002" })
        ],
        ...overrides
      })
    );

  it.each([
    [1, null],
    [2, null],
    [0, "quantity"],
    [3, "quantity"],
    [1.5, "quantity"],
    [Number.NaN, "quantity"]
  ])(
    "a serial receipt takes a whole number of units, from 1 to the 2 finished (%f: %s)",
    (asked, refusal) => {
      expect(getEarlyReceiptRefusal(serial(), asked)).toBe(refusal);
    }
  );

  it.each([
    [0.5, null],
    [1.5, null],
    [0, "quantity"],
    [-1, "quantity"],
    [1.50001, "quantity"]
  ])(
    "an untracked receipt takes any quantity above 0, up to the 1.5 ready (%f: %s)",
    (asked, refusal) => {
      expect(
        getEarlyReceiptRefusal(getEarlyReceiptSummary(untracked(1.5)), asked)
      ).toBe(refusal);
    }
  );

  it("names the reason before the quantity is read", () => {
    expect(getEarlyReceiptRefusal(null, 1)).toBe("notOffered");
    expect(
      getEarlyReceiptRefusal(
        serial({ quantityReceived: 1, unattributablePriorQuantity: 1 }),
        1
      )
    ).toBe("unattributablePrior");
    expect(
      getEarlyReceiptRefusal(serial({ finishedSerialsInconsistent: true }), 1)
    ).toBe("inconsistent");
    expect(
      getEarlyReceiptRefusal(getEarlyReceiptSummary(untracked(0)), 1)
    ).toBe("nothingFinished");
  });
});

describe("the hash each dialog confirms", () => {
  const snapshot = receipts({
    quantityReceived: 1,
    trackedEntities: [
      finished({ readableId: "SN-0001", received: 1 }),
      finished({ readableId: "SN-0002" }),
      finished({ readableId: "SN-0003" }),
      finished({ readableId: "SN-0004", status: "Reserved" })
    ]
  });

  // receive_finished_job_output checks the early receipt's own state, which
  // follows the final operations; complete_job_from_receipt_preview checks the
  // other. A dialog that sent the wrong one would always be refused as stale.
  it("the Receive dialog confirms the early receipt's hash, its cumulative quantity and the units it lists", () => {
    expect(getEarlyReceiptConfirmation(snapshot, 2)).toMatchObject({
      expectedReceiptPreview: "early-hash",
      quantityComplete: 3,
      units: [{ readableId: "SN-0002" }, { readableId: "SN-0003" }]
    });
  });

  it("the Complete dialog still confirms the completion's hash", () => {
    expect(getReceiptConfirmation(snapshot, [])).toMatchObject({
      expectedReceiptPreview: "complete-hash"
    });
  });

  it("an untracked receipt confirms its hash and names no unit", () => {
    expect(getEarlyReceiptConfirmation(untracked(1.5, 1), 0.5)).toEqual({
      expectedReceiptPreview: "early-hash",
      quantityComplete: 1.5,
      units: null
    });
  });

  it("names no unit for a quantity that is not a whole number of units", () => {
    expect(getEarlyReceiptConfirmation(snapshot, 1.5)).toMatchObject({
      units: []
    });
  });

  it("confirms nothing for a job that has no early receipt", () => {
    expect(
      getEarlyReceiptConfirmation(receipts({ consumeToProject: true }), 1)
    ).toBeNull();
  });
});

// Stock control can take a received unit out of stock again. The job still
// made it and received it: the receipt is the record, as it is for the
// database (util.job_received_single_serials, util.job_represented_units).
describe.each(OUT_OF_STOCK)(
  "a received unit that stock control has %s",
  (_, gone) => {
    const goneUnit = finished({ readableId: "SN-0001", received: 1, ...gone });
    const second = finished({ readableId: "SN-0002" });

    it("keeps its receipt in the Receive dialog, which offers the unit finished beside it and no unit in its place", () => {
      const snapshot = receipts({
        quantityReceived: 1,
        trackedEntities: [
          goneUnit,
          second,
          finished({ readableId: "SN-0003", held: true }),
          finished({
            readableId: "SN-0004",
            status: "Reserved",
            finishedAtTerminal: false
          })
        ]
      });
      const summary = getEarlyReceiptSummary(snapshot);

      expect(summary).toEqual({
        tracking: "serial",
        finishedUnits: [second],
        maxReceive: 1,
        priorReceived: 1,
        inconsistent: false,
        unattributablePrior: false
      });
      expect(getEarlyReceiptConfirmation(snapshot, 1)).toEqual({
        expectedReceiptPreview: "early-hash",
        quantityComplete: 2,
        units: [second]
      });
      expect(getEarlyReceiptRefusal(summary, 2)).toBe("quantity");
    });

    it("is not listed again by the Complete dialog, which opens at the unit finished beside it", () => {
      const third = finished({
        readableId: "SN-0003",
        status: "Reserved",
        finishedAtTerminal: false
      });
      const snapshot = receipts({
        quantity: 3,
        quantityReceived: 1,
        trackedEntities: [goneUnit, second, third]
      });

      expect(getTrackedReceiptQuantity(snapshot)).toEqual({
        choice: { mode: "serials", serials: [second, third] },
        quantity: 2
      });
      expect(getReceiptConfirmation(snapshot, [second])).toEqual({
        expectedReceiptPreview: "complete-hash",
        expectedUnitIds: ["SN-0002"]
      });
    });

    it("is not made again by a Complete dialog that numbers the units it receives", () => {
      expect(
        getTrackedReceiptQuantity(
          receipts({
            quantity: 3,
            quantityReceived: 1,
            sequenceId: "sequence",
            trackedEntities: [goneUnit, second]
          })
        )
      ).toEqual({
        choice: { mode: "numberOnReceipt", receivableCount: 2 },
        quantity: 2
      });
    });
  }
);
