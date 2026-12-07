// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { getAppUrl } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { issueOAuthState } from "@carbon/auth/oauth-state.server";
import { getIntegrationIdsByRole, integrations } from "@carbon/ee";
import { redirectExternal } from "@carbon/utils/redirect";
import type { LoaderFunctionArgs } from "react-router";
import {
  buildIntegrationOAuthUrl,
  type IntegrationRole,
  integrationPlanRefusal,
  planIntegrationConnect,
  takesRoleSlot,
  isIntegrationInstallWithheld
} from "~/modules/settings/settings.service";
import { path } from "~/utils/path";

/** nodejs runtime: issuing the signed state cookie. */
export const config = {
  runtime: "nodejs"
};

/**
 * Start an OAuth connect, carrying the chosen install mode.
 *
 * The authorize URL is built SERVER-SIDE from the descriptor's declared mode, so
 * the scope list is never assembled from anything the browser supplied. That is
 * the whole reason this route exists rather than the card building the URL: a
 * client-chosen scope list would let someone consent to push-only's narrow scopes
 * while Carbon records a provider-mode install, or the reverse.
 *
 * The mode travels in the signed, HttpOnly state cookie — never a query
 * parameter the callback reads back.
 */
export async function loader({ request, params }: LoaderFunctionArgs) {
  const { userId, companyId, client, email } = await authorize(request, {
    "settings.integrations": "Edit"
  });

  const integrationId = params.id;
  const integration = integrations.find((i) => i.id === integrationId);

  if (!integration || !integrationId) {
    return redirectExternal(
      `${getAppUrl()}${path.to.integrations}?error=not-found`
    );
  }

  const oauth = "oauth" in integration ? integration.oauth : undefined;
  if (!oauth) {
    return redirectExternal(
      `${getAppUrl()}${path.to.integrations}?error=not-oauth&integration=${integrationId}`
    );
  }

  if (await integrationPlanRefusal(client, { companyId, integrationId })) {
    return redirectExternal(
      `${getAppUrl()}${path.to.integrations}?error=plan-required&integration=${integrationId}`
    );
  }

  if (
    await isIntegrationInstallWithheld(client, {
      companyId,
      integrationId,
      email,
      userId
    })
  ) {
    return redirectExternal(
      `${getAppUrl()}${path.to.integrations}?error=coming-soon&integration=${integrationId}`
    );
  }

  // Refuse before consent when the integration's role slot is already taken. The
  // database enforces this too (`companyIntegration_single_active_role`), but
  // reaching that refusal AFTER the customer has authorized at the provider
  // leaves them with a live grant and no install.
  const role = (integration as { providerRole?: IntegrationRole }).providerRole;
  const existing = takesRoleSlot(role)
    ? await client
        .from("companyIntegration")
        .select("id")
        .eq("companyId", companyId)
        .eq("active", true)
    : null;

  const plan = planIntegrationConnect({
    integrationId,
    scopes: oauth.scopes,
    modes:
      (
        integration as {
          modes?: Array<{ id: string; scopes: readonly string[] }>;
        }
      ).modes ?? [],
    requestedMode: new URL(request.url).searchParams.get("mode"),
    roleIds: takesRoleSlot(role) ? getIntegrationIdsByRole(role) : [],
    activeIds: (existing?.data ?? []).map((row) => row.id)
  });
  if ("error" in plan) {
    const conflict = plan.conflictsWith
      ? `&conflictsWith=${plan.conflictsWith}`
      : "";
    return redirectExternal(
      `${getAppUrl()}${path.to.integrations}?error=${plan.error}&integration=${integrationId}${conflict}`
    );
  }
  const { mode, scopes } = plan;

  // Pass the request so any OTHER integration's pending state already in the
  // cookie survives this Set-Cookie — the state cookie holds one entry per
  // integration, so two connects can be in flight at once.
  const { state, cookie } = await issueOAuthState(
    {
      integrationId,
      userId,
      companyId,
      mode
    },
    request
  );

  const authorizeUrl = buildIntegrationOAuthUrl(
    { ...oauth, scopes: [...scopes] },
    state,
    getAppUrl()
  );

  if (!authorizeUrl) {
    return redirectExternal(
      `${getAppUrl()}${path.to.integrations}?error=connect-failed&integration=${integrationId}`
    );
  }

  return redirectExternal(authorizeUrl, { headers: { "Set-Cookie": cookie } });
}
