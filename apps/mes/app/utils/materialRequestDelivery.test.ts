// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import {
  addScannedLot,
  canDeliverLots,
  deliveryDefaults,
  listedBins,
  matchScannedBin,
  matchScannedLot
} from "./materialRequestDelivery";

const shelf = { storageUnitId: "su-1", storageUnitName: "A-03", quantity: 12 };
const rack = { storageUnitId: "su-2", storageUnitName: "Rack B", quantity: 3 };

describe("matchScannedBin", () => {
  it.each([
    ["su-2", rack],
    ["A-03", shelf],
    ["  rack b\n", rack]
  ])("finds the bin a scan of %j names", (input, bin) => {
    expect(matchScannedBin([shelf, rack], input)).toEqual(bin);
  });

  it("matches no bin that does not hold the part", () => {
    expect(matchScannedBin([shelf, rack], "C-09")).toBeNull();
    expect(matchScannedBin([shelf, rack], "   ")).toBeNull();
  });
});

describe("deliveryDefaults", () => {
  it("selects the only bin there is", () => {
    expect(
      deliveryDefaults({ bins: [rack], chosenBinId: null, requested: 2 })
    ).toEqual({ bin: rack, quantity: 2 });
  });

  it("selects nothing among several bins until the feeder chooses", () => {
    expect(
      deliveryDefaults({ bins: [shelf, rack], chosenBinId: null, requested: 2 })
    ).toEqual({ bin: null, quantity: 2 });
  });

  it("caps the quantity at what the chosen bin holds", () => {
    expect(
      deliveryDefaults({
        bins: [shelf, rack],
        chosenBinId: "su-2",
        requested: 5
      })
    ).toEqual({ bin: rack, quantity: 3 });
  });

  it("asks for one when the request names no quantity", () => {
    expect(
      deliveryDefaults({ bins: [shelf], chosenBinId: null, requested: null })
    ).toEqual({ bin: shelf, quantity: 1 });
  });
});

describe("listedBins", () => {
  const many = ["A", "B", "C", "D", "E", "F", "G"].map((name, i) => ({
    storageUnitId: `su_${name}`,
    storageUnitName: name,
    quantity: 10 - i
  }));
  const names = (bins: { storageUnitName: string }[]) =>
    bins.map((bin) => bin.storageUnitName);

  it("lists the fullest bins and counts the rest", () => {
    const listed = listedBins({ bins: many, chosenBinId: null, limit: 4 });
    expect({ ...listed, bins: names(listed.bins) }).toEqual({
      bins: ["A", "B", "C", "D"],
      hidden: 3
    });
  });

  // A scan can choose any bin that holds the part; the feeder sees it chosen.
  it("keeps a chosen bin from past the limit in sight", () => {
    const listed = listedBins({ bins: many, chosenBinId: "su_G", limit: 4 });
    expect({ ...listed, bins: names(listed.bins) }).toEqual({
      bins: ["A", "B", "C", "D", "G"],
      hidden: 2
    });
  });

  it("lists every bin when asked to", () => {
    const listed = listedBins({ bins: many, chosenBinId: null, limit: null });
    expect({ ...listed, bins: names(listed.bins) }).toEqual({
      bins: ["A", "B", "C", "D", "E", "F", "G"],
      hidden: 0
    });
  });
});

const lotA = { trackedEntityId: "te-1", readableId: "LOT-7", quantity: 5 };
const lotB = { trackedEntityId: "te-2", readableId: "LOT-8", quantity: 10 };

describe("matchScannedLot", () => {
  it.each([
    ["te-2", lotB],
    ["LOT-7", lotA],
    ["  lot-8\n", lotB]
  ])("finds the lot a scan of %j names", (input, lot) => {
    expect(matchScannedLot([lotA, lotB], input)).toEqual(lot);
  });

  it("matches no lot of another part or bin", () => {
    expect(matchScannedLot([lotA, lotB], "LOT-9")).toBeNull();
    expect(matchScannedLot([lotA, lotB], " ")).toBeNull();
  });
});

describe("addScannedLot", () => {
  it("takes a serial as one piece", () => {
    expect(
      addScannedLot({ scanned: [], lot: lotA, serial: true, requested: 3 })
    ).toEqual({
      scanned: [{ trackedEntityId: "te-1", quantity: 1 }],
      refusal: null
    });
  });

  it("takes from a batch what is still asked for", () => {
    expect(
      addScannedLot({
        scanned: [{ trackedEntityId: "te-1", quantity: 5 }],
        lot: lotB,
        serial: false,
        requested: 8
      })
    ).toEqual({
      scanned: [
        { trackedEntityId: "te-1", quantity: 5 },
        { trackedEntityId: "te-2", quantity: 3 }
      ],
      refusal: null
    });
  });

  it("takes all a batch holds when it is short", () => {
    expect(
      addScannedLot({ scanned: [], lot: lotA, serial: false, requested: 8 })
        .scanned
    ).toEqual([{ trackedEntityId: "te-1", quantity: 5 }]);
  });

  it("takes all a batch holds when no quantity was asked for", () => {
    expect(
      addScannedLot({ scanned: [], lot: lotB, serial: false, requested: null })
        .scanned
    ).toEqual([{ trackedEntityId: "te-2", quantity: 10 }]);
  });

  it("ignores a lot scanned twice", () => {
    const scanned = [{ trackedEntityId: "te-1", quantity: 1 }];
    expect(
      addScannedLot({ scanned, lot: lotA, serial: true, requested: 3 })
    ).toEqual({ scanned, refusal: "taken" });
  });

  it("takes no more once what was asked for is scanned", () => {
    const scanned = [{ trackedEntityId: "te-1", quantity: 1 }];
    expect(
      addScannedLot({ scanned, lot: lotB, serial: true, requested: 1 })
    ).toEqual({ scanned, refusal: "enough" });
  });
});

describe("canDeliverLots", () => {
  it("delivers what was scanned, up to what was asked for", () => {
    expect(canDeliverLots([{ trackedEntityId: "te-1", quantity: 2 }], 2)).toBe(
      true
    );
    expect(canDeliverLots([{ trackedEntityId: "te-1", quantity: 3 }], 2)).toBe(
      false
    );
  });

  it("delivers nothing before a lot is scanned or with an empty quantity", () => {
    expect(canDeliverLots([], 2)).toBe(false);
    expect(canDeliverLots([{ trackedEntityId: "te-1", quantity: 0 }], 2)).toBe(
      false
    );
  });
});
