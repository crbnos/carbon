// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import {
  getCodeLetter,
  type InspectionLevel,
  inspectionLevels,
  resolveFeatureSamplingPlan
} from "./quality.utils";

// ANSI/ASQ Z1.4 Table I, which ISO 2859-1 repeats: each lot size range's code
// letter at levels S-1 to S-4 and I to III.
it.each([
  [2, 8, "A A A A A A B"],
  [9, 15, "A A A A A B C"],
  [16, 25, "A A B B B C D"],
  [26, 50, "A B B C C D E"],
  [51, 90, "B B C C C E F"],
  [91, 150, "B B C D D F G"],
  [151, 280, "B C D E E G H"],
  [281, 500, "B C D E F H J"],
  [501, 1200, "C C E F G J K"],
  [1201, 3200, "C D E G H K L"],
  [3201, 10000, "C D F G J L M"],
  [10001, 35000, "C D F H K M N"],
  [35001, 150000, "D E G J L N P"],
  [150001, 500000, "D E G J M P Q"],
  [500001, 1000000, "D E H K N Q R"]
])(
  "gives a lot of %i to %i the published code letters",
  (min, max, letters) => {
    const levels: InspectionLevel[] = [
      "S1",
      "S2",
      "S3",
      "S4",
      "I",
      "II",
      "III"
    ];
    expect([...levels].sort()).toEqual([...inspectionLevels].sort());
    for (const standard of ["ANSI_Z1_4", "ISO_2859_1"] as const)
      for (const lot of [min, max])
        expect(
          levels.map((level) => getCodeLetter(standard, lot, level)).join(" ")
        ).toBe(letters);
  }
);

// Z1.4 Table II-A: each letter's sample size, at the AQL where the book prints
// its Ac 0 and its Ac 21 plan.
describe("resolveFeatureSamplingPlan", () => {
  it("uses the feature's own AQL rule over the item plan", () => {
    const result = resolveFeatureSamplingPlan(
      {
        samplingPlanType: "AQL",
        samplingAql: 0.4,
        samplingInspectionLevel: "II",
        samplingSeverity: "Normal"
      },
      { type: "Percentage", percentage: 50 },
      200,
      "ANSI_Z1_4"
    );
    expect(result).toEqual({
      sampleSize: 32,
      acceptance: 0,
      rejection: 1,
      codeLetter: "G",
      standard: "ANSI_Z1_4"
    });
  });

  it("falls back to the item plan when the feature has no rule", () => {
    const result = resolveFeatureSamplingPlan(
      { samplingPlanType: null },
      { type: "Percentage", percentage: 10 },
      200,
      "ANSI_Z1_4"
    );
    expect(result.sampleSize).toBe(20);
    expect(result.acceptance).toBe(0);
    expect(result.rejection).toBe(1);
  });

  it("falls back to 100% inspection when neither feature rule nor item plan exist", () => {
    const result = resolveFeatureSamplingPlan(null, null, 37, "ANSI_Z1_4");
    expect(result.sampleSize).toBe(37);
    expect(result.acceptance).toBe(0);
    expect(result.rejection).toBe(1);
    expect(result.codeLetter).toBeNull();
  });

  it("clamps a First-N feature rule to the lot size", () => {
    const result = resolveFeatureSamplingPlan(
      { samplingPlanType: "First", samplingSampleSize: 10 },
      null,
      4,
      "ANSI_Z1_4"
    );
    expect(result.sampleSize).toBe(4);
  });
});
