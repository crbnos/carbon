// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { motor } from "./data/motor/index.ts";
import type { Dataset } from "./types.ts";
import { validateDataset } from "./validate.ts";

/** Motor, with the tagged stator made as `trackingType`. Only the touched
 *  sections are copied: the dataset holds functions structuredClone refuses. */
const statorTrackedAs = (trackingType: "Serial" | "Batch"): Dataset => ({
  ...motor,
  items: {
    ...motor.items,
    makeParts: motor.items.makeParts.map((part) =>
      part.readableId === "STA-4500" ? { ...part, trackingType } : part
    )
  }
});

const tagViolations = (dataset: Dataset) =>
  validateDataset(dataset).filter((v) =>
    v.startsWith("production.partialIdTags")
  );

describe("partial ID tag validation", () => {
  it("accepts motor's tags as they ship", () => {
    expect(tagViolations(motor)).toEqual([]);
  });

  // A serial unit carries its own label.
  it("refuses a tag of a serial-tracked part", () => {
    expect(tagViolations(statorTrackedAs("Serial"))).toEqual([
      expect.stringContaining('makes serial-tracked "STA-4500"'),
      expect.stringContaining('makes serial-tracked "STA-4500"')
    ]);
  });

  // The MES refuses a batch part's tag without its lot, and a spec names none.
  it("refuses a tag of a batch-tracked part", () => {
    expect(tagViolations(statorTrackedAs("Batch"))).toEqual([
      expect.stringContaining('makes batch-tracked "STA-4500"'),
      expect.stringContaining('makes batch-tracked "STA-4500"')
    ]);
  });
});
