// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import {
  AI_FEATURES,
  AI_PROVIDER_LABELS,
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

const MODELS = "Models";
const FEATURES = "Features";
const DATA = "Data";

const shownWhenOn = (provider: AiProviderId) => ({
  field: `${provider}Enabled`,
  equals: "true"
});

function providerSettings(
  provider: AiProviderId,
  fields: Array<Omit<IntegrationSetting, "group" | "visibleWhen">>
): IntegrationSetting[] {
  const group = AI_PROVIDER_LABELS[provider];
  return [
    {
      name: `${provider}Enabled`,
      label: `Use ${group}`,
      type: "switch",
      required: false,
      value: false,
      group
    },
    ...fields.map((field) => ({
      ...field,
      group,
      visibleWhen: shownWhenOn(provider)
    }))
  ];
}

const apiKey = (
  description: string
): Omit<IntegrationSetting, "group" | "visibleWhen" | "name"> => ({
  label: "API key",
  description,
  type: "secret",
  required: false,
  value: ""
});

// Filled per company by the settings loader with the connected providers'
// models. A typed `provider:model` covers a model the list does not have.
const modelPicker = (
  name: string,
  label: string,
  description: string
): IntegrationSetting => ({
  name,
  label,
  description,
  type: "options",
  creatable: true,
  required: false,
  value: "",
  listOptions: []
});

const usedBy = (slot: "smart" | "fast") =>
  `Used by: ${CONFIGURABLE_AI_FEATURES.filter(
    (f) => AI_FEATURES[f].slot === slot
  )
    .map((f) => AI_FEATURES[f].label)
    .join(", ")}.`;

export const AiIntegration = defineIntegration({
  name: "AI",
  id: "ai",
  active: true,
  category: "AI",
  logo: Logo,
  description:
    "Run Carbon's AI features on your own providers: OpenAI, Anthropic, Google Gemini, Amazon Bedrock, Azure OpenAI, OpenRouter or a self-hosted OpenAI-compatible server such as Ollama. Pick a Smart and a Fast model, pin a feature to another model, or turn a feature off.",
  shortDescription:
    "Bring your own AI provider and key, and choose the model for each AI feature.",
  images: [],

  settingGroups: [
    ...Object.values(AI_PROVIDER_LABELS).map((name) => ({ name })),
    {
      name: MODELS,
      description:
        "Each AI feature uses the Smart or the Fast model. Empty uses the default model of the first provider you turned on."
    },
    {
      name: FEATURES,
      description:
        "Turn a feature off, or pin it to a model. An empty model uses the feature's Smart or Fast model."
    },
    { name: DATA }
  ],
  settings: [
    ...providerSettings("openai", [
      { name: "openaiApiKey", ...apiKey("Create one at platform.openai.com.") }
    ]),
    ...providerSettings("anthropic", [
      {
        name: "anthropicApiKey",
        ...apiKey("Create one at console.anthropic.com.")
      }
    ]),
    ...providerSettings("gemini", [
      { name: "geminiApiKey", ...apiKey("Create one in Google AI Studio.") }
    ]),
    ...providerSettings("bedrock", [
      {
        name: "bedrockRegion",
        label: "Region",
        description: "The AWS region of your Bedrock models, e.g. us-east-1.",
        type: "text",
        required: false,
        value: ""
      },
      {
        name: "bedrockApiKey",
        ...apiKey("An Amazon Bedrock API key, from the Bedrock console.")
      }
    ]),
    ...providerSettings("azure", [
      {
        name: "azureResourceName",
        label: "Resource name",
        description:
          "The name of your Azure OpenAI resource. Models are named deployments: type them as azure:<deployment>.",
        type: "text",
        required: false,
        value: ""
      },
      { name: "azureApiKey", ...apiKey("A key of the Azure OpenAI resource.") }
    ]),
    ...providerSettings("openrouter", [
      { name: "openrouterApiKey", ...apiKey("Create one at openrouter.ai.") }
    ]),
    ...providerSettings("compatible", [
      {
        name: "compatibleBaseUrl",
        label: "Base URL",
        description:
          "The server's OpenAI API, e.g. http://localhost:11434/v1 for Ollama.",
        type: "text",
        required: false,
        value: ""
      },
      {
        name: "compatibleApiKey",
        ...apiKey("Leave empty when the server needs none.")
      },
      {
        name: "compatibleSupportsImages",
        label: "Supports images",
        description: "Turn on when the server's models can read images.",
        type: "switch",
        required: false,
        value: false
      }
    ]),
    {
      ...modelPicker("smartModel", "Smart model", usedBy("smart")),
      group: MODELS
    },
    {
      ...modelPicker("fastModel", "Fast model", usedBy("fast")),
      group: MODELS
    },
    ...CONFIGURABLE_AI_FEATURES.flatMap((feature): IntegrationSetting[] => [
      {
        name: featureEnabledKey(feature),
        label: AI_FEATURES[feature].label,
        type: "switch",
        required: false,
        value: true,
        group: FEATURES
      },
      {
        ...modelPicker(
          featureModelKey(feature),
          "Model",
          `Empty uses the ${AI_FEATURES[feature].slot === "smart" ? "Smart" : "Fast"} model.`
        ),
        group: FEATURES,
        visibleWhen: { field: featureEnabledKey(feature), equals: "true" }
      }
    ]),
    {
      name: "ownProvidersOnly",
      label: "Only use our providers",
      description:
        "AI features never fall back to this server's key. Always on in a controlled environment.",
      type: "switch",
      required: false,
      value: false,
      group: DATA
    }
  ],
  schema: aiSettingsSchema
});
