// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import {
  getAttachmentBackfillFrom,
  isAccountingSyncEnabled,
  isAttachmentSyncEnabled,
  ProviderID
} from "@carbon/ee/accounting";
import { trigger } from "@carbon/jobs";
import { getLogger } from "@carbon/logger";
import type { ActionFunctionArgs } from "react-router";
import { data } from "react-router";
import { z } from "zod";

const logger = getLogger("erp", "integrations-attachment-backfill");

export const config = {
  runtime: "nodejs"
};

const QuerySchema = z.object({
  provider: z.nativeEnum(ProviderID)
});

/**
 * POST — "Send files for earlier documents": send the files of invoices and
 * bills already in the ledger, dated from the integration's
 * `sendAttachmentsFrom`. The provider comes from the query string because
 * `IntegrationActionButton` posts the descriptor's `endpoint` with no body.
 * The `accounting-attachment-backfill` job does the work; each document's
 * outcome is a Sync Activity row.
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

  const { metadata } = integration.data;
  if (!isAccountingSyncEnabled(metadata)) {
    return data(
      { error: "Turn on sync for this integration first" },
      { status: 400 }
    );
  }
  if (!isAttachmentSyncEnabled(metadata)) {
    return data(
      { error: "Turn on Send files and save first" },
      { status: 400 }
    );
  }
  if (!getAttachmentBackfillFrom(metadata)) {
    return data(
      { error: "Set the date to send files from, as YYYY-MM-DD, and save" },
      { status: 400 }
    );
  }

  try {
    await trigger("accounting-attachment-backfill", { companyId, provider });
    return data({
      success: true,
      message: "Sending files for earlier documents"
    });
  } catch (error) {
    logger.error("Failed to start sending files for earlier documents", {
      companyId,
      provider,
      error
    });
    return data(
      { error: "Failed to start sending files for earlier documents" },
      { status: 500 }
    );
  }
}
