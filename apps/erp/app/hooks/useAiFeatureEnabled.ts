// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { AiFeature, AiShellState } from "@carbon/ai/features";
import { useRouteData } from "@carbon/react";
import { path } from "~/utils/path";

/** The company's AI settings as the app shell has them (`aiShellState`). */
export function useAiShellState(): AiShellState {
  const data = useRouteData<{ ai: AiShellState }>(path.to.authenticatedRoot);
  return data?.ai ?? { off: [], ownProvider: false };
}

/**
 * False when the company switched the feature off in its AI integration, so
 * its entry point can hide. The server refuses the call either way.
 */
export function useAiFeatureEnabled(feature: AiFeature): boolean {
  return !useAiShellState().off.includes(feature);
}
