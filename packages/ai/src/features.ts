// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Client-safe: the settings drawer and the ERP hooks import this file. It must
// never import `@tanstack/*` or `@carbon/env`.

export const AI_PROVIDERS = [
  "openai",
  "anthropic",
  "gemini",
  "bedrock",
  "azure",
  "openrouter",
  "compatible"
] as const;
export type AiProviderId = (typeof AI_PROVIDERS)[number];

export const AI_PROVIDER_LABELS: Record<AiProviderId, string> = {
  openai: "OpenAI",
  anthropic: "Anthropic",
  gemini: "Google Gemini",
  bedrock: "Amazon Bedrock",
  azure: "Azure OpenAI",
  openrouter: "OpenRouter",
  compatible: "OpenAI-compatible server"
};

/**
 * The model a provider uses when a company connects it and picks none, and
 * the model of the instance key when `AI_MODEL` is not set. Each id is in its
 * adapter's model list. None is a model OpenAI retires on 2027-01-14
 * (gpt-4o, gpt-4o-mini, gpt-4.1, gpt-4.1-mini). Azure models are named
 * deployments and a compatible server names its own, so neither has one.
 */
export const PROVIDER_DEFAULT_MODELS: Record<AiProviderId, string | null> = {
  openai: "gpt-6-luna",
  anthropic: "claude-sonnet-5-6",
  gemini: "gemini-3.8-flash",
  bedrock: "us.anthropic.claude-sonnet-4-5-20250929-v1:0",
  azure: null,
  openrouter: "openai/gpt-6-luna",
  compatible: null
};

export type AiCapability = "structured" | "images" | "tools";

/**
 * `smart` and `fast` are the company's two model choices. `instance` features
 * serve Carbon itself, so they always use the server's key and never show in
 * the AI settings.
 */
export type AiSlot = "smart" | "fast" | "instance";

type AiFeatureDefinition = {
  label: string;
  slot: AiSlot;
  needs: readonly AiCapability[];
  /** The plan feature that gates the instance key. A company key skips it. */
  gate: "AI_AGENT" | null;
};

export const AI_FEATURES = {
  agentChat: {
    label: "Assistant chat",
    slot: "smart",
    needs: ["tools"],
    gate: "AI_AGENT"
  },
  agentTitle: {
    label: "Thread titles",
    slot: "fast",
    needs: [],
    gate: "AI_AGENT"
  },
  documentExtraction: {
    label: "Document extraction",
    slot: "smart",
    needs: ["structured"],
    gate: null
  },
  inspectionBalloon: {
    label: "Balloon reading",
    slot: "smart",
    needs: ["structured", "images"],
    gate: null
  },
  quoteLineFromFile: {
    label: "Quote lines from files",
    slot: "fast",
    needs: ["structured"],
    gate: null
  },
  importColumnMapping: {
    label: "CSV column matching",
    slot: "fast",
    needs: ["structured"],
    gate: null
  },
  accountMapping: {
    label: "Account mapping",
    slot: "smart",
    needs: ["structured"],
    gate: null
  },
  materialLookup: {
    label: "Paperless Parts materials",
    slot: "smart",
    needs: ["structured"],
    gate: null
  },
  leadClassification: {
    label: "Onboarding lead type",
    slot: "instance",
    needs: ["structured"],
    gate: null
  }
} as const satisfies Record<string, AiFeatureDefinition>;

export type AiFeature = keyof typeof AI_FEATURES;

export const ALL_AI_FEATURES = Object.keys(AI_FEATURES) as AiFeature[];

/** A feature the AI settings show: every feature but the instance ones. */
export type ConfigurableAiFeature = {
  [F in AiFeature]: (typeof AI_FEATURES)[F]["slot"] extends "instance"
    ? never
    : F;
}[AiFeature];

const isConfigurable = (feature: AiFeature): feature is ConfigurableAiFeature =>
  AI_FEATURES[feature].slot !== "instance";

/** The features the AI settings show, in the order they show them. */
export const CONFIGURABLE_AI_FEATURES = ALL_AI_FEATURES.filter(isConfigurable);

export type ModelRef = { provider: AiProviderId; model: string };

export function isAiProviderId(value: string): value is AiProviderId {
  return (AI_PROVIDERS as readonly string[]).includes(value);
}

/**
 * "anthropic:claude-sonnet-5-6" → { provider, model }. Splits on the first
 * colon only, so "compatible:llama3.3:70b" keeps its tag. A value whose prefix
 * is not a provider is a bare model id, which takes `fallbackProvider`.
 */
export function parseModelRef(
  value: string | null | undefined,
  fallbackProvider?: AiProviderId
): ModelRef | null {
  const trimmed = value?.trim() ?? "";
  if (!trimmed) return null;

  const colon = trimmed.indexOf(":");
  if (colon > 0) {
    const prefix = trimmed.slice(0, colon);
    if (isAiProviderId(prefix)) {
      const model = trimmed.slice(colon + 1).trim();
      return model ? { provider: prefix, model } : null;
    }
  }

  return fallbackProvider
    ? { provider: fallbackProvider, model: trimmed }
    : null;
}

export function formatModelRef(ref: ModelRef): string {
  return `${ref.provider}:${ref.model}`;
}

/**
 * The settings keys the descriptor builds per feature, shared with the hook
 * that reads them. Flat keys: the secret helpers read a dot as a path.
 */
export const featureEnabledKey = (feature: AiFeature) =>
  `${feature}Enabled` as const;
export const featureModelKey = (feature: AiFeature) =>
  `${feature}Model` as const;

/** The setting keys of the model fields: the slots, then one pin per feature. */
export const AI_MODEL_FIELDS = [
  "smartModel",
  "fastModel",
  ...CONFIGURABLE_AI_FEATURES.map(featureModelKey)
];

/** False only when the stored metadata switches the feature off. Missing means on. */
export function isAiFeatureEnabled(
  metadata: Record<string, unknown> | null | undefined,
  feature: AiFeature
): boolean {
  const value = metadata?.[featureEnabledKey(feature)];
  return value !== false && value !== "false";
}

/** What the app shell knows of a company's AI settings. Holds no secret. */
export type AiShellState = {
  /** The features the company switched off. */
  off: AiFeature[];
  /** A provider of the company's own is switched on: plan gates do not apply. */
  ownProvider: boolean;
};

/**
 * Built on the server from the full AI integration row, so a user who cannot
 * read the integration's settings still sees which entry points to hide.
 */
export function aiShellState(
  integration: { active: boolean; metadata: unknown } | null | undefined
): AiShellState {
  if (!integration?.active) return { off: [], ownProvider: false };
  const metadata = (integration.metadata ?? {}) as Record<string, unknown>;
  return {
    off: CONFIGURABLE_AI_FEATURES.filter(
      (feature) => !isAiFeatureEnabled(metadata, feature)
    ),
    ownProvider: AI_PROVIDERS.some((provider) => {
      const value = metadata[`${provider}Enabled`];
      return value === true || value === "true";
    })
  };
}
