// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import {
  AI_FEATURES,
  AI_PROVIDER_LABELS,
  AI_PROVIDERS,
  type AiProviderId,
  CONFIGURABLE_AI_FEATURES,
  featureEnabledKey,
  featureModelKey
} from "@carbon/ai/features";
import type { ComponentProps } from "react";
import { HiSparkles } from "react-icons/hi2";
import { defineIntegration } from "../fns";
import type { IntegrationSetting } from "../types";
import { aiSettingsSchema } from "./settings";

// No vendor mark: the integration covers every provider.
function Logo(props: ComponentProps<"svg">) {
  return <HiSparkles {...props} style={{ color: "#8B5CF6" }} />;
}

// The ERP lays these out itself (`AiSettings` in the integration drawer),
// with their copy. Here they give the form its fields and defaults.
const field = (
  name: string,
  label: string,
  type: IntegrationSetting["type"],
  value: string | boolean
): IntegrationSetting => ({ name, label, type, required: false, value });

/** The fields of a provider besides its switch and key. */
const EXTRA_FIELDS: Record<AiProviderId, IntegrationSetting[]> = {
  openai: [],
  anthropic: [],
  gemini: [],
  bedrock: [field("bedrockRegion", "Region", "text", "")],
  azure: [field("azureResourceName", "Resource name", "text", "")],
  openrouter: [],
  compatible: [
    field("compatibleBaseUrl", "Server URL", "text", ""),
    field("compatibleSupportsImages", "Models read images", "switch", false)
  ]
};

export const AiIntegration = defineIntegration({
  name: "AI",
  id: "ai",
  active: true,
  category: "AI",
  logo: Logo,
  description:
    "Use your own AI provider account for Carbon's AI features, and choose the model each one uses.",
  shortDescription: "Use your own AI provider, and choose its models.",
  images: [],
  settings: [
    ...AI_PROVIDERS.flatMap((provider) => [
      field(
        `${provider}Enabled`,
        `Use ${AI_PROVIDER_LABELS[provider]}`,
        "switch",
        false
      ),
      field(`${provider}ApiKey`, "API key", "secret", ""),
      ...EXTRA_FIELDS[provider]
    ]),
    field("smartModel", "Smart model", "combobox", ""),
    field("fastModel", "Fast model", "combobox", ""),
    ...CONFIGURABLE_AI_FEATURES.flatMap((feature) => [
      field(
        featureEnabledKey(feature),
        AI_FEATURES[feature].label,
        "switch",
        true
      ),
      field(
        featureModelKey(feature),
        `Model for ${AI_FEATURES[feature].label}`,
        "combobox",
        ""
      )
    ]),
    field("ownProvidersOnly", "Only use your providers", "switch", false)
  ],
  schema: aiSettingsSchema
});
