// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import { Permissions } from "@carbon/database/access";
import { getLogger } from "@carbon/logger";
import type { LoaderFunctionArgs } from "react-router";
import { data } from "react-router";
import {
  getMaterialRequestStockScope,
  getStockShelves
} from "#/services/material-request.service";

const logger = getLogger("mes", "material-request-shelves");

const NONE = { shelves: [], defaultStorageUnitId: null };

/**
 * The bins a feeder may put a request's part into before delivering it (stock
 * that came by transfer, or a count that was wrong), with its default bin.
 */
export async function loader({ request, params }: LoaderFunctionArgs) {
  const { client, companyId } = await authorize(
    request,
    Permissions.Inventory.PickingLists.View
  );
  const { materialRequestId } = params;
  if (!materialRequestId) return data(NONE, 400);

  const open = await getMaterialRequestStockScope(client, {
    companyId,
    materialRequestId
  });
  const itemId = open.data?.status === "Open" ? open.data.itemId : null;
  if (open.error || !open.data || !itemId) {
    if (open.error) {
      logger.error("Failed to load the material request", {
        companyId,
        materialRequestId,
        error: open.error
      });
    }
    return data(NONE, open.error ? 500 : 404);
  }

  const shelves = await getStockShelves(client, {
    companyId,
    locationId: open.data.locationId,
    itemId,
    search: new URL(request.url).searchParams.get("search") ?? undefined
  });
  if (shelves.error) {
    logger.error("Failed to load the bins to stock", {
      companyId,
      materialRequestId,
      error: shelves.error
    });
    return data(NONE, 500);
  }
  return shelves.data;
}
