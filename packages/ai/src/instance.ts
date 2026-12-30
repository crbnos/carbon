// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { getEnv } from "@carbon/env";
import { getLogger } from "@carbon/logger";
import {
  type AiProviderId,
  type ModelRef,
  PROVIDER_DEFAULT_MODELS,
  parseModelRef
} from "./features";
import type { ProviderCredentials } from "./providers";

/** The server's own key: one OpenAI-protocol provider and one model. */
export type InstanceAiConfig = {
  creds: ProviderCredentials;
  model: ModelRef;
} | null;

type InstanceEnv = {
  AI_API_KEY?: string;
  AI_BASE_URL?: string;
  AI_MODEL?: string;
};

/**
 * `AI_BASE_URL` set: an OpenAI-compatible server. Else `AI_API_KEY` set:
 * OpenAI. Else no instance key. `AI_MODEL` names the model every feature uses
 * on this key, and defaults to the provider's default model.
 */
export function readInstanceAiConfig(env: InstanceEnv): InstanceAiConfig {
  const apiKey = env.AI_API_KEY?.trim() || undefined;
  const baseURL = env.AI_BASE_URL?.trim() || undefined;

  let creds: ProviderCredentials;
  if (baseURL) {
    creds = { provider: "compatible", baseURL, apiKey, supportsImages: true };
  } else if (apiKey) {
    creds = { provider: "openai", apiKey };
  } else {
    return null;
  }

  const provider: AiProviderId = creds.provider;
  const defaultModel = PROVIDER_DEFAULT_MODELS[provider];
  const model =
    parseModelRef(env.AI_MODEL, provider) ??
    (defaultModel ? { provider, model: defaultModel } : null);

  if (!model) {
    getLogger("ai", "instance").warning(
      "AI_BASE_URL is set but AI_MODEL is not, so the server has no AI model"
    );
    return null;
  }
  if (model.provider !== provider) {
    getLogger("ai", "instance").warning(
      "AI_MODEL names {named}, but the server's key is for {provider}, so the server has no AI model",
      { named: model.provider, provider }
    );
    return null;
  }

  return { creds, model };
}

let memo: { value: InstanceAiConfig } | null = null;

/** The instance key from env, read once per process. */
export function instanceAiConfig(): InstanceAiConfig {
  memo ??= {
    value: readInstanceAiConfig({
      AI_API_KEY: getEnv("AI_API_KEY"),
      AI_BASE_URL: getEnv("AI_BASE_URL"),
      AI_MODEL: getEnv("AI_MODEL")
    })
  };
  return memo.value;
}
