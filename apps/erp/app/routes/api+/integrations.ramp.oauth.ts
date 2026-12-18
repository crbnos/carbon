// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { getAppUrl } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { consumeOAuthState } from "@carbon/auth/oauth-state.server";
import { Ramp } from "@carbon/ee";
import {
  completeRampConnect,
  type RampCallback
} from "@carbon/ee/ramp/connect.server";
import { getLogger } from "@carbon/logger";
import { redirectExternal } from "@carbon/utils/redirect";
import type { LoaderFunctionArgs } from "react-router";
import type { IntegrationErrorCode } from "~/modules/settings/settings.utils";
import { integrationErrorSearch } from "~/modules/settings/settings.utils";
import { oAuthCallbackSchema } from "~/modules/shared/shared.models";
import { getDatabaseClient } from "~/services/database.server";
import { path } from "~/utils/path";

/** nodejs runtime: the code exchange uses the OAuth app's client secret. */
export const config = {
  runtime: "nodejs"
};

const logger = getLogger("erp", "ramp", "oauth");

function connectionFailed(
  reason: IntegrationErrorCode<"ramp">,
  stateCookie: string
) {
  return redirectExternal(
    `${getAppUrl()}${path.to.integrations}${integrationErrorSearch(
      "ramp",
      reason
    )}`,
    { headers: { "Set-Cookie": stateCookie } }
  );
}

/** Ramp's redirect back: the code, or why there is none. */
function readRampCallback(searchParams: URLSearchParams): RampCallback {
  const params = Object.fromEntries(searchParams.entries());
  if (params.error) {
    logger.error("Ramp authorization refused", {
      error: params.error,
      errorDescription: params.error_description
    });
    // The Ramp app lacks a scope Carbon asked for.
    return {
      error: params.error === "invalid_scope" ? "missing-scope" : "denied"
    };
  }
  const parsed = oAuthCallbackSchema.safeParse(params);
  if (!parsed.success) {
    logger.error("Invalid Ramp auth response", {
      params: Object.keys(params)
    });
    return { error: "invalid-response" };
  }
  return { code: parsed.data.code };
}

/**
 * Ramp "Connect to Ramp" OAuth callback. Ramp redirects here with `code` +
 * `state` after the user approves; `completeRampConnect` exchanges the code
 * and saves the connection. Account mapping happens afterwards in the
 * integration's Details drawer.
 */
export async function loader({ request }: LoaderFunctionArgs) {
  const { userId, companyId } = await authorize(request, {
    "settings.integrations": "Edit"
  });

  const url = new URL(request.url);
  const consumed = await consumeOAuthState(
    request,
    url.searchParams.get("state") ?? "",
    { integrationId: Ramp.id, userId, companyId }
  );
  if (!consumed.valid) {
    logger.error("Invalid Ramp OAuth state", { companyId, userId });
    return connectionFailed("invalid-state", consumed.cookie);
  }

  const result = await completeRampConnect({
    db: getDatabaseClient(),
    companyId,
    userId,
    state: consumed.payload ?? {},
    callback: readRampCallback(url.searchParams),
    // The token endpoint requires byte for byte the redirect URI the connect
    // route put in the authorize URL, which also comes from `getAppUrl()`.
    // Not `new URL(request.url).origin`: behind the portless dev proxy or a
    // TLS-terminating proxy that is the internal `http://127.0.0.1:<port>`,
    // and Ramp answers `invalid_grant` (DEVELOPER_7012).
    redirectUri: `${getAppUrl()}/api/integrations/ramp/oauth`
  });

  if ("failed" in result) {
    return connectionFailed(result.failed, consumed.cookie);
  }
  return redirectExternal(`${getAppUrl()}${path.to.integrations}`, {
    headers: { "Set-Cookie": consumed.cookie }
  });
}
