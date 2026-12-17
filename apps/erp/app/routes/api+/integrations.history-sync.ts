// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { ProviderID } from "@carbon/ee/accounting";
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
  const { api, companyId } = await authorize(request);

  const query = QuerySchema.safeParse(
    Object.fromEntries(new URL(request.url).searchParams)
  );
  if (!query.success) {
    return data({ error: "Unknown provider" }, { status: 400 });
  }
  const { provider } = query.data;
  const preview = await api.settings.previewHistorySend({
    integrationId: provider
  });
  if (preview.error) {
    return data(
      { error: preview.error.message },
      { status: preview.error.status }
    );
  }

  try {
    await trigger("accounting-history-sync", { companyId, provider });
  } catch (error) {
    logger.error("Failed to start the history send", { error, provider });
    return data({ error: "Failed to start the history send" }, { status: 500 });
  }
  return data({ success: true, message: preview.data.message });
}
