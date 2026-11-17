// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { getCarbonServiceRole } from "@carbon/auth/client.server";
import { resolveIntegrationSecrets } from "@carbon/ee";
import {
  parseTrackingPayload,
  verifyTrackingDelivery
} from "@carbon/ee/carrier-tracking.server";
import { getLogger } from "@carbon/logger";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { data } from "react-router";
import { recordShipmentTracking } from "~/modules/inventory/inventory.server";
import { systemContext } from "~/modules/service-context.server";
import { getIntegration } from "~/modules/settings/settings.service";

export const config = { runtime: "nodejs" };

const logger = getLogger("erp", "webhook", "carrier-tracking");

/**
 * Receives carrier tracking updates for one company: the Carrier Tracking
 * integration (spec .ai/specs/2026-11-17-carrier-transit-ship-by-dates.md,
 * section 9). Not installed or disabled, it answers 404 and changes nothing.
 *
 * 1. Verify the delivery with the integration's signing secret: a
 *    `Carbon-Signature` or `Shippo-Auth-Signature` header, else Shippo's
 *    `?token=`. 401 otherwise.
 * 2. Parse Carbon's format or a Shippo `track_updated` event. 400 otherwise.
 * 3. Store the events on the posted shipments with that tracking number, and
 *    record a delivered date. 200 also when nothing matches, so the provider
 *    does not retry.
 */

/** Health check for the URL a provider probes (GET). */
export async function loader({ params }: LoaderFunctionArgs) {
  if (!params.companyId) return data({ success: false }, { status: 400 });
  return { success: true };
}

export async function action({ request, params }: ActionFunctionArgs) {
  const { companyId } = params;
  if (!companyId) return data({ success: false }, { status: 400 });

  // Raw body first: the signature covers the exact bytes.
  const body = await request.text();

  const serviceRole = getCarbonServiceRole();
  const integration = await getIntegration(
    serviceRole,
    "carrier-tracking",
    companyId
  );
  if (integration.error) {
    logger.error("Failed to read the Carrier Tracking integration", {
      companyId,
      error: integration.error
    });
    return data({ success: false }, { status: 500 });
  }
  if (!integration.data?.active) {
    return data({ success: false }, { status: 404 });
  }

  const metadata = (await resolveIntegrationSecrets(
    serviceRole,
    companyId,
    "carrier-tracking",
    integration.data.metadata,
    integration.data.secretRef
  )) as { signingSecret?: string } | null;
  const secret = metadata?.signingSecret ?? "";

  const verified = verifyTrackingDelivery({
    body,
    secret,
    signature:
      request.headers.get("carbon-signature") ??
      request.headers.get("shippo-auth-signature"),
    token: new URL(request.url).searchParams.get("token"),
    // A raw epoch is fine for a time-zone-free instant (date-handling rule).
    nowMs: Date.now()
  });
  if (!verified) {
    // Bounded, server-derived reason only: nothing the caller sent is logged.
    logger.warning("Carrier Tracking webhook rejected", {
      companyId,
      reason: secret ? "signature" : "no-secret"
    });
    return data({ success: false }, { status: 401 });
  }

  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    return data({ success: false }, { status: 400 });
  }
  const update = parseTrackingPayload(json);
  if (!update) return data({ success: false }, { status: 400 });

  const company = await serviceRole
    .from("company")
    .select("companyGroupId")
    .eq("id", companyId)
    .single();
  if (company.error || !company.data?.companyGroupId) {
    return data({ success: false }, { status: 404 });
  }

  const result = await recordShipmentTracking(
    systemContext({
      companyId,
      companyGroupId: company.data.companyGroupId,
      onBehalfOf: "system"
    }),
    update
  );
  if (result.error) {
    logger.error("Failed to record carrier tracking events", {
      companyId,
      error: result.error
    });
    return data({ success: false }, { status: 500 });
  }
  return { success: true, ...result.data };
}
