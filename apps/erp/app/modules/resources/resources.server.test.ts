// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { expectRefusal } from "@carbon/testing/result";
import { testContext } from "@tests/helpers/test-context";
import { describe, expect, it } from "vitest";
import {
  issueMaintenancePart,
  updateTrainingField
} from "~/modules/resources/resources.server";

// The system actor passes every gate and no handle is reachable: each refusal
// comes before anything is read or written.
const ctx = () =>
  testContext({ actor: { type: "system", onBehalfOf: "user-1" } });

describe("issuing a spare part to a dispatch", () => {
  it.each([{ quantity: 0 }, { quantity: 5, children: [] }, {}])(
    "refuses nothing to issue: %j",
    async (sent) => {
      const result = await issueMaintenancePart(ctx(), {
        dispatchId: "md-1",
        itemId: "item-1",
        unitOfMeasureCode: "EA",
        ...sent
      });

      expect(expectRefusal(result).category).toBe("validation");
    }
  );
});

describe("a training's guide or video", () => {
  it.each([
    ["guidePath", "company-2/training/tr-1/upload/guide.pdf"],
    ["guidePath", "company-1/training/tr-2/upload/guide.pdf"],
    ["videoUrl", "https://vimeo.com/123456789"]
  ] as const)("refuses %s %s", async (field, value) => {
    const result = await updateTrainingField(ctx(), {
      ids: ["tr-1"],
      field,
      value
    });

    expect(expectRefusal(result).category).toBe("validation");
  });
});
