// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { describe, expect, it } from "vitest";
import { planAiHealthcheck } from "./hooks.server";

describe("planAiHealthcheck", () => {
  it("is unhealthy when a provider is on with no key", () => {
    expect(planAiHealthcheck({ openaiEnabled: "true" })).toEqual({
      healthy: false,
      reason: "OpenAI is on but has no API key"
    });
  });

  it("is healthy with no provider of the company's own", () => {
    expect(planAiHealthcheck({})).toEqual({ healthy: true });
  });

  it("calls each distinct model once", () => {
    const plan = planAiHealthcheck({
      anthropicEnabled: "true",
      anthropicApiKey: "sk-ant",
      smartModel: "anthropic:claude-sonnet-5-6",
      fastModel: "anthropic:claude-haiku-5-5",
      importColumnMappingModel: "anthropic:claude-sonnet-5-6"
    });
    expect(plan).toEqual({
      probes: [
        {
          feature: "agentChat",
          ref: { provider: "anthropic", model: "claude-sonnet-5-6" }
        },
        {
          feature: "agentTitle",
          ref: { provider: "anthropic", model: "claude-haiku-5-5" }
        }
      ]
    });
  });

  it("names a feature its model cannot serve, unless the feature is off", () => {
    const compatible = {
      compatibleEnabled: "true",
      compatibleBaseUrl: "http://localhost:11434/v1",
      smartModel: "compatible:llama3.3:70b",
      fastModel: "compatible:llama3.3:70b"
    };
    expect(planAiHealthcheck(compatible)).toEqual({
      healthy: false,
      reason: "Inspection balloon reading: llama3.3:70b cannot read images"
    });
    expect(
      planAiHealthcheck({ ...compatible, inspectionBalloonEnabled: "false" })
    ).toEqual({
      probes: [
        {
          feature: "agentChat",
          ref: { provider: "compatible", model: "llama3.3:70b" }
        }
      ]
    });
  });
});
