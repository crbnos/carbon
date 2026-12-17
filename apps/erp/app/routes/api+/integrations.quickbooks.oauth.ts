// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  getAppUrl,
  QUICKBOOKS_CLIENT_ID,
  QUICKBOOKS_CLIENT_SECRET
} from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { consumeOAuthState } from "@carbon/auth/oauth-state.server";
import { QuickBooks } from "@carbon/ee";
import {
  getProviderIntegration,
  hasIntegrationLinks,
  metadataOnConnect,
  ProviderID,
  type ProviderIntegrationMetadata
} from "@carbon/ee/accounting";
import { quickbooksOnInstall } from "@carbon/ee/quickbooks/hooks.server";
import { getLogger } from "@carbon/logger";
import { redirectExternal } from "@carbon/utils/redirect";
import type { LoaderFunctionArgs } from "react-router";
import {
  integrationPlanRefusal,
  upsertCompanyIntegration
} from "~/modules/settings/settings.service";
import type { IntegrationErrorCode } from "~/modules/settings/settings.utils";
import { integrationErrorSearch } from "~/modules/settings/settings.utils";
import { oAuthCallbackSchema } from "~/modules/shared/shared.models";
import { path } from "~/utils/path";

export const config = {
  runtime: "nodejs"
};

const logger = getLogger("erp", "quickbooks", "oauth");

/** Back to the integrations page, which words the reason. */
function connectionFailed(
  reason: IntegrationErrorCode<"quickbooks">,
  stateCookie: string
) {
  return redirectExternal(
    `${getAppUrl()}${path.to.integrations}${integrationErrorSearch(
      "quickbooks",
      reason
    )}`,
    { headers: { "Set-Cookie": stateCookie } }
  );
}

/**
 * Intuit's redirect back: a code and the company's `realmId`, or an `error`
 * when the person refused the connection there.
 */
