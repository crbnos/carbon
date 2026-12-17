// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import {
  collectHistoryCandidates,
  describeHistoryCandidates,
  HISTORY_SEND_PROVIDERS,
  historyScope,
  isAccountingSyncEnabled,
  ProviderID,
  resolvePostingSyncSettings
} from "@carbon/ee/accounting";
import { trigger } from "@carbon/jobs";
import { getLogger } from "@carbon/logger";
import type { ActionFunctionArgs } from "react-router";
import { data } from "react-router";
import { z } from "zod";

const logger = getLogger("erp", "integrations-history-sync");

export const config = {
  runtime: "nodejs"
};

const QuerySchema = z.object({
  provider: z.nativeEnum(ProviderID)
});

/**
 * POST — send the company's history from its go-live date: documents posted
 * from it or still open, their payments, and journals. The answer says what
 * goes; records already in the ledger are left alone by the reconciler.
 */
export async function action({ request }: ActionFunctionArgs) {
  assertIsPost(request);
  const { client, companyId } = await authorize(request, {
    "settings.integrations": "Edit"
  });

  const query = QuerySchema.safeParse(
    Object.fromEntries(new URL(request.url).searchParams)
  );
  if (!query.success) {
    return data({ error: "Unknown provider" }, { status: 400 });
  }
  const { provider } = query.data;
  if (!HISTORY_SEND_PROVIDERS.has(provider)) {
    return data(
      { error: "This integration cannot send history" },
      { status: 400 }
    );
  }

  const integration = await client
    .from("companyIntegration")
    .select("active, metadata")
    .eq("companyId", companyId)
    .eq("id", provider)
    .single();
  if (integration.error || !integration.data?.active) {
    return data(
      { error: `${provider} integration not found or inactive` },
      { status: 400 }
    );
  }
  if (!isAccountingSyncEnabled(integration.data.metadata)) {
    return data(
      { error: "Turn on sync for this integration first" },
      { status: 400 }
    );
  }
  const fromDate = resolvePostingSyncSettings(
    integration.data.metadata
  ).syncFromDate?.slice(0, 10);
  if (!fromDate) {
    return data(
      { error: "Set a go-live date in Posting settings first" },
      { status: 400 }
    );
  }

  try {
    const candidates = await collectHistoryCandidates(client, {
      companyId,
      fromDate,
      scope: historyScope(integration.data.metadata, provider)
    });
    await trigger("accounting-history-sync", { companyId, provider });
    return data({
      success: true,
      message: describeHistoryCandidates(candidates, fromDate)
    });
  } catch (error) {
    logger.error("Failed to start the history send", { error, provider });
    return data({ error: "Failed to start the history send" }, { status: 500 });
  }
}
