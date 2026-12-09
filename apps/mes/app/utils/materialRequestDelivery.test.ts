// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import {
  deliveryDefaults,
  listedBins,
  matchScannedBin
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
