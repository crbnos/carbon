// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import { suggestLotsAtLocation } from "@carbon/lib/production/issue-lots.server";
import { getLogger } from "@carbon/logger";
import type { LoaderFunctionArgs } from "react-router";
import { getDatabaseClient } from "#/services/database.server";
import { getJobOperationIssueScope } from "#/services/inventory.service";

/**
 * On-the-fly batch/lot suggestion for issuing a tracked material with no picking
 * list linked — the same allocation the picking list would compute, per material.
 * `companyId` is derived from the session, never trusted from the client.
 */
export async function loader({ request }: LoaderFunctionArgs) {
  const { client, companyId } = await authorize(request, {});

  const url = new URL(request.url);
  const itemId = url.searchParams.get("itemId");
  const quantity = Number(url.searchParams.get("quantity") ?? "0");
  const operationId = url.searchParams.get("operationId");

  if (!itemId || !Number.isFinite(quantity) || quantity <= 0) {
    return { data: [], error: null };
  }

  // Suggest only what the job can draw: stock at its own location (read here,
  // never taken from the browser), in its project's stripe, then common stock.
  try {
    const scope = operationId
      ? await getJobOperationIssueScope(client, {
          jobOperationId: operationId,
          companyId
        })
      : undefined;
    if (scope?.error) throw scope.error;
    const locationId = scope
      ? scope.locationId
      : url.searchParams.get("locationId");
    if (!locationId) return { data: [], error: null };
    const data = await suggestLotsAtLocation(getDatabaseClient(), {
      itemId,
      companyId,
      locationId,
      quantity,
      projectIds: scope?.stripes
    });
    return { data, error: null };
  } catch (error) {
    // A suggestion is optional. Keep manual selection available on a failed read.
    getLogger("mes", "issue").error("Failed to suggest lots", {
      companyId,
      operationId,
      itemId,
      error
    });
    return { data: [], error: "Failed to suggest lots" };
  }
}
