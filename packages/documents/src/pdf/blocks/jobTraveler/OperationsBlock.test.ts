// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { createElement } from "react";
import { describe, expect, it } from "vitest";
import { SAMPLE_JOB_TRAVELER } from "../../jobTraveler.samples";
import JobTravelerPDF from "../../JobTravelerPDF";
import { printed } from "../../printed-test-fixture";

/** What a traveler with one operation prints. */
const traveler = (operation: Record<string, unknown>) =>
  printed(
    createElement(JobTravelerPDF, {
      ...SAMPLE_JOB_TRAVELER,
      jobOperations: [{ ...SAMPLE_JOB_TRAVELER.jobOperations[0], ...operation }]
    } as never)
  );

describe("Job traveler operations", () => {
  it("print start and complete codes on an operation in no batch", async () => {
    const { lines, images } = await traveler({ jobOperationBatch: null });
    expect(lines).toEqual(
      expect.arrayContaining(["ACTIONS", "Setup Labor Machine Complete"])
    );
    expect(images).toBe(4);
  }, 30000);

  it("print the batch, its notes and one open code on a batched operation", async () => {
    const { lines, images } = await traveler({
      jobOperationBatch: {
        readableId: "BAT000012",
        notes: "Furnace 2, program 7.\nTop rack first."
      }
    });
    expect(lines).toEqual(
      expect.arrayContaining([
        "BATCH BAT000012",
        "Open in MES",
        "BATCH NOTES",
        "Furnace 2, program 7.",
        "Top rack first."
      ])
    );
    expect(lines).not.toContain("ACTIONS");
    expect(images).toBe(1);
  }, 30000);

  it("leave out an empty notes block", async () => {
    const { lines } = await traveler({
      jobOperationBatch: { readableId: "BAT000012", notes: "  " }
    });
    expect(lines).toContain("BATCH BAT000012");
    expect(lines).not.toContain("BATCH NOTES");
  }, 30000);
});
