// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { createElement } from "react";
import { describe, expect, it } from "vitest";
import { DEFAULT_DOCUMENT_FORMATS } from "../../../utils/formats";
import { SAMPLE_JOB_TRAVELER } from "../../jobTraveler.samples";
import JobTravelerPDF from "../../JobTravelerPDF";
import { printed } from "../../printed-test-fixture";

/** What a traveler with one operation prints. */
const traveler = (operation: Record<string, unknown>) =>
  printed(
    createElement(JobTravelerPDF, {
      ...SAMPLE_JOB_TRAVELER,
      formats: DEFAULT_DOCUMENT_FORMATS,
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
});
