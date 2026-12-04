// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import {
  INTEGRATIONS_GATEWAY_ORIGINS,
  INTEGRATIONS_GATEWAY_SECRET
} from "@carbon/auth";
import { getCarbonServiceRole } from "@carbon/auth/client.server";
import type { Database } from "@carbon/database";
import { getLogger } from "@carbon/logger";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getOnshapeClient } from "./client";
import { parseGatewayOrigins } from "./gateway-origin";
import type { OnshapePanelIntegrationId } from "./integration-id";
import { patchOnshapeCompanyIds } from "./state";

const logger = getLogger("ee", "onshape", "gateway");

// The integrations gateway serves one Onshape App Store listing for several
// Carbon instances. It asks each instance whether an Onshape company is
// connected there and frames that instance's panel. Both variables are unset
// on an instance that is not behind one.

/** The HMAC key of the gateway's requests; null when this instance has no gateway. */
export function getIntegrationsGatewaySecret(): string | null {
  return INTEGRATIONS_GATEWAY_SECRET || null;
}

let gatewayOrigins: string[] | undefined;

/**
 * The origins `frame-ancestors` admits for the gateways, read once per
 * process: several while a staging and a production gateway coexist, or a
 * local gateway beside a local stand-in for Onshape. An entry that is not a
 * plain origin is logged once and skipped.
 */
export function getIntegrationsGatewayOrigins(): string[] {
  if (gatewayOrigins) return gatewayOrigins;
  const parsed = parseGatewayOrigins(INTEGRATIONS_GATEWAY_ORIGINS);
  if (parsed.invalid.length > 0) {
    logger.warning(
      "INTEGRATIONS_GATEWAY_ORIGINS holds entries that are not origins; those gateways are not allowed to frame the panel",
      { invalid: parsed.invalid }
    );
  }
  gatewayOrigins = parsed.origins;
  return gatewayOrigins;
}

/**
 * Whether an active panel connection on this instance lists the Onshape
 * company. The answer is the boolean alone: the gateway learns nothing else.
 * `companyIntegration.metadata` is json, which PostgREST's containment filter
 * cannot search, so the SQL function casts once
 * (`onshape_panel_connection_exists`, migration
 * `20261121140732_onshape-panel-connection-lookup.sql`); its id list must
 * equal `ONSHAPE_PANEL_INTEGRATION_IDS`.
 */
export async function hasOnshapePanelConnectionFor(
  serviceRole: SupabaseClient<Database>,
  onshapeCompanyId: string
): Promise<{ data: boolean; error: null } | { data: null; error: string }> {
  const result = await serviceRole.rpc("onshape_panel_connection_exists", {
    onshape_company_id: onshapeCompanyId
  });
  if (result.error) return { data: null, error: result.error.message };
  return { data: result.data === true, error: null };
}

/**
 * Reads the connecting admin's Onshape companies with the grant just saved and
 * stores their ids for the gateway lookup. Best-effort: the connection stands
 * whether or not this lands, and the next connect writes them again.
 */
export async function storeOnshapePanelCompanyIds(args: {
  companyId: string;
  integrationId: OnshapePanelIntegrationId;
  userId: string;
}): Promise<string[] | null> {
  const { companyId, integrationId, userId } = args;
  try {
    const serviceRole = getCarbonServiceRole();
    const onshape = await getOnshapeClient(
      serviceRole,
      companyId,
      userId,
      integrationId
    );
    if (!onshape.client) {
      logger.error("Onshape company ids not stored: no client", {
        companyId,
        integrationId,
        error: onshape.error
      });
      return null;
    }
    const companies = await onshape.client.getCompanies();
    const saved = await patchOnshapeCompanyIds(
      serviceRole,
      companyId,
      integrationId,
      companies.map((company) => company.id)
    );
    return saved;
  } catch (error) {
    logger.error("Onshape company ids not stored", {
      companyId,
      integrationId,
      error
    });
    return null;
  }
}
