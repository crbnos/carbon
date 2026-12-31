// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { getLogger } from "@carbon/logger";
import {
  type AnyTextAdapter,
  type ChatMiddleware,
  type ContentPart,
  chat,
  type StandardSchemaV1
} from "@tanstack/ai";
import type { AiFeature, ModelRef } from "./features";
import { type InstanceAiConfig, instanceAiConfig } from "./instance";
import { createAdapter } from "./providers";
import {
  type AiGates,
  type AiOff,
  type CompanyAiConfig,
  type KeySource,
  resolveModel
} from "./resolve";
import { aiMiddleware } from "./telemetry";

/** `cause` is what the provider or the SDK threw, for a caller to rethrow. */
export type AiCallError = { kind: "error"; message: string; cause: unknown };

export type AiResult<T> =
  | { data: T; error: null }
  | { data: null; error: AiOff | AiCallError };

/** A model ready for `chat()`, for a caller that streams or runs tools. */
export type ResolvedModel = {
  kind: "model";
  ref: ModelRef;
  keySource: KeySource;
  adapter: AnyTextAdapter;
  middleware: ChatMiddleware[];
  threadId: string;
};

export type AiImage = {
  /** The raw bytes, or a base64 string. */
  data: Uint8Array | string;
  mediaType: string;
};

type CallArgs = {
  prompt: string;
  system?: string;
  /** The record the call serves, for example the extraction id. Default: a UUID. */
  threadId?: string;
  /** Aborts the call after this long. Default: no limit beyond the SDK's. */
  timeoutMs?: number;
};

export type Ai = {
  model(feature: AiFeature, threadId?: string): ResolvedModel | AiOff;
  structured<S extends StandardSchemaV1>(
    feature: AiFeature,
    args: CallArgs & { schema: S; images?: AiImage[] }
  ): Promise<AiResult<StandardSchemaV1.InferOutput<S>>>;
  text(feature: AiFeature, args: CallArgs): Promise<AiResult<string>>;
};

export type CreateAiArgs = {
  companyId: string | null;
  company: CompanyAiConfig | null;
  instance: InstanceAiConfig;
  controlled: boolean;
  gates: AiGates;
};

function toBase64(data: Uint8Array | string): string {
  return typeof data === "string" ? data : Buffer.from(data).toString("base64");
}

function userContent(prompt: string, images: AiImage[] = []): ContentPart[] {
  return [
    { type: "text", content: prompt },
    ...images.map((image): ContentPart => ({
      type: "image",
      source: {
        type: "data",
        value: toBase64(image.data),
        mimeType: image.mediaType
      }
    }))
  ];
}

function abortAfter(timeoutMs: number | undefined) {
  if (!timeoutMs) return undefined;
  const controller = new AbortController();
  AbortSignal.timeout(timeoutMs).addEventListener("abort", () =>
    controller.abort(new Error(`AI call timed out after ${timeoutMs} ms`))
  );
  return controller;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * The AI entry point for one company, or for none (`companyId: null`).
 * `structured` and `text` never throw: a call site keeps its fallback.
 */
export function createAi({ companyId, ...inputs }: CreateAiArgs): Ai {
  function model(feature: AiFeature, threadId?: string) {
    const resolution = resolveModel(feature, inputs);
    if (resolution.kind === "off") return resolution;

    const { ref, creds, keySource } = resolution;
    const id = threadId ?? crypto.randomUUID();
    let adapter: AnyTextAdapter;
    try {
      adapter = createAdapter(ref.model, creds);
    } catch (error) {
      return { kind: "off" as const, reason: errorMessage(error) };
    }
    return {
      kind: "model" as const,
      ref,
      keySource,
      adapter,
      middleware: aiMiddleware({
        feature,
        ref,
        keySource,
        companyId,
        threadId: id
      }),
      threadId: id
    };
  }

  async function run<T>(
    feature: AiFeature,
    args: CallArgs,
    call: (
      resolved: ResolvedModel,
      abortController?: AbortController
    ) => Promise<T>
  ): Promise<AiResult<T>> {
    const resolved = model(feature, args.threadId);
    if (resolved.kind === "off") return { data: null, error: resolved };

    const abortController = abortAfter(args.timeoutMs);
    // TanStack ends a cancelled run without an error: `text` resolves with the
    // text it had, `structured` fails with "produced no result". The timeout
    // is the failure either way.
    const timedOut = () =>
      abortController?.signal.aborted ? abortController.signal.reason : null;
    try {
      const data = await call(resolved, abortController);
      const timeout = timedOut();
      if (timeout) throw timeout;
      return { data, error: null };
    } catch (caught) {
      const error = timedOut() ?? caught;
      const message = errorMessage(error);
      getLogger("ai", feature).error(
        "AI call failed on {provider}:{model}: {message}",
        {
          provider: resolved.ref.provider,
          model: resolved.ref.model,
          keySource: resolved.keySource,
          companyId,
          threadId: resolved.threadId,
          message,
          error
        }
      );
      return { data: null, error: { kind: "error", message, cause: error } };
    }
  }

  return {
    model,

    structured(feature, { schema, images, ...args }) {
      return run(feature, args, (resolved, abortController) =>
        chat({
          adapter: resolved.adapter,
          middleware: resolved.middleware,
          threadId: resolved.threadId,
          systemPrompts: args.system ? [args.system] : undefined,
          messages: [
            { role: "user", content: userContent(args.prompt, images) }
          ],
          outputSchema: schema,
          stream: false,
          abortController
        })
      );
    },

    text(feature, args) {
      return run(feature, args, async (resolved, abortController) => {
        const result = await chat({
          adapter: resolved.adapter,
          middleware: resolved.middleware,
          threadId: resolved.threadId,
          systemPrompts: args.system ? [args.system] : undefined,
          messages: [{ role: "user", content: args.prompt }],
          stream: false,
          abortController
        });
        return result.text;
      });
    }
  };
}

/**
 * The server's own key, with no company: for work that serves Carbon itself,
 * such as onboarding lead classification.
 */
export function getInstanceAi(): Ai {
  return createAi({
    companyId: null,
    company: null,
    instance: instanceAiConfig(),
    controlled: false,
    gates: { AI_AGENT: true }
  });
}
