// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { getAppUrl } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { getCarbonServiceRole } from "@carbon/auth/client.server";
import { issueOAuthState } from "@carbon/auth/oauth-state.server";
import {
  getIntegrationIdsByRole,
  integrations,
  type OAuthConfig,
  type OAuthConnectStep,
  type OAuthConnectTarget
} from "@carbon/ee";
import { stagePendingOAuthApp } from "@carbon/ee/integrations/pending-app";
import { getLogger } from "@carbon/logger";
import { redirectExternal } from "@carbon/utils/redirect";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { integrationConnectValidator } from "~/modules/settings/settings.models";
import {
  buildIntegrationOAuthUrl,
  type IntegrationRole,
  isIntegrationInstallWithheld,
  planIntegrationConnect,
  planIntegrationConnectApp,
  takesRoleSlot
} from "~/modules/settings/settings.service";
import { path } from "~/utils/path";

/** nodejs runtime: issuing the signed state cookie. */
export const config = {
  runtime: "nodejs"
};

const logger = getLogger("erp", "integrations", "connect");

function refused(
  integrationId: string | undefined,
  error: string,
  conflictsWith?: string
) {
  const search = new URLSearchParams({ error });
  if (integrationId) search.set("integration", integrationId);
  if (conflictsWith) search.set("conflictsWith", conflictsWith);
  return redirectExternal(`${getAppUrl()}${path.to.integrations}?${search}`);
}

type Caller = Awaited<ReturnType<typeof authorizeConnect>>;

function authorizeConnect(request: Request) {
  return authorize(request, { "settings.integrations": "Edit" });
}

/**
 * Everything a connect checks before consent, for both the GET start and the
 * POST start: the integration exists and uses OAuth, its install is not
 * withheld, its role slot is free, and the mode names one it declares.
 */
async function prepareConnect(
  { userId, companyId, client, email }: Caller,
  integrationId: string | undefined,
  requestedMode: string | undefined
) {
  const integration = integrations.find((i) => i.id === integrationId);
  if (!integration || !integrationId) {
    return { refusal: refused(undefined, "not-found") };
  }

  const oauth: OAuthConfig | undefined =
    "oauth" in integration ? integration.oauth : undefined;
  if (!oauth) return { refusal: refused(integrationId, "not-oauth") };

  if (
    await isIntegrationInstallWithheld(client, {
      companyId,
      integrationId,
      email,
      userId
    })
  ) {
    return { refusal: refused(integrationId, "coming-soon") };
  }

  // Refuse before consent when the integration's role slot is already taken. The
  // database enforces this too (`companyIntegration_single_active_role`), but
  // reaching that refusal AFTER the customer has authorized at the provider
  // leaves them with a live grant and no install.
  // Read as the service role, like the rest of this route's reads of the
  // integration rows. A failed read must not pass as a free slot.
  const role = (integration as { providerRole?: IntegrationRole }).providerRole;
  const existing = takesRoleSlot(role)
    ? await getCarbonServiceRole()
        .from("companyIntegration")
        .select("id")
        .eq("companyId", companyId)
        .eq("active", true)
    : null;
  if (existing?.error) {
    logger.error("Failed to read the company's active integrations", {
      companyId,
      integrationId,
      error: existing.error
    });
    return { refusal: refused(integrationId, "connect-failed") };
  }

  const plan = planIntegrationConnect({
    integrationId,
    scopes: oauth.scopes,
    modes:
      (
        integration as {
          modes?: Array<{ id: string; scopes: readonly string[] }>;
        }
      ).modes ?? [],
    requestedMode: requestedMode ?? null,
    roleIds: takesRoleSlot(role) ? getIntegrationIdsByRole(role) : [],
    activeIds: (existing?.data ?? []).map((row) => row.id)
  });
  if ("error" in plan) {
    return {
      refusal: refused(integrationId, plan.error, plan.conflictsWith)
    };
  }

  const { connectStep, resolveConnectTarget } = integration as {
    connectStep?: OAuthConnectStep;
    resolveConnectTarget?: (metadata: unknown) => OAuthConnectTarget;
  };
  return {
    integrationId,
    oauth,
    plan,
    connectStep:
      connectStep && resolveConnectTarget
        ? { step: connectStep, resolveConnectTarget }
        : undefined
  };
}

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
 *
 * An integration with a connect step starts with the POST below instead.
 */
