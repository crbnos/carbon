// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import { Permissions } from "@carbon/database/access";
import { getLogger } from "@carbon/logger";
import type { LoaderFunctionArgs } from "react-router";
import { data } from "react-router";
import { getDatabaseClient } from "#/services/database.server";
import {
  deliveryView,
  getMaterialRequestBins,
  getMaterialRequestForDelivery,
  getMaterialRequestLots,
  type MaterialRequestBin,
  type MaterialRequestLot
} from "#/services/material-request.service";
import { hasOpenPurchaseRequisition } from "#/services/purchase-requisition.server";

const logger = getLogger("mes", "material-request-delivery");

const NO_BINS: MaterialRequestBin[] = [];
const NO_LOTS: MaterialRequestLot[] = [];

const NO_STOCK = {
  bins: NO_BINS,
  lots: NO_LOTS,
  /** Purchasing already has a requisition for this request. */
  purchaseRequested: false
};

const NOTHING = { request: null, delivery: null, ...NO_STOCK };

/**
 * What a line feeder needs to deliver one request: the request, whatever
 * became of it, and while it is open where its item is now: the serials or
 * batches in each bin when the lots are scanned into its unit, otherwise each
 * bin holding it, and whether purchasing was already asked for it. Read when
 * the delivery opens and again when the request
 * changes, so a second feeder sees it was delivered.
 */
export async function loader({ request, params }: LoaderFunctionArgs) {
  const { client, companyId } = await authorize(
    request,
    Permissions.Inventory.PickingLists.View
  );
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
    return { ...view, ...NO_STOCK };
  }

  // Lots only where they are delivered: a tracked part with a unit to go into.
  const scansLots =
    (view.delivery === "issue" || view.delivery === "extra") &&
    found.data.item?.itemTrackingType !== "Inventory";
  const args = { companyId, locationId: found.data.locationId, itemId };
  // Requisitions are the server's to read; a failed read only hides the note.
  const [[bins, lots], purchaseRequested] = await Promise.all([
    scansLots
      ? getMaterialRequestLots(client, args).then(
          (found) => [{ data: NO_BINS, error: null }, found] as const
        )
      : getMaterialRequestBins(client, args).then(
          (found) => [found, { data: NO_LOTS, error: null }] as const
        ),
    hasOpenPurchaseRequisition(getDatabaseClient(), {
      companyId,
      materialRequestId
    }).catch((cause) => {
      logger.error("Failed to load the purchase requisition", {
        companyId,
        materialRequestId,
        error: cause
      });
      return false;
    })
  ]);
  const error = bins.error ?? lots.error;
  if (error) {
    logger.error("Failed to load the stock for a material request", {
      companyId,
      materialRequestId,
      error
    });
    return data({ ...view, ...NO_STOCK }, 500);
  }
  return {
    ...view,
    purchaseRequested,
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
