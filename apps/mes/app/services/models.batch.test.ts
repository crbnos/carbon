// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { MAX_PHOTO_CAPTURES } from "@carbon/utils/photo-captures";
import { describe, expect, it } from "vitest";
import {
  batchStepRecordsValidator,
  completeJobOperationBatchValidator
} from "./models";

function parse(members: Record<string, unknown>[]) {
  return completeJobOperationBatchValidator.safeParse({
    batchId: "bat_1",
    members
  });
}

describe("completeJobOperationBatchValidator", () => {
  it("parses per-member form strings into numbers", () => {
    expect(
      parse([
        { jobOperationId: "op_1", quantity: "7", scrapQuantity: "1" },
        { jobOperationId: "op_2", quantity: "20" }
      ]).data?.members
    ).toEqual([
      { jobOperationId: "op_1", quantity: 7, scrapQuantity: 1 },
      { jobOperationId: "op_2", quantity: 20 }
    ]);
  });

  it("keeps fractional quantities, rounded to internal precision", () => {
    // Operation quantities can be fractional for weight/length units of measure.
    expect(
      parse([
        { jobOperationId: "op_1", quantity: 0.123456, scrapQuantity: 0.25 }
      ]).data?.members
    ).toEqual([
      { jobOperationId: "op_1", quantity: 0.12346, scrapQuantity: 0.25 }
    ]);
  });

  it.each([
    { name: "no members", members: [] },
    {
      name: "a negative quantity",
      members: [{ jobOperationId: "op_1", quantity: -1 }]
    }
  ])("rejects $name", ({ members }) => {
    expect(parse(members).success).toBe(false);
  });

  it("accepts an excluded member whose disabled quantity input was not submitted", () => {
    expect(
      parse([
        { jobOperationId: "op_1", quantity: 5, excluded: "" },
        { jobOperationId: "op_2", excluded: "true" }
      ]).data?.members
    ).toEqual([
      { jobOperationId: "op_1", quantity: 5 },
      { jobOperationId: "op_2", excluded: "true" }
    ]);
  });
});

describe("batchStepRecordsValidator", () => {
  const photos = (count: number) =>
    Array.from({ length: count }, (_, i) => ({ path: `co_1/job/op/st/${i}` }));

  it("refuses a step named twice, which the write cannot upsert", () => {
    const parsed = batchStepRecordsValidator.safeParse({
      records: [
        { jobOperationStepId: "step_1", booleanValue: "true" },
        { jobOperationStepId: "step_1", booleanValue: "false" }
      ]
    });
    expect(parsed.error?.issues.map((issue) => issue.message)).toEqual([
      "Each job can be recorded once"
    ]);
  });

  it("takes at most as many photos as a step can ask for", () => {
    const record = (count: number) => ({
      records: [{ jobOperationStepId: "step_1", files: photos(count) }]
    });
    expect(
      batchStepRecordsValidator.safeParse(record(MAX_PHOTO_CAPTURES)).success
    ).toBe(true);
    expect(
      batchStepRecordsValidator.safeParse(record(MAX_PHOTO_CAPTURES + 1))
        .success
    ).toBe(false);
  });
});
