// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { getAppUrl } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { getCarbonServiceRole } from "@carbon/auth/client.server";
import { issueOAuthState } from "@carbon/auth/oauth-state.server";
import { Permissions } from "@carbon/database/access";
import { getLogger } from "@carbon/logger";
import { redirectExternal } from "@carbon/utils/redirect";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { integrationConnectValidator } from "~/modules/settings/settings.models";
import {
  type IntegrationConnectAppRequest,
  type IntegrationConnectRefusal,
  startIntegrationConnect
} from "~/modules/settings/settings.service";
import { getDatabaseClient } from "~/services/database.server";
import { path } from "~/utils/path";

/** nodejs runtime: issuing the signed state cookie. */
export const config = {
  runtime: "nodejs"
};

const logger = getLogger("erp", "integrations", "connect");

function refused({
  integrationId,
  error,
  conflictsWith
}: IntegrationConnectRefusal) {
  const search = new URLSearchParams({ error });
  if (integrationId) search.set("integration", integrationId);
  if (conflictsWith) search.set("conflictsWith", conflictsWith);
  return redirectExternal(`${getAppUrl()}${path.to.integrations}?${search}`);
}

function authorizeConnect(request: Request) {
  return authorize(request, Permissions.Settings.Integrations.Edit);
}

async function connect(
  request: Request,
  caller: Awaited<ReturnType<typeof authorizeConnect>>,
  integrationId: string | undefined,
  mode: string | undefined,
  step?: IntegrationConnectAppRequest
) {
  const started = await startIntegrationConnect(
    getDatabaseClient(),
    getCarbonServiceRole(),
    caller,
    { integrationId, mode, step },
    // Pass the request so any OTHER integration's pending state already in the
    // cookie survives this Set-Cookie: two connects can be in flight at once.
    (payload) => issueOAuthState(payload, request)
  );
  if ("refused" in started) return refused(started.refused);
  return redirectExternal(started.authorizeUrl, {
    headers: { "Set-Cookie": started.cookie }
  });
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
  return connect(
    request,
    await authorizeConnect(request),
    params.id,
    new URL(request.url).searchParams.get("mode") ?? undefined
  );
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
  const form = integrationConnectValidator.safeParse(await request.formData());
  if (!form.success) {
    logger.warning("Refused a connect form that does not parse", {
      integrationId: params.id,
      fields: form.error.issues.map((issue) => issue.path.join("."))
    });
    return refused({ integrationId: params.id, error: "invalid-request" });
  }
  const { mode, ...step } = form.data;
  return connect(request, caller, params.id, mode, step);
}
