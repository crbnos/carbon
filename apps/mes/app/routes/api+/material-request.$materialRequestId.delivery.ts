// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import { getLogger } from "@carbon/logger";
import type { LoaderFunctionArgs } from "react-router";
import { data } from "react-router";
import {
  binsByItem,
  getMaterialRequestBins,
  getOpenMaterialRequest
} from "#/services/material-request.service";

const logger = getLogger("mes", "material-request-delivery");

/**
 * What a line feeder needs to deliver one request: the request and the bins
 * holding its item now. Read when the delivery opens, so the stock is fresh.
 */
export async function loader({ request, params }: LoaderFunctionArgs) {
  const { client, companyId } = await authorize(request, {
    "inventory.pickingLists": "View"
  });
  const { materialRequestId } = params;
  if (!materialRequestId) {
    return data({ request: null, bins: [] }, 400);
  }

  const open = await getOpenMaterialRequest(client, {
    companyId,
    materialRequestId
  });
  if (open.error) {
    logger.error("Failed to load the material request", {
      companyId,
      materialRequestId,
      error: open.error
    });
    return data({ request: null, bins: [] }, 500);
  }
  const itemId = open.data?.item?.id;
  if (!open.data || !itemId) return { request: open.data, bins: [] };

  const bins = await getMaterialRequestBins(client, {
    companyId,
    locationId: open.data.locationId,
    itemId
  });
  if (bins.error) {
    logger.error("Failed to load the bins for a material request", {
      companyId,
      materialRequestId,
      error: bins.error
    });
    return data({ request: open.data, bins: [] }, 500);
  }
  return {
    request: open.data,
    bins: binsByItem(bins.data ?? [])[itemId] ?? []
  };
}
