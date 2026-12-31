// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { aiSpanAttributes } from "./telemetry";

describe("aiSpanAttributes", () => {
  it("names the company, feature, provider, key source and thread", () => {
    expect(
      aiSpanAttributes({
        feature: "documentExtraction",
        ref: { provider: "anthropic", model: "claude-sonnet-5-6" },
        keySource: "company",
        companyId: "company-1",
        threadId: "extraction-1"
      })
    ).toEqual({
      "carbon.company_id": "company-1",
      "carbon.ai.feature": "documentExtraction",
      "carbon.ai.provider": "anthropic",
      "carbon.ai.key_source": "company",
      "carbon.ai.thread_id": "extraction-1"
    });
  });

  it("leaves the company out of a call that serves Carbon itself", () => {
    expect(
      aiSpanAttributes({
        feature: "leadClassification",
        ref: { provider: "openai", model: "gpt-6-luna" },
        keySource: "instance",
        companyId: null,
        threadId: "t"
      })
    ).not.toHaveProperty("carbon.company_id");
  });
});
