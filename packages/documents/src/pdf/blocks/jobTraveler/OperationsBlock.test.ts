// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { createElement } from "react";
import { describe, expect, it } from "vitest";
import { getDefaultTemplate } from "../../../template";
import { DEFAULT_DOCUMENT_FORMATS } from "../../../utils/formats";
import { SAMPLE_JOB_TRAVELER } from "../../jobTraveler.samples";
import JobTravelerPDF from "../../JobTravelerPDF";
import { printed } from "../../printed-test-fixture";

/** What a traveler with one operation prints. */
const traveler = (operation: Record<string, unknown>, template?: unknown) =>
  printed(
    createElement(JobTravelerPDF, {
      ...SAMPLE_JOB_TRAVELER,
      formats: DEFAULT_DOCUMENT_FORMATS,
      jobOperations: [
        { ...SAMPLE_JOB_TRAVELER.jobOperations[0], ...operation }
      ],
      template
    } as never)
  );

/** The default template with "Show QR codes" turned off. */
const withoutQrCodes = (() => {
  const template = getDefaultTemplate("jobTraveler");
  return {
    ...template,
    blocks: template.blocks.map((block) =>
      block.type === "operations" ? { ...block, showQrCodes: false } : block
    )
  };
})();

describe("Job traveler operations", () => {
  it("print start and complete codes on an operation in no batch", async () => {
    const { lines, images } = await traveler({ jobOperationBatch: null });
    expect(lines).toEqual(
      expect.arrayContaining(["ACTIONS", "Setup Labor Machine Complete"])
    );
    expect(images).toBe(4);
  }, 30000);

  it("print the codes from a template saved before the QR codes switch existed", async () => {
    const template = getDefaultTemplate("jobTraveler");
    const { images } = await traveler(
      { jobOperationBatch: null },
      {
        ...template,
        blocks: template.blocks.map((block) => {
          if (block.type !== "operations") return block;
          const { showQrCodes: _, ...saved } = block;
          return saved;
        })
      }
    );
    expect(images).toBe(4);
  }, 30000);

  it("print no codes and no Actions row when the template hides QR codes", async () => {
    const { lines, images } = await traveler(
      { jobOperationBatch: null },
      withoutQrCodes
    );
    expect(lines).not.toContain("ACTIONS");
    expect(lines).not.toContain("Setup Labor Machine Complete");
    expect(images).toBe(0);
  }, 30000);

  it("keep a batched operation's batch and instruction, without its Open in MES code, when the template hides QR codes", async () => {
    const { lines, images } = await traveler(
      { jobOperationBatch: { readableId: "BAT-000112", notes: null } },
      withoutQrCodes
    );
    expect(lines.join(" ")).toContain("BAT-000112");
    expect(lines.join(" ")).toContain("Start and complete it from the batch");
    expect(lines.join(" ")).not.toContain("Open in MES");
    expect(images).toBe(0);
  }, 30000);
});
