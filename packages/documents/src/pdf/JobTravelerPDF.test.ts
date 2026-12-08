// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { createElement } from "react";
import { describe, expect, it } from "vitest";
import { getDefaultTemplate } from "../template";
import { SAMPLE_JOB_TRAVELER } from "./jobTraveler.samples";
import JobTravelerPDF from "./JobTravelerPDF";
import { printed } from "./printed-test-fixture";

const INSTRUCTION = "Clamp on the soft jaws. Face side A first.";

const traveler = async (template: unknown) =>
  (
    await printed(
      createElement(JobTravelerPDF, {
        ...SAMPLE_JOB_TRAVELER,
        template
      } as never)
    )
  ).lines;

// The MES traveler link once rendered without the company's template, so the
// default (instructions off) won over "Show work instructions".
describe("Job Traveler work instructions", () => {
  it("follow the template's operations block", async () => {
    const template = getDefaultTemplate("jobTraveler");
    const lines = await traveler({
      ...template,
      blocks: template.blocks.map((block) =>
        block.type === "operations"
          ? { ...block, showWorkInstructions: true }
          : block
      )
    });
    expect(lines).toContain(INSTRUCTION);
  }, 30000);

  it("are off without a template", async () => {
    const lines = await traveler(null);
    expect(lines).toContain("ACTIONS");
    expect(lines).not.toContain(INSTRUCTION);
  }, 30000);
});
