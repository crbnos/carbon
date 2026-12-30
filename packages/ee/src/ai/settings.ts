// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import type {
  AiFeature,
  AiProviderId,
  CompanyAiConfig,
  ModelRef,
  ProviderCredentials
} from "@carbon/ai";
import {
  AI_MODEL_FIELDS,
  AI_PROVIDER_LABELS,
  AI_PROVIDERS,
  CONFIGURABLE_AI_FEATURES,
  featureEnabledKey,
  featureModelKey,
  isAiFeatureEnabled,
  parseModelRef
} from "@carbon/ai/features";
import { z } from "zod";

// The form posts a switch as the string "true" or "false", and
// `z.coerce.boolean()` reads both as true.
const switchField = (fallback: boolean) =>
  z
    .preprocess((v) => {
      if (v === "true") return true;
      if (v === "false") return false;
      return v;
    }, z.boolean())
    .prefault(fallback);

// An empty secret keeps the stored one: the form never receives it.
const secret = z.string().default("");
const text = z.string().trim().default("");

const featureFields = Object.fromEntries(
  CONFIGURABLE_AI_FEATURES.flatMap((feature) => [
    [featureEnabledKey(feature), switchField(true)],
    [featureModelKey(feature), text]
  ])
);

/** Providers that need a field besides their switch and key. */
const REQUIRED_FIELDS: Partial<Record<AiProviderId, [string, string]>> = {
  bedrock: ["bedrockRegion", "Enter the AWS region"],
  azure: ["azureResourceName", "Enter the Azure resource name"],
  compatible: ["compatibleBaseUrl", "Enter the server's URL"]
};

export const aiSettingsSchema = z
  .object({
    openaiEnabled: switchField(false),
    openaiApiKey: secret,
    anthropicEnabled: switchField(false),
    anthropicApiKey: secret,
    geminiEnabled: switchField(false),
    geminiApiKey: secret,
    bedrockEnabled: switchField(false),
    bedrockRegion: text,
    bedrockApiKey: secret,
    azureEnabled: switchField(false),
    azureResourceName: text,
    azureApiKey: secret,
    openrouterEnabled: switchField(false),
    openrouterApiKey: secret,
    compatibleEnabled: switchField(false),
    compatibleBaseUrl: text,
    compatibleApiKey: secret,
    compatibleSupportsImages: switchField(false),
    smartModel: text,
    fastModel: text,
    ...featureFields,
    ownProvidersOnly: switchField(false)
  })
  .superRefine((settings, ctx) => {
    const values = settings as Record<string, unknown>;
    const providerOn = (provider: AiProviderId) =>
      values[`${provider}Enabled`] === true;

    for (const provider of AI_PROVIDERS) {
      const required = REQUIRED_FIELDS[provider];
      if (!required || !providerOn(provider)) continue;
      const [field, message] = required;
      if (!values[field]) {
        ctx.addIssue({ code: "custom", path: [field], message });
      }
    }
    if (
      settings.compatibleEnabled &&
      settings.compatibleBaseUrl &&
      !z.url().safeParse(settings.compatibleBaseUrl).success
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["compatibleBaseUrl"],
        message: "Enter a URL, for example http://localhost:11434/v1"
      });
    }

    for (const field of AI_MODEL_FIELDS) {
      const value = values[field];
      if (typeof value !== "string" || !value) continue;
      const ref = parseModelRef(value);
      if (!ref) {
        ctx.addIssue({
          code: "custom",
          path: [field],
          message:
            "Write the model as provider:model, for example openai:gpt-6-luna"
        });
      } else if (!providerOn(ref.provider)) {
        ctx.addIssue({
          code: "custom",
          path: [field],
          message: `Turn on ${AI_PROVIDER_LABELS[ref.provider]} first`
        });
      }
    }

    // Azure and a compatible server have no default model to fall back on.
    const onProviders = AI_PROVIDERS.filter(providerOn);
    const hasDefault = onProviders.some(
      (provider) => provider !== "azure" && provider !== "compatible"
    );
    if (onProviders.length > 0 && !hasDefault) {
      for (const field of ["smartModel", "fastModel"] as const) {
        if (!settings[field]) {
          ctx.addIssue({
            code: "custom",
            path: [field],
            message:
              "Pick a model. Azure and OpenAI-compatible servers have no default."
          });
        }
      }
    }
  });

type Metadata = Record<string, unknown>;

const read = (metadata: Metadata, key: string) => {
  const raw = metadata[key];
  return typeof raw === "string" ? raw.trim() : "";
};
const isOn = (metadata: Metadata, key: string) =>
  metadata[key] === true || metadata[key] === "true";

function credentials(
  provider: AiProviderId,
  metadata: Metadata
): ProviderCredentials | null {
  const apiKey = read(metadata, `${provider}ApiKey`);
  switch (provider) {
    case "compatible": {
      const baseURL = read(metadata, "compatibleBaseUrl");
      if (!baseURL) return null;
      return {
        provider,
        baseURL,
        apiKey: apiKey || undefined,
        supportsImages: isOn(metadata, "compatibleSupportsImages")
      };
    }
    case "bedrock": {
      const region = read(metadata, "bedrockRegion");
      return apiKey && region ? { provider, apiKey, region } : null;
    }
    case "azure": {
      const resourceName = read(metadata, "azureResourceName");
      return apiKey && resourceName ? { provider, apiKey, resourceName } : null;
    }
    default:
      return apiKey ? { provider, apiKey } : null;
  }
}

/**
 * A company's AI settings, from its integration metadata with the Vault
 * secrets filled in. A provider counts only when its switch is on and its
 * credentials are set. Reads the raw metadata, so a row saved under an older
 * schema still reads.
 */
export function parseAiSettings(metadata: Metadata): CompanyAiConfig {
  const providers: CompanyAiConfig["providers"] = {};
  for (const provider of AI_PROVIDERS) {
    if (!isOn(metadata, `${provider}Enabled`)) continue;
    const creds = credentials(provider, metadata);
    if (creds) providers[provider] = creds;
  }

  const pins: Partial<Record<AiFeature, ModelRef>> = {};
  const off = new Set<AiFeature>();
  for (const feature of CONFIGURABLE_AI_FEATURES) {
    const pin = parseModelRef(read(metadata, featureModelKey(feature)));
    if (pin) pins[feature] = pin;
    if (!isAiFeatureEnabled(metadata, feature)) off.add(feature);
  }

  return {
    providers,
    smart: parseModelRef(read(metadata, "smartModel")),
    fast: parseModelRef(read(metadata, "fastModel")),
    pins,
    off,
    ownProvidersOnly: isOn(metadata, "ownProvidersOnly")
  };
}

/** The labels of the providers that are on with no API key. A compatible server needs none. */
export function providersMissingKeys(metadata: Metadata): string[] {
  return AI_PROVIDERS.filter(
    (provider) =>
      provider !== "compatible" &&
      isOn(metadata, `${provider}Enabled`) &&
      !read(metadata, `${provider}ApiKey`)
  ).map((provider) => AI_PROVIDER_LABELS[provider]);
}
