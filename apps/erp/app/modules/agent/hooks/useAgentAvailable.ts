// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useAiShellState } from "~/hooks/useAiFeatureEnabled";
import { usePlanGate } from "~/hooks/usePlanGate";

/**
 * Whether the in-app agent ("Ask Carbon") is available to the current company.
 *
 * Mirrors the server (`resolveModel`): a company with a provider of its own
 * has the agent on every plan; otherwise its plan must include it. Either way
 * the company may switch it off in its AI settings. Shared by the topbar
 * trigger (AskDocs) and the always-mounted panel host (AgentRoot).
 */
export function useAgentAvailable(): boolean {
  const { isGated } = usePlanGate({ feature: "AI_AGENT" });
  const { off, ownProvider } = useAiShellState();
  return (ownProvider || !isGated) && !off.includes("agentChat");
}
