// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import {
  aiShellState,
  CONFIGURABLE_AI_FEATURES,
  formatModelRef,
  isAiFeatureEnabled,
  parseModelRef
} from "./features";

describe("parseModelRef", () => {
  it("reads the provider before the first colon", () => {
    expect(parseModelRef("anthropic:claude-sonnet-5-6")).toEqual({
      provider: "anthropic",
      model: "claude-sonnet-5-6"
    });
    expect(parseModelRef("compatible:llama3.3:70b")).toEqual({
      provider: "compatible",
      model: "llama3.3:70b"
    });
  });

  it("gives a bare id the fallback provider", () => {
    expect(parseModelRef("llama3.3:70b", "compatible")).toEqual({
      provider: "compatible",
      model: "llama3.3:70b"
    });
    expect(parseModelRef("gpt-6-luna", "openai")).toEqual({
      provider: "openai",
      model: "gpt-6-luna"
    });
  });

  it("reads a bare id with no fallback as nothing", () => {
    expect(parseModelRef("gpt-6-luna")).toBeNull();
  });

  it("reads an empty value or a provider with no model as nothing", () => {
    expect(parseModelRef("")).toBeNull();
    expect(parseModelRef("   ", "openai")).toBeNull();
    expect(parseModelRef(null, "openai")).toBeNull();
    expect(parseModelRef("openai:")).toBeNull();
  });

  it("formats back to the same string", () => {
    expect(
      formatModelRef({ provider: "compatible", model: "llama3.3:70b" })
    ).toBe("compatible:llama3.3:70b");
  });
});

describe("isAiFeatureEnabled", () => {
  it("is off only when the switch is stored off, and on when it is missing", () => {
    expect(isAiFeatureEnabled({ agentChatEnabled: "false" }, "agentChat")).toBe(
      false
    );
    expect(isAiFeatureEnabled({ agentChatEnabled: false }, "agentChat")).toBe(
      false
    );
    expect(isAiFeatureEnabled({ agentChatEnabled: true }, "agentChat")).toBe(
      true
    );
    expect(isAiFeatureEnabled({}, "agentChat")).toBe(true);
    expect(isAiFeatureEnabled(null, "agentChat")).toBe(true);
  });
});

describe("CONFIGURABLE_AI_FEATURES", () => {
  it("leaves out the features that serve Carbon itself", () => {
    expect(CONFIGURABLE_AI_FEATURES).toHaveLength(8);
    expect(CONFIGURABLE_AI_FEATURES).not.toContain("leadClassification");
  });
});

describe("aiShellState", () => {
  it("lists the features switched off and whether a provider of the company's own is on", () => {
    expect(
      aiShellState({
        active: true,
        metadata: {
          anthropicEnabled: "true",
          openaiEnabled: "false",
          agentChatEnabled: "false",
          documentExtractionEnabled: false
        }
      })
    ).toEqual({
      off: ["agentChat", "documentExtraction"],
      ownProvider: true
    });
  });

  it("reads an inactive or missing integration as all on, with no provider", () => {
    const allOn = { off: [], ownProvider: false };
    expect(
      aiShellState({
        active: false,
        metadata: { agentChatEnabled: "false", openaiEnabled: "true" }
      })
    ).toEqual(allOn);
    expect(aiShellState(undefined)).toEqual(allOn);
  });
});
