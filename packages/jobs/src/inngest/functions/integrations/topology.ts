// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { getCarbonServiceRole } from "@carbon/auth/client.server";
import { resolveIntegrationTopology } from "@carbon/ee";
import type { IntegrationTopology } from "@carbon/ee/sync";
import { topologyRows } from "./topology-rows";

/**
 * Read a company's integration topology.
 *
 * Lives in its own module because it imports the `@carbon/ee` BARREL — which
 * pulls every integration descriptor and validates the server env at import
 * time. Entry points (Inngest functions) import this; the decision cores take
 * the resolved topology as an argument and stay env-free and testable.
 */
export async function loadIntegrationTopology(
  client: ReturnType<typeof getCarbonServiceRole>,
  companyId: string
): Promise<IntegrationTopology> {
  const rows = await client
    .from("companyIntegration")
    // `metadata` carries the install mode, which is what decides a spend
    // provider's capabilities — without it push-only resolves as provider.
    .select("id, active, metadata")
    .eq("companyId", companyId);

  return resolveIntegrationTopology(topologyRows(rows, companyId));
}
