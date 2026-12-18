// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import {
  getDefaultSerialCompleteQuantity,
  getFinishedQuantity,
  getFinishedUnreceivedQuantity,
  getReceivableSerialUnits,
  getSerialCompleteChoice,
  isSerialReceiptBlockedByHolds,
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
