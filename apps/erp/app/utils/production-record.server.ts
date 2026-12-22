// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import { Permissions } from "@carbon/database/access";
import { getLogger } from "@carbon/logger";
import type { LoaderFunctionArgs } from "react-router";

const logger = getLogger("erp", "production", "record-download");

/** No `?version=` serves the live record; any refusal is a 404. */
export async function getProductionRecordDownload(
  { request, params }: LoaderFunctionArgs,
  format: "PDF" | "CSV" | "JSON"
) {
  const auth = await authorize(request, Permissions.Production.Jobs.View);
  const { jobId } = params;
  const version = new URL(request.url).searchParams.get("version") ?? "live";
  const result = jobId
    ? await auth.api.production.getProductionRecord({ jobId, version })
    : null;
  if (!jobId || !result?.data) {
    const context = {
      format,
      companyId: auth.companyId,
      jobId,
      version,
      error: result?.error
    };
    // A refused job or version is the caller's error; only a failure is ours.
    if (result?.error?.category === "internal") {
      logger.error("Failed to load the production record {format}", context);
    } else {
      logger.warning("Refused the production record {format}", context);
    }
    throw new Response("The production record could not be found.", {
      status: 404
    });
  }
  return { data: result.data, auth, jobId };
}