export async function loader({ request }: LoaderFunctionArgs) {
  const caller = await authorize(request, { "settings.integrations": "Edit" });
  const { client, userId, companyId } = caller;

  const url = new URL(request.url);
  const searchParams = Object.fromEntries(url.searchParams.entries());

  // The state must be the one the integrations page issued to THIS browser
  // for this user and company (IntegrationCard puts it on the authorize URL).
  // Without the check anyone could send a victim a callback URL carrying the
  // attacker's own authorization code, linking the victim's company to the
  // attacker's QuickBooks account. Single-use: consumed whether it matches or not.
  const consumedState = await consumeOAuthState(
    request,
    searchParams.state ?? "",
    { integrationId: QuickBooks.id, userId, companyId }
  );

  if (!consumedState.valid) {
    logger.error("Invalid QuickBooks OAuth state", { companyId, userId });
    return connectionFailed("invalid-state", consumedState.cookie);
  }

  if (searchParams.error) {
    logger.warning("QuickBooks authorization refused", {
      companyId,
      error: searchParams.error,
      errorDescription: searchParams.error_description
    });
    return connectionFailed("denied", consumedState.cookie);
  }

  const quickBooksAuthResponse = oAuthCallbackSchema.safeParse(searchParams);
  // Intuit sends the company (realm) id alongside the auth code — no
  // discovery call needed (unlike Xero's GET /connections)
  const { realmId } = searchParams;

  if (!quickBooksAuthResponse.success || !realmId) {
    logger.error("Invalid QuickBooks auth response", {
      companyId,
      params: Object.keys(searchParams)
    });
    return connectionFailed("invalid-response", consumedState.cookie);
  }

  const { data: params } = quickBooksAuthResponse;

  if (!QUICKBOOKS_CLIENT_ID || !QUICKBOOKS_CLIENT_SECRET) {
    logger.error("QuickBooks OAuth is not configured");
    return connectionFailed("not-configured", consumedState.cookie);
  }

  // The connect route checks the plan too; a callback reached directly must
  // not install past it.
  if (
    await integrationPlanRefusal(client, {
      companyId,
      integrationId: QuickBooks.id
    })
  ) {
    return redirectExternal(
      `${getAppUrl()}${path.to.integrations}?error=plan-required&integration=${QuickBooks.id}`,
      { headers: { "Set-Cookie": consumedState.cookie } }
    );
  }

  try {
    // Read the stored row BEFORE the code exchange: the exchange saves the new
    // tokens through the provider, and without the stored metadata that save
    // overwrote the organization and every setting.
    const existing = await caller.api.settings.getIntegration({
      id: QuickBooks.id
    });
    const provider = getProviderIntegration(
      client,
      companyId,
      ProviderID.QUICKBOOKS,
      (existing.data?.metadata ?? undefined) as
        | ProviderIntegrationMetadata
        | undefined
    );

    // Exchange the authorization code for tokens. The redirect_uri must match
    // the authorize-time one, which the connect route
    // (`api+/integrations.$id.connect`) also builds from `getAppUrl()` — so the
    // two match BY CONSTRUCTION now. `new URL(request.url).origin` is the
    // internal proxy address behind a TLS-terminating proxy and fails as a
    // mismatch.
    const auth = await provider.authenticate(
      params.code,
      `${getAppUrl()}/api/integrations/quickbooks/oauth`
    );

    if (!auth || auth.type !== "oauth2") {
      logger.error("QuickBooks gave no tokens for the code", { companyId });
      return connectionFailed("token-exchange", consumedState.cookie);
    }

    // A failed read keeps the old company's links attached: a wrong "no
    // links" would let them write into the new company.
    const links = await hasIntegrationLinks(client, {
      companyId,
      integration: QuickBooks.id
    });
    if (links.error) {
      logger.error("Failed to check the QuickBooks integration's links", {
        companyId,
        error: links.error
      });
    }
    const credentials = {
      ...auth,
      // Provider-specific fields live under providerMetadata (new
      // credential shape) — legacy rows are upgraded on read
      providerMetadata: { realmId }
    };
    const options = { hasLinks: links.data ?? true };

    // The company now connected, read with its own tokens: its home currency
    // and multicurrency switch gate the sync switch and the pre-flights.
    let ledgerProfile = null;
    try {
      const connected = getProviderIntegration(
        client,
        companyId,
        ProviderID.QUICKBOOKS,
        metadataOnConnect(
          existing.data?.metadata,
          realmId,
          credentials,
          options
        ) as ProviderIntegrationMetadata
      );
      ledgerProfile = (await connected.getLedgerProfile?.()) ?? null;
    } catch (error) {
      logger.warning("Failed to read the QuickBooks company's preferences", {
        companyId,
        error
      });
    }

    // Sync starts off on a new connection so accounts can be mapped first; a
    // reconnect to the same organization keeps the switch and every setting.
    const createdQuickBooksIntegration = await upsertCompanyIntegration(
      client,
      {
        id: QuickBooks.id,
        active: true,
        // @ts-expect-error
        metadata: metadataOnConnect(
          existing.data?.metadata,
          realmId,
          credentials,
          { ...options, ledgerProfile }
        ),
        updatedBy: userId,
        companyId: companyId
      }
    );

    await quickbooksOnInstall(companyId);

    if (createdQuickBooksIntegration?.data?.metadata) {
      // Canonical public origin — `request.url`'s origin is the internal proxy
      // address in dev, which would drop the session cookies on redirect.
      return redirectExternal(`${getAppUrl()}${path.to.integrations}`, {
        headers: { "Set-Cookie": consumedState.cookie }
      });
    } else {
      logger.error("Failed to save the QuickBooks integration", {
        companyId,
        error: createdQuickBooksIntegration?.error
      });
      return connectionFailed("save-failed", consumedState.cookie);
    }
  } catch (err) {
    logger.error("QuickBooks OAuth code exchange failed", { error: err });
    return connectionFailed("token-exchange", consumedState.cookie);
  }
}
