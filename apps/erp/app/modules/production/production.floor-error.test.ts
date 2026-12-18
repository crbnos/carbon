// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A shop-floor app branches on the code of a refused write. The integration
// suite runs as the Community edition, where work-center rules are off, so a
// rule block is proven here.

import { floorRefusal } from "@carbon/lib/production/refusal";
import { describe, expect, it } from "vitest";
import { floorError } from "~/modules/production/production.service";

describe("floorError", () => {
  it("names a rule block RuleBlocked, with every blocking rule's message", () => {
    const error = floorError(
      floorRefusal("rule", "A work-center rule blocks this", {
        code: "RuleBlocked",
        ruleBlock: {
          violations: [
            { message: "Check the seal" },
            { message: "Wear gloves" }
          ],
          ruleNames: {}
        }
      })
    );

    expect(error).toMatchObject({
      _tag: "RuleBlocked",
      category: "rule",
      message: "Check the seal Wear gloves"
    });
  });

  it("passes a refusal with no code on in its own category", () => {
    const error = floorError(
      floorRefusal("notFound", "Job operation not found")
    );

    expect(error).toMatchObject({
      category: "notFound",
      message: "Job operation not found"
    });
  });
});
