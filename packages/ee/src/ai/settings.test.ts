// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { describe, expect, it } from "vitest";
import {
  aiSettingsSchema,
  parseAiSettings,
  providersMissingKeys
} from "./settings";

function issues(input: Record<string, unknown>) {
  const result = aiSettingsSchema.safeParse(input);
  return result.success
    ? {}
    : Object.fromEntries(
        result.error.issues.map((issue) => [
          issue.path.join("."),
          issue.message
        ])
      );
}

describe("aiSettingsSchema", () => {
  it("refuses a model on a provider that is switched off", () => {
    expect(
      issues({
        openaiEnabled: "true",
        smartModel: "anthropic:claude-sonnet-5-6",
        anthropicEnabled: "false"
      })
    ).toEqual({ smartModel: "Turn on Anthropic first" });
  });

  it("refuses a model that names no provider", () => {
    expect(issues({ openaiEnabled: "true", fastModel: "gpt-6-luna" })).toEqual({
      fastModel:
        "Write the model as provider:model, for example openai:gpt-6-luna"
    });
  });

  it("asks for a compatible server's URL, and for a real URL", () => {
    const models = {
      smartModel: "compatible:llama3.3:70b",
      fastModel: "compatible:llama3.3:70b"
    };
    expect(issues({ compatibleEnabled: "true", ...models })).toEqual({
      compatibleBaseUrl: "Enter the server's URL"
    });
    expect(
      issues({
        compatibleEnabled: "true",
        compatibleBaseUrl: "localhost",
        ...models
      })
    ).toEqual({
      compatibleBaseUrl: "Enter a URL, for example http://localhost:11434/v1"
    });
  });

  it("asks for Smart and Fast models when no provider that is on has a default", () => {
    expect(
      issues({
        azureEnabled: "true",
        azureResourceName: "carbon",
        smartModel: "azure:prod-chat"
      })
    ).toEqual({
      fastModel:
        "Pick a model. Azure and OpenAI-compatible servers have no default."
    });
  });

  it("reads a switch posted as the string false as off", () => {
    const parsed = aiSettingsSchema.parse({ agentChatEnabled: "false" });
    expect(parsed).toMatchObject({
      agentChatEnabled: false,
      importColumnMappingEnabled: true,
      ownProvidersOnly: false
    });
  });
});

describe("parseAiSettings", () => {
  it("keeps only the providers that are on and have their credentials", () => {
    const config = parseAiSettings({
      openaiEnabled: "false",
      openaiApiKey: "sk-off",
      anthropicEnabled: true,
      anthropicApiKey: "sk-ant",
      geminiEnabled: true,
      geminiApiKey: "",
      bedrockEnabled: true,
      bedrockApiKey: "b"
    });
    expect(Object.keys(config.providers)).toEqual(["anthropic"]);
  });

  it("keeps a compatible server with no key", () => {
    expect(
      parseAiSettings({
        compatibleEnabled: "true",
        compatibleBaseUrl: "http://localhost:11434/v1",
        compatibleSupportsImages: "true"
      }).providers.compatible
    ).toEqual({
      provider: "compatible",
      baseURL: "http://localhost:11434/v1",
      apiKey: undefined,
      supportsImages: true
    });
  });

  it("reads the slots, the pins and the switches", () => {
    const config = parseAiSettings({
      smartModel: "anthropic:claude-sonnet-5-6",
      fastModel: "",
      importColumnMappingModel: "openai:gpt-6-luna",
      agentChatEnabled: "false",
      ownProvidersOnly: "true"
    });
    expect(config.smart).toEqual({
      provider: "anthropic",
      model: "claude-sonnet-5-6"
    });
    expect(config.fast).toBeNull();
    expect(config.pins).toEqual({
      importColumnMapping: { provider: "openai", model: "gpt-6-luna" }
    });
    expect([...config.off]).toEqual(["agentChat"]);
    expect(config.ownProvidersOnly).toBe(true);
  });
});

describe("providersMissingKeys", () => {
  it("names the providers that are on with no key, except a compatible server", () => {
    expect(
      providersMissingKeys({
        openaiEnabled: "true",
        openaiApiKey: " ",
        anthropicEnabled: "true",
        anthropicApiKey: "sk-ant",
        compatibleEnabled: "true"
      })
    ).toEqual(["OpenAI"]);
  });
});
