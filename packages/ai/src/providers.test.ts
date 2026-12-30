// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { afterEach, describe, expect, it, vi } from "vitest";
import { AI_PROVIDERS } from "./features";
import {
  builtInModels,
  createAdapter,
  listProviderModels,
  PROVIDER_DEFAULT_MODELS,
  type ProviderCredentials,
  providerCapabilities
} from "./providers";

const CREDS: Record<string, ProviderCredentials> = {
  openai: { provider: "openai", apiKey: "sk-test" },
  anthropic: { provider: "anthropic", apiKey: "sk-test" },
  gemini: { provider: "gemini", apiKey: "test" },
  bedrock: { provider: "bedrock", apiKey: "test", region: "us-east-1" },
  azure: { provider: "azure", apiKey: "test", resourceName: "carbon" },
  openrouter: { provider: "openrouter", apiKey: "test" },
  compatible: {
    provider: "compatible",
    baseURL: "http://localhost:11434/v1",
    supportsImages: false
  }
};

const MODEL = (provider: string) =>
  PROVIDER_DEFAULT_MODELS[provider as keyof typeof PROVIDER_DEFAULT_MODELS] ??
  "my-deployment";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("PROVIDER_DEFAULT_MODELS", () => {
  it("names a model each adapter knows", () => {
    for (const provider of AI_PROVIDERS) {
      const model = PROVIDER_DEFAULT_MODELS[provider];
      if (model) expect(builtInModels(provider)).toContain(model);
    }
  });

  it("names no model that OpenAI retires on 2027-01-14", () => {
    const retiring = /(^|\/)gpt-4(o|\.1)(-mini)?$/;
    for (const model of Object.values(PROVIDER_DEFAULT_MODELS)) {
      if (model) expect(model).not.toMatch(retiring);
    }
  });
});

describe("createAdapter", () => {
  it("builds an adapter for every provider without a network call", () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    for (const provider of AI_PROVIDERS) {
      const adapter = createAdapter(MODEL(provider), CREDS[provider]!);
      expect(adapter.kind).toBe("text");
      expect(adapter.model).toBe(MODEL(provider));
    }
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe("providerCapabilities", () => {
  it("gives a compatible server images only when its switch is on", () => {
    expect(
      providerCapabilities("llama3.3:70b", CREDS.compatible!)?.has("images")
    ).toBe(false);
    expect(
      providerCapabilities("llama3.3:70b", {
        ...(CREDS.compatible as Extract<
          ProviderCredentials,
          { provider: "compatible" }
        >),
        supportsImages: true
      })?.has("images")
    ).toBe(true);
  });

  it("reads image input from the model metadata, and assumes it for an unlisted model", () => {
    expect(
      providerCapabilities("gpt-6-luna", CREDS.openai!)?.has("images")
    ).toBe(true);
    expect(
      providerCapabilities("gpt-3.5-turbo", CREDS.openai!)?.has("images")
    ).toBe(false);
    expect([
      ...(providerCapabilities("my-fine-tune", CREDS.openai!) ?? [])
    ]).toEqual(expect.arrayContaining(["structured", "tools", "images"]));
  });

  it("is null for a model the Bedrock adapter refuses", () => {
    expect(
      providerCapabilities("us.unknown.model-v1:0", CREDS.bedrock!)
    ).toBeNull();
  });
});

describe("listProviderModels", () => {
  it("falls back to the built-in list when the provider call fails", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
    const models = await listProviderModels(
      CREDS.openai!,
      new AbortController().signal
    );
    expect(models).toContain("gpt-6-luna");
    expect(models).toEqual([...models].sort());
  });

  it("drops the OpenAI models chat cannot call", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            data: [
              { id: "gpt-6-luna" },
              { id: "text-embedding-3-small" },
              { id: "gpt-6-sol" }
            ]
          })
        )
      )
    );
    expect(
      await listProviderModels(CREDS.openai!, new AbortController().signal)
    ).toEqual(["gpt-6-luna", "gpt-6-sol"]);
  });

  it("strips the models/ prefix of Gemini ids", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            models: [
              {
                name: "models/gemini-3.8-flash",
                supportedGenerationMethods: ["generateContent"]
              },
              {
                name: "models/text-embedding-004",
                supportedGenerationMethods: ["embedContent"]
              }
            ]
          })
        )
      )
    );
    expect(
      await listProviderModels(CREDS.gemini!, new AbortController().signal)
    ).toEqual(["gemini-3.8-flash"]);
  });
});
