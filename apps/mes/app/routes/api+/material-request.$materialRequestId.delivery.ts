// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import { getLogger } from "@carbon/logger";
import type { LoaderFunctionArgs } from "react-router";
import { data } from "react-router";
import {
  deliveryView,
  getMaterialRequestBins,
  getMaterialRequestForDelivery,
  getMaterialRequestLots,
  type MaterialRequestBin,
  type MaterialRequestLot
} from "#/services/material-request.service";

const logger = getLogger("mes", "material-request-delivery");

const NO_BINS: MaterialRequestBin[] = [];
const NO_LOTS: MaterialRequestLot[] = [];

const NOTHING = { request: null, delivery: null, bins: NO_BINS, lots: NO_LOTS };

/**
 * What a line feeder needs to deliver one request: the request, whatever
 * became of it, and while it is open where its item is now: the serials or
 * batches in each bin when the lots are scanned into its unit, otherwise each
 * bin holding it. Read when the delivery opens and again when the request
 * changes, so a second feeder sees it was delivered.
 */
export async function loader({ request, params }: LoaderFunctionArgs) {
  const { client, companyId } = await authorize(request, {
    "inventory.pickingLists": "View"
  });
  const { materialRequestId } = params;
  if (!materialRequestId) return data(NOTHING, 400);

  const found = await getMaterialRequestForDelivery(client, {
    companyId,
    materialRequestId
  });
  if (found.error) {
    logger.error("Failed to load the material request", {
      companyId,
      materialRequestId,
      error: found.error
    });
    return data(NOTHING, 500);
  }
  if (!found.data) return NOTHING;
  const view = deliveryView(found.data);
  const itemId = found.data.item?.id;
  if (!itemId || found.data.status !== "Open") {
    return { ...view, bins: NO_BINS, lots: NO_LOTS };
  }

  // Lots only where they are delivered: a tracked part with a unit to go into.
  const scansLots =
    (view.delivery === "issue" || view.delivery === "extra") &&
    found.data.item?.itemTrackingType !== "Inventory";
  const args = { companyId, locationId: found.data.locationId, itemId };
  const [bins, lots] = scansLots
    ? [
        { data: NO_BINS, error: null },
        await getMaterialRequestLots(client, args)
      ]
    : [
        await getMaterialRequestBins(client, args),
        { data: NO_LOTS, error: null }
      ];
  const error = bins.error ?? lots.error;
  if (error) {
    logger.error("Failed to load the stock for a material request", {
      companyId,
      materialRequestId,
      error
    });
    return data({ ...view, bins: NO_BINS, lots: NO_LOTS }, 500);
  }
  return {
    ...view,
    lots: (lots.data ?? []).map((lot) => ({
      ...lot,
      quantity: Number(lot.quantity)
    })),
    bins: (bins.data ?? []).map(
      ({ storageUnitId, storageUnitName, quantity }) => ({
        storageUnitId,
        storageUnitName,
        quantity: Number(quantity)
      })
    )
  };
}
