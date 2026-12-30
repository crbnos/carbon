// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { createHash } from "node:crypto";
import {
  type Ai,
  AI_MODEL_FIELDS,
  AI_PROVIDER_LABELS,
  AI_PROVIDERS,
  type CompanyAiConfig,
  createAi,
  formatModelRef,
  instanceAiConfig,
  listProviderModels,
  type ModelRef,
  type ProviderCredentials,
  parseModelRef
} from "@carbon/ai";
import type { Database } from "@carbon/database";
import { CONTROLLED_ENVIRONMENT } from "@carbon/env";
import { redis } from "@carbon/kv";
import { getLogger } from "@carbon/logger";
import type { SupabaseClient } from "@supabase/supabase-js";
import { resolveIntegrationSecrets } from "../integrations/secrets";
import { companyHasFeature } from "../plan.server";
import type { AiSettingsContext } from "./preview";
import { parseAiSettings } from "./settings";

const logger = getLogger("ee", "ai");

const MODEL_LIST_TTL_SECONDS = 60 * 60;
const MODEL_LIST_TIMEOUT_MS = 3000;

// When a company's choice cannot be read, its features are off: they never
// fall back to the server's key behind the company's back. A new object per
// call: no company shares another's `off` set.
const unreadable = (): CompanyAiConfig => ({
  providers: {},
  smart: null,
  fast: null,
  pins: {},
  off: new Set(),
  ownProvidersOnly: true
});

/**
 * The company's AI integration metadata with its Vault keys filled in, or
 * `null` when it is not installed.
 */
async function readAiMetadata(
  serviceClient: SupabaseClient<Database>,
  companyId: string
): Promise<Record<string, unknown> | null> {
  const { data, error } = await serviceClient
    .from("companyIntegration")
    .select("metadata, secretRef, active")
    .eq("companyId", companyId)
    .eq("id", "ai")
    .maybeSingle();
  if (error) throw error;
  if (!data?.active) return null;

  return (await resolveIntegrationSecrets(
    serviceClient,
    companyId,
    "ai",
    data.metadata,
    data.secretRef
  )) as Record<string, unknown>;
}

/**
 * The AI entry point for a company: its own providers from the AI
 * integration, then this server's key. Requires a SERVICE-ROLE client.
 */
export async function getAi(
  serviceClient: SupabaseClient<Database>,
  companyId: string
): Promise<Ai> {
  const [company, agent] = await Promise.all([
    readAiMetadata(serviceClient, companyId).then(
      (metadata) => (metadata ? parseAiSettings(metadata) : null),
      (error) => {
        logger.error("Could not read the AI integration", { companyId, error });
        return unreadable();
      }
    ),
    companyHasFeature(companyId, { feature: "AI_AGENT" })
  ]);

  return createAi({
    companyId,
    company,
    instance: instanceAiConfig(),
    controlled: CONTROLLED_ENVIRONMENT,
    gates: { AI_AGENT: agent }
  });
}

/**
 * One provider's models, cached for an hour per account: a changed key or base
 * URL lists its own account's models at once. A cache that fails is skipped.
 */
async function providerModels(
  companyId: string,
  creds: ProviderCredentials
): Promise<string[]> {
  const account = createHash("sha256")
    .update(JSON.stringify(creds))
    .digest("hex")
    .slice(0, 16);
  const key = `ai-models:${companyId}:${creds.provider}:${account}`;

  const cached = await redis.get(key).catch((error: unknown) => {
    logger.warning("Could not read the cached AI model list", {
      companyId,
      provider: creds.provider,
      error
    });
    return null;
  });
  const parsed: unknown = cached ? JSON.parse(cached) : null;
  if (
    Array.isArray(parsed) &&
    parsed.every((model) => typeof model === "string")
  ) {
    return parsed;
  }

  const models = await listProviderModels(
    creds,
    AbortSignal.timeout(MODEL_LIST_TIMEOUT_MS)
  );
  if (models.length > 0) {
    await redis
      .set(key, JSON.stringify(models), "EX", MODEL_LIST_TTL_SECONDS)
      .catch((error: unknown) => {
        logger.warning("Could not cache the AI model list", {
          companyId,
          provider: creds.provider,
          error
        });
      });
  }
  return models;
}

/** A model in the drawer's pickers: `provider:model`, shown as the model. */
export type AiModelOption = { value: string; label: string; helper: string };

/**
 * What the AI settings drawer shows besides the saved form: the model
 * choices, and what its live preview needs. Reads the integration once. No
 * secret leaves: `savedKeys` names the providers that have a key.
 */
export async function getAiSettingsDrawer(
  serviceClient: SupabaseClient<Database>,
  companyId: string
): Promise<{
  models: AiModelOption[];
  context: AiSettingsContext;
}> {
  const [metadata, agent] = await Promise.all([
    readAiMetadata(serviceClient, companyId),
    companyHasFeature(companyId, { feature: "AI_AGENT" })
  ]);
  const savedKeys = metadata
    ? AI_PROVIDERS.filter((provider) => {
        const key = metadata[`${provider}ApiKey`];
        return typeof key === "string" && key.trim() !== "";
      })
    : [];

  return {
    models: metadata ? await listModelOptions(companyId, metadata) : [],
    context: {
      savedKeys,
      instanceModel: instanceAiConfig()?.model ?? null,
      controlled: CONTROLLED_ENVIRONMENT,
      gates: { AI_AGENT: agent }
    }
  };
}

/**
 * The model choices of the settings drawer: every model of each connected
 * provider, as `provider:model`. Each provider's list is cached for an hour.
 * The values already saved stay in the list, so a model a provider stopped
 * listing still shows.
 */
async function listModelOptions(
  companyId: string,
  metadata: Record<string, unknown>
): Promise<AiModelOption[]> {
  const { providers } = parseAiSettings(metadata);
  const lists = await Promise.all(
    Object.values(providers).map(async (creds) => ({
      provider: creds.provider,
      models: await providerModels(companyId, creds)
    }))
  );

  const refs = new Map<string, ModelRef>();
  for (const { provider, models } of lists) {
    for (const model of models) {
      refs.set(formatModelRef({ provider, model }), { provider, model });
    }
  }
  for (const field of AI_MODEL_FIELDS) {
    const saved = parseModelRef(String(metadata[field] ?? ""));
    if (saved) refs.set(formatModelRef(saved), saved);
  }

  // The model alone reads in a narrow field; the list names its provider.
  return [...refs].map(([value, ref]) => ({
    value,
    label: ref.model,
    helper: AI_PROVIDER_LABELS[ref.provider]
  }));
}
