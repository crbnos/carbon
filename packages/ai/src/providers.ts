// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { getLogger } from "@carbon/logger";
import type { AnyTextAdapter } from "@tanstack/ai";
import { ANTHROPIC_MODELS, createAnthropicChat } from "@tanstack/ai-anthropic";
import {
  BEDROCK_CONVERSE_MODELS,
  BedrockConverseTextAdapter,
  type BedrockConverseModels
} from "@tanstack/ai-bedrock";
import { createGeminiChat, GEMINI_MODELS } from "@tanstack/ai-gemini";
import {
  createAzureOpenaiText,
  createOpenaiChat,
  OPENAI_CHAT_MODELS
} from "@tanstack/ai-openai";
import { openaiCompatibleText } from "@tanstack/ai-openai/compatible";
import { createOpenRouterText } from "@tanstack/ai-openrouter";
import { OPENROUTER_CHAT_MODELS } from "@tanstack/ai-openrouter/model-meta";
import type { AiCapability, AiProviderId } from "./features";

export type ProviderCredentials =
  | { provider: "openai"; apiKey: string }
  | { provider: "anthropic"; apiKey: string }
  | { provider: "gemini"; apiKey: string }
  | { provider: "bedrock"; apiKey: string; region: string }
  | { provider: "azure"; apiKey: string; resourceName: string }
  | { provider: "openrouter"; apiKey: string }
  | {
      provider: "compatible";
      baseURL: string;
      apiKey?: string;
      supportsImages: boolean;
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

/** The model ids each adapter knows, for the pickers when a live list fails. */
const BUILT_IN_MODELS: Record<AiProviderId, readonly string[]> = {
  openai: OPENAI_CHAT_MODELS,
  anthropic: ANTHROPIC_MODELS,
  gemini: GEMINI_MODELS,
  bedrock: BEDROCK_CONVERSE_MODELS,
  azure: [],
  openrouter: OPENROUTER_CHAT_MODELS,
  compatible: []
};

/**
 * Bedrock's Converse adapter, loading the AWS client with a static import. The
 * adapter's own import names the package in a variable, which neither the
 * server build nor a deployment's file trace follows, so the client would be
 * missing at runtime.
 */
class BundledBedrockConverse extends BedrockConverseTextAdapter<BedrockConverseModels> {
  protected override importBedrockRuntime() {
    return import("@aws-sdk/client-bedrock-runtime");
  }
}

const isBedrockConverseModel = (
  model: string
): model is BedrockConverseModels =>
  (BEDROCK_CONVERSE_MODELS as readonly string[]).includes(model);

/**
 * Builds the TanStack adapter for one model. Makes no network call. Throws
 * when the adapter refuses the model: the Bedrock adapter knows a fixed list.
 */
export function createAdapter(
  model: string,
  creds: ProviderCredentials
): AnyTextAdapter {
  // Company model ids are plain strings, and each factory types `model` as its
  // known list. The healthcheck proves the model exists.
  switch (creds.provider) {
    case "openai":
      return createOpenaiChat(
        model as Parameters<typeof createOpenaiChat>[0],
        creds.apiKey
      );
    case "anthropic":
      return createAnthropicChat(
        model as Parameters<typeof createAnthropicChat>[0],
        creds.apiKey
      );
    case "gemini":
      return createGeminiChat(
        model as Parameters<typeof createGeminiChat>[0],
        creds.apiKey
      );
    case "bedrock":
      // Claude on Bedrock is served by Converse only; its list is fixed.
      if (!isBedrockConverseModel(model)) {
        throw new Error(
          `Model "${model}" is not available on the Bedrock Converse API.`
        );
      }
      return new BundledBedrockConverse(
        { apiKey: creds.apiKey, region: creds.region },
        model
      );
    case "azure":
      return createAzureOpenaiText(model, creds.apiKey, {
        resourceName: creds.resourceName
      });
    case "openrouter":
      return createOpenRouterText(
        model as Parameters<typeof createOpenRouterText>[0],
        creds.apiKey
      );
    case "compatible":
      return openaiCompatibleText(model, {
        baseURL: creds.baseURL,
        // Ollama and LM Studio take any key; the OpenAI client needs one.
        apiKey: creds.apiKey || "none"
      });
  }
}

/**
 * What the model can do, or `null` when its adapter refuses it. Structured
 * output and tools are assumed: every chat adapter supports both. Image input
 * comes from the adapter's model metadata. A model the metadata does not list
 * gets every capability, so the call itself reports a real failure.
 */
export function providerCapabilities(
  model: string,
  creds: ProviderCredentials
): Set<AiCapability> | null {
  const capabilities = new Set<AiCapability>(["structured", "tools"]);

  if (creds.provider === "compatible") {
    if (creds.supportsImages) capabilities.add("images");
    return capabilities;
  }

  let adapter: AnyTextAdapter;
  try {
    adapter = createAdapter(model, creds);
  } catch {
    return null;
  }

  const input = adapter.inputModalities;
  if (!input || input.includes("image")) capabilities.add("images");
  return capabilities;
}

export function builtInModels(provider: AiProviderId): string[] {
  return [...BUILT_IN_MODELS[provider]].sort();
}

// OpenAI's /models lists every model, including ones chat() cannot call.
const OPENAI_NON_CHAT =
  /embedding|tts|whisper|dall-e|moderation|transcribe|realtime|image|audio|sora|search|codex/;

async function fetchJson(
  url: string,
  headers: Record<string, string>,
  signal: AbortSignal
): Promise<unknown> {
  const response = await fetch(url, { headers, signal });
  if (!response.ok) {
    // A compatible server's URL can carry a key in its query or user info,
    // and this message is logged.
    const { origin, pathname } = new URL(url);
    throw new Error(`${response.status} ${origin}${pathname}`);
  }
  return response.json();
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

function entries(body: unknown, key: "data" | "models") {
  const list = isRecord(body) ? body[key] : undefined;
  if (!Array.isArray(list)) throw new Error("Unexpected model list");
  return list.filter(isRecord);
}

function ids(body: unknown, key: "data" | "models", field: "id" | "name") {
  return entries(body, key)
    .map((entry) => entry[field])
    .filter((id): id is string => typeof id === "string");
}

async function fetchProviderModels(
  creds: ProviderCredentials,
  signal: AbortSignal
): Promise<string[] | null> {
  switch (creds.provider) {
    case "openai": {
      const body = await fetchJson(
        "https://api.openai.com/v1/models",
        { Authorization: `Bearer ${creds.apiKey}` },
        signal
      );
      return ids(body, "data", "id").filter((id) => !OPENAI_NON_CHAT.test(id));
    }
    case "compatible": {
      const base = creds.baseURL.replace(/\/+$/, "");
      const headers: Record<string, string> = creds.apiKey
        ? { Authorization: `Bearer ${creds.apiKey}` }
        : {};
      return ids(
        await fetchJson(`${base}/models`, headers, signal),
        "data",
        "id"
      );
    }
    case "openrouter":
      return ids(
        await fetchJson("https://openrouter.ai/api/v1/models", {}, signal),
        "data",
        "id"
      );
    case "anthropic":
      return ids(
        await fetchJson(
          "https://api.anthropic.com/v1/models?limit=1000",
          { "x-api-key": creds.apiKey, "anthropic-version": "2023-06-01" },
          signal
        ),
        "data",
        "id"
      );
    case "gemini": {
      const body = await fetchJson(
        "https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000",
        { "x-goog-api-key": creds.apiKey },
        signal
      );
      return entries(body, "models")
        .filter(({ supportedGenerationMethods: methods }) =>
          Array.isArray(methods) ? methods.includes("generateContent") : true
        )
        .map(({ name }) => name)
        .filter((name): name is string => typeof name === "string")
        .map((name) => name.replace(/^models\//, ""));
    }
    case "bedrock":
    case "azure":
      // Bedrock's adapter accepts its own list only. Azure models are named
      // deployments, which the picker takes as typed text.
      return null;
  }
}

/**
 * The models a provider offers, for the settings pickers. Asks the provider's
 * models endpoint, and falls back to the adapter's built-in list when that
 * fails. Sorted. Never throws.
 */
export async function listProviderModels(
  creds: ProviderCredentials,
  signal: AbortSignal
): Promise<string[]> {
  try {
    const live = await fetchProviderModels(creds, signal);
    if (live && live.length > 0) return [...new Set(live)].sort();
  } catch (error) {
    getLogger("ai", "models").warning(
      "Model list from {provider} failed, using the built-in list: {error}",
      { provider: creds.provider, error }
    );
  }
  return builtInModels(creds.provider);
}
