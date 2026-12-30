// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import type { InstanceAiConfig } from "./instance";
import type { ProviderCredentials } from "./providers";
import {
  type CompanyAiConfig,
  type ResolveInputs,
  resolveModel
} from "./resolve";

const anthropic: ProviderCredentials = {
  provider: "anthropic",
  apiKey: "sk-ant"
};
const gemini: ProviderCredentials = { provider: "gemini", apiKey: "g" };

const openaiInstance: InstanceAiConfig = {
  creds: { provider: "openai", apiKey: "sk-instance" },
  model: { provider: "openai", model: "gpt-6-luna" }
};

function company(overrides: Partial<CompanyAiConfig> = {}): CompanyAiConfig {
  return {
    providers: {},
    smart: null,
    fast: null,
    pins: {},
    off: new Set(),
    ownProvidersOnly: false,
    ...overrides
  };
}

function inputs(overrides: Partial<ResolveInputs> = {}): ResolveInputs {
  return {
    company: null,
    instance: openaiInstance,
    controlled: false,
    gates: { AI_AGENT: true },
    ...overrides
  };
}

describe("resolveModel", () => {
  it("is off when the company switched the feature off", () => {
    expect(
      resolveModel(
        "importColumnMapping",
        inputs({ company: company({ off: new Set(["importColumnMapping"]) }) })
      )
    ).toEqual({ kind: "off", reason: "Turned off in AI settings" });
  });

  it("uses the company's pin on its own provider", () => {
    const result = resolveModel(
      "importColumnMapping",
      inputs({
        company: company({
          providers: { anthropic },
          fast: { provider: "anthropic", model: "claude-haiku-5-5" },
          pins: {
            importColumnMapping: {
              provider: "anthropic",
              model: "claude-sonnet-5-6"
            }
          }
        })
      })
    );
    expect(result).toMatchObject({
      kind: "model",
      keySource: "company",
      ref: { provider: "anthropic", model: "claude-sonnet-5-6" }
    });
  });

  it("is off when the slot names a provider that is not set up", () => {
    expect(
      resolveModel(
        "documentExtraction",
        inputs({
          company: company({
            providers: { gemini },
            smart: { provider: "anthropic", model: "claude-sonnet-5-6" }
          })
        })
      )
    ).toEqual({
      kind: "off",
      reason: "Anthropic is not set up in AI settings"
    });
  });

  it("uses the default model of the company's provider when no slot is set", () => {
    expect(
      resolveModel(
        "documentExtraction",
        inputs({ company: company({ providers: { gemini } }) })
      )
    ).toMatchObject({
      kind: "model",
      keySource: "company",
      ref: { provider: "gemini", model: "gemini-3.8-flash" }
    });
  });

  it("is off with no company model when the company uses only its own providers, or the environment is controlled", () => {
    const noModel = { kind: "off", reason: "No model set up for this feature" };
    expect(
      resolveModel(
        "documentExtraction",
        inputs({ company: company({ ownProvidersOnly: true }) })
      )
    ).toEqual(noModel);
    expect(
      resolveModel("documentExtraction", inputs({ controlled: true }))
    ).toEqual(noModel);
  });

  it("serves a feature the plan does not include on the company's own key only", () => {
    expect(
      resolveModel("agentChat", inputs({ gates: { AI_AGENT: false } }))
    ).toEqual({ kind: "off", reason: "Not included in your plan" });
    expect(
      resolveModel(
        "agentChat",
        inputs({
          company: company({ providers: { anthropic } }),
          gates: { AI_AGENT: false }
        })
      )
    ).toMatchObject({ kind: "model", keySource: "company" });
  });

  it("serves an instance feature on the instance key, ignoring company pins", () => {
    expect(
      resolveModel(
        "leadClassification",
        inputs({
          company: company({
            providers: { anthropic },
            ownProvidersOnly: true,
            pins: {
              leadClassification: {
                provider: "anthropic",
                model: "claude-sonnet-5-6"
              }
            }
          })
        })
      )
    ).toMatchObject({
      kind: "model",
      keySource: "instance",
      ref: { provider: "openai", model: "gpt-6-luna" }
    });
  });

  it("uses the Smart model for a smart feature and the Fast model for a fast one", () => {
    const both = company({
      providers: { anthropic },
      smart: { provider: "anthropic", model: "claude-sonnet-5-6" },
      fast: { provider: "anthropic", model: "claude-haiku-5-5" }
    });
    expect(
      resolveModel("documentExtraction", inputs({ company: both }))
    ).toMatchObject({ ref: { model: "claude-sonnet-5-6" } });
    expect(
      resolveModel("importColumnMapping", inputs({ company: both }))
    ).toMatchObject({ ref: { model: "claude-haiku-5-5" } });
  });

  it("uses the default model of the first provider in the providers' order", () => {
    expect(
      resolveModel(
        "documentExtraction",
        inputs({ company: company({ providers: { gemini, anthropic } }) })
      )
    ).toMatchObject({
      ref: { provider: "anthropic", model: "claude-sonnet-5-6" }
    });
  });

  it("uses the server's key for a company with no provider of its own", () => {
    expect(
      resolveModel("documentExtraction", inputs({ company: company() }))
    ).toMatchObject({
      kind: "model",
      keySource: "instance",
      ref: { provider: "openai", model: "gpt-6-luna" }
    });
  });

  it("serves a controlled environment from the company's own provider", () => {
    expect(
      resolveModel(
        "documentExtraction",
        inputs({
          company: company({ providers: { anthropic } }),
          controlled: true
        })
      )
    ).toMatchObject({ kind: "model", keySource: "company" });
  });

  it("is off when the model cannot read the images a feature needs", () => {
    expect(
      resolveModel(
        "inspectionBalloon",
        inputs({
          instance: {
            creds: {
              provider: "compatible",
              baseURL: "http://localhost:11434/v1",
              supportsImages: false
            },
            model: { provider: "compatible", model: "llama3.3:70b" }
          }
        })
      )
    ).toEqual({ kind: "off", reason: "llama3.3:70b cannot read images" });
  });

  it("is off when the provider's adapter refuses the model", () => {
    expect(
      resolveModel(
        "documentExtraction",
        inputs({
          company: company({
            providers: {
              bedrock: { provider: "bedrock", apiKey: "b", region: "us-east-1" }
            },
            smart: { provider: "bedrock", model: "us.unknown.model-v1:0" }
          })
        })
      )
    ).toEqual({
      kind: "off",
      reason: "us.unknown.model-v1:0 is not available on bedrock"
    });
  });
});
