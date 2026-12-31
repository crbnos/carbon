// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  type AiOff,
  type AiGates,
  type CompanyAiConfig,
  chooseModel,
  type KeySource,
  off
} from "./choose";
import {
  AI_FEATURES,
  type AiCapability,
  type AiFeature,
  type ModelRef
} from "./features";
import type { InstanceAiConfig } from "./instance";
import { type ProviderCredentials, providerCapabilities } from "./providers";

export type { AiGates, AiOff, CompanyAiConfig, KeySource } from "./choose";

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

/**
 * Which model serves a feature, or why the feature is off: `chooseModel`'s
 * choice, with its credentials, if the model can do what the feature needs.
 * Pure apart from building the adapter to read its metadata.
 */
export function resolveModel(
  feature: AiFeature,
  { company, instance, controlled, gates }: ResolveInputs
): Resolution {
  const choice = chooseModel(feature, {
    company,
    instanceModel: instance?.model ?? null,
    controlled,
    gates
  });
  if (choice.kind === "off") return choice;

  const { ref, keySource } = choice;
  // chooseModel picks only a provider the company set up, and the instance
  // only when it exists; this narrows the types.
  const creds =
    keySource === "company"
      ? company?.providers[ref.provider]
      : instance?.creds;
  if (!creds) return off("AI is not set up");

  const capabilities = providerCapabilities(ref.model, creds);
  if (!capabilities) {
    return off(`${ref.model} is not available on ${ref.provider}`);
  }
  for (const need of AI_FEATURES[feature].needs) {
    if (!capabilities.has(need)) {
      return off(`${ref.model} cannot ${CAPABILITY_VERB[need]}`);
    }
  }
  return { kind: "model", ref, creds, keySource };
}
