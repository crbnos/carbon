// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { type AiFeature, isAiFeatureEnabled } from "@carbon/ai/features";
import { useIntegrations } from "./useIntegrations";

/**
 * False when the company switched the feature off in its AI integration, so
 * its entry point can hide. A user who cannot read the integration's settings
 * gets true: the server refuses the call instead.
 */
export function useAiFeatureEnabled(feature: AiFeature): boolean {
  const { list } = useIntegrations();
  const ai = list.find((integration) => integration.id === "ai");
  if (!ai?.active) return true;
  return isAiFeatureEnabled(
    ai.metadata as Record<string, unknown> | null,
    feature
  );
}
