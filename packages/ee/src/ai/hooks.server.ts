// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import {
  AI_FEATURES,
  AI_PROVIDER_LABELS,
  type AiFeature,
  type CompanyAiConfig,
  CONFIGURABLE_AI_FEATURES,
  createAi,
  formatModelRef,
  type ModelRef,
  resolveModel
} from "@carbon/ai";
import { getLogger } from "@carbon/logger";
import { z } from "zod";
import type { IntegrationHealthcheckResult } from "../types";
import { parseAiSettings, providersMissingKeys } from "./settings";

const logger = getLogger("ee", "ai");

const PROBE_TIMEOUT_MS = 20_000;
const probe = z.object({ ok: z.boolean() });

type Probe = { feature: AiFeature; ref: ModelRef };

// The company's own providers only: its health does not cover the server's key.
const ownOnly = (company: CompanyAiConfig) => ({
  company: { ...company, ownProvidersOnly: true },
  instance: null,
  controlled: true,
  gates: { AI_AGENT: true }
});

/**
 * What the healthcheck must call: one feature per distinct model the settings
 * name, skipping features switched off. Answers the result itself when no call
 * is needed: a provider with no key, a feature its model cannot serve, or no
 * provider of the company's own (it then uses the server's key).
 */
export function planAiHealthcheck(
  metadata: Record<string, unknown>
): IntegrationHealthcheckResult | { probes: Probe[] } {
  const [missing] = providersMissingKeys(metadata);
  if (missing) {
    return { healthy: false, reason: `${missing} is on but has no API key` };
  }

  const company = parseAiSettings(metadata);
  if (Object.keys(company.providers).length === 0) return { healthy: true };

  const probes = new Map<string, Probe>();
  for (const feature of CONFIGURABLE_AI_FEATURES) {
    if (company.off.has(feature)) continue;
    const resolved = resolveModel(feature, ownOnly(company));
    if (resolved.kind === "off") {
      return {
        healthy: false,
        reason: `${AI_FEATURES[feature].label}: ${resolved.reason}`
      };
    }
    const key = formatModelRef(resolved.ref);
    if (!probes.has(key)) probes.set(key, { feature, ref: resolved.ref });
  }
  return { probes: [...probes.values()] };
}

/** `metadata` arrives with the Vault keys filled in. Never throws. */
export async function aiHealthcheck(
  companyId: string,
  metadata: Record<string, unknown>
): Promise<IntegrationHealthcheckResult> {
  try {
    const plan = planAiHealthcheck(metadata);
    if (!("probes" in plan)) return plan;

    const ai = createAi({
      companyId,
      ...ownOnly(parseAiSettings(metadata))
    });
    const failures = await Promise.all(
      plan.probes.map(async ({ feature, ref }) => {
        const { error } = await ai.structured(feature, {
          schema: probe,
          prompt: 'Reply with {"ok": true}.',
          timeoutMs: PROBE_TIMEOUT_MS
        });
        if (!error) return null;
        const message = error.kind === "off" ? error.reason : error.message;
        return `${AI_PROVIDER_LABELS[ref.provider]} ${ref.model}: ${message}`;
      })
    );
    const failure = failures.find((reason) => reason !== null);
    return failure ? { healthy: false, reason: failure } : { healthy: true };
  } catch (error) {
    logger.error("AI integration healthcheck failed", { companyId, error });
    return {
      healthy: false,
      reason: error instanceof Error ? error.message : String(error)
    };
  }
}