export async function loader({ request, params }: LoaderFunctionArgs) {
  const caller = await authorizeConnect(request);
  const prepared = await prepareConnect(
    caller,
    params.id,
    new URL(request.url).searchParams.get("mode") ?? undefined
  );
  if ("refusal" in prepared) return prepared.refusal;
  const { integrationId, oauth, plan } = prepared;

  // Its environment and app are chosen in the connect step and posted.
  if (prepared.connectStep) {
    return refused(integrationId, "invalid-environment");
  }

  // Pass the request so any OTHER integration's pending state already in the
  // cookie survives this Set-Cookie — the state cookie holds one entry per
  // integration, so two connects can be in flight at once.
  const { state, cookie } = await issueOAuthState(
    {
      integrationId,
      userId: caller.userId,
      companyId: caller.companyId,
      mode: plan.mode
    },
    request
  );

  const authorizeUrl = buildIntegrationOAuthUrl(
    { ...oauth, scopes: [...plan.scopes] },
    state,
    getAppUrl()
  );

  if (!authorizeUrl) return refused(integrationId, "connect-failed");

  return redirectExternal(authorizeUrl, { headers: { "Set-Cookie": cookie } });
}

/**
 * Start the connect of an integration with a connect step: the mode, the
 * provider environment and the OAuth app, posted because the company's own app
 * comes with a client secret.
 *
 * The secret is staged in the vault on the company's integration row, with a
 * random id the signed state also carries; the callback refuses a pending app
 * that does not match. It never enters the redirect, the cookie or a log. The
 * live connection is untouched until the callback's code exchange succeeds.
 */
export async function action({ request, params }: ActionFunctionArgs) {
  const caller = await authorizeConnect(request);
  const { userId, companyId } = caller;
  const form = integrationConnectValidator.safeParse(await request.formData());
  if (!form.success) return refused(params.id, "connect-failed");

  const prepared = await prepareConnect(caller, params.id, form.data.mode);
  if ("refusal" in prepared) return prepared.refusal;
  const { integrationId, oauth, plan, connectStep } = prepared;
  if (!connectStep) return refused(integrationId, "not-oauth");

  const serviceRole = getCarbonServiceRole();
  const installed = await serviceRole
    .from("companyIntegration")
    .select("active, metadata")
    .eq("id", integrationId)
    .eq("companyId", companyId)
    .maybeSingle();
  if (installed.error) {
    logger.error("Failed to read the company's install before a connect", {
      companyId,
      integrationId,
      error: installed.error
    });
    return refused(integrationId, "connect-failed");
  }

  const app = planIntegrationConnectApp({
    step: connectStep.step,
    carbonClientId: oauth.clientId,
    installed: installed.data
      ? {
          active: installed.data.active === true,
          environment: connectStep.resolveConnectTarget(installed.data.metadata)
            .environment
        }
      : undefined,
    ...form.data
  });
  if ("error" in app) return refused(integrationId, app.error);

  let pendingAppId: string | undefined;
  if (app.ownApp) {
    pendingAppId = crypto.randomUUID();
    try {
      await stagePendingOAuthApp(
        serviceRole,
        companyId,
        integrationId,
        { id: pendingAppId, environment: app.environment, ...app.ownApp },
        userId
      );
    } catch (error) {
      logger.error("Failed to stage the company's OAuth app before consent", {
        companyId,
        integrationId,
        error
      });
      return refused(integrationId, "connect-failed");
    }
  }

  const { state, cookie } = await issueOAuthState(
    {
      integrationId,
      userId,
      companyId,
      mode: plan.mode,
      environment: app.environment,
      clientId: app.ownApp?.clientId,
      pendingAppId
    },
    request
  );

  const authorizeUrl = buildIntegrationOAuthUrl(
    { ...oauth, ...app.authorize, scopes: [...plan.scopes] },
    state,
    getAppUrl()
  );
  if (!authorizeUrl) return refused(integrationId, "connect-failed");

  return redirectExternal(authorizeUrl, { headers: { "Set-Cookie": cookie } });
}
