// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  AI_FEATURES,
  AI_PROVIDER_LABELS,
  AI_PROVIDERS,
  type AiCapability,
  type AiFeature,
  type AiProviderId,
  type AiSlot,
  type ModelRef
} from "./features";
import type { InstanceAiConfig } from "./instance";
import {
  PROVIDER_DEFAULT_MODELS,
  type ProviderCredentials,
  providerCapabilities
} from "./providers";

/** A company's AI integration, read from its metadata and Vault secrets. */
export type CompanyAiConfig = {
  /** Only the providers whose switch is on and whose credentials are set. */
  providers: Partial<Record<AiProviderId, ProviderCredentials>>;
  smart: ModelRef | null;
  fast: ModelRef | null;
  pins: Partial<Record<AiFeature, ModelRef>>;
  off: Set<AiFeature>;
  ownProvidersOnly: boolean;
};

export type AiGates = { AI_AGENT: boolean };

export type KeySource = "company" | "instance";

export type AiOff = { kind: "off"; reason: string };

export type Resolution =
  | {
      kind: "model";
      ref: ModelRef;
      creds: ProviderCredentials;
      keySource: KeySource;
    }
  | AiOff;

export type ResolveInputs = {
  company: CompanyAiConfig | null;
  instance: InstanceAiConfig;
  /**
   * A controlled (ITAR) environment: a company feature never falls back to
   * the instance key. An instance feature (`slot: "instance"`) still uses it.
   */
  controlled: boolean;
  gates: AiGates;
};

const CAPABILITY_VERB: Record<AiCapability, string> = {
  images: "read images",
  tools: "use tools",
  structured: "return structured output"
};

const off = (reason: string): AiOff => ({ kind: "off", reason });

/** The company setting each slot reads. A new slot fails to compile here. */
const SLOT_SETTING = {
  smart: "smart",
  fast: "fast"
} as const satisfies Record<Exclude<AiSlot, "instance">, keyof CompanyAiConfig>;

function companyModel(
  feature: AiFeature,
  slot: Exclude<AiSlot, "instance">,
  company: CompanyAiConfig
): ModelRef | null {
  const chosen = company.pins[feature] ?? company[SLOT_SETTING[slot]];
  if (chosen) return chosen;

  for (const provider of AI_PROVIDERS) {
    const model = PROVIDER_DEFAULT_MODELS[provider];
    if (company.providers[provider] && model) return { provider, model };
  }
  return null;
}

function pick(
  feature: AiFeature,
  { company, instance, controlled, gates }: ResolveInputs
): Resolution {
  if (company?.off.has(feature)) return off("Turned off in AI settings");

  const { slot, gate } = AI_FEATURES[feature];

  if (slot !== "instance" && company) {
    const ref = companyModel(feature, slot, company);
    if (ref) {
      const creds = company.providers[ref.provider];
      if (!creds) {
        return off(
          `${AI_PROVIDER_LABELS[ref.provider]} is not set up in AI settings`
        );
      }
      return { kind: "model", ref, creds, keySource: "company" };
    }
  }

  if (slot !== "instance" && (company?.ownProvidersOnly || controlled)) {
    return off("No model set up for this feature");
  }

  // The plan gate applies to the instance key only: a company that pays its
  // own provider uses every feature on every plan.
  if (gate && !gates[gate]) return off("Not included in your plan");

  if (!instance) return off("AI is not set up");

  return {
    kind: "model",
    ref: instance.model,
    creds: instance.creds,
    keySource: "instance"
  };
}

/**
 * Which model serves a feature, or why the feature is off. The order: the
 * company's switch, its pin, its slot, its first provider's default, then the
 * instance key. Pure apart from building the adapter to read its metadata.
 */
export function resolveModel(
  feature: AiFeature,
  inputs: ResolveInputs
): Resolution {
  const resolution = pick(feature, inputs);
  if (resolution.kind === "off") return resolution;

  const { ref, creds } = resolution;
  const capabilities = providerCapabilities(ref.model, creds);
  if (!capabilities) {
    return off(`${ref.model} is not available on ${ref.provider}`);
  }
  for (const need of AI_FEATURES[feature].needs) {
    if (!capabilities.has(need)) {
      return off(`${ref.model} cannot ${CAPABILITY_VERB[need]}`);
    }
  }
  return resolution;
}
