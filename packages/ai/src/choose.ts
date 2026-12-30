// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Client-safe, like ./features: the AI settings drawer runs it to show which
// model each feature will use. It must never import `@tanstack/*` or
// `@carbon/env`.

import {
  AI_FEATURES,
  AI_PROVIDER_LABELS,
  AI_PROVIDERS,
  type AiFeature,
  type AiProviderId,
  type AiSlot,
  type ModelRef,
  PROVIDER_DEFAULT_MODELS
} from "./features";
import type { ProviderCredentials } from "./providers";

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

export type Choice =
  | { kind: "model"; ref: ModelRef; keySource: KeySource }
  | AiOff;

export type ChooseInputs = {
  company: CompanyAiConfig | null;
  /** The model of the server's key, or null when the server has no key. */
  instanceModel: ModelRef | null;
  /**
   * A controlled (ITAR) environment: a company feature never falls back to
   * the instance key. An instance feature (`slot: "instance"`) still uses it.
   */
  controlled: boolean;
  gates: AiGates;
};

export const off = (reason: string): AiOff => ({ kind: "off", reason });

/** The company setting each slot reads. A new slot fails to compile here. */
const SLOT_SETTING = {
  smart: "smart",
  fast: "fast"
} as const satisfies Record<Exclude<AiSlot, "instance">, keyof CompanyAiConfig>;

/**
 * The default model of the first provider, in `AI_PROVIDERS` order, that the
 * company set up and that has a default. Azure and a compatible server have
 * none.
 */
export function firstProviderDefault(
  company: CompanyAiConfig
): ModelRef | null {
  for (const provider of AI_PROVIDERS) {
    const model = PROVIDER_DEFAULT_MODELS[provider];
    if (company.providers[provider] && model) return { provider, model };
  }
  return null;
}

/**
 * Which model serves a feature, or why it is off, from the settings alone.
 * The order: the company's switch, its pin, its slot, its first provider's
 * default, then the instance key. `resolveModel` adds the credentials and
 * checks that the model can do what the feature needs.
 */
export function chooseModel(
  feature: AiFeature,
  { company, instanceModel, controlled, gates }: ChooseInputs
): Choice {
  if (company?.off.has(feature)) return off("Turned off in AI settings");

  const { slot, gate } = AI_FEATURES[feature];

  if (slot !== "instance" && company) {
    const ref =
      company.pins[feature] ??
      company[SLOT_SETTING[slot]] ??
      firstProviderDefault(company);
    if (ref) {
      if (!company.providers[ref.provider]) {
        return off(
          `${AI_PROVIDER_LABELS[ref.provider]} is not set up in AI settings`
        );
      }
      return { kind: "model", ref, keySource: "company" };
    }
  }

  if (slot !== "instance" && (company?.ownProvidersOnly || controlled)) {
    return off("No model set up for this feature");
  }

  // The plan gate applies to the instance key only: a company that pays its
  // own provider uses every feature on every plan.
  if (gate && !gates[gate]) return off("Not included in your plan");

  if (!instanceModel) return off("AI is not set up");

  return { kind: "model", ref: instanceModel, keySource: "instance" };
}
