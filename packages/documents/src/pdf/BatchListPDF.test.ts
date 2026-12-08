// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { createElement } from "react";
import { describe, expect, it } from "vitest";
import { BatchListPDF } from "./BatchListPDF";
import { SAMPLE_JOB_TRAVELER } from "./jobTraveler.samples";
import { breakLongNotesWord } from "./notesText";
import { printed } from "./printed-test-fixture";

const batchList = async (notes: string | null | undefined) =>
  (
    await printed(
      createElement(BatchListPDF, {
        company: SAMPLE_JOB_TRAVELER.company as never,
        batch: {
          readableId: "BAT000001",
          status: "Active",
          createdAt: "2026-10-01T08:00:00Z"
        },
        processName: "Laser Cutting",
        workCenterName: null,
        members: [],
        notes
      })
    )
  ).lines;

// A cold PDF render can pass 5 s on a loaded CI runner (as preview-documents.test.ts allows).
describe("Batch list notes", { timeout: 30_000 }, () => {
  it("print as typed, line breaks included", async () => {
    const lines = await batchList(
      "Cut on the fiber laser.\nDeburr every edge."
    );
    expect(lines).toEqual(
      expect.arrayContaining([
        "BATCH NOTES",
        "Cut on the fiber laser.",
        "Deburr every edge."
      ])
    );
  });

  it.each([null, undefined, "", "  \n "])(
    "are left out when the batch has none (%j)",
    async (notes) => {
      const lines = await batchList(notes);
      expect(lines.join(" ")).toContain("BAT000001");
      expect(lines).not.toContain("BATCH NOTES");
    }
  );
});

describe("breakLongNotesWord", () => {
  it("keeps a word that fits on a line whole", () => {
    expect(breakLongNotesWord("Deburr")).toEqual(["Deburr"]);
    expect(breakLongNotesWord("x".repeat(40))).toEqual(["x".repeat(40)]);
  });

  it("lets a longer word break every 40 characters", () => {
    const url = `https://example.com/${"a".repeat(80)}`;
    const parts = breakLongNotesWord(url);
    expect(parts.join("")).toBe(url);
    expect(parts.every((part) => part.length <= 40)).toBe(true);
    expect(parts).toHaveLength(3);
  });
});
