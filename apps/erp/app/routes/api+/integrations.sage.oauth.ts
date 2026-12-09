// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { getAppUrl, SAGE_CLIENT_ID, SAGE_CLIENT_SECRET } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { consumeOAuthState } from "@carbon/auth/oauth-state.server";
import { Sage } from "@carbon/ee";
import {
  getProviderIntegration,
  metadataOnConnect,
  ProviderID,
  type ProviderIntegrationMetadata
} from "@carbon/ee/accounting";
import { sageOnInstall } from "@carbon/ee/sage/hooks.server";
import { getLogger } from "@carbon/logger";
import { redirectExternal } from "@carbon/utils/redirect";
import type { LoaderFunctionArgs } from "react-router";
import { data } from "react-router";
import { upsertCompanyIntegration } from "~/modules/settings/settings.service";
import { oAuthCallbackSchema } from "~/modules/shared/shared.models";
import { path } from "~/utils/path";

export const config = {
  runtime: "nodejs"
};

const logger = getLogger("erp", "sage", "oauth");

export async function loader({ request }: LoaderFunctionArgs) {
  const caller = await authorize(request, { "settings.integrations": "Edit" });
  const { client, userId, companyId } = caller;

  const url = new URL(request.url);
  const searchParams = Object.fromEntries(url.searchParams.entries());

  const sageAuthResponse = oAuthCallbackSchema.safeParse(searchParams);

  if (!sageAuthResponse.success) {
    return data(
      { error: "Invalid Sage Accounting auth response" },
      { status: 400 }
    );
  }

  const { data: params } = sageAuthResponse;

  // The state must match the signed cookie issued to this browser for this
  // user and company (`api+/integrations.$id.connect`). Single-use: consumed
  // whether it matches or not.
  const consumedState = await consumeOAuthState(request, params.state, {
    integrationId: Sage.id,
    userId,
    companyId
  });

  if (!consumedState.valid) {
    logger.error("Invalid Sage Accounting OAuth state", { companyId, userId });
    return data(
      { error: "Invalid state parameter" },
      { status: 400, headers: { "Set-Cookie": consumedState.cookie } }
    );
  }

  if (!SAGE_CLIENT_ID || !SAGE_CLIENT_SECRET) {
    return data(
      { error: "Sage Accounting OAuth not configured" },
      { status: 500 }
    );
  }

  try {
    // Read the stored row before the code exchange so existing organization
    // settings are preserved when reconnecting to the same business.
    const existing = await caller.api.settings.getIntegration({
      id: Sage.id
    });
    const provider = getProviderIntegration(
      client,
      companyId,
      ProviderID.SAGE,
      (existing.data?.metadata ?? undefined) as
        | ProviderIntegrationMetadata
        | undefined
    );

    const auth = await provider.authenticate(
      params.code,
      `${getAppUrl()}/api/integrations/sage/oauth`
    );

    if (!auth || auth.type !== "oauth2") {
      return data(
        { error: "Failed to exchange code for token" },
        { status: 500 }
      );
    }

    // Auto-select the lead/first business returned by GET /businesses.
    const businesses = await provider.listBusinesses();
    const business = businesses[0];
    if (!business?.id) {
      return data(
        { error: "No Sage Accounting businesses found" },
        { status: 500 }
      );
    }

    const tenantId = business.id;
    const tenantName = business.displayed_as ?? business.name ?? undefined;

    const { data: company, error: companyError } = await client
      .from("company")
      .select("baseCurrencyCode")
      .eq("id", companyId)
      .single();

    if (companyError || !company?.baseCurrencyCode) {
      return data(
        { error: "Company base currency not configured" },
        { status: 400 }
      );
    }

    const financialSettings = await provider.getFinancialSettings(tenantId);
    const sageBaseCurrency = financialSettings?.base_currency?.id;

    if (!sageBaseCurrency) {
      return data(
        { error: "Could not determine Sage Accounting business base currency" },
        { status: 500 }
      );
    }

    if (company.baseCurrencyCode !== sageBaseCurrency) {
      return data(
        {
          error: `Currency mismatch: Your Carbon company uses ${company.baseCurrencyCode}, but your Sage Accounting business uses ${sageBaseCurrency}. Please ensure both systems use the same base currency before connecting.`
        },
        { status: 400 }
      );
    }

    // Sync starts off on a new connection so accounts and tax rates can be
    // mapped first; reconnecting to the same business keeps existing settings.
    const createdSageIntegration = await upsertCompanyIntegration(client, {
      id: Sage.id,
      active: true,
      // @ts-expect-error
      metadata: metadataOnConnect(existing.data?.metadata, tenantId, {
        ...auth,
        providerMetadata: {
          tenantId,
          tenantName
        }
      }),
      updatedBy: userId,
      companyId
    });

    if (
      createdSageIntegration.error ||
      !createdSageIntegration.data?.metadata
    ) {
      return data(
        { error: "Failed to save Sage Accounting integration" },
        { status: 500 }
      );
    }

    await sageOnInstall(companyId);

    return redirectExternal(`${getAppUrl()}${path.to.integrations}`, {
      headers: { "Set-Cookie": consumedState.cookie }
    });
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    logger.error("Sage Accounting OAuth error", { error: detail });
    return data(
      { error: "Failed to exchange code for token", detail },
      { status: 500 }
    );
  }
}
