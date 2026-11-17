// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { getCarbonServiceRole } from "@carbon/auth/client.server";
import { resolveIntegrationSecrets } from "@carbon/ee";
import { getTrackingProvider } from "@carbon/ee/tracking.server";
import { getLogger } from "@carbon/logger";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { data } from "react-router";
import { recordShipmentTracking } from "~/modules/inventory/inventory.server";
import { systemContext } from "~/modules/service-context.server";
import { getIntegration } from "~/modules/settings/settings.service";

export const config = { runtime: "nodejs" };

const logger = getLogger("erp", "webhook", "tracking");

/**
 * Receives tracking updates from one tracking provider (Shippo today) for one
 * company: `/api/webhook/tracking/<providerId>/<companyId>`. The provider is
 * an entry in `TRACKING_PROVIDERS` (`@carbon/ee/tracking.server`). Spec
 * .ai/specs/2026-11-17-carrier-transit-ship-by-dates.md, section 9.
 *
 * 1. An unknown provider, or one the company has not installed or has
 *    disabled: 404, and nothing changes.
 * 2. Verify the delivery with the integration's secrets. 401 otherwise.
 * 3. Parse the provider's payload. 400 otherwise.
 * 4. Store the events on the posted shipments with that tracking number, and
 *    record a delivered date. 200 also when nothing matches, so the provider
 *    does not retry.
 */

/** Health check for the URL a provider probes (GET). */
export async function loader({ params }: LoaderFunctionArgs) {
  if (!params.companyId || !getTrackingProvider(params.providerId ?? "")) {
    return data({ success: false }, { status: 404 });
  }
  return { success: true };
}

export async function action({ request, params }: ActionFunctionArgs) {
  const { companyId, providerId } = params;
  const provider = getTrackingProvider(providerId ?? "");
  if (!companyId || !provider) {
    return data({ success: false }, { status: 404 });
  }

  // Raw body first: a signature covers the exact bytes.
  const body = await request.text();

  const serviceRole = getCarbonServiceRole();
  const integration = await getIntegration(serviceRole, provider.id, companyId);
  if (integration.error) {
    logger.error("Failed to read the tracking integration", {
      companyId,
      providerId: provider.id,
      error: integration.error
    });
    return data({ success: false }, { status: 500 });
  }
  if (!integration.data?.active) {
    return data({ success: false }, { status: 404 });
  }

  const secrets = ((await resolveIntegrationSecrets(
    serviceRole,
    companyId,
    provider.id,
    integration.data.metadata,
    integration.data.secretRef
  )) ?? {}) as Record<string, unknown>;

  const verified = provider.verify({
    body,
    headers: request.headers,
    url: new URL(request.url),
    secrets,
    // A raw epoch is fine for a time-zone-free instant (date-handling rule).
    nowMs: Date.now()
  });
  if (!verified) {
    // Bounded, server-derived values only: nothing the caller sent is logged.
    logger.warning("Tracking webhook rejected", {
      companyId,
      providerId: provider.id
    });
    return data({ success: false }, { status: 401 });
  }

  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    return data({ success: false }, { status: 400 });
  }
  const update = provider.parse(json);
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
    { source: provider.name, ...update }
  );
  if (result.error) {
    logger.error("Failed to record tracking events", {
      companyId,
      providerId: provider.id,
      error: result.error
    });
    return data({ success: false }, { status: 500 });
  }
  return { success: true, ...result.data };
}
