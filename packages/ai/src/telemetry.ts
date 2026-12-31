// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { tracer } from "@carbon/logger/span";
import type { ChatMiddleware } from "@tanstack/ai";
import { otelMiddleware } from "@tanstack/ai/middlewares/otel";
import type { AiFeature, ModelRef } from "./features";
import type { KeySource } from "./resolve";

export type AiCallAttributes = {
  feature: AiFeature;
  ref: ModelRef;
  keySource: KeySource;
  companyId: string | null;
  threadId: string;
};

/** Carbon's attributes on every span of one AI call. Never prompt text. */
export function aiSpanAttributes({
  feature,
  ref,
  keySource,
  companyId,
  threadId
}: AiCallAttributes): Record<string, string> {
  return {
    ...(companyId ? { "carbon.company_id": companyId } : {}),
    "carbon.ai.feature": feature,
    "carbon.ai.provider": ref.provider,
    "carbon.ai.key_source": keySource,
    "carbon.ai.thread_id": threadId
  };
}

/**
 * One OTel span per call, with TanStack's `gen_ai.*` model and token
 * attributes and the provider's reported cost (`gen_ai.usage.cost`) when it
 * reports one. Prompts and completions stay out of the trace: customer data
 * must not reach Carbon's Axiom.
 */
export function aiMiddleware(args: AiCallAttributes): ChatMiddleware[] {
  const attributes = aiSpanAttributes(args);
  return [
    otelMiddleware({
      tracer: tracer(),
      captureContent: false,
      attributeEnricher: () => attributes
    })
  ];
}
